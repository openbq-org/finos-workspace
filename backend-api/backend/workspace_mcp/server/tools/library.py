from typing import Annotated, Any

from fastmcp import FastMCP
from pydantic import Field

from workspace_mcp.models import (
    MCP_SERVER_IDS_MAX,
    PROMPT_IDS_MAX,
    SKILL_CONTENT_MAX,
    SKILL_DESCRIPTION_MAX,
    SKILL_SLUGS_MAX,
    DeletePromptsCommand,
    DeleteSkillsCommand,
    ExecuteAgentToolCommand,
    ListMcpServersCommand,
    ListPromptsCommand,
    ListSkillsCommand,
    McpServerHeader,
    RemoveMcpServersCommand,
    SaveMcpServerCommand,
    SavePromptCommand,
    SaveSkillCommand,
    SearchMcpToolsCommand,
)
from workspace_mcp.server._guidance import describe_tool
from workspace_mcp.server._helpers import CommandRunner, ToolResponse, invalid_request
from workspace_mcp.server.access import tool_options

NEEDS_CONNECTIONS = "Needs an Admin or Developer account."

QueryParam = Annotated[
    str | None,
    Field(description="Optional text to filter by. Omit it to list every entry."),
]


def _id_list_error(command: str, field: str, values: list[str], limit: int, source: str) -> ToolResponse | None:
    if not values:
        return invalid_request(
            command,
            f"{command} requires at least one entry in {field}. Get them from {source}.",
            details={"required": [field]},
        )
    if len(values) > limit:
        return invalid_request(
            command,
            f"{command} accepts at most {limit} entries in {field}; got {len(values)}.",
            details={"max_items": limit, "received": len(values)},
        )
    if any(not value.strip() for value in values):
        return invalid_request(
            command,
            f"{command} does not accept blank entries in {field}. Get them from {source}.",
            details={"field": field},
        )
    return None


def _too_long(command: str, field: str, value: str | None, limit: int) -> ToolResponse | None:
    if value is None or len(value) <= limit:
        return None
    return invalid_request(
        command,
        f"{command} accepts at most {limit} characters in {field}; got {len(value)}.",
        details={"field": field, "max_length": limit, "received": len(value)},
    )


