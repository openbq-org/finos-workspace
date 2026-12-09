from contextvars import ContextVar
from functools import cache
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from fastmcp import FastMCP
from fastmcp.exceptions import NotFoundError, ToolError, ValidationError
from pydantic import BaseModel, Field
from sqlalchemy import insert, select, update
from sqlalchemy.ext.asyncio import AsyncSession

from api import auth_helpers, models, schemas
from api.database import aget_read_db, aget_write_db
from workspace_mcp.models import WorkspaceCommandResult, workspace_command_adapter
from workspace_mcp.server import SERVER_INSTRUCTIONS, create_mcp_server, invalid_request
from workspace_mcp.server.access import WORKSPACE_TOOLS_SERVER_URL

from .helpers import lock_mcp_servers
from .workspace_mcp.access import is_companion_only, load_caller

router = APIRouter(tags=["workspace-tools"])

PATH = "/app/workspace-tools"


class WorkspaceTool(BaseModel):
    model_config = schemas.get_camel_config()
    name: str = Field(description="The tool's name.")
    description: str | None = Field(None, description="What the tool does.")
    input_schema: dict[str, Any] = Field(description="The JSON Schema of the tool's input.")
    annotations: dict[str, Any] | None = Field(None, description="Hints about the tool, such as whether it only reads.")


class WorkspaceTools(BaseModel):
    model_config = schemas.get_camel_config()
    url: str = Field(description="The key that identifies the tool server in the roles' grants of MCP tools.")
    name: str = Field(description="The name of the tool server.")
    instructions: str = Field(description="How a model uses the tools, in markdown.")
    tools: list[WorkspaceTool] = Field(
        description="The tools that the user's account type and roles allow, without the tools only for outside clients."
    )
    disabled: list[str] = Field(
        default_factory=list,
        description="The names of the listed tools that the user switched off for the Copilot.",
    )


class DisabledWorkspaceTools(BaseModel):
    model_config = schemas.get_camel_config()
    disabled: list[str] = Field(
        max_length=200,
        description="The names of the tools that the user switches off for the Copilot. Names of tools that the user "
        "may not use are dropped.",
    )


class WorkspaceToolCall(BaseModel):
    model_config = schemas.get_camel_config()
    name: str = Field(min_length=1, max_length=200, description="The name of the tool to call.")
    arguments: dict[str, Any] = Field(default_factory=dict, description="The tool's arguments.")


class WorkspaceToolCallResult(BaseModel):
    model_config = schemas.get_camel_config()
    command: dict[str, Any] | None = Field(
        None,
        description="The command that the web app carries out in the user's tab.",
    )
    result: dict[str, Any] | None = Field(None, description="The result of a tool that needs no command.")


_commands: ContextVar[list[dict[str, Any]] | None] = ContextVar("workspace_tools_commands", default=None)


class _CommandCapture:
    @staticmethod
    async def execute_command(command: Any) -> WorkspaceCommandResult:
        model = workspace_command_adapter.validate_python(command)
        commands = _commands.get()
        if commands is None:
            raise RuntimeError("A FINOS Workspace tool ran outside of a call.")
        commands.append(model.model_dump(mode="json"))
        return WorkspaceCommandResult(ok=True, command=model.command, message="")

    @staticmethod
    def get_session_context() -> None:
        return None


@cache
def _server() -> FastMCP:
    return create_mcp_server(_CommandCapture())  # type: ignore[arg-type]


def server_url() -> str:
    return WORKSPACE_TOOLS_SERVER_URL


@router.get(
    PATH,
    response_model=WorkspaceTools,
    summary="List the tools that FINOS Workspace offers the Copilot",
    description=(
        "Returns the tools of FINOS Workspace's own MCP server that the signed-in user's account type and roles "
        "allow, each with its name, description, input schema and hints, and the server's name, instructions and the "
        "key that identifies it in the roles' grants, and the names of the listed tools that the user switched off. "
        "The tools that only outside MCP clients use are left out."
    ),
)
async def get_workspace_tools(
    db: Annotated[AsyncSession, Depends(aget_read_db)],
    user=Depends(auth_helpers.GetCurrentUser(["uuid"], app_session=True)),
):
    tools = await _allowed_tools(db, user.uuid)
    return _listing(tools, await _stored_disabled(db, user.uuid))


