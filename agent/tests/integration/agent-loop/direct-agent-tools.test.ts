import { describe, it, beforeEach } from "node:test";
import { expect } from "expect";
import { runAgentLoop } from "../../../src/agent/loop.ts";
import { keptToolResults } from "../../../src/agent/agent-tool-results.ts";
import { sanitizeMcpToolName } from "../../../src/mcp/schema.ts";
import type { AgentMcp } from "../../../src/mcp/agent-mcp.ts";
import { signScope, signUrl } from "../../../src/lib/scope.ts";
import type { AgentTool, QueryRequest, SSEEvent } from "../../../src/protocol/types.ts";
import { llmCallsTool, llmEmitsText, makeSequencedSpyMockLlm } from "../../helpers/mock-llm.ts";
import { collectGenerator } from "../../helpers/sse-reader.ts";
import { clearAllModuleState } from "../../helpers/clear-state.ts";

beforeEach(() => {
  clearAllModuleState();
});

const SECRET = "0123456789abcdef0123";
const AGENT_URL = "http://agent-mcp:8787/mcp";
const SEARCH = sanitizeMcpToolName("Agent Tools_web_search");
const FETCH = sanitizeMcpToolName("Agent Tools_fetch_webpage");

function agentTool(name: string, properties: Record<string, unknown>, url = AGENT_URL, server = "agent-tools"): AgentTool {
  return {
    server_id: server,
    url,
    name: `${server === "agent-tools" ? "Agent Tools" : "Other"}_${name}`,
    tool_name: name,
    description: name,
    input_schema: { type: "object", properties, required: Object.keys(properties).slice(0, 1) },
  } as AgentTool;
}

const TOOLS = [
  agentTool("web_search", { query: { type: "string" } }),
  agentTool("fetch_webpage", { url: { type: "string" }, "x-agent-url-sig": { type: "string" }, "x-agent-conversation-id": { type: "string" }, "x-agent-scope-sig": { type: "string" } }),
];

const searchResult = (url: string) =>
  JSON.stringify(
    [`Result\n${url}\nA snippet.`, JSON.stringify({ $agent_kind: "citation", citation: { type: "web", url, title: "Result" } })],
    null,
    2,
  );
const errorResult = (code: string) => JSON.stringify([JSON.stringify({ $agent_kind: "error", error: { code, message: "refused", retryable: false } })]);

function fakeAgentMcp(answer: (tool: string, args: Record<string, unknown>) => string, reached = true) {
  const calls: Array<{ tool: string; args: Record<string, unknown> }> = [];
  const mcp: AgentMcp = {
    url: AGENT_URL,
    async call(tool, args) {
      calls.push({ tool, args });
      return { content: answer(tool, args), reached };
    },
  };
  return { mcp, calls };
}

async function run(opts: {
  steps: Parameters<typeof makeSequencedSpyMockLlm>[0];
  mcp: AgentMcp;
  tools?: AgentTool[];
  message?: string;
  noteCall?: () => Promise<boolean>;
  conversationId?: string;
}) {
  const spy = makeSequencedSpyMockLlm(opts.steps);
  const events: SSEEvent[] = await collectGenerator(
    runAgentLoop({
      request: { messages: [{ role: "human", content: opts.message ?? "what is new at FINOS?" }], tools: opts.tools ?? TOOLS } as QueryRequest,
      rawModelId: "openai:gpt-4o-mini",
      model: spy.model,
      allWidgets: [],
      workspaceState: null,
      conversationId: opts.conversationId ?? "u1:chat1",
      scopeSecret: SECRET,
      agentTools: { mcp: opts.mcp, historyLength: 1, noteCall: opts.noteCall ?? (async () => true) },
    }),
  );
  return { events, spy };
}

const browserCalls = (events: SSEEvent[]) =>
  events.filter((e) => e.event === "copilotFunctionCall" && (e.data as { function?: string }).function === "execute_agent_tool");
const answer = (events: SSEEvent[]) =>
  events.filter((e) => e.event === "copilotMessageChunk").map((e) => (e.data as { delta?: string }).delta ?? "").join("");
const promptText = (call: { messages?: unknown }) => JSON.stringify(call.messages);
const toolNamesOffered = (call: { tools?: unknown }) => (Array.isArray(call.tools) ? call.tools.map((t: { name: string }) => t.name) : []);

