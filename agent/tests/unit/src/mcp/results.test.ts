import { describe, it, beforeEach } from "node:test";
import { expect } from "expect";
import { getLogger } from "@logtape/logtape";
import {
  processMcpResult,
  renderToolResultForHistory,
  type McpResultContext,
} from "../../../../src/mcp/results.ts";
import type { ToolMessage } from "../../../../src/protocol/types.ts";
import { clearAllModuleState } from "../../../helpers/clear-state.ts";
import { getCachedRows } from "../../../../src/agent/row-cache.ts";
import { MAX_SQL_TABLE_ROWS } from "../../../../src/sql/loader.ts";

function freshCtx(conversationId = "conv-test"): McpResultContext {
  return {
    tables: [],
    artifactQueue: [],
    citations: [],
    messages: [],
    pendingTables: new Map(),
    conversationId,
  };
}

function toolMsg(items: Array<{ text?: string; content?: string }>, fn = "tool-1"): ToolMessage {
  return {
    role: "tool",
    function: "execute_agent_tool",
    input_arguments: { tool_name: fn, server_id: "agent-tools" },
    data: [{ items }],
  };
}

beforeEach(() => {
  clearAllModuleState();
});

describe("processMcpResult — plain text", () => {
  it("keeps result values out of logs while delivering them to the model and UI", async (t) => {
    const log = t.mock.method(getLogger(["app", "mcp", "results"]), "info", () => {});
    const ctx = freshCtx();
    const rows = [{ customer: "private-result-value" }];
    const content = JSON.stringify({ rows });
    const summary = await processMcpResult(toolMsg([{ text: content }]), ctx);

    expect(summary.outputPreview).toBe(content);
    expect(summary.outputRows).toEqual(rows);
    expect(ctx.messages[0].content).toContain(content);
    expect(log.mock.calls[0].arguments).toEqual([
      "MCP result processed",
      expect.objectContaining({
        toolName: "tool-1", serverId: "agent-tools", textChars: content.length, outputRowCount: 1,
      }),
    ]);
    expect(JSON.stringify(log.mock.calls[0].arguments)).not.toContain("private-result-value");
  });

  it("injects plain text as a user message", async () => {
    const ctx = freshCtx();
    const summary = await processMcpResult(toolMsg([{ text: "hello world" }]), ctx);
    expect(ctx.messages).toHaveLength(1);
    expect(ctx.messages[0].role).toBe("user");
    expect(ctx.messages[0].content).toContain("hello world");
    expect(summary.toolName).toBe("tool-1");
    expect(summary.serverId).toBe("agent-tools");
  });

  it("falls back to `content` field when `text` is absent", async () => {
    const ctx = freshCtx();
    await processMcpResult(toolMsg([{ content: "alt path" }]), ctx);
    expect(ctx.messages[0].content).toContain("alt path");
  });

  it("ignores empty/missing text items", async () => {
    const ctx = freshCtx();
    await processMcpResult(toolMsg([{ text: "" }, {}]), ctx);
    expect(ctx.messages).toHaveLength(0);
  });

  it("concatenates multiple text items with blank-line separator", async () => {
    const ctx = freshCtx();
    await processMcpResult(toolMsg([{ text: "first" }, { text: "second" }]), ctx);
    expect(ctx.messages[0].content).toContain("first\n\nsecond");
  });

  it("emits no message when data array is empty", async () => {
    const ctx = freshCtx();
    await processMcpResult({ ...toolMsg([]), data: [] }, ctx);
    expect(ctx.messages).toHaveLength(0);
  });
});

describe("processMcpResult — $agent_kind: artifact", () => {
  it("pushes a copilotMessageArtifact event onto the queue", async () => {
    const ctx = freshCtx();
    const artifact = {
      type: "table",
      uuid: "u1",
      name: "T",
      description: "d",
      content: [{ a: 1 }],
    };
    await processMcpResult(
      toolMsg([{ text: JSON.stringify({ $agent_kind: "artifact", artifact }) }]),
      ctx,
    );
    expect(ctx.artifactQueue).toHaveLength(1);
    expect(ctx.artifactQueue[0].event).toBe("copilotMessageArtifact");
  });

  it("injects an artifact-delivery ack into the LLM message so the model knows it succeeded", async () => {
    const ctx = freshCtx();
    const artifact = {
      type: "html",
      uuid: "u9",
      name: "Top Chart",
      description: "d",
      content: "<img/>",
    };
    const summary = await processMcpResult(
      toolMsg([{ text: JSON.stringify({ $agent_kind: "artifact", artifact }) }]),
      ctx,
    );
    expect(summary.artifactCount).toBe(1);
    expect(ctx.messages).toHaveLength(1);
    expect(ctx.messages[0].content).toContain('[Artifact "Top Chart" (html) delivered to the user');
  });
});

