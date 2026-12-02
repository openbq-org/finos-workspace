import { tool } from "ai";
import { z } from "zod";
import { queryRows, sqlQueryError, buildDb, tableNotFoundMessage } from "./db.ts";
import { rejectUnsafeSql, rejectUnsafeTableName } from "./safety.ts";
import { messageArtifact } from "../../../protocol/events.ts";
import { htmlTableArtifact } from "../../../protocol/html-table.ts";
import type { SSEEvent } from "../../../protocol/types.ts";
import { getLogger } from "../../../lib/logger.ts";
import { displaySummarySchema } from "../progress.ts";
import { runSqlIsolated } from "./isolated.ts";

const logger = getLogger(["app", "tools", "sql", "create_artifact"]);

const MAX_ARTIFACT_ROWS = 500;
const MAX_PREVIEW_BYTES = 1024 * 1024;

const tableSpec = z.object({
  type: z.literal("table").describe("Use literal 'table' for table artifacts."),
  name: z.string().describe("Display name for the table."),
  description: z.string().describe("What this table shows."),
});

const artifactSpec = tableSpec;

const parseIfString = (val: unknown): unknown => {
  if (typeof val !== "string") return val;
  try {
    return JSON.parse(val);
  } catch {
    return val;
  }
};

const absentIfNull = (val: unknown): unknown => val == null ? undefined : val;

export const createArtifactSchema = z.object({
  display_summary: displaySummarySchema,
  sql: z
    .preprocess(absentIfNull, z.string().optional())
    .describe(
      "SQL query to source rows from loaded tables. Alternative to data/from_table_id; if using sql, omit data and from_table_id.",
    ),
  data: z
    .preprocess(parseIfString, z.array(z.record(z.string(), z.unknown())).nullable())
    .optional()
    .describe("Raw row array. Alternative to sql/from_table_id; if using data, omit sql and from_table_id."),
  from_table_id: z
    .preprocess(absentIfNull, z.string().optional())
    .describe(
      "Name of an already-loaded table in pendingTables (e.g. 'daily_prices'). " +
        "Alternative to sql/data. Use only when rendering the loaded table as-is; if filtering/aliasing, use sql instead. " +
        "This must be a loaded table name, not an execute_sql result set or CTE alias.",
    ),
  artifact: z
    .preprocess(parseIfString, artifactSpec)
    .describe("Table spec — one table per call."),
});

export const createArtifactDescription =
  "Render a static HTML table in chat when the user requests one or no offered table component fits. For a table in chat, prefer a suitable offered table component. " +
  "Provide exactly one of: `sql` (queries shipped tables), `data` (raw rows), or `from_table_id` (rows from a loaded table); omit unused source fields instead of sending null. " +
  "If you use `sql`, omit `from_table_id` and `data`. If you use `from_table_id`, omit `sql` and `data`. If you use `data`, omit `sql` and `from_table_id`. " +
  "execute_sql result sets and CTE aliases are not persistent tables; to render a previous CTE, include the full WITH query in `sql`. " +
  `The inline table shows up to ${MAX_ARTIFACT_ROWS} rows. Report both counts when it shows a preview. A downloadable file requires a separate export tool. ` +
  "This tool draws tables only. For charts, follow the html-chart skill and use a matching offered chart component or create_html_artifact for HTML/SVG. " +
  "Use only column names that exist in the selected rows. " +
  "For UNION/INTERSECT/EXCEPT queries, put custom sort expressions in an outer SELECT or output sort_key alias; SQLite does not allow ORDER BY CASE directly on a compound SELECT. " +
  "Do not switch to `data` unless you are passing raw row objects. " +
  "After a successful create_artifact call, do not call create_artifact again for the same table; continue to the final answer. " +
  "Call peek_table before this tool when loaded table or column names are uncertain.";

interface ArtifactSpec {
  type: "table";
  name: string;
  description: string;
}

interface CreateArtifactContext {
  pendingTables: Map<string, Record<string, unknown>[]>;
  artifactQueue: SSEEvent[];
}

export interface CreateArtifactArgs {
  sql?: string;
  data?: Record<string, unknown>[] | null;
  from_table_id?: string;
  artifact: ArtifactSpec;
}

