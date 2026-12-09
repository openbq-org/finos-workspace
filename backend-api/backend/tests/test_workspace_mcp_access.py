import json
from contextlib import asynccontextmanager
from unittest.mock import AsyncMock, patch

import pytest

from api import models, schemas
from tests.fixtures.organization import MEMBER_UUID
from workspace_mcp.server.access import (
    ACCESS_META_KEY,
    COMPANION_ONLY_TAG,
    TOOL_ACCESS,
    WORKSPACE_TOOLS_SERVER_URL,
    access_refusal,
    level_met,
)
from workspace_mcp.server import create_mcp_server
from workspace_mcp.state import BridgeSessionManager

MCP_HEADERS = {"Accept": "application/json, text/event-stream"}
ACCESS = "routers.app.helpers.get_user_copilot_access"
CONNECTIONS = sorted(name for name, level in TOOL_ACCESS.items() if level == "connections")

TOOL_SAMPLES: dict[str, dict] = {
    "get_workspace_snapshot": {},
    "get_widget_data": {"origin": "o", "widget_id": "w"},
    "list_available_widgets": {},
    "get_widget_schema": {"origin": "o", "widget_id": "w"},
    "get_params_options": {"origin": "o", "widget_id": "w", "param_name": "p"},
    "read_widget": {"widget_uuid": "u"},
    "create_widget": {"origin": "o", "widget_id": "w"},
    "update_widget": {"widget_uuid": "u", "data_args": {"a": 1}},
    "update_widget_layout": {"widget_uuid": "u", "x": 0, "y": 0, "w": 1, "h": 1},
    "delete_widget": {"widget_uuid": "u"},
    "manage_dashboard": {"operation": "read", "dashboard_id": "d"},
    "manage_navigation_bar": {"operation": "create", "tabs": [{"name": "Tab"}]},
    "navigate_workspace": {"operation": "dashboard", "dashboard_id": "d"},
    "add_generative_widget": {"widget_type": "note", "data": "text"},
    "manage_backends": {"operation": "list"},
    "manage_apps": {"operation": "list"},
    "get_skill_content": {"slug": "s"},
    "list_mcp_servers": {},
    "save_mcp_server": {"name": "n", "url": "https://mcp.example.com/mcp"},
    "remove_mcp_servers": {"server_ids": ["s"]},
    "search_mcp_tools": {"query": "q"},
    "call_mcp_tool": {"server_id": "s", "tool_name": "t"},
    "list_skills": {},
    "save_skill": {"slug": "s", "content": "c"},
    "delete_skills": {"slugs": ["s"]},
    "list_prompts": {},
    "save_prompt": {"prompt": "p"},
    "delete_prompts": {"prompt_ids": ["p"]},
}


@pytest.fixture(autouse=True)
def reset_rate_limiter():
    yield


def granted(*names: str, url: str = WORKSPACE_TOOLS_SERVER_URL) -> schemas.CopilotAccess:
    return schemas.CopilotAccess(
        models=[],
        mcp=[schemas.McpGrant(server_url=url, tool_name=name) for name in names],
        disabled_capabilities=[],
    )


def rpc_message(response) -> dict:
    if response.headers["content-type"].startswith("text/event-stream"):
        data = [line for line in response.text.splitlines() if line.startswith("data:")]
        return json.loads(data[-1].removeprefix("data:").strip())
    return response.json()


@asynccontextmanager
async def mcp_running():
    from main import workspace_mcp_asgi_app

    async with workspace_mcp_asgi_app.lifespan(workspace_mcp_asgi_app):
        yield


@pytest.fixture
def bridge_commands():
    from routers.app.workspace_mcp.router import bridge_manager

    sent: list[dict] = []

    async def execute(user_uuid, command):
        sent.append(command)
        return {"ok": True, "command": command["command"], "message": "ok", "data": {}}

    with patch.object(bridge_manager, "execute_command", AsyncMock(side_effect=execute)):
        yield sent


async def _token(signed_in_client) -> str:
    response = await signed_in_client.post("/app/workspace-mcp/tokens", json={"name": "Access"})
    assert response.status_code in {200, 201}, response.text
    return response.json()["token"]


class Mcp:
    def __init__(self, client, token: str):
        self.client = client
        self.headers = {**MCP_HEADERS, "Authorization": f"Bearer {token}"}

    async def rpc(self, method: str, params: dict | None = None) -> dict:
        body = {"jsonrpc": "2.0", "id": 1, "method": method, "params": params or {}}
        response = await self.client.post("/mcp", headers=self.headers, json=body)
        assert response.status_code == 200, response.text
        return rpc_message(response)["result"]

    async def tool_names(self) -> set[str]:
        return {tool["name"] for tool in (await self.rpc("tools/list"))["tools"]}

    async def call(self, name: str, arguments: dict) -> dict:
        result = await self.rpc("tools/call", {"name": name, "arguments": arguments})
        return result["structuredContent"]