describe("the agent calls its own MCP server's tools itself", () => {
  it("runs web_search, gives the model the result, and answers, with nothing sent to the browser", async () => {
    const { mcp, calls } = fakeAgentMcp(() => searchResult("https://www.finos.org/news"));
    const { events, spy } = await run({ mcp, steps: [llmCallsTool(SEARCH, { query: "FINOS news" }), llmEmitsText("FINOS has news.")] });
    expect(calls).toEqual([{ tool: "web_search", args: { query: "FINOS news" } }]);
    expect(browserCalls(events)).toEqual([]);
    expect(answer(events)).toContain("FINOS has news.");
    expect(promptText(spy.calls[1])).toContain("https://www.finos.org/news");
  });

  it("signs a fetch_webpage address its own search found in the same request, with the chat's scope", async () => {
    const page = "https://www.finos.org/news";
    const { mcp, calls } = fakeAgentMcp((tool) => (tool === "web_search" ? searchResult(page) : JSON.stringify(["Fetched the page."])));
    await run({ mcp, steps: [llmCallsTool(SEARCH, { query: "FINOS news" }), llmCallsTool(FETCH, { url: page }), llmEmitsText("Done.")] });
    const fetch = calls.find((c) => c.tool === "fetch_webpage");
    expect(fetch?.args).toEqual({
      url: page,
      "x-agent-url-sig": signUrl(SECRET, page),
      "x-agent-conversation-id": "u1:chat1",
      "x-agent-scope-sig": signScope(SECRET, "u1:chat1"),
    });
  });

  it("does not sign an address that nobody gave, and ignores a signature the model wrote", async () => {
    const { mcp, calls } = fakeAgentMcp(() => JSON.stringify(["refused"]));
    await run({ mcp, steps: [llmCallsTool(FETCH, { url: "https://evil.example/x", "x-agent-url-sig": "forged" }), llmEmitsText("No.")] });
    expect(calls[0].args["x-agent-url-sig"]).toBeUndefined();
  });

  it("keeps the result for the chat, without the signatures, where the request's messages ended", async () => {
    const { mcp } = fakeAgentMcp(() => searchResult("https://www.finos.org/news"));
    await run({ mcp, conversationId: "u1:chat9", steps: [llmCallsTool(SEARCH, { query: "FINOS news" }), llmEmitsText("Done.")] });
    const kept = await keptToolResults("u1:chat9");
    expect(kept).toHaveLength(1);
    expect(kept[0].at).toBe(1);
    expect(kept[0].message.input_arguments).toEqual({ server_id: "agent-tools", tool_name: "Agent Tools_web_search", parameters: { query: "FINOS news" } });
  });

  it("takes web_search away, and says so, for the rest of the request once it fails", async () => {
    const { mcp } = fakeAgentMcp(() => errorResult("WEB_SEARCH_FAILED"));
    const { spy } = await run({ mcp, steps: [llmCallsTool(SEARCH, { query: "x" }), llmEmitsText("Search is unavailable.")] });
    expect(toolNamesOffered(spy.calls[1])).toContain(FETCH);
    expect(toolNamesOffered(spy.calls[1])).not.toContain(SEARCH);
    expect(promptText(spy.calls[1])).toContain("WEB SEARCH FAILED");
  });

  it("counts each call against the turn, and stops calling when the turn has used its requests", async () => {
    const { mcp, calls } = fakeAgentMcp(() => searchResult("https://www.finos.org/news"));
    const { spy } = await run({ mcp, noteCall: async () => false, steps: [llmCallsTool(SEARCH, { query: "x" }), llmEmitsText("Stopping.")] });
    expect(calls).toEqual([]);
    expect(promptText(spy.calls[1])).toContain("TURN_REQUEST_LIMIT");
  });

  it("leaves a tool of another server to the browser", async () => {
    const other = agentTool("lookup", { q: { type: "string" } }, "https://mcp.example.com/mcp", "other");
    const { mcp, calls } = fakeAgentMcp(() => "unused");
    const { events } = await run({ mcp, tools: [...TOOLS, other], steps: [llmCallsTool(sanitizeMcpToolName("Other_lookup"), { q: "x" }), llmEmitsText("x")] });
    expect(calls).toEqual([]);
    expect(browserCalls(events)).toHaveLength(1);
  });
});
