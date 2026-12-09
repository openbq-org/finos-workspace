from collections.abc import Sequence
from dataclasses import dataclass
from typing import Any, override
from uuid import UUID

import mcp.types as mt
from fastmcp.server.middleware import CallNext, Middleware, MiddlewareContext
from fastmcp.tools.base import Tool, ToolResult
from sqlalchemy.ext.asyncio import AsyncSession

from api import database, models, schemas
from routers.app import helpers as app_helpers
from workspace_mcp.server.access import (
    COMPANION_ONLY_TAG,
    WORKSPACE_TOOLS_SERVER_URL,
    access_refusal,
    level_met,
)

from .context import get_current_user_uuid


@dataclass(frozen=True)
class WorkspaceCaller:
    user_type: str | None
    access: schemas.CopilotAccess

    @property
    def may_add_connections(self) -> bool:
        return self.user_type in models.CONNECTION_TYPES

    def granted(self, tool_name: str) -> bool:
        return app_helpers.is_mcp_tool_allowed(self.access, WORKSPACE_TOOLS_SERVER_URL, tool_name)

    def refusal(self, tool_name: str) -> dict[str, Any] | None:
        return access_refusal(
            tool_name,
            user_type=self.user_type,
            may_add_connections=self.may_add_connections,
            granted=self.granted(tool_name),
        )

    def allows(self, tool_name: str) -> bool:
        return level_met(tool_name, may_add_connections=self.may_add_connections) and self.granted(tool_name)


def is_companion_only(tool: Tool) -> bool:
    return COMPANION_ONLY_TAG in (tool.tags or set())


async def load_caller(db: AsyncSession, user_uuid: UUID) -> WorkspaceCaller:
    return WorkspaceCaller(
        user_type=await app_helpers.get_user_type(db, user_uuid),
        access=await app_helpers.get_user_copilot_access(db, user_uuid),
    )


async def load_current_caller() -> WorkspaceCaller:
    user_uuid = get_current_user_uuid()
    async with database.AsyncReadSessionLocal.session() as db:
        return await load_caller(db, user_uuid)


class WorkspaceAccessMiddleware(Middleware):
    @override
    async def on_list_tools(
        self,
        context: MiddlewareContext[mt.ListToolsRequest],
        call_next: CallNext[mt.ListToolsRequest, Sequence[Tool]],
    ) -> Sequence[Tool]:
        tools = await call_next(context)
        caller = await load_current_caller()
        return [tool for tool in tools if caller.allows(tool.name)]

    @override
    async def on_call_tool(
        self,
        context: MiddlewareContext[mt.CallToolRequestParams],
        call_next: CallNext[mt.CallToolRequestParams, ToolResult],
    ) -> ToolResult:
        caller = await load_current_caller()
        refusal = caller.refusal(context.message.name)
        if refusal is not None:
            return ToolResult(structured_content=refusal)
        return await call_next(context)
