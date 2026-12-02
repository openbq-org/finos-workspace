import { describe, it, beforeEach, afterEach } from "node:test";
import { expect } from "expect";
import { keepToolResult, keptToolResults, withKeptToolResults } from "../../../../src/agent/agent-tool-results.ts";
import { chatDataStore, keepChatDataIn } from "../../../../src/agent/row-cache.ts";
import { createLocalStore } from "../../../../src/lib/store.ts";
import type { Message, ToolMessage } from "../../../../src/protocol/types.ts";

const result = (tool: string, content = "[]"): ToolMessage => ({
  role: "tool",
  function: "execute_agent_tool",
  input_arguments: { server_id: "agent-tools", tool_name: `Agent Tools_${tool}`, parameters: {} },
  data: [{ items: [{ content }] }],
});

const human = (content: string): Message => ({ role: "human", content }) as Message;

let saved: ReturnType<typeof chatDataStore>;
beforeEach(() => {
  saved = chatDataStore();
  keepChatDataIn(createLocalStore());
});
afterEach(() => keepChatDataIn(saved));

describe("withKeptToolResults", () => {
  it("puts each result back before the message that followed it, in order", () => {
    const messages = [human("q1"), human("a1"), human("q2")];
    const merged = withKeptToolResults(messages, [
      { at: 1, message: result("web_search") },
      { at: 1, message: result("fetch_webpage") },
      { at: 2, message: result("inspect_webpage") },
    ]);
    expect(merged.map((m) => (m.role === "tool" ? (m.input_arguments.tool_name as string) : (m as { content: string }).content))).toEqual([
      "q1",
      "Agent Tools_web_search",
      "Agent Tools_fetch_webpage",
      "a1",
      "Agent Tools_inspect_webpage",
      "q2",
    ]);
  });

  it("never puts a result after the last message, so the request ends as the web app sent it", () => {
    const messages = [human("q1")];
    expect(withKeptToolResults(messages, [{ at: 1, message: result("web_search") }])).toEqual(messages);
  });
});

describe("keepToolResult / keptToolResults", () => {
  it("keeps a chat's results apart from another chat's", async () => {
    await keepToolResult("u1:chat1", { at: 0, message: result("web_search") });
    expect(await keptToolResults("u1:chat1")).toHaveLength(1);
    expect(await keptToolResults("u2:chat1")).toEqual([]);
  });

  it("keeps only the last 40, and cuts a long result", async () => {
    for (let i = 0; i < 45; i++) await keepToolResult("u1:chat2", { at: i, message: result("web_search") });
    const kept = await keptToolResults("u1:chat2");
    expect(kept).toHaveLength(40);
    expect(kept[0].at).toBe(5);
    await keepToolResult("u1:chat3", { at: 0, message: result("fetch_webpage", "x".repeat(70_000)) });
    expect((await keptToolResults("u1:chat3"))[0].message.data[0].items[0].content).toHaveLength(64_000);
  });

  it("keeps nothing without a chat or a store, and reads back nothing that is not a tool result", async () => {
    await keepToolResult("", { at: 0, message: result("web_search") });
    expect(await keptToolResults("")).toEqual([]);
    keepChatDataIn(null);
    await keepToolResult("u1:chat4", { at: 0, message: result("web_search") });
    expect(await keptToolResults("u1:chat4")).toEqual([]);
    const store = createLocalStore();
    keepChatDataIn(store);
    await store.set("agent-tool-results:u1:chat5", JSON.stringify([{ at: 0, message: { role: "human", content: "x" } }, { at: -1, message: result("web_search") }]), 60);
    expect(await keptToolResults("u1:chat5")).toEqual([]);
  });
});