describe("processMcpResult — $agent_kind: artifact — empty content guard", () => {
  it("skips artifact with empty HTML content string", async () => {
    const ctx = freshCtx();
    const artifact = { type: "html", uuid: "u1", name: "Empty", description: "d", content: "" };
    await processMcpResult(
      toolMsg([{ text: JSON.stringify({ $agent_kind: "artifact", artifact }) }]),
      ctx,
    );
    expect(ctx.artifactQueue).toHaveLength(0);
  });

  it("skips artifact with empty table content array", async () => {
    const ctx = freshCtx();
    const artifact = { type: "table", uuid: "u2", name: "Empty", description: "d", content: [] };
    await processMcpResult(
      toolMsg([{ text: JSON.stringify({ $agent_kind: "artifact", artifact }) }]),
      ctx,
    );
    expect(ctx.artifactQueue).toHaveLength(0);
  });

  it("allows artifact with non-empty HTML content", async () => {
    const ctx = freshCtx();
    const artifact = { type: "html", uuid: "u3", name: "Chart", description: "d", content: "<div>ok</div>" };
    await processMcpResult(
      toolMsg([{ text: JSON.stringify({ $agent_kind: "artifact", artifact }) }]),
      ctx,
    );
    expect(ctx.artifactQueue).toHaveLength(1);
  });

  it("allows artifact with non-empty table content", async () => {
    const ctx = freshCtx();
    const artifact = { type: "table", uuid: "u4", name: "T", description: "d", content: [{ a: 1 }] };
    await processMcpResult(
      toolMsg([{ text: JSON.stringify({ $agent_kind: "artifact", artifact }) }]),
      ctx,
    );
    expect(ctx.artifactQueue).toHaveLength(1);
  });
});

describe("processMcpResult — $agent_kind: citation", () => {
  it("web citation with explicit id", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "citation",
            citation: { type: "web", url: "https://x", title: "X", id: "fixed-1" },
          }),
        },
      ]),
      ctx,
    );
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.citations[0]).toMatchObject({ id: "fixed-1", type: "web", url: "https://x", title: "X" });
  });

  it("web citation without id assigns a uuid", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "citation",
            citation: { type: "web", url: "https://x", title: "X" },
          }),
        },
      ]),
      ctx,
    );
    expect(ctx.citations[0].id).toMatch(/^[0-9a-f-]{36}$/);
  });

  it("document citation includes page when present", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "citation",
            citation: { type: "document", uri: "doc://a", title: "A", page: 7, id: "d-1" },
          }),
        },
      ]),
      ctx,
    );
    const cit = ctx.citations[0];
    expect(cit.type).toBe("document");
    if (cit.type === "document") {
      expect(cit.uri).toBe("doc://a");
      expect(cit.page).toBe(7);
    }
  });

  it("document citation omits page when absent", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "citation",
            citation: { type: "document", uri: "doc://b", title: "B" },
          }),
        },
      ]),
      ctx,
    );
    const cit = ctx.citations[0];
    if (cit.type === "document") {
      expect("page" in cit).toBe(false);
    }
  });
});

describe("processMcpResult — $agent_kind: sqlite_table", () => {
  it("loads non-empty rows into tables + pendingTables and emits preview text", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "sqlite_table",
            name: "Prices",
            rows: [{ symbol: "NVDA", close: 100 }, { symbol: "AAPL", close: 200 }],
          }),
        },
      ]),
      ctx,
    );
    expect(ctx.tables).toHaveLength(1);
    expect(ctx.tables[0].rowCount).toBe(2);
    expect(ctx.pendingTables.has(ctx.tables[0].tableName)).toBe(true);
    expect(ctx.messages).toHaveLength(1);
    expect(ctx.messages[0].content).toContain("rows available as table");
    expect(ctx.messages[0].content).toContain("execute_sql");
  });

  it("reports empty tables", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "sqlite_table",
            name: "Empty",
            rows: [],
          }),
        },
      ]),
      ctx,
    );
    expect(ctx.tables).toHaveLength(0);
    expect(ctx.pendingTables.size).toBe(0);
    expect(ctx.messages[0].content).toContain("returned 0 rows");
  });

  it("overwrites an existing pendingTables entry with the new rows", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "sqlite_table",
            name: "Prices",
            rows: [{ symbol: "AAPL", close: 100 }],
          }),
        },
      ]),
      ctx,
    );
    const tableName = ctx.tables[0].tableName;
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "sqlite_table",
            name: "Prices",
            rows: [{ symbol: "MSFT", close: 500 }],
          }),
        },
      ]),
      ctx,
    );
    expect(ctx.pendingTables.get(tableName)).toEqual([{ symbol: "MSFT", close: 500 }]);
  });
});