@pytest.fixture
async def member_mcp(organization, auth_client, client):
    return Mcp(client, await _token(auth_client))


@pytest.fixture
async def admin_mcp(organization, admin_client, client):
    return Mcp(client, await _token(admin_client))


class TestThePolicy:
    @pytest.mark.asyncio
    async def test_every_tool_has_an_access_level_and_carries_it(self):
        server = create_mcp_server(
            BridgeSessionManager(base_url="http://127.0.0.1:8787", websocket_path="/bridge/ws", command_timeout_seconds=1)
        )
        tools = {tool.name: tool for tool in await server.list_tools()}
        assert tools.keys() == TOOL_ACCESS.keys()
        for name, tool in tools.items():
            assert tool.meta == {ACCESS_META_KEY: TOOL_ACCESS[name]}, name
            assert tool.annotations is not None, name
        assert {name for name, tool in tools.items() if COMPANION_ONLY_TAG in tool.tags} == {
            "search_mcp_tools",
            "call_mcp_tool",
        }

    def test_the_write_tools_of_the_library_and_the_backends_need_connections(self):
        assert CONNECTIONS == [
            "delete_prompts",
            "delete_skills",
            "manage_backends",
            "remove_mcp_servers",
            "save_mcp_server",
            "save_prompt",
            "save_skill",
        ]

    def test_a_level_is_met_by_an_account_that_may_add_connections(self):
        assert level_met("read_widget", may_add_connections=False)
        assert not level_met("save_skill", may_add_connections=False)
        assert level_met("save_skill", may_add_connections=True)
        assert not level_met("no_such_tool", may_add_connections=False)

    def test_the_refusal_names_the_account_type(self):
        refusal = access_refusal("save_skill", user_type="User", may_add_connections=False, granted=True)
        assert refusal["ok"] is False
        assert refusal["error"]["code"] == "unauthorized"
        assert refusal["message"] == (
            "save_skill needs an Admin or Developer account. Your account type is User; "
            "add it in the FINOS Workspace UI instead."
        )
        unknown = access_refusal("save_skill", user_type=None, may_add_connections=False, granted=True)
        assert "Your account type is unknown;" in unknown["message"]

    def test_a_tool_the_roles_do_not_grant_is_refused(self):
        refusal = access_refusal("read_widget", user_type="Admin", may_add_connections=True, granted=False)
        assert refusal["error"]["code"] == "unauthorized"
        assert access_refusal("read_widget", user_type="User", may_add_connections=False, granted=True) is None


class TestTheListOnMcp:
    @pytest.mark.asyncio
    @pytest.mark.parametrize("user_type", [models.USER_TYPE, models.DEVELOPER_TYPE])
    async def test_a_member_sees_the_tools_of_their_account_type(self, organization, member_mcp, user_type):
        await organization.set_type(MEMBER_UUID, user_type)
        with patch(ACCESS, return_value=granted(schemas.ALL_MCP_TOOLS)):
            async with mcp_running():
                names = await member_mcp.tool_names()
        if user_type == models.USER_TYPE:
            assert names == TOOL_ACCESS.keys() - set(CONNECTIONS)
        else:
            assert names == TOOL_ACCESS.keys()

    @pytest.mark.asyncio
    async def test_an_admin_sees_every_tool(self, admin_mcp):
        with patch(ACCESS, return_value=granted(schemas.ALL_MCP_TOOLS)):
            async with mcp_running():
                assert await admin_mcp.tool_names() == TOOL_ACCESS.keys()

    @pytest.mark.asyncio
    async def test_the_tools_carry_their_access_level_and_hints(self, admin_mcp):
        with patch(ACCESS, return_value=granted(schemas.ALL_MCP_TOOLS)):
            async with mcp_running():
                tools = {tool["name"]: tool for tool in (await admin_mcp.rpc("tools/list"))["tools"]}
        assert tools["save_skill"]["_meta"][ACCESS_META_KEY] == "connections"
        assert tools["read_widget"]["annotations"]["readOnlyHint"] is True
        assert tools["delete_widget"]["annotations"]["destructiveHint"] is True

    @pytest.mark.asyncio
    async def test_only_the_granted_tools_are_listed(self, admin_mcp):
        with patch(ACCESS, return_value=granted("read_widget", "save_skill")):
            async with mcp_running():
                assert await admin_mcp.tool_names() == {"read_widget", "save_skill"}

    @pytest.mark.asyncio
    async def test_a_grant_of_another_server_lists_nothing(self, admin_mcp):
        with patch(ACCESS, return_value=granted(schemas.ALL_MCP_TOOLS, url="https://other.example.com/app/workspace-tools")):
            async with mcp_running():
                assert await admin_mcp.tool_names() == set()


