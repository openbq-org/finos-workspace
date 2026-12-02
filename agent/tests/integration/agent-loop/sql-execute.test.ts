import { describe, it, beforeEach } from "node:test";
import { expect } from "expect";
import { runAgentLoop } from "../../../src/agent/loop.ts";
import type { QueryRequest, SSEEvent } from "../../../src/protocol/types.ts";
import {
  llmCallsTool,
  llmEmitsText,
  makeSequencedMockLlm,
  makeSequencedSpyMockLlm,
} from "../../helpers/mock-llm.ts";
import { collectGenerator } from "../../helpers/sse-reader.ts";
import { clearAllModuleState } from "../../helpers/clear-state.ts";
import { rememberRows } from "../../../src/agent/row-cache.ts";

beforeEach(() => clearAllModuleState());

function findFunctionCall(events: SSEEvent[], fn: string): SSEEvent | undefined {
  return events.find(
    (e) =>
      e.event === "copilotFunctionCall" &&
      (e.data as { function?: string }).function === fn,
  );
}

describe("SQL family — in-process execution", () => {
  it("keeps bulk rows out of both provider calls while summing every row", async () => {
    async function measure(count: number) {
      const rows = Array.from({ length: count }, (_, index) => ({
        amount: index === count - 1 ? 63154 : 1,
        memo: `raw-ledger-memo-${index}`,
      }));
      const spy = makeSequencedSpyMockLlm([
        llmCallsTool("execute_sql", { sql: "SELECT SUM(amount) AS total FROM ctx_ledger" }),
        llmEmitsText("Done"),
      ]);
      await collectGenerator(runAgentLoop({
        request: {
          messages: [{ role: "human", content: "Total all ledger amounts." }],
          context: [{ name: "Ledger", data: { items: [{ content: JSON.stringify(rows), data_format: { parse_as: "table" } }] } }],
        },
        rawModelId: "test-provider:test-model", model: spy.model, allWidgets: [], workspaceState: null,
        conversationId: `ledger-${count}`,
      }));
      expect(spy.calls).toHaveLength(2);
      const prompts = spy.calls.map((call) => JSON.stringify(call.messages));
      for (const prompt of prompts) expect(prompt).not.toContain("raw-ledger-memo-");
      expect(prompts[1]).toContain(String(count - 1 + 63154));
      return prompts.map((prompt) => prompt.length);
    }
    const small = await measure(10);
    const large = await measure(25_000);
    expect(large[0] - small[0]).toBeLessThan(100);
    expect(large[1] - small[1]).toBeLessThan(100);
  });

  it("execute_sql runs locally without an executeAgentTool round-trip", async () => {
    await rememberRows("sql-1", "prices", [
      { symbol: "NVDA", close: 100 },
      { symbol: "AAPL", close: 200 },
    ]);
    const events = await collectGenerator(
      runAgentLoop({
        request: {
          messages: [{ role: "human", content: "what's the max close" }],
        } as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: makeSequencedMockLlm([
          llmCallsTool("execute_sql", { sql: "SELECT MAX(close) AS m FROM prices" }),
          llmEmitsText("max close is 200"),
        ]),
        allWidgets: [],
        workspaceState: null,
        conversationId: "sql-1",
      }),
    );
    expect(findFunctionCall(events, "execute_agent_tool")).toBeUndefined();
    const chunk = events.find((e) => e.event === "copilotMessageChunk");
    expect((chunk!.data as { delta: string }).delta).toContain("200");
  });

  it("create_artifact emits the rendered artifact into the answer stream", async () => {
    await rememberRows("sql-2", "prices", [
      { symbol: "NVDA", close: 100 },
      { symbol: "AAPL", close: 200 },
    ]);
    const events = await collectGenerator(
      runAgentLoop({
        request: {
          messages: [{ role: "human", content: "chart prices" }],
        } as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: makeSequencedMockLlm([
          llmCallsTool("create_artifact", {
            sql: "SELECT * FROM prices",
            artifact: { type: "table", name: "Prices", description: "loaded prices" },
          }),
          llmEmitsText("here's the table"),
        ]),
        allWidgets: [],
        workspaceState: null,
        conversationId: "sql-2",
      }),
    );
    const status = events.find(
      (e) =>
        e.event === "copilotStatusUpdate" &&
        (e.data as { message?: string }).message ===
          'Rendered table artifact "Prices" from 2 rows.',
    );
    expect(status).toBeDefined();
    const artifact = events.find((e) => e.event === "copilotMessageArtifact");
    expect(artifact).toBeDefined();
    const data = artifact!.data as { type: string; name: string; content: string };
    expect(data.type).toBe("html");
    expect(data.name).toBe("Prices");
    expect((data.content.match(/<tr>/g) ?? []).length).toBe(3);
    expect(findFunctionCall(events, "execute_agent_tool")).toBeUndefined();
  });
});
