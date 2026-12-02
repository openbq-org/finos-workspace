import { posix } from "node:path";
import * as cheerio from "cheerio";
import JSZip from "jszip";
import mammoth from "mammoth";
import { assertSafeZip } from "../../../../../src/lib/zip-guard.ts";
import { imageCandidates, stageImage } from "./embedded-visuals.ts";
import type { ExtractedPage } from "./extract.ts";
import { MAX_EXTRACTED_CHARS } from "./limits.ts";
import type { VisualCandidate } from "./pdf-visuals.ts";

async function part(zip: JSZip, path: string) {
  const file = zip.file(path);
  if (!file) throw new Error("Missing Office document part.");
  const xml = cheerio.load(await file.async("string"), { xmlMode: true });
  for (const node of xml("*")) if ("name" in node) node.name = node.name.slice(node.name.indexOf(":") + 1);
  return xml;
}

async function relationships(zip: JSZip, path: string) {
  const directory = posix.dirname(path);
  const file = posix.join(directory, "_rels", posix.basename(path) + ".rels");
  const targets = new Map<string, string>();
  if (!zip.file(file)) return targets;
  const xml = await part(zip, file);
  for (const node of xml("Relationship")) {
    const { Id, Target, TargetMode } = node.attribs;
    if (!Id || !Target || TargetMode === "External") continue;
    const target = Target.startsWith("/") ? Target.slice(1) : posix.join(directory, Target);
    targets.set(Id, target);
  }
  return targets;
}

function chartText(xml: cheerio.CheerioAPI): string {
  const lines: string[] = [];
  const title = (node: ReturnType<cheerio.CheerioAPI>) => node.find("t, pt > v").map((_, el) => xml(el).text()).get().join(" ");
  for (const el of xml("title")) {
    const label = title(xml(el));
    if (label) lines.push(label);
  }
  for (const el of xml("ser")) {
    const series = xml(el);
    const name = series.children("tx").find("v, t").first().text();
    lines.push([series.parent().prop("tagName"), name].filter(Boolean).join(" — "));
    const points = new Map<string, string[]>();
    for (const values of series.children("cat, val, xVal, yVal, bubbleSize")) {
      const data = xml(values);
      const ref = data.find("f").first().text();
      if (ref) lines.push(values.name + ": " + ref);
      const format = data.find("formatCode").first().text();
      if (format) lines.push(values.name + " format: " + format);
      for (const point of data.find("pt")) {
        const index = point.attribs.idx;
        const row = points.get(index) ?? [];
        row.push(values.name + ": " + xml(point).children("v").text());
        points.set(index, row);
      }
    }
    for (const row of points.values()) lines.push(row.join(", "));
  }
  return lines.join("\n");
}

export async function readOfficeFigures(format: "docx" | "xlsx", bytes: Uint8Array, dir?: string) {
  assertSafeZip(bytes);
  const zip = await JSZip.loadAsync(bytes);
  const pages: ExtractedPage[] = [];
  const visualCandidates: VisualCandidate[] = [];
  const failedVisualPages: number[] = [];
  let totalChars = 0;
  let ordinal = 0;
  function addText(text: string, figure?: number) {
    if (!text) return;
    totalChars += text.length;
    if (totalChars > MAX_EXTRACTED_CHARS) throw new Error(`The document exceeds the limit of ${MAX_EXTRACTED_CHARS} characters of text.`);
    pages.push(figure ? { text, figure } : { text });
  }
  async function readDrawings(path: string, name: string) {
    const xml = await part(zip, path);
    const targets = await relationships(zip, path);
    for (const el of xml("blip, svgBlip, imagedata, chart")) {
      const id = el.attribs["r:embed"] || el.attribs["r:id"];
      if (!id) continue;
      const figure = ++ordinal;
      try {
        const target = targets.get(id);
        if (!target || !zip.file(target)) throw new Error("Missing embedded figure.");
        const element = xml(el);
        const anchor = element.closest("oneCellAnchor, twoCellAnchor, absoluteAnchor, inline, anchor, pict");
        const shape = anchor.find("cNvPr, docPr").first();
        const p = element.closest("p");
        const cell = anchor.children("from");
        const row = cell.find("row").text();
        const col = cell.find("col").text();
        const context = [
          name, row && col && `Row ${Number(row) + 1}, column ${Number(col) + 1}`,
          shape.attr("name"), shape.attr("descr"), shape.attr("title"),
          p.prev("p").text().slice(-350), p.text().slice(0, 800), p.next("p").text().slice(0, 350),
        ].filter(Boolean).join("\n").slice(0, 2400);
        if (el.name === "chart") {
          const facts = chartText(await part(zip, target));
          if (!facts) throw new Error("Unreadable chart.");
          addText(`Figure ${figure}. ${context}\n${facts}`, figure);
        } else {
          const mime = target.toLowerCase().endsWith(".svg") ? "image/svg+xml" : "";
          const assets = await stageImage(await zip.file(target)!.async("nodebuffer"), mime, dir);
          visualCandidates.push(...imageCandidates(assets, figure, context));
          ordinal += assets.length - 1;
        }
      } catch (error) {
        if (totalChars > MAX_EXTRACTED_CHARS) throw error;
        failedVisualPages.push(figure);
      }
    }
  }
  if (format === "docx") {
    addText((await mammoth.extractRawText({ buffer: Buffer.from(bytes) })).value);
    const stories = Object.keys(zip.files).filter(path => /^word\/(?:header\d+|footer\d+|footnotes|endnotes)\.xml$/.test(path));
    for (const path of ["word/document.xml", ...stories.sort()]) await readDrawings(path, "");
  } else {
    const book = await part(zip, "xl/workbook.xml");
    const sheets = await relationships(zip, "xl/workbook.xml");
    let strings: string[] = [];
    if (zip.file("xl/sharedStrings.xml")) {
      const shared = await part(zip, "xl/sharedStrings.xml");
      strings = shared("si").map((_, el) => shared(el).find("t").text()).get();
    }
    for (const sheet of book("sheet")) {
      const path = sheets.get(sheet.attribs["r:id"]);
      if (!path) continue;
      const name = sheet.attribs.name;
      const xml = await part(zip, path);
      const drawings = await relationships(zip, path);
      const lines: string[] = [];
      let chars = 0;
      for (const row of xml("sheetData > row")) {
        const cells: string[] = [];
        for (const cell of xml(row).children("c")) {
          const item = xml(cell);
          const type = cell.attribs.t;
          const raw = item.children("v").text();
          const value = type === "s" ? strings[Number(raw)] : type === "inlineStr" ? item.find("t").text() : raw;
          const formula = item.children("f").text();
          if (!value && !formula) continue;
          cells.push([cell.attribs.r, value, formula && "=" + formula].filter(Boolean).join(" "));
        }
        if (cells.length) {
          const line = name + " | " + cells.join("\t");
          chars += line.length + 1;
          if (chars + totalChars > MAX_EXTRACTED_CHARS) throw new Error(`The document exceeds the limit of ${MAX_EXTRACTED_CHARS} characters of text.`);
          lines.push(line);
        }
      }
      if (lines.length) addText(`Worksheet ${name}\n${lines.join("\n")}`);
      for (const drawing of xml("drawing")) {
        const target = drawings.get(drawing.attribs["r:id"]);
        if (target) await readDrawings(target, "Worksheet " + name);
      }
    }
  }
  return { pages, totalChars, visualCandidates, failedVisualPages };
}
