from typing import Annotated

from fastmcp import FastMCP
from pydantic import Field

from workspace_mcp.models import GetSkillContentCommand
from workspace_mcp.server._guidance import describe_tool
from workspace_mcp.server._helpers import CommandRunner, ToolResponse
from workspace_mcp.server.access import tool_options


def register(server: FastMCP, run: CommandRunner) -> None:
    @server.tool(
        description=describe_tool(
            "Load one skill body from the FINOS Workspace skill library.",
            "Works for user, plugin and agent skills. Get the slug from list_skills or snapshot.skills.",
        ),
        **tool_options("get_skill_content"),
    )
    async def get_skill_content(
        slug: Annotated[
            str,
            Field(
                description=(
                    "Exact skill slug from list_skills or the latest workspace "
                    "snapshot (snapshot.skills)."
                )
            ),
        ],
        reason: str | None = None,
    ) -> ToolResponse:
        return await run(
            GetSkillContentCommand(
                command="get_skill_content",
                slug=slug,
                reason=reason,
            )
        )