export function readSourceRows(
  source: { sql?: string; fromTableId?: string },
  pendingTables: Map<string, Record<string, unknown>[]>,
  limits: { maxRows?: number; maxBytes: number; columns?: string[] },
): { rows: Record<string, unknown>[]; totalRows: number } | { error: string } {
  const denyMsg = source.fromTableId
    ? rejectUnsafeTableName(source.fromTableId)
    : rejectUnsafeSql(source.sql ?? "");
  if (denyMsg) return { error: denyMsg };
  const { db, loaded, limited } = buildDb(pendingTables);
  try {
    if (source.fromTableId && !loaded.some((t) => t.tableName === source.fromTableId)) {
      return { error: `Error: ${limited.get(source.fromTableId.toLowerCase()) ?? tableNotFoundMessage(source.fromTableId, loaded)}` };
    }
    const sql = source.fromTableId ? `SELECT * FROM "${source.fromTableId}"` : source.sql ?? "";
    const rows: Record<string, unknown>[] = [];
    let totalRows = 0;
    let remaining = limits.maxBytes - 2;
    for (const sourceRow of queryRows(db, sql)) {
      totalRows++;
      if (limits.maxRows !== undefined && (rows.length >= limits.maxRows || remaining <= 0)) continue;
      const row = limits.columns
        ? Object.fromEntries(limits.columns.filter((key) => Object.hasOwn(sourceRow, key)).map((key) => [key, sourceRow[key]]))
        : sourceRow;
      const oversized = Object.values(row).some((value) =>
        (typeof value === "string" && value.length > remaining) ||
        (ArrayBuffer.isView(value) && value.byteLength > remaining),
      );
      const bytes = oversized ? Infinity : Buffer.byteLength(JSON.stringify(row)) + (rows.length ? 1 : 0);
      if (bytes > remaining) {
        if (limits.maxRows === undefined || rows.length === 0) {
          return { error: `Error: the query rows exceed the ${limits.maxBytes} byte limit. Select fewer rows or columns.` };
        }
        remaining = 0;
        continue;
      }
      remaining -= bytes;
      rows.push(row);
    }
    return { rows, totalRows };
  } catch (err) {
    return { error: sqlQueryError(err, loaded, limited) };
  } finally {
    db.close();
  }
}

export function runCreateArtifact(
  args: CreateArtifactArgs,
  ctx: CreateArtifactContext,
): string {
  const startedAt = Date.now();
  const sql = args.sql?.trim() ? args.sql : undefined;
  const rawFromTableId = args.from_table_id?.trim() ? args.from_table_id : undefined;
  const data = Array.isArray(args.data) ? args.data : undefined;
  const hasDataSource = data !== undefined && (data.length > 0 || (!sql && !rawFromTableId));
  const fromTableId = rawFromTableId;
  const via = fromTableId ? "from_table_id" : sql ? "sql" : "data";
  logger.info("create_artifact entry", { via });

  const sourceCount =
    (sql ? 1 : 0) + (hasDataSource ? 1 : 0) + (rawFromTableId ? 1 : 0);
  if (sourceCount === 0) {
    const message = "Error: provide one of `sql`, `data`, or `from_table_id` at the top level alongside `artifact`.";
    if (ctx.pendingTables.size === 1) {
      const [tableName] = ctx.pendingTables.keys();
      return `${message} To show the loaded table as it is, retry create_artifact with ${JSON.stringify({ from_table_id: tableName, artifact: args.artifact })}.`;
    }
    return message;
  }
  if (sourceCount > 1) {
    return "Error: pass exactly one of `sql`, `data`, or `from_table_id` — not multiple.";
  }

  let rows: Record<string, unknown>[];
  let totalRows: number;
  if (fromTableId || sql) {
    const read = readSourceRows({ sql, fromTableId }, ctx.pendingTables, { maxRows: MAX_ARTIFACT_ROWS, maxBytes: MAX_PREVIEW_BYTES });
    if ("error" in read) return read.error;
    rows = read.rows;
    totalRows = read.totalRows;
  } else {
    rows = data!.slice(0, MAX_ARTIFACT_ROWS);
    totalRows = data!.length;
  }

  if (rows.length === 0) {
    return "No rows — query returned empty or `data` was empty.";
  }
  const truncated = rows.length < totalRows;
  const rowCount = truncated ? `${rows.length} of ${totalRows}` : String(totalRows);
  const caption = truncated ? `Preview showing the first ${rowCount} rows.` : undefined;
  const artifact = htmlTableArtifact(args.artifact.name, args.artifact.description, rows, caption);
  ctx.artifactQueue.push(messageArtifact(artifact));
  logger.info("create_artifact exit", { shownRows: rows.length, totalRows, totalMs: Date.now() - startedAt });
  return (
    `Created ${args.artifact.type} artifact "${args.artifact.name}" from ${rowCount} rows. ` +
    (truncated ? "Report the displayed and total row counts when describing this preview. " : "") +
    "The artifact is now rendered in the workspace. Don't repeat the raw data in your text response."
  );
}

export function makeCreateArtifactTool(ctx: CreateArtifactContext) {
  return tool({
    description: createArtifactDescription,
    inputSchema: createArtifactSchema,
    execute: async (args) => {
      const a = args as CreateArtifactArgs;
      if (!a.sql?.trim() && !a.from_table_id?.trim()) return runCreateArtifact(a, ctx);
      const refused = a.sql?.trim() ? rejectUnsafeSql(a.sql) : null;
      return refused ?? runSqlIsolated("create_artifact", a, ctx);
    },
  });
}
