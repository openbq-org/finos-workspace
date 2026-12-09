import json

import pytest
from fastmcp.client import Client
from workspace_mcp.models import (
    BrowserSessionStartRequest,
    WorkspaceCommandResult,
)
from workspace_mcp.server import create_mcp_server
from workspace_mcp.state import BridgeSessionManager


@pytest.fixture(autouse=True)
def reset_rate_limiter():
    yield


def make_state(*, command_timeout_seconds: float = 1.0) -> BridgeSessionManager:
    return BridgeSessionManager(
        base_url="http://127.0.0.1:8787",
        websocket_path="/bridge/ws",
        command_timeout_seconds=command_timeout_seconds,
    )


@pytest.fixture
def recorded() -> list:
    return []


@pytest.fixture
def server(recorded):
    state = make_state()

    async def fake_execute(command):
        recorded.append(command)
        command_name = command.get("command") if isinstance(command, dict) else getattr(command, "command", "unknown")
        return WorkspaceCommandResult(ok=True, command=command_name, message="ok", data={})

    state.execute_command = fake_execute
    return create_mcp_server(state)


def payload(result) -> dict:
    if result.structured_content is not None:
        return result.structured_content
    return json.loads(result.content[0].text)


async def tool_schemas(server) -> dict:
    return {tool.name: tool.parameters for tool in await server.list_tools()}


async def test_operation_enums_are_surfaced_in_tool_schemas(server):
    schemas = await tool_schemas(server)

    assert schemas["manage_dashboard"]["properties"]["operation"]["enum"] == [
        "create",
        "read",
        "update",
    ]
    assert schemas["manage_navigation_bar"]["properties"]["operation"]["enum"] == [
        "create",
        "add_tabs",
        "remove_tabs",
        "rename_tabs",
    ]
    assert schemas["navigate_workspace"]["properties"]["operation"]["enum"] == [
        "dashboard",
        "tab",
    ]
    assert schemas["manage_backends"]["properties"]["operation"]["enum"] == [
        "list",
        "add",
        "update",
        "refresh",
        "remove",
    ]
    assert schemas["manage_apps"]["properties"]["operation"]["enum"] == [
        "list",
        "read",
        "instantiate",
    ]
    assert schemas["add_generative_widget"]["properties"]["widget_type"]["enum"] == [
        "note",
        "html",
    ]


async def test_invalid_operation_is_rejected_with_allowed_values(server, recorded):
    async with Client(server) as client:
        result = await client.call_tool("manage_dashboard", {"operation": "delete"}, raise_on_error=False)

    assert result.is_error
    text = result.content[0].text
    assert "'create', 'read' or 'update'" in text
    assert recorded == []


async def test_get_widget_schema_and_create_widget_require_origin_and_widget_id(server):
    schemas = await tool_schemas(server)

    assert schemas["get_widget_schema"]["required"] == ["origin", "widget_id"]
    assert schemas["create_widget"]["required"] == ["origin", "widget_id"]


async def test_create_widget_without_origin_is_rejected_by_schema(server, recorded):
    async with Client(server) as client:
        result = await client.call_tool("create_widget", {"widget_id": "w"}, raise_on_error=False)

    assert result.is_error
    assert "origin" in result.content[0].text
    assert recorded == []


@pytest.mark.parametrize(
    ("tool_name", "arguments"),
    [
        ("read_widget", {}),
        ("update_widget", {"data_args": {"symbol": "AAPL"}}),
        ("delete_widget", {}),
        ("update_widget_layout", {"x": 0, "y": 0, "w": 10, "h": 5}),
    ],
)
async def test_widget_tools_require_an_identifier(server, recorded, tool_name, arguments):
    async with Client(server) as client:
        result = await client.call_tool(tool_name, arguments, raise_on_error=False)

    body = payload(result)
    assert body["ok"] is False
    assert body["error"]["code"] == "invalid_request"
    assert f"{tool_name} requires widget_uuid (preferred) or widget_id" in body["message"]
    assert "get_workspace_snapshot.dashboard_composition" in body["message"]
    assert body["error"]["details"] == {"required_one_of": ["widget_uuid", "widget_id"]}
    assert recorded == []


