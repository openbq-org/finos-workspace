import { describe, it } from "node:test";
import { expect } from "expect";
import { Client, InMemoryTransport } from "@modelcontextprotocol/client";
import { buildMcpServer, TOOLS } from "../../../../../mcp-server/src/app.ts";

describe("the companion tools as an MCP client lists them", () => {
  const READ_ONLY = [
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
  ];
  const DESTRUCTIVE = [
    "delete_widget",
    "remove_mcp_servers",
    "delete_skills",
    "delete_prompts",
    "manage_backends",
    "manage_navigation_bar",
  ];

  async function listed() {
    const server = await buildMcpServer({ documents: false, companion: true, webSearch: false });
    const client = new Client({ name: "test", version: "1.0.0" });
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverSide), client.connect(clientSide)]);
    return { client, tools: (await client.listTools()).tools };
  }

  it("serves the 28 workspace tools, the 11 library tools among them", async () => {
    const { client, tools } = await listed();
    await client.close();
    const workspace = TOOLS.filter((entry) => entry.group === "workspace").map((entry) => entry.name);
    expect(workspace).toHaveLength(28);
    for (const name of [
      "list_mcp_servers",
      "save_mcp_server",
      "remove_mcp_servers",
      "search_mcp_tools",
      "call_mcp_tool",
      "list_skills",
      "save_skill",
      "delete_skills",
      "list_prompts",
      "save_prompt",
      "delete_prompts",
    ]) {
      expect(tools.map((t) => t.name)).toContain(name);
    }
  });

  it("marks reads read-only, deletions destructive and call_mcp_tool open-world", async () => {
    const { client, tools } = await listed();
    await client.close();
    const workspace = new Set(TOOLS.filter((entry) => entry.group === "workspace").map((entry) => entry.name));
    for (const item of tools.filter((t) => workspace.has(t.name))) {
      expect({ name: item.name, ...item.annotations }).toEqual({
        name: item.name,
        readOnlyHint: READ_ONLY.includes(item.name),
        destructiveHint: DESTRUCTIVE.includes(item.name),
        openWorldHint: item.name === "call_mcp_tool",
      });
    }
  });

  it("refuses more than 20 server ids before any command reaches the tab", async () => {
    const { client } = await listed();
    const result = await client.callTool({
      name: "remove_mcp_servers",
      arguments: { server_ids: Array.from({ length: 21 }, (_, i) => `s${i}`) },
    });
    await client.close();
    expect(result.isError).toBe(true);
    expect(JSON.stringify(result.content)).toContain("server_ids");
  });
});
