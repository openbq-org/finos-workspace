import { getDocumentProxy } from "unpdf";
import { readOfficeFigures } from "./office-visuals.ts";
import { marked } from "marked";
import { imageCandidates, imageType, readHtmlFigures, stageImage } from "./embedded-visuals.ts";
import type { UploadedDocumentFormat } from "../../../../../src/protocol/types.ts";
import { getLogger } from "../../../lib/logger.ts";
import { MAX_EXTRACTED_CHARS } from "./limits.ts";
import { inspectPdfVisuals, type PdfVisuals } from "./pdf-visuals.ts";

const logger = getLogger(["mcp", "documents", "extract"]);

export interface ExtractedPage {
  page?: number;
  figure?: number;
  text: string;
}

interface ExtractResult extends Partial<PdfVisuals> {
  pages: ExtractedPage[];
  totalChars: number;
}

export async function extractDocument(
  format: UploadedDocumentFormat,
  bytes: Uint8Array,
  options: { skipVisualInspection?: boolean; assetDir?: string } = {},
): Promise<ExtractResult> {
  const result = await extractByFormat(format, bytes, options.assetDir);
  checkTextLength(result.totalChars);
  if (format === "pdf" && !options.skipVisualInspection) {
    return { ...result, ...await inspectPdfVisuals(bytes, result.pages) };
  }
  return result;
}

function checkTextLength(chars: number): void {
  if (chars > MAX_EXTRACTED_CHARS) {
    throw new Error(`The document exceeds the limit of ${MAX_EXTRACTED_CHARS} characters of text.`);
  }
}

async function extractByFormat(
  format: UploadedDocumentFormat,
  bytes: Uint8Array,
  assetDir?: string,
): Promise<ExtractResult> {
  switch (format) {
    case "pdf":
      return extractPdf(Uint8Array.from(bytes));
    case "docx":
    case "xlsx":
      return readOfficeFigures(format, bytes, assetDir);
    case "svg": {
      const source = await readHtmlFigures(Buffer.from(bytes).toString("utf8"), assetDir, true);
      if (!source.visualCandidates.length) throw new Error("The SVG image could not be read.");
      return source;
    }
    case "html":
      return readHtmlFigures(Buffer.from(bytes).toString("utf8"), assetDir);
    case "png":
    case "jpeg":
    case "webp":
    case "gif": {
      const data = Buffer.from(bytes);
      const declared = "image/" + format;
      if (imageType(data, declared) !== declared) throw new Error("The image does not match its declared format.");
      return { pages: [], totalChars: 0, visualCandidates: imageCandidates(await stageImage(data, declared, assetDir), 1, "") };
    }
    case "md": {
      const text = Buffer.from(bytes).toString("utf8");
      if (/data:image\/|<svg\b/i.test(text)) return readHtmlFigures(marked.parse(text, { async: false }), assetDir);
      return { pages: [{ text }], totalChars: text.length };
    }
    case "txt":
      return extractText_(bytes);
    default: {
      const exhaustive: never = format;
      throw new Error(`Unsupported document format: ${exhaustive as string}`);
    }
  }
}

async function extractPdf(bytes: Uint8Array): Promise<ExtractResult> {
  const pdf = await getDocumentProxy(bytes);
  try {
    const pages: ExtractedPage[] = [];
    let totalChars = 0;
    for (let number = 1; number <= pdf.numPages; number++) {
      const page = await pdf.getPage(number);
      const { items } = await page.getTextContent();
      const parts: string[] = [];
      for (const item of items) {
        if (!("str" in item)) continue;
        const part = item.hasEOL ? item.str + "\n" : item.str;
        totalChars += part.length;
        checkTextLength(totalChars);
        parts.push(part);
      }
      pages.push({ page: number, text: parts.join("") });
      page.cleanup();
    }
    logger.debug("PDF extracted", { pages: pages.length, totalChars });
    return { pages, totalChars };
  } finally {
    await pdf.loadingTask.destroy();
  }
}

function extractText_(bytes: Uint8Array): ExtractResult {
  const text = new TextDecoder("utf-8", { fatal: false }).decode(bytes);
  return { pages: [{ text }], totalChars: text.length };
}