async def test_update_widget_requires_data_args_or_ui_args(server, recorded):
    async with Client(server) as client:
        result = await client.call_tool("update_widget", {"widget_uuid": "uuid-1"}, raise_on_error=False)

    body = payload(result)
    assert body["ok"] is False
    assert body["error"]["code"] == "invalid_request"
    assert "update_widget requires data_args and/or ui_args" in body["message"]
    assert "get_widget_schema" in body["message"]
    assert recorded == []


async def test_bridge_warnings_pass_through_verbatim(recorded):
    state = make_state()

    async def fake_execute(command):
        recorded.append(command)
        return WorkspaceCommandResult(
            ok=True,
            command="manage_dashboard",
            message="ok",
            data={},
            warnings=["dashboard name already in use"],
        )

    state.execute_command = fake_execute
    server = create_mcp_server(state)

    async with Client(server) as client:
        result = await client.call_tool("manage_dashboard", {"operation": "read"}, raise_on_error=False)

    assert payload(result)["warnings"] == ["dashboard name already in use"]


async def test_create_widget_preserves_explicit_empty_data_args(server, recorded):
    async with Client(server) as client:
        await client.call_tool(
            "create_widget",
            {"origin": "Backend", "widget_id": "w", "data_args": {}},
            raise_on_error=False,
        )

    command = recorded[0]
    assert command.config is not None
    assert command.config.data_args == {}
    assert command.config.ui_args is None


async def test_create_widget_without_config_sends_no_config(server, recorded):
    async with Client(server) as client:
        await client.call_tool(
            "create_widget",
            {"origin": "Backend", "widget_id": "w"},
            raise_on_error=False,
        )

    assert recorded[0].config is None


async def test_update_widget_preserves_explicit_empty_ui_args(server, recorded):
    async with Client(server) as client:
        await client.call_tool(
            "update_widget",
            {"widget_uuid": "uuid-1", "ui_args": {}},
            raise_on_error=False,
        )

    command = recorded[0]
    assert command.config.ui_args == {}
    assert command.config.data_args is None


async def test_update_widget_explains_how_to_preserve_saved_plugin_settings(server):
    update_widget = next(tool for tool in await server.list_tools() if tool.name == "update_widget")

    assert "Send only the requested plugin settings in ui_args.config" in update_widget.description
    assert "Omitted settings keep their saved overrides" in update_widget.description
    assert "Reset an override only when the user explicitly asks" in update_widget.description


async def test_dry_run_is_present_in_create_and_update_widget_schemas(server):
    schemas = await tool_schemas(server)

    assert "dry_run" in schemas["create_widget"]["properties"]
    assert "dry_run" in schemas["update_widget"]["properties"]


async def test_create_widget_forwards_dry_run_to_bridge_command(server, recorded):
    async with Client(server) as client:
        await client.call_tool(
            "create_widget",
            {"origin": "Backend", "widget_id": "w", "dry_run": True},
            raise_on_error=False,
        )

    assert recorded[0].dry_run is True


async def test_update_widget_forwards_dry_run_to_bridge_command(server, recorded):
    async with Client(server) as client:
        await client.call_tool(
            "update_widget",
            {"widget_uuid": "uuid-1", "data_args": {"symbol": "AAPL"}, "dry_run": True},
            raise_on_error=False,
        )

    assert recorded[0].dry_run is True


async def test_update_widget_guards_still_fire_with_dry_run(server, recorded):
    async with Client(server) as client:
        result = await client.call_tool(
            "update_widget",
            {"data_args": {"symbol": "AAPL"}, "dry_run": True},
            raise_on_error=False,
        )

    body = payload(result)
    assert body["ok"] is False
    assert body["error"]["code"] == "invalid_request"
    assert recorded == []


