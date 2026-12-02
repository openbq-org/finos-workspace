import ExcelJS from "exceljs";
import { Readable } from "node:stream";
import { assertSafeZip } from "../lib/zip-guard.ts";
import { MAX_SQL_TABLE_ROWS } from "../sql/loader.ts";

const MAX_SHEET_ROWS = 100_000;
const MAX_SHEET_COLUMNS = 200;

type SheetValue = string | number | boolean | null;

function sheetValue(value: ExcelJS.CellValue | undefined): SheetValue {
  if (value === null || value === undefined) return null;
  if (typeof value === "number" || typeof value === "string" || typeof value === "boolean") return value;
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.toISOString();
  if ("richText" in value) return value.richText.map((part) => part.text).join("");
  if ("formula" in value || "sharedFormula" in value) return sheetValue((value as { result?: ExcelJS.CellValue }).result);
  if ("text" in value) return sheetValue(value.text as ExcelJS.CellValue);
  if ("error" in value) return null;
  return null;
}

function csvValue(value: string): string | number {
  if (value.length === 0 || value.length > 32) return value;
  const number = Number(value);
  const canonical = value.includes(".") ? value.replace(/0+$/, "").replace(/\.$/, "") : value;
  return Number.isFinite(number) && (!Number.isInteger(number) || Number.isSafeInteger(number)) && String(number) === canonical
    ? number
    : value;
}

export async function csvToJsonText(csv: string): Promise<string> {
  const workbook = new ExcelJS.Workbook();
  const sheet = await workbook.csv.read(Readable.from([csv]), {
    map: (value: string) => value,
    parserOptions: { ignoreEmpty: true, maxRows: MAX_SQL_TABLE_ROWS + 2 },
  });
  if (sheet.rowCount > MAX_SQL_TABLE_ROWS + 1) throw new Error(`CSV exceeds the ${MAX_SQL_TABLE_ROWS} data row limit. Filter or aggregate the source.`);
  return sheetRows(sheet, true);
}

export async function xlsxToJsonText(buf: Buffer): Promise<string> {
  assertSafeZip(buf);
  const workbook = new ExcelJS.Workbook();
  await workbook.xlsx.load(buf as unknown as Parameters<typeof workbook.xlsx.load>[0]);
  const sheet = workbook.worksheets[0];
  if (!sheet || sheet.rowCount < 1) return "[]";
  if (sheet.rowCount > MAX_SHEET_ROWS + 1 || sheet.columnCount > MAX_SHEET_COLUMNS) {
    throw new Error(`First worksheet exceeds ${MAX_SHEET_ROWS} data rows or ${MAX_SHEET_COLUMNS} columns. Filter or aggregate the sheet.`);
  }
  return sheetRows(sheet, false);
}

function sheetRows(sheet: ExcelJS.Worksheet, csv: boolean): string {
  const width = sheet.columnCount;
  const headings: string[] = [];
  const used = new Set<string>();
  for (let col = 1; col <= width; col++) {
    const heading = sheetValue(sheet.getRow(1).getCell(col).value);
    const base = heading === null || heading === "" ? `column_${col}` : String(heading);
    let name = base;
    for (let n = 1; used.has(name); n++) name = `${base}_${n}`;
    used.add(name);
    headings.push(name);
  }

  const rows: Record<string, SheetValue>[] = [];
  const last = sheet.rowCount;
  for (let r = 2; r <= last; r++) {
    const row = sheet.getRow(r);
    const out: Record<string, SheetValue> = Object.create(null);
    let any = false;
    for (let col = 1; col <= width; col++) {
      const value = sheetValue(row.getCell(col).value);
      if (value !== null && value !== "") any = true;
      out[headings[col - 1]] = csv && typeof value === "string" ? csvValue(value) : value ?? (csv ? "" : null);
    }
    if (any) rows.push(out);
  }
  return JSON.stringify(rows);
}
