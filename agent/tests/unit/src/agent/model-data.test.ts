import { describe, it } from "node:test";
import { expect } from "expect";
import type { ModelMessage } from "ai";
import { budgetModelData, MODEL_DATA_CHARS } from "../../../../src/agent/model-data.ts";

describe("the provider's data budget", () => {
  it("keeps the current question and the latest result while bounding accumulated data", () => {
    const messages: ModelMessage[] = [
      { role: "system", content: "Instructions" },
      { role: "user", content: "Current question" },
      ...Array.from({ length: 80 }, () => ({ role: "user" as const, content: "e".repeat(8_000) })),
      { role: "assistant", content: [{ type: "tool-call", toolName: "lookup", toolCallId: "x", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolName: "lookup", toolCallId: "x", output: { type: "json", value: { count: 24713 } } }] },
    ];
    const result = budgetModelData(messages, 2);
    expect(result.slice(0, 2)).toEqual(messages.slice(0, 2));
    expect(result.slice(-2)).toEqual(messages.slice(-2));
    expect(JSON.stringify(result)).toContain("omitted for size");
    expect(JSON.stringify(result).length).toBeLessThan(MODEL_DATA_CHARS + 1_000);
    expect(messages).toHaveLength(84);
  });

  it("limits media separately and preserves tool call and result identifiers for oversized outputs", () => {
    const messages: ModelMessage[] = [
      { role: "user", content: Array.from({ length: 8 }, () => ({ type: "image", image: "example" })) },
      { role: "assistant", content: [{ type: "tool-call", toolName: "lookup", toolCallId: "x", input: {} }] },
      { role: "tool", content: [{ type: "tool-result", toolName: "lookup", toolCallId: "x", output: { type: "json", value: { field: "x".repeat(200_000) } } }] },
    ];
    const result = budgetModelData(messages, 0);
    expect(JSON.stringify(result).match(/"type":"image"/g)).toHaveLength(4);
    expect(result.at(-1)).toMatchObject({ role: "tool", content: [{ toolCallId: "x", output: { type: "text" } }] });
    expect(JSON.stringify(result).length).toBeLessThan(MODEL_DATA_CHARS + 1_000);
  });
});