@router.put(
    f"{PATH}/disabled",
    response_model=WorkspaceTools,
    summary="Switch tools off for the Copilot",
    description=(
        "Keeps the names of the tools that the signed-in user switches off for the Copilot, in place of the names kept "
        "before. Names of tools that the user's account type and roles do not allow, and of tools that only outside MCP "
        "clients use, are dropped. Returns the tools as the list of tools does."
    ),
)
async def put_disabled_workspace_tools(
    payload: DisabledWorkspaceTools,
    db: Annotated[AsyncSession, Depends(aget_write_db)],
    user=Depends(auth_helpers.GetCurrentUser(["uuid"], app_session=True)),
):
    tools = await _allowed_tools(db, user.uuid)
    allowed = {tool.name for tool in tools}
    disabled = sorted({name for name in payload.disabled if name in allowed})
    await lock_mcp_servers(db, user.uuid)
    row = (
        await db.execute(
            select(models.MCPServers.uuid).where(models.MCPServers.user_uuid == user.uuid).limit(1).with_for_update()
        )
    ).first()
    if row is None:
        await db.execute(insert(models.MCPServers).values(user_uuid=user.uuid, disabled_workspace_tools=disabled or None))
    else:
        await db.execute(
            update(models.MCPServers)
            .where(models.MCPServers.user_uuid == user.uuid)
            .values(disabled_workspace_tools=disabled or None)
        )
    await db.commit()
    return _listing(tools, disabled)


async def _allowed_tools(db: AsyncSession, user_uuid: UUID) -> list[WorkspaceTool]:
    caller = await load_caller(db, user_uuid)
    tools = []
    for tool in await _server().list_tools():
        if is_companion_only(tool) or not caller.allows(tool.name):
            continue
        tools.append(
            WorkspaceTool(
                name=tool.name,
                description=tool.description,
                input_schema=tool.parameters,
                annotations=(
                    tool.annotations.model_dump(mode="json", by_alias=True, exclude_none=True)
                    if tool.annotations
                    else None
                ),
            )
        )
    return tools


async def _stored_disabled(db: AsyncSession, user_uuid: UUID) -> list[str]:
    stored = (
        await db.execute(
            select(models.MCPServers.disabled_workspace_tools).where(models.MCPServers.user_uuid == user_uuid).limit(1)
        )
    ).scalar_one_or_none()
    return [name for name in stored or [] if isinstance(name, str)]


def _listing(tools: list[WorkspaceTool], disabled: list[str]) -> WorkspaceTools:
    names = {tool.name for tool in tools}
    server = _server()
    return WorkspaceTools(
        url=server_url(),
        name=server.name,
        instructions=SERVER_INSTRUCTIONS,
        tools=tools,
        disabled=sorted(set(disabled) & names),
    )


async def prepare(name: str, arguments: dict[str, Any]) -> WorkspaceToolCallResult:
    commands: list[dict[str, Any]] = []
    token = _commands.set(commands)
    try:
        try:
            outcome = await _server().call_tool(name, arguments)
        except NotFoundError as error:
            raise HTTPException(status_code=404, detail=f"There is no tool `{name}`") from error
        except (ToolError, ValidationError) as error:
            return WorkspaceToolCallResult(result=invalid_request(name, f"{name}: {error}"))
    finally:
        _commands.reset(token)

    if commands:
        return WorkspaceToolCallResult(command=commands[0])
    return WorkspaceToolCallResult(result=outcome.structured_content)


@router.post(
    f"{PATH}/prepare",
    response_model=WorkspaceToolCallResult,
    summary="Prepare a call to one of the tools",
    description=(
        "Validates a call to a tool of FINOS Workspace's own MCP server and returns either the command that the web app "
        "then carries out in the user's tab, or the result of a tool that needs no command. Answers 403 when the user's "
        "account type or roles do not allow the tool or when only outside MCP clients use it, and 404 when there is no "
        "such tool. A call that fails validation answers with an invalid request result instead of an error status."
    ),
)
async def prepare_workspace_tool_call(
    call: WorkspaceToolCall,
    db: Annotated[AsyncSession, Depends(aget_read_db)],
    user=Depends(auth_helpers.GetCurrentUser(["uuid"], app_session=True)),
):
    caller = await load_caller(db, user.uuid)
    tool = await _server().get_tool(call.name)
    if tool is None:
        raise HTTPException(status_code=404, detail=f"There is no tool `{call.name}`")
    if is_companion_only(tool):
        raise HTTPException(status_code=403, detail=f"The tool `{call.name}` is only for outside MCP clients")
    if (refusal := caller.refusal(call.name)) is not None:
        raise HTTPException(status_code=403, detail=refusal["message"])
    return await prepare(call.name, call.arguments)