async def test_manage_dashboard_update_forwards_omitted_dashboard_id(server, recorded):
    async with Client(server) as client:
        result = await client.call_tool(
            "manage_dashboard",
            {"operation": "update", "name": "Renamed"},
            raise_on_error=False,
        )

    assert payload(result)["ok"] is True
    command = recorded[0]
    assert command.operation == "update"
    assert command.dashboard_id is None
    assert command.name == "Renamed"


async def test_manage_dashboard_update_without_name_errors_with_context_hint(server, recorded):
    async with Client(server) as client:
        result = await client.call_tool("manage_dashboard", {"operation": "update"}, raise_on_error=False)

    body = payload(result)
    assert body["ok"] is False
    assert body["error"]["code"] == "invalid_request"
    assert "session_context.current_dashboard_uuid" in body["message"]
    assert recorded == []


async def test_add_generative_widget_rejects_non_string_data(server, recorded):
    async with Client(server) as client:
        result = await client.call_tool(
            "add_generative_widget",
            {"widget_type": "html", "data": None},
            raise_on_error=False,
        )

    body = payload(result)
    assert body["ok"] is False
    assert body["error"]["code"] == "invalid_request"
    assert "requires string data" in body["message"]
    assert recorded == []


async def test_browser_unavailable_error_uses_complete_envelope():
    server = create_mcp_server(make_state())

    async with Client(server) as client:
        result = await client.call_tool("manage_dashboard", {"operation": "read"}, raise_on_error=False)

    body = payload(result)
    assert body["ok"] is False
    assert body["command"] == "manage_dashboard"
    assert body["request_id"] is None
    assert body["data"] is None
    assert body["warnings"] == []
    assert body["error"]["code"] == "unavailable"
    assert body["error"]["retryable"] is False
    assert body["message"]


async def test_shape_guard_errors_carry_structured_details(server, recorded):
    async with Client(server) as client:
        result = await client.call_tool(
            "manage_navigation_bar",
            {"operation": "add_tabs"},
            raise_on_error=False,
        )

    body = payload(result)
    assert body["error"]["details"] == {"required": ["tabs"]}
    assert recorded == []


async def test_timeout_error_includes_snapshot_hint():
    state = make_state(command_timeout_seconds=0.05)
    start = await state.start_session(BrowserSessionStartRequest(client_name="workspace-ui"))

    class Socket:
        async def send_json(self, data: object) -> None:
            return None

    await state.connect_browser(
        session_id=start.session.session_id,
        socket=Socket(),
    )

    result = await state.execute_command({"command": "get_workspace_snapshot"})

    assert result.ok is False
    assert result.error is not None
    assert result.error.code == "timeout"
    assert result.error.retryable is True
    assert "verify identifiers exist via get_workspace_snapshot" in result.message


async def test_not_supported_sentences_present(server):
    tools = {tool.name: tool.description for tool in await server.list_tools()}

    assert "Dashboard deletion is not available through this MCP surface." in tools["manage_dashboard"]
    assert "There is no app update or delete through this MCP surface." in tools["manage_apps"]
    assert "call get_skill_content with its slug" in tools["get_workspace_snapshot"]
    assert "one FINOS Workspace data source" in tools["get_widget_data"]
    assert "one parameter option query" in tools["get_params_options"]
    assert (
        "Large unfiltered results return a compact index plus a result_ref "
        "resource with the full catalog." in tools["list_available_widgets"]
    )


OFFLOAD_ENV = "WORKSPACE_MCP_RESULT_OFFLOAD_THRESHOLD"
RESULT_REF_PREFIX = "workspace://results/"


def make_catalog_widgets(count: int, *, description_pad: int = 400) -> list[dict]:
    origins = ("Backend A", "Backend B")
    return [
        {
            "origin": origins[index % 2],
            "backend_name": origins[index % 2],
            "backend_id": f"backend-{index % 2}",
            "widget_id": f"widget_{index}",
            "name": f"Widget {index}",
            "description": "x" * description_pad,
            "category": "cat",
            "sub_category": "sub",
            "widget_type": "html",
        }
        for index in range(count)
    ]