describe("processMcpResult — $agent_kind: error", () => {
  it("emits an error preview text", async () => {
    const ctx = freshCtx();
    const summary = await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "error",
            error: { code: "TIMEOUT", message: "took too long", retryable: true },
          }),
        },
      ]),
      ctx,
    );
    expect(summary.errorCount).toBe(1);
    expect(ctx.messages[0].content).toContain("[ERROR TIMEOUT retryable]");
    expect(ctx.messages[0].content).toContain("took too long");
  });

  it("non-retryable error omits the retryable tag", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "error",
            error: { code: "FATAL", message: "boom" },
          }),
        },
      ]),
      ctx,
    );
    expect(ctx.messages[0].content).toContain("[ERROR FATAL]");
    expect(ctx.messages[0].content).not.toContain("retryable");
  });

  it("does not append retry guidance for errors with details", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "error",
            error: { code: "BAD_INPUT", message: "missing field 'symbol'" },
          }),
        },
      ]),
      ctx,
    );
    expect(ctx.messages[0].content).toContain("missing field 'symbol'");
    expect(ctx.messages[0].content).not.toContain("Use this error to adjust");
    expect(ctx.messages[0].content).not.toContain("No diagnostic returned");
  });

  it("does not append retry guidance for errors without details", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "error",
            error: { code: "OPAQUE", message: "" },
          }),
        },
      ]),
      ctx,
    );
    expect(ctx.messages[0].content).toContain("[ERROR OPAQUE]");
    expect(ctx.messages[0].content).not.toContain("No diagnostic returned");
    expect(ctx.messages[0].content).not.toContain("Use this error to adjust");
  });
});

describe("processMcpResult — $agent_kind: model_context", () => {
  it("replaces all plain text in the LLM message", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        { text: "ignored prose" },
        { text: JSON.stringify({ $agent_kind: "model_context", summary: "use this only" }) },
      ]),
      ctx,
    );
    expect(ctx.messages).toHaveLength(1);
    expect(ctx.messages[0].content).toContain("use this only");
    expect(ctx.messages[0].content).not.toContain("ignored prose");
  });

  it("last model_context wins when multiple are emitted", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        { text: JSON.stringify({ $agent_kind: "model_context", summary: "first" }) },
        { text: JSON.stringify({ $agent_kind: "model_context", summary: "second" }) },
      ]),
      ctx,
    );
    expect(ctx.messages[0].content).toContain("second");
    expect(ctx.messages[0].content).not.toContain("first");
  });
});

