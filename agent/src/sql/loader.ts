export function sanitizeName(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9_]/g, "_")
    .replace(/^(\d)/, "col_$1")
    .toLowerCase();
}

export const MAX_SQL_TABLE_ROWS = 200_000;

export function sqlSizeLimit(name: string, rows: number): string | undefined {
  if (rows <= MAX_SQL_TABLE_ROWS) return undefined;
  return `Table "${name}" has ${rows} source rows and exceeds the ${MAX_SQL_TABLE_ROWS} row limit. 0 rows loaded for SQL. Filter or aggregate at the source.`;
}

export interface TableInfo {
  tableName: string;
  columns: { name: string; originalName: string; type: string }[];
  rowCount: number;
}

export function analyzeTable(
  name: string,
  rows: Record<string, unknown>[],
): TableInfo {
  const types = new Map<string, string | null>();
  for (const row of rows) {
    for (const key in row) {
      if (!Object.hasOwn(row, key)) continue;
      const previous = types.get(key);
      if (previous === "ANY") continue;
      const value = row[key];
      let type: string | null = null;
      if (typeof value === "number") type = Number.isSafeInteger(value) ? "INTEGER" : "REAL";
      else if (typeof value === "boolean") type = "INTEGER";
      else if (value != null) type = "TEXT";
      if (!previous) types.set(key, type);
      else if (type && type !== previous) types.set(key, type === "TEXT" || previous === "TEXT" ? "ANY" : "REAL");
    }
  }
  const used = new Set<string>();
  const suffixes = new Map<string, number>();
  const columns = Array.from(types, ([originalName, type]) => {
    const base = sanitizeName(originalName) || "column";
    let name = base;
    let suffix = suffixes.get(base) ?? 1;
    while (used.has(name)) name = `${base}_${++suffix}`;
    suffixes.set(base, suffix);
    used.add(name);
    return { name, originalName, type: type ?? "TEXT" };
  });
  return { tableName: sanitizeName(name) || "data", columns, rowCount: rows.length };
}