def make_catalog_server(widgets: list[dict]):
    state = make_state()

    async def fake_execute(command):
        return WorkspaceCommandResult(
            ok=True,
            command="list_available_widgets",
            message="Available widgets listed.",
            data={"widgets": widgets},
        )

    state.execute_command = fake_execute
    return create_mcp_server(state)


async def test_small_widget_catalog_passes_through_unchanged():
    widgets = make_catalog_widgets(3)
    server = make_catalog_server(widgets)

    async with Client(server) as client:
        result = await client.call_tool("list_available_widgets", {}, raise_on_error=False)

    body = payload(result)
    assert body["ok"] is True
    assert body["data"] == {"widgets": widgets}
    assert "truncated" not in body["data"]
    assert "result_ref" not in body["data"]
    assert body["message"] == "Available widgets listed."


async def test_large_widget_catalog_is_offloaded_to_compact_index():
    widgets = make_catalog_widgets(200)
    server = make_catalog_server(widgets)

    async with Client(server) as client:
        result = await client.call_tool("list_available_widgets", {}, raise_on_error=False)

    body = payload(result)
    assert body["ok"] is True
    data = body["data"]
    assert set(data) == {
        "widget_count",
        "origins",
        "widgets",
        "truncated",
        "result_ref",
    }
    assert data["widget_count"] == 200
    assert data["truncated"] is True
    assert data["result_ref"].startswith(RESULT_REF_PREFIX)
    assert sorted(data["origins"], key=lambda item: item["origin"]) == [
        {"origin": "Backend A", "count": 100},
        {"origin": "Backend B", "count": 100},
    ]
    assert len(data["widgets"]) == 200
    assert data["widgets"][0] == {
        "origin": "Backend A",
        "widget_id": "widget_0",
        "name": "Widget 0",
    }
    assert all(set(entry) == {"origin", "widget_id", "name"} for entry in data["widgets"])
    assert f"Full catalog stored at {data['result_ref']}" in body["message"]
    assert "origin or backend_id filter" in body["message"]
    assert "get_widget_schema" in body["message"]


async def test_offloaded_result_resource_returns_full_original_payload():
    widgets = make_catalog_widgets(200)
    server = make_catalog_server(widgets)

    async with Client(server) as client:
        result = await client.call_tool("list_available_widgets", {}, raise_on_error=False)
        ref = payload(result)["data"]["result_ref"]
        contents = await client.read_resource(ref)

    assert json.loads(contents[0].text) == {"widgets": widgets}


async def test_offload_store_evicts_oldest_result_after_fifteen(monkeypatch):
    monkeypatch.setenv(OFFLOAD_ENV, "100")
    server = make_catalog_server(make_catalog_widgets(2))

    async with Client(server) as client:
        refs = []
        for _ in range(16):
            result = await client.call_tool("list_available_widgets", {}, raise_on_error=False)
            refs.append(payload(result)["data"]["result_ref"])

        assert len(set(refs)) == 16
        contents = await client.read_resource(refs[-1])
        assert json.loads(contents[0].text)["widgets"]

        with pytest.raises(Exception, match="no longer available"):
            await client.read_resource(refs[0])


async def test_offload_threshold_env_override_is_respected(monkeypatch):
    widgets = make_catalog_widgets(3)
    monkeypatch.setenv(OFFLOAD_ENV, "100")
    server = make_catalog_server(widgets)

    async with Client(server) as client:
        result = await client.call_tool("list_available_widgets", {}, raise_on_error=False)

    data = payload(result)["data"]
    assert data["truncated"] is True
    assert data["widget_count"] == 3
    assert data["result_ref"].startswith(RESULT_REF_PREFIX)