describe("processMcpResult — payload normalization regressions (ada normalize_jsonish parity)", () => {

  type Case = { name: string; text: string; assert: (ctx: McpResultContext) => void };

  const cases: Case[] = [
    {
      name: "plain prose passes through to messages",
      text: "hello world",
      assert: (ctx) => {
        expect(ctx.messages.at(0)?.content).toContain("hello world");
        expect(ctx.citations).toHaveLength(0);
      },
    },
    {
      name: "empty string is skipped",
      text: "",
      assert: (ctx) => {
        expect(ctx.messages).toHaveLength(0);
      },
    },
    {
      name: "whitespace-only string passes through (workspace may inject it)",
      text: "   ",
      assert: (ctx) => {
        expect(ctx.messages.at(0)?.content).toContain("   ");
      },
    },
    {
      name: "malformed JSON object falls through to text",
      text: "{not valid json",
      assert: (ctx) => {
        expect(ctx.messages.at(0)?.content).toContain("{not valid json");
        expect(ctx.citations).toHaveLength(0);
      },
    },
    {
      name: "JSON with $agent_kind dispatches typed",
      text: JSON.stringify({ $agent_kind: "citation", citation: { type: "web", url: "https://r", title: "R", id: "r-1" } }),
      assert: (ctx) => {
        expect(ctx.citations).toHaveLength(1);
        expect(ctx.messages).toHaveLength(0);
      },
    },
    {
      name: "JSON without $agent_kind falls through to text (raw JSON)",
      text: JSON.stringify({ foo: "bar" }),
      assert: (ctx) => {
        expect(ctx.messages.at(0)?.content).toContain('"foo"');
        expect(ctx.citations).toHaveLength(0);
      },
    },
    {
      name: "double-stringified array recurses element-by-element",
      text: JSON.stringify([
        "first prose",
        JSON.stringify({ $agent_kind: "citation", citation: { type: "web", url: "https://d", title: "D" } }),
        "third prose",
      ]),
      assert: (ctx) => {
        expect(ctx.citations).toHaveLength(1);
        expect(ctx.messages.at(0)?.content).toContain("first prose");
        expect(ctx.messages.at(0)?.content).toContain("third prose");
      },
    },
    {
      name: "single-element array unwraps cleanly",
      text: JSON.stringify(["solo prose"]),
      assert: (ctx) => {
        expect(ctx.messages.at(0)?.content).toContain("solo prose");
      },
    },
    {
      name: "array of typed objects dispatches each",
      text: JSON.stringify([
        { $agent_kind: "citation", citation: { type: "web", url: "https://a", title: "A" } },
        { $agent_kind: "citation", citation: { type: "web", url: "https://b", title: "B" } },
      ]),
      assert: (ctx) => {
        expect(ctx.citations).toHaveLength(2);
      },
    },
  ];

  for (const c of cases) {
    it(`regression: ${c.name}`, async () => {
      const ctx = freshCtx();
      await processMcpResult(toolMsg([{ text: c.text }]), ctx);
      c.assert(ctx);
    });
  }

  it("regression: multi-item response processes each item independently (no stale state)", async () => {
    const ctx = freshCtx();
    await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "citation",
            citation: { type: "web", url: "https://1", title: "1" },
          }),
        },
        { text: "plain prose" },
        {
          text: JSON.stringify({
            $agent_kind: "citation",
            citation: { type: "web", url: "https://2", title: "2" },
          }),
        },
      ]),
      ctx,
    );
    expect(ctx.citations).toHaveLength(2);
    expect(ctx.messages.at(0)?.content).toContain("plain prose");
  });
});

describe("processMcpResult — flattened content[] (workspace JSON-stringifies the array)", () => {
  it("recurses into stringified array elements and dispatches typed items inside", async () => {
    const ctx = freshCtx();
    const flattened = JSON.stringify([
      "plain prose",
      JSON.stringify({
        $agent_kind: "citation",
        citation: { type: "web", url: "https://flat", title: "Flat" },
      }),
    ]);
    await processMcpResult(toolMsg([{ text: flattened }]), ctx);
    expect(ctx.citations).toHaveLength(1);
    expect(ctx.messages[0].content).toContain("plain prose");
  });

  it("non-string array element with $agent_kind dispatches directly", async () => {
    const ctx = freshCtx();
    const flattened = JSON.stringify([
      { $agent_kind: "citation", citation: { type: "web", url: "https://obj", title: "Obj" } },
    ]);
    await processMcpResult(toolMsg([{ text: flattened }]), ctx);
    expect(ctx.citations).toHaveLength(1);
  });
});

describe("processMcpResult — summary", () => {
  it("counts artifacts, citations, tables, errors", async () => {
    const ctx = freshCtx();
    const summary = await processMcpResult(
      toolMsg([
        {
          text: JSON.stringify({
            $agent_kind: "artifact",
            artifact: { type: "table", uuid: "a", name: "n", description: "d", content: [{ x: 1 }] },
          }),
        },
        {
          text: JSON.stringify({
            $agent_kind: "citation",
            citation: { type: "web", url: "https://x", title: "X" },
          }),
        },
        {
          text: JSON.stringify({
            $agent_kind: "sqlite_table",
            name: "T",
            rows: [{ a: 1 }],
          }),
        },
        {
          text: JSON.stringify({
            $agent_kind: "error",
            error: { code: "E", message: "m" },
          }),
        },
      ]),
      ctx,
    );
    expect(summary.artifactCount).toBe(1);
    expect(summary.citationCount).toBe(1);
    expect(summary.tableCount).toBe(1);
    expect(summary.errorCount).toBe(1);
    expect(summary.hasModelContext).toBe(false);
  });

  it("flags hasModelContext when summary is present", async () => {
    const ctx = freshCtx();
    const summary = await processMcpResult(
      toolMsg([
        { text: JSON.stringify({ $agent_kind: "model_context", summary: "ctx" }) },
      ]),
      ctx,
    );
    expect(summary.hasModelContext).toBe(true);
  });
});