def register(server: FastMCP, run: CommandRunner) -> None:  # noqa: C901, PLR0915
    @server.tool(
        description=describe_tool(
            "List the MCP servers of the FINOS Workspace user: their own servers, the servers that their data "
            "backends declare and the default servers of the deployment.",
            "Each server has id, name, url (query values hidden), enabled, connected, status, tool_count, "
            "header_names and origin ('user', 'backend' or 'default'). Header values are never returned.",
            "Call it before save_mcp_server or remove_mcp_servers to get the server_id.",
        ),
        **tool_options("list_mcp_servers"),
    )
    async def list_mcp_servers(query: QueryParam = None) -> ToolResponse:
        return await run(ListMcpServersCommand(command="list_mcp_servers", query=query))

    @server.tool(
        description=describe_tool(
            "Add a user MCP server, or change one, in the FINOS Workspace AI Library.",
            NEEDS_CONNECTIONS,
            "To add a server, send name and url and no server_id. To change one, send its server_id from "
            "list_mcp_servers and the fields to change.",
            "headers is write-only: a header that the list leaves out stays as it is, and a header with value null "
            "is deleted.",
            "Names are unique. Servers that a data backend declares cannot be changed. A default server can only "
            "be switched on or off with enabled.",
            "Returns the server, what changed ('added', 'edited' or 'unchanged') and its connection status.",
        ),
        **tool_options("save_mcp_server"),
    )
    async def save_mcp_server(  # noqa: PLR0913, PLR0917
        server_id: Annotated[
            str | None,
            Field(description="Id of the user server to change, from list_mcp_servers. Omit it to add a server."),
        ] = None,
        name: Annotated[str | None, Field(description="Server display name. Required to add a server.")] = None,
        url: Annotated[str | None, Field(description="MCP server URL. Required to add a server.")] = None,
        headers: Annotated[
            list[McpServerHeader] | None,
            Field(
                description=(
                    'Array of {"key", "value"} objects. A null value deletes the header; headers left out '
                    "stay as they are."
                )
            ),
        ] = None,
        enabled: Annotated[
            bool | None,
            Field(description="Whether the Copilot uses the server's tools. New servers are enabled by default."),
        ] = None,
    ) -> ToolResponse:
        if server_id is None:
            if not name or not url:
                return invalid_request(
                    "save_mcp_server",
                    "save_mcp_server without server_id adds a server and requires name and url. To change a "
                    "server, pass its server_id from list_mcp_servers.",
                    details={"required": ["name", "url"]},
                )
        elif not server_id.strip():
            return invalid_request(
                "save_mcp_server",
                "save_mcp_server requires a server_id from list_mcp_servers; it must not be blank.",
                details={"field": "server_id"},
            )
        elif name is None and url is None and headers is None and enabled is None:
            return invalid_request(
                "save_mcp_server",
                "save_mcp_server with server_id requires at least one of name, url, headers or enabled.",
                details={"required_one_of": ["name", "url", "headers", "enabled"]},
            )
        return await run(
            SaveMcpServerCommand(
                command="save_mcp_server",
                server_id=server_id,
                name=name,
                url=url,
                headers=headers,
                enabled=enabled,
            )
        )

    @server.tool(
        description=describe_tool(
            "Remove user MCP servers from the FINOS Workspace AI Library.",
            NEEDS_CONNECTIONS,
            f"Accepts 1 to {MCP_SERVER_IDS_MAX} server ids from list_mcp_servers. Servers that a data backend "
            "declares and default servers are refused.",
            "Returns the removed servers and the refused ids with a reason.",
        ),
        **tool_options("remove_mcp_servers"),
    )
    async def remove_mcp_servers(
        server_ids: Annotated[
            list[str],
            Field(description="Ids of the user servers to remove, from list_mcp_servers."),
        ],
    ) -> ToolResponse:
        error = _id_list_error(
            "remove_mcp_servers", "server_ids", server_ids, MCP_SERVER_IDS_MAX, "list_mcp_servers"
        )
        if error:
            return error
        return await run(RemoveMcpServersCommand(command="remove_mcp_servers", server_ids=server_ids))

    @server.tool(
        description=describe_tool(
            "Search the tools of the MCP servers that the FINOS Workspace user has enabled.",
            "Returns up to 8 matches, each with server_id, server, tool_name, description, read_only and "
            "input_schema, and the total count.",
            "Pass server_id and tool_name of a match to call_mcp_tool.",
        ),
        **tool_options("search_mcp_tools"),
    )
    async def search_mcp_tools(
        query: Annotated[
            str | None,
            Field(description="Words to look for in tool names and descriptions. Omit it to list the first tools."),
        ] = None,
        server_id: Annotated[
            str | None,
            Field(description="Only search the tools of this server, from list_mcp_servers."),
        ] = None,
    ) -> ToolResponse:
        return await run(SearchMcpToolsCommand(command="search_mcp_tools", query=query, server_id=server_id))

    @server.tool(
        description=describe_tool(
            "Call one tool of an MCP server that the FINOS Workspace user has enabled.",
            "Take server_id and tool_name from search_mcp_tools; do not invent them.",
            "parameters must follow the tool's input_schema. The user's roles decide which tools may run.",
        ),
        **tool_options("call_mcp_tool"),
    )
    async def call_mcp_tool(
        server_id: Annotated[str, Field(description="server_id of a search_mcp_tools match.")],
        tool_name: Annotated[str, Field(description="tool_name of a search_mcp_tools match.")],
        parameters: Annotated[
            dict[str, Any] | None,
            Field(description="Object of arguments that follows the tool's input_schema."),
        ] = None,
    ) -> ToolResponse:
        if not server_id.strip() or not tool_name.strip():
            return invalid_request(
                "call_mcp_tool",
                "call_mcp_tool requires server_id and tool_name from search_mcp_tools.",
                details={"required": ["server_id", "tool_name"]},
            )
        return await run(
            ExecuteAgentToolCommand(
                command="execute_agent_tool",
                server_id=server_id,
                tool_name=tool_name,
                parameters=parameters,
            )
        )

    @server.tool(
        description=describe_tool(
            "List the skills that the FINOS Workspace user can load: their own skills, plugin skills and the "
            "agent's skills.",
            "Each skill has slug, description, updated_at, source ('user', 'plugin' or 'agent') and, for plugin "
            "skills, plugin_name.",
            "Load a skill body with get_skill_content. Only user skills can be saved or deleted.",
        ),
        **tool_options("list_skills"),
    )
    async def list_skills(query: QueryParam = None) -> ToolResponse:
        return await run(ListSkillsCommand(command="list_skills", query=query))

    @server.tool(
        description=describe_tool(
            "Add a user skill, or change one, in the FINOS Workspace AI Library.",
            NEEDS_CONNECTIONS,
            "A new slug adds a skill and needs content; an existing user slug from list_skills changes it.",
            f"description holds at most {SKILL_DESCRIPTION_MAX} characters and content at most "
            f"{SKILL_CONTENT_MAX}. Fields left out stay as they are.",
            "Plugin and agent skills cannot be changed.",
        ),
        **tool_options("save_skill"),
    )
    async def save_skill(
        slug: Annotated[
            str,
            Field(description="Skill slug: lowercase letters, digits and hyphens. Reuse a slug to change that skill."),
        ],
        description: Annotated[
            str | None,
            Field(description="When the skill applies, shown in skill lists."),
        ] = None,
        content: Annotated[
            str | None,
            Field(description="Skill body in markdown."),
        ] = None,
    ) -> ToolResponse:
        if not slug.strip():
            return invalid_request(
                "save_skill",
                "save_skill requires a slug.",
                details={"required": ["slug"]},
            )
        if description is None and content is None:
            return invalid_request(
                "save_skill",
                "save_skill requires description, content or both.",
                details={"required_one_of": ["description", "content"]},
            )
        error = _too_long("save_skill", "description", description, SKILL_DESCRIPTION_MAX) or _too_long(
            "save_skill", "content", content, SKILL_CONTENT_MAX
        )
        if error:
            return error
        return await run(
            SaveSkillCommand(command="save_skill", slug=slug, description=description, content=content)
        )

    @server.tool(
        description=describe_tool(
            "Delete user skills from the FINOS Workspace AI Library.",
            NEEDS_CONNECTIONS,
            f"Accepts 1 to {SKILL_SLUGS_MAX} slugs from list_skills. Plugin and agent skills are refused.",
            "Returns the removed slugs and the refused slugs with a reason.",
        ),
        **tool_options("delete_skills"),
    )
    async def delete_skills(
        slugs: Annotated[list[str], Field(description="Slugs of the user skills to delete, from list_skills.")],
    ) -> ToolResponse:
        error = _id_list_error("delete_skills", "slugs", slugs, SKILL_SLUGS_MAX, "list_skills")
        if error:
            return error
        return await run(DeleteSkillsCommand(command="delete_skills", slugs=slugs))

    @server.tool(
        description=describe_tool(
            "List the saved prompts of the FINOS Workspace user.",
            "Each prompt has id, prompt, widgets and updated_at.",
            "Call it before save_prompt or delete_prompts to get the prompt_id.",
        ),
        **tool_options("list_prompts"),
    )
    async def list_prompts(query: QueryParam = None) -> ToolResponse:
        return await run(ListPromptsCommand(command="list_prompts", query=query))

    @server.tool(
        description=describe_tool(
            "Save a prompt in the FINOS Workspace prompt library, or change a saved one.",
            NEEDS_CONNECTIONS,
            "Omit prompt_id to add a prompt; pass a prompt_id from list_prompts to change that prompt.",
        ),
        **tool_options("save_prompt"),
    )
    async def save_prompt(
        prompt: Annotated[str, Field(description="Prompt text.")],
        prompt_id: Annotated[
            str | None,
            Field(description="Id of the saved prompt to change, from list_prompts. Omit it to add a prompt."),
        ] = None,
        widgets: Annotated[
            list[str] | None,
            Field(description="Widget ids the prompt applies to, from list_available_widgets."),
        ] = None,
    ) -> ToolResponse:
        if not prompt.strip():
            return invalid_request(
                "save_prompt",
                "save_prompt requires a prompt that is not blank.",
                details={"required": ["prompt"]},
            )
        if prompt_id is not None and not prompt_id.strip():
            return invalid_request(
                "save_prompt",
                "save_prompt requires a prompt_id from list_prompts, or no prompt_id to add a prompt.",
                details={"field": "prompt_id"},
            )
        return await run(
            SavePromptCommand(command="save_prompt", prompt_id=prompt_id, prompt=prompt, widgets=widgets)
        )

    @server.tool(
        description=describe_tool(
            "Delete saved prompts from the FINOS Workspace prompt library.",
            NEEDS_CONNECTIONS,
            f"Accepts 1 to {PROMPT_IDS_MAX} prompt ids from list_prompts.",
            "Returns the removed ids and the refused ids with a reason.",
        ),
        **tool_options("delete_prompts"),
    )
    async def delete_prompts(
        prompt_ids: Annotated[list[str], Field(description="Ids of the saved prompts to delete, from list_prompts.")],
    ) -> ToolResponse:
        error = _id_list_error("delete_prompts", "prompt_ids", prompt_ids, PROMPT_IDS_MAX, "list_prompts")
        if error:
            return error
        return await run(DeletePromptsCommand(command="delete_prompts", prompt_ids=prompt_ids))
