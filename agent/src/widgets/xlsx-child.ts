import { serveOnce } from "../lib/isolate-child.ts";
import { csvToJsonText, xlsxToJsonText } from "./xlsx.ts";

export type SheetInput = { base64: string } | { csv: string };

if (import.meta.main) {
  await serveOnce((input: SheetInput) =>
    "csv" in input ? csvToJsonText(input.csv) : xlsxToJsonText(Buffer.from(input.base64, "base64")),
  );
}
