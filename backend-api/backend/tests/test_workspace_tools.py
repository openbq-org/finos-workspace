import asyncio
import json
from pathlib import Path
from unittest.mock import patch

import pytest
from sqlalchemy import delete, select
from sqlalchemy.ext.asyncio import async_sessionmaker

from api import models, schemas
from routers.app.helpers import save_mcp_servers
from routers.app.workspace_tools import DisabledWorkspaceTools, put_disabled_workspace_tools
from tests.fixtures.organization import MEMBER_UUID
from tests.test_workspace_mcp_access import TOOL_SAMPLES
from workspace_mcp.server import SERVER_INSTRUCTIONS
from workspace_mcp.server.access import COMPANION_ONLY_TAG, TOOL_ACCESS, WORKSPACE_TOOLS_SERVER_URL

SURFACE = Path(__file__).parent / "fixtures" / "workspace_mcp_sidecar_surface.json"
PATH = "/app/workspace-tools"
PREPARE = f"{PATH}/prepare"
DISABLED = f"{PATH}/disabled"
URL = WORKSPACE_TOOLS_SERVER_URL
ACCESS = "routers.app.helpers.get_user_copilot_access"


def external_tools() -> dict[str, dict]:
    tools = json.loads(SURFACE.read_text(encoding="utf-8"))["surface"]["tools"]
    return {tool["name"]: tool for tool in tools}


def in_app_tools() -> dict[str, dict]:
    return {name: tool for name, tool in external_tools().items() if COMPANION_ONLY_TAG not in tool["tags"]}


def restricted_to(url: str, *names: str) -> schemas.CopilotAccess:
    return schemas.CopilotAccess(
        models=[],
        mcp=[schemas.McpGrant(server_url=url, tool_name=name) for name in names],
        disabled_capabilities=[],
    )


@pytest.fixture
def every_tool_granted():
    with patch(ACCESS, return_value=restricted_to(URL, schemas.ALL_MCP_TOOLS)):
        yield


class TestWorkspaceTools:
    @pytest.mark.asyncio
    async def test_the_session_token_is_needed(self, client):
        assert (await client.get(PATH)).status_code in {401, 403}
        response = await client.post(PREPARE, json={"name": "get_widget_data", "arguments": {}})
        assert response.status_code in {401, 403}

    @pytest.mark.asyncio
    async def test_the_tools_are_those_that_external_hosts_have(self, auth_client, every_tool_granted):
        response = await auth_client.get(PATH)
        assert response.status_code == 200, response.text
        listed = {tool["name"]: tool for tool in response.json()["tools"]}
        external = in_app_tools()
        assert listed.keys() == external.keys()
        for name, tool in listed.items():
            assert tool["description"] == external[name]["description"]
            assert tool["inputSchema"] == external[name]["parameters"]
            assert tool["annotations"] is not None
        assert listed["get_workspace_snapshot"]["annotations"]["readOnlyHint"] is True
        assert listed["delete_widget"]["annotations"]["destructiveHint"] is True

    @pytest.mark.asyncio
    async def test_the_tools_only_for_outside_clients_are_not_listed(self, auth_client, every_tool_granted):
        listed = {tool["name"] for tool in (await auth_client.get(PATH)).json()["tools"]}
        assert {"search_mcp_tools", "call_mcp_tool"}.isdisjoint(listed)
        assert {"list_mcp_servers", "save_skill", "list_prompts"} <= listed

    @pytest.mark.asyncio
    async def test_the_tools_say_which_key_grants_them(self, auth_client):
        url = (await auth_client.get(PATH)).json()["url"]
        assert url == "workspace://tools"

    @pytest.mark.asyncio
    async def test_the_key_does_not_follow_the_host_or_the_proxy_prefix(self, auth_client):
        response = await auth_client.get(PATH, headers={"X-Forwarded-Prefix": "/api/", "Host": "other.example.com"})
        assert response.json()["url"] == WORKSPACE_TOOLS_SERVER_URL

    @pytest.mark.asyncio
    async def test_the_server_gives_its_name_and_instructions(self, auth_client):
        body = (await auth_client.get(PATH)).json()
        assert body["name"] == "FINOS Workspace MCP"
        assert body["instructions"] == SERVER_INSTRUCTIONS

    @pytest.mark.asyncio
    async def test_a_user_account_does_not_see_the_tools_that_need_connections(
        self, organization, auth_client, every_tool_granted
    ):
        await organization.set_type(MEMBER_UUID, models.USER_TYPE)
        listed = {tool["name"] for tool in (await auth_client.get(PATH)).json()["tools"]}
        connections = {name for name, level in TOOL_ACCESS.items() if level == "connections"}
        assert listed == in_app_tools().keys() - connections

    @pytest.mark.asyncio
    async def test_only_the_tools_the_roles_grant_are_listed(self, auth_client):
        access = restricted_to(URL, "get_widget_data", "read_widget")
        with patch(ACCESS, return_value=access):
            response = await auth_client.get(PATH)
        assert sorted(tool["name"] for tool in response.json()["tools"]) == [
            "get_widget_data",
            "read_widget",
        ]

    @pytest.mark.asyncio
    async def test_a_user_whose_roles_grant_nothing_has_none_of_them(self, auth_client):
        assert (await auth_client.get(PATH)).json()["tools"] == []
        response = await auth_client.post(
            PREPARE, json={"name": "read_widget", "arguments": {"widget_uuid": "w-1"}}
        )
        assert response.status_code == 403

    @pytest.mark.asyncio
    async def test_a_role_that_grants_another_server_grants_none_of_these(self, auth_client):
        access = restricted_to("https://mcp.example.com/mcp", "get_widget_data")
        with patch(ACCESS, return_value=access):
            response = await auth_client.get(PATH)
        assert response.json()["tools"] == []


