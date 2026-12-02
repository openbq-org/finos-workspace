import { tool } from "ai";
import { z } from "zod";
import { singleShotLlm, parseJsonResponse, type SingleShotModel } from "../../lib/llm.ts";
import { messageArtifact } from "../../protocol/events.ts";
import { analyzeTable, type TableInfo } from "../../sql/loader.ts";
import { rememberRows } from "../row-cache.ts";
import { htmlTableArtifact } from "../../protocol/html-table.ts";
import type { SSEEvent } from "../../protocol/types.ts";
import { getLogger } from "../../lib/logger.ts";

const logger = getLogger(["app", "tools", "table_from_text"]);

const MAX_TEXT_CHARS = 50_000;
const MAX_DISPLAY_ROWS = 500;

export const tableFromTextSchema = z.object({
  text: z
    .string()
    .min(1)
    .max(MAX_TEXT_CHARS)
    .describe(
      "The raw unstructured text to extract a table from. Up to 50k chars.",
    ),
  name: z
    .string()
    .min(1)
    .describe("Display + SQL table name. snake_case-ish; will be sanitized."),
  render: z.boolean().optional().describe(
    "Show a static HTML table after extraction (default true). Set false to load the rows for a plugin table without showing a second card.",
  ),
  description: z
    .string()
    .describe("Short description of what the table represents."),
});

export const tableFromTextDescription =
  "Extract a queryable table from unstructured text. For a suitable offered table component, set render to false and use the returned table name to show the rows with it. " +
  "Use when the user pastes a passage that lists items + attributes (financial table in prose, list of companies with metrics, etc.). " +
  "The resulting table is also loaded into the SQL family so you can immediately execute_sql against it.";

export type TableFromTextArgs = z.infer<typeof tableFromTextSchema>;

export interface TableFromTextContext {
  pendingTables: Map<string, Record<string, unknown>[]>;
  artifactQueue: SSEEvent[];
  tables: TableInfo[];
  conversationId: string;
  helperModel?: SingleShotModel;
}

export async function runTableFromText(
  args: TableFromTextArgs,
  ctx: TableFromTextContext,
): Promise<string> {
  const startedAt = Date.now();
  if (args.text.length > MAX_TEXT_CHARS) {
    return `The text exceeds the ${MAX_TEXT_CHARS} character extraction limit. No rows were loaded. Use a smaller passage or attach structured data as a table.`;
  }
  const prompt =
    "Extract a single tabular dataset from the text below. " +
    "Return ONLY a JSON array of objects (one per row). " +
    "Keys must be lowercase snake_case. Numeric values must be numbers, not strings. " +
    "If no table can reasonably be extracted, return [].\n\n" +
    `Text:\n${args.text}\n\nJSON:`;
  const raw = await singleShotLlm(prompt, { ...ctx.helperModel, maxTokens: 2048, functionId: "tool.create-table-from-text" });
  const rows = parseJsonResponse<Record<string, unknown>[]>(raw, []);

  if (!Array.isArray(rows) || rows.length === 0 || rows.some((row) => !row || typeof row !== "object" || Array.isArray(row))) {
    logger.warn("create_table_from_text produced no rows", {
      responseChars: raw.length,
    });
    return `Could not extract a table from the provided text. LLM response: ${raw.slice(0, 200)}`;
  }
  const tableInfo = analyzeTable(args.name, rows);
  ctx.tables.push(tableInfo);
  ctx.pendingTables.set(tableInfo.tableName, rows);
  await rememberRows(ctx.conversationId, tableInfo.tableName, rows);

  const caption = rows.length > MAX_DISPLAY_ROWS ? `Showing the first ${MAX_DISPLAY_ROWS} of ${rows.length} extracted rows.` : undefined;
  if (args.render !== false) {
    ctx.artifactQueue.push(messageArtifact(htmlTableArtifact(args.name, args.description, rows.slice(0, MAX_DISPLAY_ROWS), caption)));
  }

  logger.info("create_table_from_text exit", {
    rows: rows.length,
    ms: Date.now() - startedAt,
  });
  return (
    `Extracted ${rows.length} row${rows.length === 1 ? "" : "s"} into table "${tableInfo.tableName}". ` +
    (args.render === false ? "Use this loaded table as the source for the requested output." : `Query with execute_sql. The table artifact is already rendered.${caption ? ` ${caption}` : ""}`)
  );
}

export function makeTableFromTextTool(ctx: TableFromTextContext) {
  return tool({
    description: tableFromTextDescription,
    inputSchema: tableFromTextSchema,
    execute: async (args) =>
      runTableFromText(args, ctx),
  });
}
