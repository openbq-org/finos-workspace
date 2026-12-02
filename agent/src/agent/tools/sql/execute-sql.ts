import { tool } from "ai";
import { z } from "zod";
import { queryRows, sqlQueryError, buildDb } from "./db.ts";
import { rejectUnsafeSql } from "./safety.ts";
import { getLogger } from "../../../lib/logger.ts";
import { displaySummarySchema } from "../progress.ts";
import { runSqlIsolated } from "./isolated.ts";
import { jsonPreview, SQL_PREVIEW_CHARS } from "../../row-preview.ts";

const logger = getLogger(["app", "tools", "sql", "execute_sql"]);

const MAX_ROWS = 1000;

const executeSqlSchema = z.object({
  display_summary: displaySummarySchema,
  sql: z.string().describe(
    "SQLite SELECT or WITH (CTE). Use double-quotes for identifiers with spaces or mixed case. Returns a size-limited preview of up to 1000 rows. Result columns are not persisted; repeat derived aliases in the same query with a CTE/subquery when filtering or ordering by them.",
  ),
});

const executeSqlDescription =
  "Run a SQL query against widget data already loaded for this conversation. " +
  "SQLite dialect. SELECT and WITH/CTE only. Returns the full result row count and a size-limited JSON preview of up to 1000 rows. Integers outside the JSON safe range are returned as exact decimal strings. Aggregate, filter, or select fewer columns for specific answers. " +
  "Result columns/aliases from one execute_sql call are not added to loaded tables; if you need to sort, filter, chart, or artifact a derived alias, compute it in the same SQL using a WITH CTE or subquery. " +
  "This is the fast path — use it for filters, aggregations, joins, peeks.";

interface ExecuteSqlContext {
  pendingTables: Map<string, Record<string, unknown>[]>;
}

export function runExecuteSql(
  args: { sql: string },
  ctx: ExecuteSqlContext,
): string {
  const startedAt = Date.now();
  logger.info("execute_sql entry", {
    sqlChars: args.sql.length,
    tables: ctx.pendingTables.size,
    totalRows: [...ctx.pendingTables.values()].reduce((s, r) => s + r.length, 0),
  });

  const reject = rejectUnsafeSql(args.sql);
  if (reject) return reject;

  const { db, loaded, limited } = buildDb(ctx.pendingTables);
  try {
    const rows = queryRows(db, args.sql);
    const { json, shown, total } = jsonPreview(rows, MAX_ROWS, SQL_PREVIEW_CHARS);
    const truncated = shown < total;
    const note = truncated ? ` (TRUNCATED — showing first ${shown}; narrow the query for more detail)` : "";
    logger.info(`execute_sql exit rows=${total} ms=${Date.now() - startedAt}`, {
      totalMs: Date.now() - startedAt, rowCount: total, truncated,
    });
    return `SQL: ${args.sql.slice(0, 200)}${args.sql.length > 200 ? "..." : ""}\nRows: ${total}${note}\n\n${json}`;
  } catch (err) {
    logger.warn("execute_sql failed", { totalMs: Date.now() - startedAt });
    return sqlQueryError(err, loaded, limited);
  } finally {
    db.close();
  }
}

export function makeExecuteSqlTool(ctx: ExecuteSqlContext) {
  return tool({
    description: executeSqlDescription,
    inputSchema: executeSqlSchema,
    execute: async (args) => rejectUnsafeSql(args.sql) ?? runSqlIsolated("execute_sql", args, { ...ctx, artifactQueue: [] }),
  });
}
