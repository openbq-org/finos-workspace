import os
import sys
from unittest.mock import patch

BACKEND_DIR = os.path.dirname(
    os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
)
if BACKEND_DIR not in sys.path:
    sys.path.insert(0, BACKEND_DIR)

import pytest

from tests.fixtures.base import settings
from utilities.config import DefaultMCPServer

TOOLS_URL = "http://tools.internal:8787/mcp"
DEFAULT = DefaultMCPServer(id="tools", name="Tools", url=TOOLS_URL)
USER_SERVER = {
    "id": "mine",
    "name": "Mine",
    "url": "https://mcp.example.com/mcp",
    "enabled": True,
    "tools": [],
}


async def _servers(client, stored: list[dict]) -> list[dict]:
    response = await client.post("/app/mcp-servers", json={"servers": stored})
    assert response.status_code == 200, response.text
    return response.json()["servers"]


class TestDefaultMcpServers:
    @pytest.mark.asyncio
    async def test_nothing_is_added_when_none_are_configured(self, auth_client):
        with patch.object(settings, "DEFAULT_MCP_SERVERS", []):
            assert await _servers(auth_client, []) == []

    @pytest.mark.asyncio
    async def test_a_user_without_servers_has_the_defaults_enabled(self, auth_client):
        with patch.object(settings, "DEFAULT_MCP_SERVERS", [DEFAULT]):
            servers = await _servers(auth_client, [])
        assert [(s["id"], s["name"], s["url"], s["enabled"]) for s in servers] == [
            ("tools", "Tools", TOOLS_URL, True)
        ]

    @pytest.mark.asyncio
    async def test_defaults_come_before_the_servers_a_user_added(self, auth_client):
        with patch.object(settings, "DEFAULT_MCP_SERVERS", [DEFAULT]):
            servers = await _servers(auth_client, [USER_SERVER])
        assert [s["id"] for s in servers] == ["tools", "mine"]

    @pytest.mark.asyncio
    async def test_a_stored_server_with_the_same_url_wins(self, auth_client):
        switched_off = {
            "id": "tools",
            "name": "Tools",
            "url": TOOLS_URL + "/",
            "enabled": False,
            "tools": [],
        }
        with patch.object(settings, "DEFAULT_MCP_SERVERS", [DEFAULT]):
            servers = await _servers(auth_client, [switched_off])
        assert len(servers) == 1
        assert servers[0]["enabled"] is False

    @pytest.mark.asyncio
    async def test_the_defaults_are_not_stored(self, auth_client):
        with patch.object(settings, "DEFAULT_MCP_SERVERS", [DEFAULT]):
            await _servers(auth_client, [USER_SERVER])
        with patch.object(settings, "DEFAULT_MCP_SERVERS", []):
            servers = await _servers(auth_client, [USER_SERVER])
        assert [s["id"] for s in servers] == ["mine"]

    @pytest.mark.asyncio
    async def test_only_the_defaults_say_that_they_are_defaults(self, auth_client):
        with patch.object(settings, "DEFAULT_MCP_SERVERS", [DEFAULT]):
            servers = await _servers(auth_client, [USER_SERVER])
        assert {s["id"]: s["isDefault"] for s in servers} == {"tools": True, "mine": False}

    @pytest.mark.asyncio
    async def test_a_stored_copy_of_a_default_is_still_a_default(self, auth_client):
        switched_off = {"id": "tools", "name": "Tools", "url": TOOLS_URL + "/", "enabled": False, "tools": []}
        with patch.object(settings, "DEFAULT_MCP_SERVERS", [DEFAULT]):
            servers = await _servers(auth_client, [switched_off])
        assert [(s["id"], s["enabled"], s["isDefault"]) for s in servers] == [("tools", False, True)]

    @pytest.mark.asyncio
    async def test_the_default_flag_is_not_stored(self, auth_client):
        claimed = {**USER_SERVER, "isDefault": True}
        with patch.object(settings, "DEFAULT_MCP_SERVERS", []):
            servers = await _servers(auth_client, [claimed])
        assert [(s["id"], s["isDefault"]) for s in servers] == [("mine", False)]


class TestDefaultMcpServersSetting:
    def test_it_is_read_from_a_json_environment_variable(self):
        from utilities.config import Settings

        env = {
            "DEFAULT_MCP_SERVERS": f'[{{"id": "tools", "name": "Tools", "url": "{TOOLS_URL}"}}]'
        }
        with patch.dict(os.environ, env):
            loaded = Settings()  # type: ignore[call-arg]
        assert loaded.DEFAULT_MCP_SERVERS == [DEFAULT]
