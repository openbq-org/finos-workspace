import { readFile } from "node:fs/promises";
import { serveOnce } from "../../../../../src/lib/isolate-child.ts";
import { chunkDocument, type DocChunk } from "./chunk.ts";
import { renderFigures } from "./embedded-visuals.ts";
import { extractDocument } from "./extract.ts";
import { MAX_CHUNKS_PER_DOC, MAX_EXTRACTED_CHARS } from "./limits.ts";
import { renderPdfPages, type PdfVisuals, type VisualCandidate } from "./pdf-visuals.ts";
import type { UploadedDocumentFormat } from "../../../../../src/protocol/types.ts";

export interface IngestChildInput {
  id: string;
  format: UploadedDocumentFormat;
  base64: string;
  assetDir?: string;
  skipVisualInspection?: boolean;
  figuresOnly?: boolean;
}

export interface IngestChildOutput extends Partial<PdfVisuals> {
  chunks: DocChunk[];
  totalChars: number;
}

export interface RenderBatchInput {
  filePath?: string;
  assetDir: string;
  renderPages: VisualCandidate[];
}

export type { RenderBatchOutput } from "./pdf-visuals.ts";

async function readAndChunk(input: IngestChildInput): Promise<IngestChildOutput> {
  const source = await extractDocument(
    input.format, Buffer.from(input.base64, "base64"), input,
  );
  const { visualCandidates, failedVisualPages } = source;
  const includeContext = input.figuresOnly || ["docx", "xlsx", "html", "md"].includes(input.format);
  const contexts = includeContext ? (visualCandidates ?? []).flatMap(({ page, context }) => context ? [{ figure: page, text: context }] : []) : [];
  const pages = input.figuresOnly ? contexts : [...source.pages, ...contexts];
  const totalChars = pages.reduce((sum, page) => sum + page.text.length, 0);
  if (totalChars > MAX_EXTRACTED_CHARS) throw new Error(`The extracted text exceeds ${MAX_EXTRACTED_CHARS} characters.`);
  if (!input.figuresOnly && totalChars === 0 && !visualCandidates?.length && !failedVisualPages?.length) {
    throw new Error("it has no text to search");
  }
  const chunks = chunkDocument(input.id, pages);
  if (chunks.length > MAX_CHUNKS_PER_DOC) {
    throw new Error(`it is too long to search: ${chunks.length} passages, and the most for one document is ${MAX_CHUNKS_PER_DOC}`);
  }
  return { chunks, totalChars, visualCandidates, failedVisualPages };
}

if (import.meta.main) await serveOnce(async (input: IngestChildInput | RenderBatchInput) => {
  if (!("renderPages" in input)) return readAndChunk(input);
  if (input.filePath) return renderPdfPages(await readFile(input.filePath), input.renderPages);
  return renderFigures(input.assetDir, input.renderPages);
});