def test_the_dashboard_snapshot_keeps_which_widgets_are_static_copies():
    from workspace_mcp.models import DashboardInfo

    info = DashboardInfo.model_validate(
        {
            "id": "d",
            "name": "Desk",
            "current_tab_id": "t",
            "tabs": [
                {
                    "tab_id": "t",
                    "widgets": [
                        {"widget_uuid": "w1", "name": "Trades SQL"},
                        {
                            "widget_uuid": "w2",
                            "name": "Trades at close",
                            "copied_from": {
                                "widget_uuid": "w1",
                                "name": "Trades SQL",
                                "created_at": "2026-11-05T14:05:00Z",
                            },
                            "from_artifact": {"artifact_uuid": "a1", "name": "Sales", "in_current_chat": True},
                        },
                    ],
                }
            ],
        }
    )
    source, copy = info.tabs[0].widgets
    assert source.copied_from is None
    assert source.from_artifact is None
    assert copy.copied_from.model_dump() == {
        "widget_uuid": "w1",
        "name": "Trades SQL",
        "created_at": "2026-11-05T14:05:00Z",
    }
    assert copy.from_artifact.model_dump() == {
        "artifact_uuid": "a1",
        "name": "Sales",
        "created_at": None,
        "in_current_chat": True,
    }


@pytest.mark.parametrize(
    ("tool_name", "arguments", "expected"),
    [
        ("list_mcp_servers", {"query": "git"}, {"command": "list_mcp_servers", "query": "git"}),
        (
            "save_mcp_server",
            {
                "name": "Docs",
                "url": "https://mcp.example.com/mcp",
                "headers": [{"key": "Authorization", "value": "Bearer x"}, {"key": "X-Old", "value": None}],
                "enabled": True,
            },
            {
                "command": "save_mcp_server",
                "server_id": None,
                "name": "Docs",
                "url": "https://mcp.example.com/mcp",
                "headers": [{"key": "Authorization", "value": "Bearer x"}, {"key": "X-Old", "value": None}],
                "enabled": True,
            },
        ),
        (
            "save_mcp_server",
            {"server_id": "srv-1", "enabled": False},
            {
                "command": "save_mcp_server",
                "server_id": "srv-1",
                "name": None,
                "url": None,
                "headers": None,
                "enabled": False,
            },
        ),
        (
            "remove_mcp_servers",
            {"server_ids": ["srv-1", "srv-2"]},
            {"command": "remove_mcp_servers", "server_ids": ["srv-1", "srv-2"]},
        ),
        (
            "search_mcp_tools",
            {"query": "issues", "server_id": "srv-1"},
            {"command": "search_mcp_tools", "query": "issues", "server_id": "srv-1"},
        ),
        (
            "call_mcp_tool",
            {"server_id": "srv-1", "tool_name": "list_issues", "parameters": {"state": "open"}},
            {
                "command": "execute_agent_tool",
                "server_id": "srv-1",
                "tool_name": "list_issues",
                "parameters": {"state": "open"},
            },
        ),
        ("list_skills", {}, {"command": "list_skills", "query": None}),
        (
            "save_skill",
            {"slug": "earnings", "description": "When earnings come up", "content": "# Earnings"},
            {
                "command": "save_skill",
                "slug": "earnings",
                "description": "When earnings come up",
                "content": "# Earnings",
            },
        ),
        ("delete_skills", {"slugs": ["earnings"]}, {"command": "delete_skills", "slugs": ["earnings"]}),
        ("list_prompts", {"query": "risk"}, {"command": "list_prompts", "query": "risk"}),
        (
            "save_prompt",
            {"prompt": "Summarize the risk", "widgets": ["chart"]},
            {"command": "save_prompt", "prompt_id": None, "prompt": "Summarize the risk", "widgets": ["chart"]},
        ),
        (
            "save_prompt",
            {"prompt_id": "p-1", "prompt": "Summarize again"},
            {"command": "save_prompt", "prompt_id": "p-1", "prompt": "Summarize again", "widgets": None},
        ),
        ("delete_prompts", {"prompt_ids": ["p-1"]}, {"command": "delete_prompts", "prompt_ids": ["p-1"]}),
    ],
)
async def test_library_tools_send_their_commands(server, recorded, tool_name, arguments, expected):
    async with Client(server) as client:
        result = await client.call_tool(tool_name, arguments, raise_on_error=False)

    assert payload(result)["ok"] is True
    assert len(recorded) == 1
    assert recorded[0].model_dump(mode="json") == {"request_id": None, **expected}


