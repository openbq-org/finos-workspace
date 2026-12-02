import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as cheerio from "cheerio";
import type { ImageMediaType, PdfVisuals, RenderBatchOutput, VisualCandidate } from "./pdf-visuals.ts";

type SourceType = ImageMediaType | "image/svg+xml";
interface VisualAsset {
  sourceType: SourceType;
  sourceKey: string;
}

export function imageType(bytes: Buffer, declared: string): SourceType | undefined {
  if (bytes.length >= 24 && bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])) && bytes.toString("ascii", 12, 16) === "IHDR") return "image/png";
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if (bytes.length >= 13 && ["GIF87a", "GIF89a"].includes(bytes.toString("ascii", 0, 6))) return "image/gif";
  if (bytes.toString("ascii", 0, 4) === "RIFF" && bytes.toString("ascii", 8, 12) === "WEBP") return "image/webp";
  if (declared.toLowerCase() === "image/svg+xml" && bytes.length) return "image/svg+xml";
}

async function stageAsset(bytes: Buffer, sourceType: SourceType, dir?: string): Promise<VisualAsset> {
  const sourceKey = createHash("sha256").update(bytes).digest("hex");
  if (dir) {
    try {
      await writeFile(join(dir, sourceKey), bytes, { mode: 0o600, flag: "wx" });
    } catch (error) {
      if (!(error instanceof Error && "code" in error && error.code === "EEXIST")) throw error;
    }
  }
  return { sourceType, sourceKey };
}

export async function stageImage(bytes: Buffer, declared: string, dir?: string): Promise<VisualAsset[]> {
  const sourceType = imageType(bytes, declared);
  if (!sourceType) throw new Error("Unsupported or invalid embedded image.");
  if (sourceType !== "image/gif" && sourceType !== "image/webp") return [await stageAsset(bytes, sourceType, dir)];
  const { rasterFrames } = await import("./raster-frames.ts");
  const assets: VisualAsset[] = [];
  for (const png of rasterFrames(bytes, sourceType)) assets.push(await stageAsset(png, "image/png", dir));
  return assets;
}

export function imageCandidates(assets: VisualAsset[], start: number, source: string): VisualCandidate[] {
  return assets.map((asset, i) => ({
    ...asset, page: start + i,
    context: [source, assets.length > 1 && `Animation frame ${i + 1} of ${assets.length}`].filter(Boolean).join("\n"),
  }));
}

async function stageDataUri(src: string, dir?: string): Promise<VisualAsset[]> {
  const comma = src.indexOf(",");
  if (comma < 5) throw new Error("Invalid image URI.");
  const [mime, ...options] = src.slice(5, comma).toLowerCase().split(";");
  const content = src.slice(comma + 1);
  const bytes = options.includes("base64") ? Buffer.from(content, "base64") : Buffer.from(decodeURIComponent(content));
  return stageImage(bytes, mime, dir);
}

function withoutImagePayloads(text: string): string {
  return text.replace(/data:image\/[\w.+-]+(?:;[\w.=+-]+)*?;base64,[\da-z+/_=-]+/gi, "[embedded image]");
}

