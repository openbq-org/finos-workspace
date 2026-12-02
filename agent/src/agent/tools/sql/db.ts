import { DatabaseSync, type SQLInputValue } from "node:sqlite";
import { analyzeTable, MAX_SQL_TABLE_ROWS, sanitizeName, sqlSizeLimit, type TableInfo } from "../../../sql/loader.ts";
import { availableTablesHint, FETCH_MISSING_TABLE_HINT, NO_TABLES_LOADED_MESSAGE } from "./error-hints.ts";

const SQL_MAX_VALUE_BYTES = 64 * 1024 * 1024;

function loadOne(db: DatabaseSync, name: string, rows: Record<string, unknown>[]): TableInfo {
  const table = analyzeTable(name, rows);
  const { tableName, columns } = table;
  const colDefs = columns.map((c) => `"${c.name}" ${c.type}`).join(", ");
  db.exec("BEGIN");
  try {
    db.exec(`CREATE TABLE "${tableName}" (${colDefs}) STRICT`);
    const placeholders = columns.map(() => "?").join(", ");
    const insert = db.prepare(`INSERT INTO "${tableName}" VALUES (${placeholders})`);
    for (const row of rows) {
      const values = columns.map(({ originalName: key, type }) => {
        const v = Object.hasOwn(row, key) ? row[key] : null;
        if (v == null) return null;
        if (typeof v === "object") return JSON.stringify(v);
        if (typeof v === "boolean") return v ? 1n : 0n;
        if (type === "ANY" && typeof v === "number" && Number.isSafeInteger(v)) return BigInt(v);
        return v as string | number;
      });
      insert.run(...values);
    }
    db.exec("COMMIT");
  } catch (error) {
    db.exec("ROLLBACK");
    throw error;
  }

  return table;
}

export function buildDb(
  tables: ReadonlyMap<string, Record<string, unknown>[]> | undefined,
  preview = false,
): { db: DatabaseSync; loaded: TableInfo[]; limited: Map<string, string> } {
  const db = new DatabaseSync(":memory:", { limits: { length: SQL_MAX_VALUE_BYTES } });
  const loaded: TableInfo[] = [];
  const limited = new Map<string, string>();
  for (const [name, rows] of tables ?? []) {
    if (rows.length === 0) continue;
    const limit = sqlSizeLimit(name, rows.length);
    if (limit) {
      limited.set(sanitizeName(name), limit);
      if (!preview) continue;
    }
    try {
      loaded.push(loadOne(db, name, limit ? rows.slice(0, MAX_SQL_TABLE_ROWS) : rows));
    } catch (error) {
      const reason = error instanceof Error ? error.message : String(error);
      limited.set(sanitizeName(name) || "data", `Table "${name}" could not be loaded for SQL: ${reason}. Select fewer columns or filter the data at the source.`);
    }
  }
  return { db, loaded, limited };
}

export function queryRows(db: DatabaseSync, sql: string, ...params: SQLInputValue[]) {
  const statement = db.prepare(sql);
  statement.setReadBigInts(true);
  return statement.iterate(...params).map((row) => {
    for (const key in row) {
      const value = row[key];
      if (typeof value === "bigint") {
        const number = Number(value);
        row[key] = Number.isSafeInteger(number) ? number : value.toString();
      }
    }
    return row;
  });
}

export function describeColumns(table: TableInfo, offset: number): string {
  const lines: string[] = [];
  let chars = 0;
  for (let i = offset; i < table.columns.length; i++) {
    const column = table.columns[i];
    const original = column.name === column.originalName ? "" : ` ← "${column.originalName}"`;
    const line = `  - "${column.name}"${original} (${column.type})`;
    if (chars + line.length > 2_000 && lines.length) {
      lines.push(`More columns: call peek_table with column_offset=${i}.`);
      break;
    }
    lines.push(line.length <= 2_000 ? line : `${line.slice(0, 2_000)}… [column label truncated]`);
    chars += line.length + 1;
  }
  return lines.join("\n");
}

export function tableNotFoundMessage(requested: string, loaded: TableInfo[]): string {
  if (loaded.length === 0) return NO_TABLES_LOADED_MESSAGE;
  const names = loaded.map((t) => `"${t.tableName}"`).join(", ");
  return `Table "${requested}" not loaded. Available: ${names}.${FETCH_MISSING_TABLE_HINT}`;
}

export function sqlQueryError(error: unknown, loaded: TableInfo[], limited: Map<string, string>): string {
  const message = error instanceof Error ? error.message : String(error);
  const missing = /^no such table: (?:main\.)?(.+)$/i.exec(message);
  const limit = missing && limited.get(missing[1].toLowerCase());
  return `SQL error: ${limit || message + "." + availableTablesHint(loaded)}`;
}
