import { tool } from "ai";
import { z } from "zod";
import { queryRows, buildDb, tableNotFoundMessage } from "./db.ts";
import { NO_TABLES_LOADED_MESSAGE } from "./error-hints.ts";
import { rejectUnsafeTableName } from "./safety.ts";
import { getLogger } from "../../../lib/logger.ts";
import { displaySummarySchema } from "../progress.ts";
import { runSqlIsolated } from "./isolated.ts";
import { jsonPreview, SQL_PREVIEW_CHARS } from "../../row-preview.ts";
import { sanitizeName } from "../../../sql/loader.ts";

const logger = getLogger(["app", "tools", "sql", "peek_column_values"]);

const MAX_VALUES = 50;

const peekColumnValuesSchema = z.object({
  display_summary: displaySummarySchema,
  column: z.string().describe("Sanitized column name to inspect."),
  table_name: z
    .string()
    .optional()
    .describe("Table name. Optional if only one table is loaded."),
});

const peekColumnValuesDescription =
  "Show up to 50 unique values from a column. " +
  "Useful for understanding categorical data before filtering with execute_sql.";

interface PeekColumnValuesContext {
  pendingTables: Map<string, Record<string, unknown>[]>;
}

export function runPeekColumnValues(
  args: { column: string; table_name?: string },
  ctx: PeekColumnValuesContext,
): string {
  logger.info(
    `peek_column_values entry column=${JSON.stringify(args.column)} table=${args.table_name ?? "(default)"}`,
    {},
  );
  const { db, loaded, limited } = buildDb(ctx.pendingTables, true);
  try {
    if (loaded.length === 0) return limited.get(args.table_name ?? limited.keys().next().value ?? "") ?? NO_TABLES_LOADED_MESSAGE;
    const target = args.table_name ?? loaded[0].tableName;
    const denyMsg = rejectUnsafeTableName(target);
    if (denyMsg) return denyMsg;
    const tInfo = loaded.find((t) => t.tableName === target);
    if (!tInfo) {
      return limited.get(target) ?? tableNotFoundMessage(target, loaded);
    }
    const col = sanitizeName(args.column);
    try {
      const query = queryRows(db, `SELECT DISTINCT "${col}" FROM "${target}" LIMIT ?`, MAX_VALUES + 1);
      const values = query.map((row) => Object.values(row)[0]);
      const { json, shown, total } = jsonPreview(values, MAX_VALUES, SQL_PREVIEW_CHARS);
      const note = shown < total ? "; additional values omitted" : "";
      return (
        (limited.has(target) ? `Preview of the first ${tInfo.rowCount} rows. ${limited.get(target)}\n` : "") +
        `Column "${col}" in "${target}" — ${shown} unique values shown (max ${MAX_VALUES} shown${note}):\n` +
        json
      );
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      return `Query failed: ${msg}`;
    }
  } finally {
    db.close();
  }
}

export function makePeekColumnValuesTool(ctx: PeekColumnValuesContext) {
  return tool({
    description: peekColumnValuesDescription,
    inputSchema: peekColumnValuesSchema,
    execute: async (args) => runSqlIsolated("peek_column_values", args, { ...ctx, artifactQueue: [] }),
  });
}
