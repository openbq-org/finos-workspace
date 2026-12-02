import type { PDFiumDocument, PDFiumPage } from "@hyzyla/pdfium";
import { encode } from "jpeg-js";
import type { ExtractedPage } from "./extract.ts";

const MAX_IMAGE_EDGE = 1_800;

export type ImageMediaType = "image/png" | "image/jpeg" | "image/webp" | "image/gif";

export interface VisualCandidate {
  sourceKey?: string;
  sourceType?: ImageMediaType | "image/svg+xml";
  page: number;
  context: string;
}

export interface VisualPage extends VisualCandidate {
  imageBase64: string;
  mediaType: ImageMediaType;
}

export interface PdfVisuals {
  visualCandidates: VisualCandidate[];
  failedVisualPages: number[];
}

export interface RenderBatchOutput {
  visualPages: VisualPage[];
  failedVisualPages: number[];
}

function pageContext(pages: ExtractedPage[], index: number): string {
  const current = pages[index].text.trim();
  const excerpt = current.length <= 2_400 ? current : current.slice(0, 1_400) + "\n…\n" + current.slice(-1_000);
  const before = pages[index - 1]?.text.trim().slice(-350);
  const after = pages[index + 1]?.text.trim().slice(0, 350);
  return [
    before && `Previous page ${index}: ${before}`,
    excerpt && `Page ${index + 1}: ${excerpt}`,
    after && `Next page ${index + 2}: ${after}`,
  ].filter(Boolean).join("\n");
}

function hasVisualContent(page: PDFiumPage, text: string): boolean {
  if (!text.trim()) return page.getObjectCount() > 0;
  for (const object of page.objects()) {
    if (object.type !== "text") return true;
  }
  return false;
}

async function withPdf<T>(bytes: Uint8Array, read: (document: PDFiumDocument) => Promise<T> | T): Promise<T> {
  const { PDFiumLibrary } = await import("@hyzyla/pdfium");
  const library = await PDFiumLibrary.init();
  let document: PDFiumDocument | undefined;
  try {
    document = await library.loadDocument(bytes);
    return await read(document);
  } finally {
    document?.destroy();
    library.destroy();
  }
}

export async function inspectPdfVisuals(bytes: Uint8Array, pages: ExtractedPage[]): Promise<PdfVisuals> {
  const visualCandidates: VisualCandidate[] = [];
  const failedVisualPages: number[] = [];
  try {
    await withPdf(bytes, (document) => {
      for (const [index, native] of pages.entries()) {
        let page: PDFiumPage | undefined;
        try {
          page = document.getPage(index);
          if (hasVisualContent(page, native.text)) {
            visualCandidates.push({ page: index + 1, context: pageContext(pages, index) });
          }
        } catch {
          failedVisualPages.push(index + 1);
        } finally {
          page?.close();
        }
      }
    });
    return { visualCandidates, failedVisualPages };
  } catch {
    return { visualCandidates: [], failedVisualPages: pages.map((_, index) => index + 1) };
  }
}

async function renderJpeg(page: PDFiumPage): Promise<Buffer> {
  const { originalWidth, originalHeight } = page.getOriginalSize();
  if (![originalWidth, originalHeight].every(value => Number.isFinite(value) && value > 0)) {
    throw new Error("Invalid page dimensions");
  }
  const scale = Math.min(3, MAX_IMAGE_EDGE / Math.max(originalWidth, originalHeight));
  const bitmap = await page.render({
    width: Math.max(1, Math.round(originalWidth * scale)),
    height: Math.max(1, Math.round(originalHeight * scale)),
    colorSpace: "RGBA",
  });
  return encode(bitmap, 82).data;
}

export async function renderPdfPages(bytes: Uint8Array, candidates: VisualCandidate[]): Promise<RenderBatchOutput> {
  const visualPages: VisualPage[] = [];
  const failedVisualPages: number[] = [];
  try {
    await withPdf(bytes, async (document) => {
      for (const candidate of candidates) {
        let page: PDFiumPage | undefined;
        try {
          page = document.getPage(candidate.page - 1);
          const jpeg = await renderJpeg(page);
          visualPages.push({ ...candidate, imageBase64: jpeg.toString("base64"), mediaType: "image/jpeg" });
        } catch {
          failedVisualPages.push(candidate.page);
        } finally {
          page?.close();
        }
      }
    });
    return { visualPages, failedVisualPages };
  } catch {
    return { visualPages: [], failedVisualPages: candidates.map(candidate => candidate.page) };
  }
}