class TestTheCallOnMcp:
    @pytest.mark.asyncio
    @pytest.mark.parametrize("tool_name", sorted(TOOL_ACCESS))
    async def test_a_user_calls_only_the_tools_of_their_account_type(
        self, organization, member_mcp, bridge_commands, tool_name
    ):
        await organization.set_type(MEMBER_UUID, models.USER_TYPE)
        with patch(ACCESS, return_value=granted(schemas.ALL_MCP_TOOLS)):
            async with mcp_running():
                body = await member_mcp.call(tool_name, TOOL_SAMPLES[tool_name])

        if TOOL_ACCESS[tool_name] == "connections":
            assert body["ok"] is False
            assert body["error"]["code"] == "unauthorized"
            assert body["message"].startswith(f"{tool_name} needs an Admin or Developer account.")
            assert "Your account type is User;" in body["message"]
            assert bridge_commands == []
        else:
            assert body["ok"] is True, body
            assert len(bridge_commands) == 1

    @pytest.mark.asyncio
    @pytest.mark.parametrize("tool_name", CONNECTIONS)
    async def test_a_developer_calls_the_tools_that_need_connections(
        self, organization, member_mcp, bridge_commands, tool_name
    ):
        await organization.set_type(MEMBER_UUID, models.DEVELOPER_TYPE)
        with patch(ACCESS, return_value=granted(schemas.ALL_MCP_TOOLS)):
            async with mcp_running():
                body = await member_mcp.call(tool_name, TOOL_SAMPLES[tool_name])
        assert body["ok"] is True, body
        assert [command["command"] for command in bridge_commands] == [tool_name]

    @pytest.mark.asyncio
    @pytest.mark.parametrize("tool_name", CONNECTIONS)
    async def test_an_admin_calls_the_tools_that_need_connections(self, admin_mcp, bridge_commands, tool_name):
        with patch(ACCESS, return_value=granted(schemas.ALL_MCP_TOOLS)):
            async with mcp_running():
                body = await admin_mcp.call(tool_name, TOOL_SAMPLES[tool_name])
        assert body["ok"] is True, body
        assert len(bridge_commands) == 1

    @pytest.mark.asyncio
    async def test_call_mcp_tool_sends_execute_agent_tool(self, admin_mcp, bridge_commands):
        with patch(ACCESS, return_value=granted(schemas.ALL_MCP_TOOLS)):
            async with mcp_running():
                await admin_mcp.call("call_mcp_tool", {"server_id": "s", "tool_name": "t", "parameters": {"a": 1}})
        assert bridge_commands == [
            {
                "command": "execute_agent_tool",
                "request_id": None,
                "server_id": "s",
                "tool_name": "t",
                "parameters": {"a": 1},
            }
        ]

    @pytest.mark.asyncio
    async def test_a_tool_the_roles_do_not_grant_is_refused(self, admin_mcp, bridge_commands):
        with patch(ACCESS, return_value=granted("read_widget")):
            async with mcp_running():
                refused = await admin_mcp.call("delete_widget", {"widget_uuid": "u"})
                allowed = await admin_mcp.call("read_widget", {"widget_uuid": "u"})
        assert refused["ok"] is False
        assert refused["error"]["code"] == "unauthorized"
        assert "not granted by your roles" in refused["message"]
        assert allowed["ok"] is True
        assert [command["command"] for command in bridge_commands] == ["read_widget"]


class TestTheRolesOfTheDatabase:
    @pytest.mark.asyncio
    async def test_a_role_that_grants_some_workspace_tools_limits_the_companion(
        self, organization, member_mcp, bridge_commands, db_session
    ):
        await organization.set_type(MEMBER_UUID, models.DEVELOPER_TYPE)
        role_uuid = await organization.role(MEMBER_UUID)
        for tool_name in ("read_widget", "save_prompt"):
            db_session.add(
                models.RoleMcpAccess(role_uuid=role_uuid, server_url=WORKSPACE_TOOLS_SERVER_URL, tool_name=tool_name)
            )
        await db_session.commit()

        async with mcp_running():
            names = await member_mcp.tool_names()
            refused = await member_mcp.call("delete_widget", {"widget_uuid": "u"})
            allowed = await member_mcp.call("save_prompt", {"prompt": "p"})

        assert names == {"read_widget", "save_prompt"}
        assert refused["error"]["code"] == "unauthorized"
        assert allowed["ok"] is True
        assert [command["command"] for command in bridge_commands] == ["save_prompt"]

    @pytest.mark.asyncio
    async def test_a_user_without_a_grant_has_no_tools(self, organization, member_mcp, bridge_commands):
        await organization.set_type(MEMBER_UUID, models.DEVELOPER_TYPE)
        async with mcp_running():
            names = await member_mcp.tool_names()
            refused = await member_mcp.call("read_widget", {"widget_uuid": "u"})
        assert names == set()
        assert refused["error"]["code"] == "unauthorized"
        assert bridge_commands == []