describe("processMcpResult — what the model is given of a long result", () => {
  it("omits binary MCP blocks from the current result and replay", async () => {
    const ctx = freshCtx();
    const data = "YWJj".repeat(125_000);
    const binary = { type: "image", mimeType: "image/png", data };
    const message = toolMsg([{ text: JSON.stringify([
      binary,
      { type: "audio", mimeType: "audio/wav", data },
      { type: "resource", resource: { uri: "doc://image", blob: data } },
      "Text after binary content",
    ]) }]);
    const result = await processMcpResult(message, ctx);
    for (const content of [ctx.messages[0].content, renderToolResultForHistory(message), result.outputPreview]) {
      expect(content).toContain("500000 encoded characters");
      expect(content).toContain("Text after binary content");
      expect(content).not.toContain("YWJj");
      expect(content!.length).toBeLessThan(350);
    }
    const failed = toolMsg([{ text: JSON.stringify({
      isError: true, content: [binary, { type: "text", text: "Invalid image" }],
    }) }]);
    expect((await processMcpResult(failed, ctx)).errorCount).toBe(1);
    expect(renderToolResultForHistory(failed)).toContain("Invalid image");
    expect(renderToolResultForHistory(failed)).not.toContain("YWJj");
  });

  it("bounds automatic output tables with wide rows or repeated metadata", async () => {
    const metadata = Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`key${i}`, "x".repeat(2_000)]));
    const results = Array.from({ length: 1_000 }, (_, id) => ({ id }));
    const ctx = freshCtx();
    const output = await processMcpResult(toolMsg([{ text: JSON.stringify({ ...metadata, results }) }]), ctx);
    expect(output.outputRowTotal).toBe(1_000);
    expect(output.outputRows!.length).toBeLessThan(10);
    expect(JSON.stringify(output.outputRows).length).toBeLessThan(256_000);
    const wide = Object.fromEntries(Array.from({ length: 500 }, (_, i) => [`key${i}`, i]));
    expect((await processMcpResult(toolMsg([{ text: JSON.stringify(wide) }]), ctx)).outputRows).toBeUndefined();
  });

  it("keeps the SQL size refusal on replay and removes stale rows after an empty refresh", async () => {
    const ctx = freshCtx();
    const table = (rows: Record<string, unknown>[]) => toolMsg([{
      text: JSON.stringify({ $agent_kind: "sqlite_table", name: "Positions", rows }),
    }]);
    const rows = Array.from({ length: MAX_SQL_TABLE_ROWS + 1 }, (_, amount) => ({ amount }));
    const oversized = table(rows);
    const result = await processMcpResult(oversized, ctx);
    expect(result.tableCount).toBe(0);
    for (const content of [ctx.messages[0].content, renderToolResultForHistory(oversized)]) {
      expect(content).toContain("0 rows loaded for SQL");
      expect(content!.length).toBeLessThan(250);
    }
    const empty = table([]);
    await processMcpResult(empty, ctx);
    expect(renderToolResultForHistory(empty)).toContain("returned 0 rows");
    expect(ctx.pendingTables.has("positions")).toBe(false);
    expect(ctx.tables).toHaveLength(0);
    expect((await getCachedRows(ctx.conversationId)).has("positions")).toBe(false);
  });

  it("is the start of it, with how much was left out", async () => {
    const ctx = freshCtx();
    const summary = await processMcpResult(toolMsg([{ text: `START ${"x".repeat(500_000)} END` }], "big_tool"), ctx);
    const content = (ctx.messages[0] as { content: string }).content;
    expect(content.length).toBeLessThan(41_000);
    expect(content).toContain("START");
    expect(content).not.toContain("END");
    expect(content).toMatch(/more characters are not shown/);
    expect(summary.textChars).toBeGreaterThan(500_000);
  });

  it("is the whole of a result that fits", async () => {
    const ctx = freshCtx();
    await processMcpResult(toolMsg([{ text: "short result" }]), ctx);
    expect((ctx.messages[0] as { content: string }).content).toContain("short result");
    expect((ctx.messages[0] as { content: string }).content).not.toContain("not shown");
  });
});
