import { describe, it } from "node:test";
import { expect } from "expect";
import { connectAgentMcp, flattenToolResult, normalizeMcpUrl, sameMcpServer } from "../../../../src/mcp/agent-mcp.ts";
import { createMcpApp } from "../../../../mcp-server/src/app.ts";

const URL_ = "http://agent-mcp:8787/mcp";

describe("flattenToolResult — the same text the web app made of a result", () => {
  it("turns the content items into a JSON array of their texts", () => {
    const text = flattenToolResult({ content: [{ type: "text", text: "a" }, { type: "text", text: "b" }] });
    expect(JSON.parse(text)).toEqual(["a", "b"]);
  });

  it("keeps an error result whole, and prefers structured results", () => {
    expect(JSON.parse(flattenToolResult({ isError: true, content: [{ type: "text", text: "bad" }] }))).toMatchObject({ isError: true });
    expect(JSON.parse(flattenToolResult({ content: [], structuredContent: { results: [1] } }))).toEqual({ results: [1] });
  });

  it("passes a plain string through", () => {
    expect(flattenToolResult("plain")).toBe("plain");
  });
});

describe("sameMcpServer — the backend's normalize_mcp_url rules", () => {
  it("ignores case of scheme and host, a trailing slash or dot, the default port, the query and the fragment", () => {
    for (const other of ["HTTP://Agent-MCP:8787/mcp/", "http://agent-mcp.:8787/mcp?x=1#y", "http://agent-mcp:8787/mcp"]) {
      expect(sameMcpServer(other, URL_)).toBe(true);
    }
    expect(sameMcpServer("https://example.org:443/mcp", "https://example.org/mcp")).toBe(true);
  });

  it("tells a different host, port, path or scheme apart, and never matches nothing", () => {
    for (const other of ["http://agent-mcp:8788/mcp", "http://other:8787/mcp", "http://agent-mcp:8787/mcp/x", "https://agent-mcp:8787/mcp", "not a url"]) {
      expect(sameMcpServer(other, URL_)).toBe(false);
    }
    expect(sameMcpServer(undefined, URL_)).toBe(false);
    expect(normalizeMcpUrl("not a url")).toBeNull();
  });
});

describe("connectAgentMcp — calling the agent's own MCP server with the v2 client", () => {
  const server = createMcpApp({ documents: false, companion: false, webSearch: false });
  const throughApp = async (url: string | URL, init?: RequestInit) => server.fetch(new Request(url, init));

  it("calls a tool and returns its result as the web app would have", async () => {
    const mcp = connectAgentMcp(URL_, throughApp);
    const { content, reached } = await mcp.call("fetch_webpage", { url: "https://example.com/" });
    expect(reached).toBe(true);
    expect(JSON.parse(content)[0]).toContain("That address was not fetched");
  });

  it("reuses one connection for many calls", async () => {
    let requests = 0;
    const mcp = connectAgentMcp(URL_, async (url, init) => {
      requests++;
      return throughApp(url, init);
    });
    await mcp.call("fetch_webpage", { url: "https://example.com/a" });
    const afterFirst = requests;
    await mcp.call("fetch_webpage", { url: "https://example.com/b" });
    expect(requests - afterFirst).toBe(1);
  });

  it("answers with a typed error, not a throw, when the server cannot be reached, and connects again on the next call", async () => {
    let up = false;
    const mcp = connectAgentMcp(URL_, (url, init) => (up ? throughApp(url, init) : Promise.reject(new TypeError("fetch failed"))));
    const down = await mcp.call("fetch_webpage", { url: "https://example.com/" });
    expect(down.reached).toBe(false);
    const item = JSON.parse(JSON.parse(down.content)[0]);
    expect(item).toEqual({ $agent_kind: "error", error: { code: "AGENT_TOOLS_UNREACHABLE", message: "The agent's tools could not be reached to run fetch_webpage.", retryable: true } });
    up = true;
    expect((await mcp.call("fetch_webpage", { url: "https://example.com/" })).reached).toBe(true);
  });
});
