import { describe, it, beforeEach, mock } from "node:test";
import { expect } from "expect";
import { getLogger } from "../../../../../src/lib/logger.ts";
import type { SSEEvent, CopilotArtifact } from "../../../../../src/protocol/types.ts";
import type { TableInfo } from "../../../../../src/sql/loader.ts";

let nextLlm: () => Promise<string> = async () => "[]";

mock.module("../../../../../src/lib/llm.ts", { exports: {
  singleShotLlm: async () => nextLlm(),
  parseJsonResponse: <T>(raw: string, fallback: T): T => {
    const cleaned = raw.replace(/^```json\n?/, "").replace(/\n?```$/, "");
    try {
      return JSON.parse(cleaned) as T;
    } catch {
      return fallback;
    }
  },
  truncate: (s: string, max: number) => (s.length > max ? s.slice(0, max) + "..." : s),
} });

const { runTableFromText } = await import(
  "../../../../../src/agent/tools/table-from-text.ts"
);

beforeEach(() => {
  nextLlm = async () => "[]";
});

describe("runTableFromText", () => {
  it("loads extracted rows into pendingTables and emits a table artifact", async () => {
    nextLlm = async () =>
      JSON.stringify([
        { quarter: "Q1", revenue: 100 },
        { quarter: "Q2", revenue: 120 },
      ]);
    const pendingTables = new Map<string, Record<string, unknown>[]>();
    const artifactQueue: SSEEvent[] = [];
    const tables: TableInfo[] = [];
    const out = await runTableFromText(
      {
        text: "Quarterly revenue: Q1 100, Q2 120",
        name: "revenue",
        description: "Quarterly revenue",
      },
      { pendingTables, artifactQueue, tables, conversationId: "test" },
    );
    expect(out).toMatch(/Extracted 2 rows/);
    expect(pendingTables.size).toBe(1);
    const tableName = [...pendingTables.keys()][0];
    expect(pendingTables.get(tableName)).toHaveLength(2);
    expect(artifactQueue).toHaveLength(1);
    const artifact = artifactQueue[0].data as unknown as CopilotArtifact;
    expect(artifact.type).toBe("html");
    expect((artifact as { content: string }).content).toContain("<table>");
  });

  it("loads extracted rows for a plugin without emitting a static table", async () => {
    const rows = [{ region: "North", units: 18 }, { region: "South", units: 27 }];
    nextLlm = async () => JSON.stringify(rows);
    const pendingTables = new Map<string, Record<string, unknown>[]>();
    const artifactQueue: SSEEvent[] = [];
    const tables: TableInfo[] = [];
    const result = await runTableFromText(
      { text: "North sold 18 and South sold 27", name: "units", description: "Regional sales", render: false },
      { pendingTables, artifactQueue, tables, conversationId: "plugin-table" },
    );
    expect(pendingTables.get(tables[0].tableName)).toEqual(rows);
    expect(result).toContain(`Extracted 2 rows into table "${tables[0].tableName}"`);
    expect(result).not.toContain("already rendered");
    expect(artifactQueue).toHaveLength(0);
  });

  it("reports an unreadable response and keeps its content out of logs", async (t) => {
    const warn = t.mock.method(getLogger(["app", "tools", "table_from_text"]), "warn", () => {});
    nextLlm = async () => "no table here";
    const pendingTables = new Map<string, Record<string, unknown>[]>();
    const artifactQueue: SSEEvent[] = [];
    const tables: TableInfo[] = [];
    const out = await runTableFromText(
      { text: "blah", name: "x", description: "x" },
      { pendingTables, artifactQueue, tables, conversationId: "test" },
    );
    expect(out).toMatch(/Could not extract/);
    expect(pendingTables.size).toBe(0);
    expect(artifactQueue).toHaveLength(0);
    expect(warn.mock.calls[0].arguments).toEqual([
      "create_table_from_text produced no rows", { responseChars: "no table here".length },
    ]);
  });

  it("keeps every extracted row queryable when only 500 fit in the card", async () => {
    const big = Array.from({ length: 800 }, (_, i) => ({ i }));
    nextLlm = async () => JSON.stringify(big);
    const pendingTables = new Map<string, Record<string, unknown>[]>();
    const artifactQueue: SSEEvent[] = [];
    const tables: TableInfo[] = [];
    const status = await runTableFromText(
      { text: "x", name: "big", description: "big" },
      { pendingTables, artifactQueue, tables, conversationId: "test" },
    );
    const stored = pendingTables.get([...pendingTables.keys()][0]);
    expect(stored).toHaveLength(800);
    expect(stored?.at(-1)).toEqual({ i: 799 });
    expect(status).toContain("Extracted 800 rows");
    expect(artifactQueue[0].data.content).toContain("first 500 of 800 extracted rows");
  });

  it("refuses oversized text before starting extraction", async () => {
    nextLlm = async () => { throw new Error("unexpected extraction"); };
    const result = await runTableFromText(
      { text: "x".repeat(50_001), name: "big", description: "" },
      { pendingTables: new Map(), artifactQueue: [], tables: [], conversationId: "test" },
    );
    expect(result).toContain("No rows were loaded");
  });
});