@pytest.mark.parametrize(
    ("tool_name", "arguments", "message"),
    [
        ("save_mcp_server", {"name": "Docs"}, "requires name and url"),
        ("save_mcp_server", {"server_id": "srv-1"}, "requires at least one of name, url, headers or enabled"),
        ("save_mcp_server", {"server_id": " ", "enabled": True}, "must not be blank"),
        ("remove_mcp_servers", {"server_ids": []}, "requires at least one entry in server_ids"),
        ("remove_mcp_servers", {"server_ids": [f"s{i}" for i in range(21)]}, "at most 20 entries"),
        ("remove_mcp_servers", {"server_ids": ["s", ""]}, "does not accept blank entries"),
        ("call_mcp_tool", {"server_id": "", "tool_name": "t"}, "requires server_id and tool_name"),
        ("save_skill", {"slug": "", "content": "c"}, "requires a slug"),
        ("save_skill", {"slug": "s"}, "requires description, content or both"),
        ("save_skill", {"slug": "s", "description": "d" * 501}, "at most 500 characters in description"),
        ("save_skill", {"slug": "s", "content": "c" * 20001}, "at most 20000 characters in content"),
        ("delete_skills", {"slugs": []}, "requires at least one entry in slugs"),
        ("delete_skills", {"slugs": [f"s{i}" for i in range(21)]}, "at most 20 entries"),
        ("save_prompt", {"prompt": "  "}, "requires a prompt that is not blank"),
        ("save_prompt", {"prompt": "p", "prompt_id": ""}, "requires a prompt_id from list_prompts"),
        ("delete_prompts", {"prompt_ids": []}, "requires at least one entry in prompt_ids"),
        ("delete_prompts", {"prompt_ids": [f"p{i}" for i in range(51)]}, "at most 50 entries"),
    ],
)
async def test_library_tools_reject_bad_arguments(server, recorded, tool_name, arguments, message):
    async with Client(server) as client:
        result = await client.call_tool(tool_name, arguments, raise_on_error=False)

    body = payload(result)
    assert body["ok"] is False
    assert body["command"] == tool_name
    assert body["error"]["code"] == "invalid_request"
    assert message in body["message"]
    assert recorded == []


async def test_save_prompt_without_a_prompt_is_rejected_by_schema(server, recorded):
    async with Client(server) as client:
        result = await client.call_tool("save_prompt", {"prompt_id": "p-1"}, raise_on_error=False)

    assert result.is_error
    assert "prompt" in result.content[0].text
    assert recorded == []


async def test_get_skill_content_points_to_list_skills(server):
    tools = {tool.name: tool for tool in await server.list_tools()}

    assert "list_skills" in tools["get_skill_content"].description
    assert "list_skills" in tools["get_skill_content"].parameters["properties"]["slug"]["description"]


async def test_the_library_write_tools_say_they_need_connections(server):
    tools = {tool.name: tool.description for tool in await server.list_tools()}

    for name in ("save_mcp_server", "remove_mcp_servers", "save_skill", "delete_skills", "save_prompt", "delete_prompts"):
        assert "Needs an Admin or Developer account." in tools[name]


def test_the_snapshot_accepts_the_access_and_the_locked_dashboards():
    from workspace_mcp.models import WorkspaceSnapshot

    snapshot = WorkspaceSnapshot.model_validate(
        {
            "generated_at": 1,
            "dashboards": [{"id": "d", "name": "Desk", "locked": True}],
            "access": {"user_type": "User", "may_add_connections": False, "can_share": True},
        }
    )
    dumped = snapshot.model_dump(mode="json", exclude_defaults=True, exclude_none=True)

    assert dumped["access"] == {"user_type": "User", "may_add_connections": False, "can_share": True}
    assert dumped["dashboards"][0]["locked"] is True
    assert WorkspaceSnapshot.model_validate({"generated_at": 1}).access is None