export async function readHtmlFigures(html: string, dir?: string, standaloneSvg = false) {
  const $ = cheerio.load(html);
  if (standaloneSvg && !$("body").children().first().is("svg")) throw new Error("The file is not an SVG image.");
  $("script, noscript, template").remove();
  const documentStyles = $("style").filter((_, el) => !$(el).parents("svg").length).text();
  const visuals: PdfVisuals = { visualCandidates: [], failedVisualPages: [] };
  let ordinal = 0;
  for (const el of $("svg, img").toArray()) {
    const item = $(el);
    if (item.parents("svg").length) continue;
    const src = item.attr("src") ?? "";
    const svg = el.name === "svg";
    if (!svg && !/^data:image\//i.test(src)) continue;
    const page = ++ordinal;
    try {
      let assets: VisualAsset[];
      if (svg) {
        const image = item.clone().attr("xmlns", "http://www.w3.org/2000/svg");
        if (documentStyles) image.prepend($("<style>").text(documentStyles));
        assets = await stageImage(Buffer.from($.xml(image)), "image/svg+xml", dir);
      } else {
        assets = await stageDataUri(src, dir);
      }
      const parent = item.closest("figure, p");
      const block = parent.length ? parent : item;
      const context = [...new Set([
        item.attr("alt"), item.attr("title"), item.attr("aria-label"),
        block.find("figcaption").text(), svg ? item.find("title, desc, text").map((_, node) => $(node).text()).get().join(" ") : "",
        block.text().trim().slice(0, 800), block.prev().text().trim().slice(-350), block.next().text().trim().slice(0, 350),
      ].map(s => s && withoutImagePayloads(s).trim().slice(0, 1600)).filter(Boolean))].join("\n");
      visuals.visualCandidates.push(...imageCandidates(assets, page, context));
      ordinal += assets.length - 1;
    } catch {
      visuals.failedVisualPages.push(page);
    }
  }
  $("style").remove();
  $("img").each((_, node) => { $(node).replaceWith($("<span>").text($(node).attr("alt") ?? "")); });
  $("br").replaceWith("\n");
  $("p, li, h1, h2, h3, h4, h5, h6, tr, section, figcaption").append("\n\n");
  const text = withoutImagePayloads($("body").text().trim() || $.root().text().trim());
  return { pages: [{ text }], totalChars: text.length, ...visuals };
}

let svgRuntime: Promise<{ Resvg: typeof import("@resvg/resvg-wasm").Resvg; font: Buffer }> | undefined;

async function rasterizeSvg(bytes: Buffer): Promise<Buffer> {
  svgRuntime ??= (async () => {
    const { Resvg, initWasm } = await import("@resvg/resvg-wasm");
    const [wasm, font] = await Promise.all([
      readFile(new URL(import.meta.resolve("@resvg/resvg-wasm/index_bg.wasm"))),
      readFile(new URL("../../../../assets/LiberationSans-Regular.ttf", import.meta.url)),
    ]);
    await initWasm(wasm);
    return { Resvg, font };
  })();
  const { Resvg, font } = await svgRuntime;
  const options = { font: { fontBuffers: [font], defaultFontFamily: "Liberation Sans", sansSerifFamily: "Liberation Sans" } };
  let svg = new Resvg(bytes, options);
  try {
    const edge = Math.max(svg.width, svg.height);
    if (!Number.isFinite(edge) || edge <= 0) throw new Error("Invalid SVG dimensions.");
    if (edge > 1800) {
      const mode = svg.width >= svg.height ? "width" : "height";
      const resized = new Resvg(bytes, { ...options, fitTo: { mode, value: 1800 } });
      svg.free();
      svg = resized;
    }
    const rendered = svg.render();
    try {
      return Buffer.from(rendered.asPng());
    } finally {
      rendered.free();
    }
  } finally {
    svg.free();
  }
}

export async function renderFigures(dir: string, candidates: VisualCandidate[]): Promise<RenderBatchOutput> {
  const result: RenderBatchOutput = { visualPages: [], failedVisualPages: [] };
  for (const candidate of candidates) {
    try {
      if (!candidate.sourceKey || !candidate.sourceType) throw new Error("Missing embedded image.");
      const bytes = await readFile(join(dir, candidate.sourceKey));
      const svg = candidate.sourceType === "image/svg+xml";
      const image = svg ? await rasterizeSvg(bytes) : bytes;
      result.visualPages.push({
        ...candidate, imageBase64: image.toString("base64"), mediaType: candidate.sourceType === "image/svg+xml" ? "image/png" : candidate.sourceType,
      });
    } catch {
      result.failedVisualPages.push(candidate.page);
    }
  }
  return result;
}