class TestDisabledTools:
    @pytest.mark.asyncio
    async def test_the_session_token_is_needed(self, client):
        assert (await client.put(DISABLED, json={"disabled": []})).status_code in {401, 403}

    @pytest.mark.asyncio
    async def test_none_are_switched_off_at_first(self, auth_client, every_tool_granted):
        assert (await auth_client.get(PATH)).json()["disabled"] == []

    @pytest.mark.asyncio
    async def test_the_tools_switched_off_are_kept(self, auth_client, every_tool_granted):
        response = await auth_client.put(DISABLED, json={"disabled": ["read_widget", "delete_widget"]})
        assert response.status_code == 200, response.text
        assert response.json()["disabled"] == ["delete_widget", "read_widget"]
        assert (await auth_client.get(PATH)).json()["disabled"] == ["delete_widget", "read_widget"]

        await auth_client.put(DISABLED, json={"disabled": ["read_widget"]})
        assert (await auth_client.get(PATH)).json()["disabled"] == ["read_widget"]

    @pytest.mark.asyncio
    async def test_names_of_tools_the_user_may_not_use_are_dropped(self, auth_client):
        with patch(ACCESS, return_value=restricted_to(URL, "read_widget")):
            response = await auth_client.put(
                DISABLED, json={"disabled": ["read_widget", "delete_widget", "call_mcp_tool", "no_such_tool"]}
            )
        assert response.json()["disabled"] == ["read_widget"]

    @pytest.mark.asyncio
    async def test_a_tool_no_longer_granted_is_not_reported(self, auth_client, every_tool_granted):
        await auth_client.put(DISABLED, json={"disabled": ["read_widget", "delete_widget"]})
        with patch(ACCESS, return_value=restricted_to(URL, "read_widget")):
            body = (await auth_client.get(PATH)).json()
        assert [tool["name"] for tool in body["tools"]] == ["read_widget"]
        assert body["disabled"] == ["read_widget"]

    @pytest.mark.asyncio
    async def test_a_user_account_switches_tools_off(self, organization, auth_client, every_tool_granted):
        await organization.set_type(MEMBER_UUID, models.USER_TYPE)
        response = await auth_client.put(DISABLED, json={"disabled": ["read_widget"]})
        assert response.status_code == 200, response.text
        assert (await auth_client.get(PATH)).json()["disabled"] == ["read_widget"]

    @pytest.mark.asyncio
    async def test_saving_mcp_servers_keeps_the_tools_switched_off(self, organization, auth_client, every_tool_granted):
        await organization.set_type(MEMBER_UUID, models.DEVELOPER_TYPE)
        await auth_client.put(DISABLED, json={"disabled": ["read_widget"]})
        servers = {"servers": [{"id": "own", "name": "Own", "url": "https://mcp.example.com/mcp", "enabled": True}]}
        saved = await auth_client.post("/app/mcp-servers", json=servers)
        assert saved.status_code == 200, saved.text
        assert (await auth_client.get(PATH)).json()["disabled"] == ["read_widget"]

    @pytest.mark.asyncio
    async def test_first_saves_at_the_same_time_keep_one_row(self, auth_client, db_session, every_tool_granted):
        await db_session.execute(delete(models.MCPServers).where(models.MCPServers.user_uuid == MEMBER_UUID))
        await db_session.commit()
        sessions = async_sessionmaker(db_session.bind, expire_on_commit=False)
        server = schemas.MCPServer(id="own", name="Own", url="https://mcp.example.com/mcp", enabled=True)

        async def switch_off():
            async with sessions() as session:
                member = await session.get(models.User, MEMBER_UUID)
                await put_disabled_workspace_tools(DisabledWorkspaceTools(disabled=["read_widget"]), session, member)

        async def save_servers():
            async with sessions() as session:
                await save_mcp_servers(session, MEMBER_UUID, [server])

        await asyncio.gather(switch_off(), save_servers(), switch_off(), save_servers(), switch_off())
        query = select(models.MCPServers).where(models.MCPServers.user_uuid == MEMBER_UUID)
        rows = (await db_session.scalars(query)).all()
        assert len(rows) == 1
        assert rows[0].disabled_workspace_tools == ["read_widget"]
        assert [stored["url"] for stored in rows[0].servers] == ["https://mcp.example.com/mcp"]


