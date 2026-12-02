import { boundedJson } from "../lib/bounded-json.ts";

export const SQL_PREVIEW_CHARS = 8_000;

export function jsonPreview(items: Iterable<unknown>, maxItems: number, maxChars: number) {
  const entries: string[] = [];
  let remaining = maxChars - 2;
  let total = 0;
  for (const item of items) {
    total++;
    if (entries.length >= maxItems || remaining <= 0) continue;
    const separator = entries.length ? 2 : 0;
    const entry = boundedJson(item, remaining - separator, 1);
    if (entry === undefined) {
      remaining = 0;
      continue;
    }
    entries.push(entry);
    remaining -= entry.length + separator;
  }
  return { json: `[${entries.join(",\n")}]`, shown: entries.length, total };
}
