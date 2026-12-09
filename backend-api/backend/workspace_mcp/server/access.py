from typing import Any, Literal

from mcp.types import ToolAnnotations

type AccessLevel = Literal["any", "connections"]

ACCESS_META_KEY = "workspace/access"
COMPANION_ONLY_TAG = "companion_only"
WORKSPACE_TOOLS_SERVER_URL = "workspace://tools"

TOOL_ACCESS: dict[str, AccessLevel] = {
    "get_workspace_snapshot": "any",
    "list_available_widgets": "any",
    "get_widget_schema": "any",
    "read_widget": "any",
    "get_widget_data": "any",
    "get_params_options": "any",
    "create_widget": "any",
    "update_widget": "any",
    "update_widget_layout": "any",
    "delete_widget": "any",
    "add_generative_widget": "any",
    "manage_dashboard": "any",
    "navigate_workspace": "any",
    "manage_navigation_bar": "any",
    "manage_apps": "any",
    "get_skill_content": "any",
    "list_mcp_servers": "any",
    "search_mcp_tools": "any",
    "call_mcp_tool": "any",
    "list_skills": "any",
    "list_prompts": "any",
    "manage_backends": "connections",
    "save_mcp_server": "connections",
    "remove_mcp_servers": "connections",
    "save_skill": "connections",
    "delete_skills": "connections",
    "save_prompt": "connections",
    "delete_prompts": "connections",
}

READ_ONLY_TOOLS = frozenset(
    {
        "get_workspace_snapshot",
        "list_available_widgets",
        "get_widget_schema",
        "read_widget",
        "get_widget_data",
        "get_params_options",
        "get_skill_content",
        "list_mcp_servers",
        "search_mcp_tools",
        "list_skills",
        "list_prompts",
    }
)

DESTRUCTIVE_TOOLS = frozenset(
    {
        "delete_widget",
        "remove_mcp_servers",
        "delete_skills",
        "delete_prompts",
        "manage_backends",
        "manage_navigation_bar",
    }
)

OPEN_WORLD_TOOLS = frozenset({"call_mcp_tool"})

COMPANION_ONLY_TOOLS = frozenset({"search_mcp_tools", "call_mcp_tool"})


def required_level(tool_name: str) -> AccessLevel:
    return TOOL_ACCESS.get(tool_name, "connections")


def level_met(tool_name: str, *, may_add_connections: bool) -> bool:
    return required_level(tool_name) == "any" or may_add_connections


def tool_options(tool_name: str) -> dict[str, Any]:
    return {
        "meta": {ACCESS_META_KEY: TOOL_ACCESS[tool_name]},
        "annotations": ToolAnnotations(
            readOnlyHint=tool_name in READ_ONLY_TOOLS,
            destructiveHint=tool_name in DESTRUCTIVE_TOOLS,
            openWorldHint=tool_name in OPEN_WORLD_TOOLS,
        ),
        "tags": {COMPANION_ONLY_TAG} if tool_name in COMPANION_ONLY_TOOLS else None,
    }


def _refusal(tool_name: str, message: str) -> dict[str, Any]:
    return {
        "ok": False,
        "command": tool_name,
        "request_id": None,
        "message": message,
        "data": None,
        "error": {
            "code": "unauthorized",
            "message": message,
            "details": {"tool": tool_name, "required_level": required_level(tool_name)},
            "retryable": False,
        },
        "warnings": [],
    }


def level_refusal(tool_name: str, user_type: str | None) -> dict[str, Any]:
    return _refusal(
        tool_name,
        f"{tool_name} needs an Admin or Developer account. Your account type is "
        f"{user_type or 'unknown'}; add it in the FINOS Workspace UI instead.",
    )


def grant_refusal(tool_name: str) -> dict[str, Any]:
    return _refusal(
        tool_name,
        f"{tool_name} is not granted by your roles. Ask an admin to grant the Workspace tools "
        "in the Agent access of one of your roles.",
    )


def access_refusal(
    tool_name: str,
    *,
    user_type: str | None,
    may_add_connections: bool,
    granted: bool,
) -> dict[str, Any] | None:
    if not level_met(tool_name, may_add_connections=may_add_connections):
        return level_refusal(tool_name, user_type)
    if not granted:
        return grant_refusal(tool_name)
    return None