@pytest.mark.usefixtures("every_tool_granted")
class TestPrepare:
    @pytest.mark.asyncio
    async def test_a_call_comes_to_the_command_the_tab_runs(self, auth_client):
        response = await auth_client.post(
            PREPARE,
            json={
                "name": "get_widget_data",
                "arguments": {
                    "origin": "Options",
                    "widget_id": "chain",
                    "data_args": {"symbol": "AAPL"},
                    "widget_uuid": "w-1",
                },
            },
        )
        assert response.status_code == 200, response.text
        assert response.json() == {
            "command": {
                "command": "get_widget_data",
                "request_id": None,
                "data_sources": [
                    {
                        "origin": "Options",
                        "id": "chain",
                        "input_args": {"symbol": "AAPL"},
                        "widget_uuid": "w-1",
                    }
                ],
            },
            "result": None,
        }

    @pytest.mark.asyncio
    async def test_a_tool_that_renames_its_arguments_has_them_renamed(self, auth_client):
        response = await auth_client.post(
            PREPARE,
            json={
                "name": "create_widget",
                "arguments": {
                    "origin": "Options",
                    "widget_id": "chain",
                    "data_args": {"symbol": "AAPL"},
                },
            },
        )
        command = response.json()["command"]
        assert command["command"] == "create_widget"
        assert command["backend_name"] == "Options"
        assert command["config"]["data_args"] == {"symbol": "AAPL"}

    @pytest.mark.asyncio
    async def test_a_call_that_is_not_valid_has_no_command_but_the_tools_answer(self, auth_client):
        response = await auth_client.post(PREPARE, json={"name": "read_widget", "arguments": {}})
        body = response.json()
        assert body["command"] is None
        assert body["result"]["ok"] is False
        assert body["result"]["error"]["code"] == "invalid_request"
        assert "widget_uuid" in body["result"]["message"]

    @pytest.mark.asyncio
    async def test_arguments_of_the_wrong_kind_are_answered_the_same_way(self, auth_client):
        response = await auth_client.post(PREPARE, json={"name": "update_widget_layout", "arguments": {"x": "left"}})
        body = response.json()
        assert body["command"] is None
        assert body["result"]["ok"] is False
        assert body["result"]["error"]["code"] == "invalid_request"
        assert body["result"]["command"] == "update_widget_layout"

    @pytest.mark.asyncio
    async def test_a_tool_that_does_not_exist_is_not_found(self, auth_client):
        response = await auth_client.post(PREPARE, json={"name": "no_such_tool", "arguments": {}})
        assert response.status_code == 404

    @pytest.mark.asyncio
    async def test_a_tool_the_roles_do_not_grant_is_refused(self, auth_client):
        access = restricted_to(URL, "read_widget")
        with patch(ACCESS, return_value=access):
            refused = await auth_client.post(
                PREPARE,
                json={
                    "name": "delete_widget",
                    "arguments": {"widget_uuid": "w-1"},
                },
            )
            allowed = await auth_client.post(
                PREPARE,
                json={"name": "read_widget", "arguments": {"widget_uuid": "w-1"}},
            )
        assert refused.status_code == 403
        assert allowed.json()["command"]["command"] == "read_widget"

    @pytest.mark.asyncio
    async def test_a_tool_only_for_outside_clients_is_refused(self, auth_client):
        response = await auth_client.post(
            PREPARE, json={"name": "call_mcp_tool", "arguments": {"server_id": "s", "tool_name": "t"}}
        )
        assert response.status_code == 403

    @pytest.mark.asyncio
    async def test_a_user_account_is_refused_the_tools_that_need_connections(self, organization, auth_client):
        await organization.set_type(MEMBER_UUID, models.USER_TYPE)
        refused = await auth_client.post(PREPARE, json={"name": "save_skill", "arguments": {"slug": "s", "content": "c"}})
        allowed = await auth_client.post(PREPARE, json={"name": "list_skills", "arguments": {}})
        assert refused.status_code == 403
        assert "needs an Admin or Developer account" in refused.json()["detail"]
        assert allowed.json()["command"]["command"] == "list_skills"

    @pytest.mark.asyncio
    async def test_calls_at_the_same_time_do_not_take_each_others_commands(self):
        from routers.app.workspace_tools import prepare

        results = await asyncio.gather(*(prepare("read_widget", {"widget_uuid": f"w-{i}"}) for i in range(50)))
        assert [result.command["widget_uuid"] for result in results] == [f"w-{i}" for i in range(50)]

    @pytest.mark.asyncio
    async def test_every_tool_of_the_server_can_be_prepared(self, auth_client):
        assert TOOL_SAMPLES.keys() == external_tools().keys()
        samples = {name: TOOL_SAMPLES[name] for name in in_app_tools()}
        for name, arguments in samples.items():
            response = await auth_client.post(PREPARE, json={"name": name, "arguments": arguments})
            assert response.status_code == 200, (name, response.text)
            body = response.json()
            assert body["command"] is not None, (name, body)
