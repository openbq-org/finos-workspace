import { tool } from "ai";
import { z } from "zod";
import { queryRows, buildDb, describeColumns, tableNotFoundMessage } from "./db.ts";
import { NO_TABLES_LOADED_MESSAGE } from "./error-hints.ts";
import { rejectUnsafeTableName } from "./safety.ts";
import { getLogger } from "../../../lib/logger.ts";
import { displaySummarySchema } from "../progress.ts";
import { runSqlIsolated } from "./isolated.ts";
import { jsonPreview, SQL_PREVIEW_CHARS } from "../../row-preview.ts";

const logger = getLogger(["app", "tools", "sql", "peek_table"]);

const DEFAULT_LIMIT = 10;
const MAX_LIMIT = 100;

const peekTableSchema = z.object({
  display_summary: displaySummarySchema,
  table_name: z
    .string()
    .optional()
    .describe(
      "Queryable table name to preview. Optional if only one table is loaded. Use the sanitized table name shown in loaded table context.",
    ),
  column_offset: z.number().int().nonnegative().optional().describe("Start the column list at this zero-based offset to inspect the rest of a wide schema."),
  limit: z
    .number()
    .optional()
    .describe(`Rows to show (default ${DEFAULT_LIMIT}, max ${MAX_LIMIT}).`),
});

export const peekTableDescription =
  "Preview rows + schema from a widget data table loaded for this conversation. " +
  "Cheap, fast, and useful before writing SQL for execute_sql or create_artifact. " +
  "Use this first whenever table or column names are uncertain. " +
  "The output lists the exact queryable table and column names to use in SQL and chart xKey/yKey values; original widget labels are reference only. " +
  "Only use table names that have already been loaded into the conversation; widget ids are not queryable tables until get_widget_data has fetched that widget.";

interface PeekTableContext {
  pendingTables: Map<string, Record<string, unknown>[]>;
}

export function runPeekTable(
  args: { table_name?: string; limit?: number; column_offset?: number },
  ctx: PeekTableContext,
): string {
  logger.info(
    `peek_table entry name=${args.table_name ?? "(default)"} limit=${args.limit ?? DEFAULT_LIMIT}`,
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
    const limit = Math.max(0, Math.min(Math.trunc(args.limit ?? DEFAULT_LIMIT), MAX_LIMIT));
    const rows = queryRows(db, `SELECT * FROM "${target}" LIMIT ?`, limit);
    const { json, shown, total } = jsonPreview(rows, limit, SQL_PREVIEW_CHARS);
    const note = shown < total ? " (preview size limit; select fewer columns for more detail)" : "";
    return (
      (limited.has(target) ? `Preview of the first ${tInfo.rowCount} rows. ${limited.get(target)}\n` : "") +
      `Table "${target}" (${tInfo.rowCount} rows${limited.has(target) ? " in preview" : " total"})\n` +
      `Columns:\n${describeColumns(tInfo, args.column_offset ?? 0)}\n\n` +
      `First ${shown} rows${note}:\n${json}`
    );
  } finally {
    db.close();
  }
}

export function makePeekTableTool(ctx: PeekTableContext) {
  return tool({
    description: peekTableDescription,
    inputSchema: peekTableSchema,
    execute: async (args) => runSqlIsolated("peek_table", args, { ...ctx, artifactQueue: [] }),
  });
}
