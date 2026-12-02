import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { IsolationError, runInChild } from "../../../../../src/lib/isolate.ts";
import { visionModelId } from "./vision.ts";
import { getLogger } from "../../../lib/logger.ts";
import type { DocChunk } from "./chunk.ts";
import { modelProfile, type DocumentCheckpoint, type PageEmbedding, type SavedVisualPage } from "./document-index.ts";
import type { ExtractedPage } from "./extract.ts";
import type { IngestChildInput, IngestChildOutput, RenderBatchInput, RenderBatchOutput } from "./ingest-child.ts";
import type { VisualCandidate } from "./pdf-visuals.ts";
import { INGEST_TIMEOUT_MS, MAX_CHUNKS_PER_DOC, MAX_EXTRACTED_CHARS } from "./limits.ts";
import { embedPageImage, imageEmbeddingModelId, imageEmbeddingProblem } from "./image-embeddings.ts";

type VisualProcessingCheckpoint = Pick<DocumentCheckpoint, "getPages" | "setPage"> &
  Partial<Pick<DocumentCheckpoint, "getPageEmbeddings" | "embedPage">>;

const logger = getLogger(["mcp", "documents", "ingest"]);
const CHILD = new URL("./ingest-child.ts", import.meta.url).pathname;
const CHUNK_CHILD = new URL("./chunk.ts", import.meta.url).pathname;

interface IngestResult {
  chunks: DocChunk[];
  totalChars: number;
  warnings?: string[];
  retryable?: boolean;
  pageEmbeddings?: PageEmbedding[];
  imageEmbeddingProfile?: string;
}

type BeforeVision = (pages: number, indexEntries: number) => void;

export function documentVisionProfile(format = "pdf"): string {
  const prefix = format === "pdf" ? "pdf-visual-v2:" : format + "-figures-v1:";
  return prefix + modelProfile(visionModelId());
}

export function documentExtractionProfile(format: string): string {
  if (format === "txt") return "native-v1";
  const visualProfile = documentVisionProfile(format);
  return imageEmbeddingModelId() ? visualProfile + ":" + modelProfile(imageEmbeddingModelId()) : visualProfile;
}

function pageRanges(pages: number[]): string {
  const sorted = pages.toSorted((a, b) => a - b);
  const ranges: string[] = [];
  for (let i = 0; i < sorted.length;) {
    const first = sorted[i++];
    let last = first;
    while (i < sorted.length && sorted[i] === last + 1) last = sorted[i++];
    ranges.push(first === last ? String(first) : `${first}–${last}`);
    if (ranges.length === 8 && i < sorted.length) return `${ranges.join(", ")} and ${sorted.length - i} more`;
  }
  return ranges.join(", ");
}

interface PageIssue {
  failed: number[];
  incomplete: number[];
  retryLimited: number[];
}

async function* renderVisualBatches(
  input: IngestChildInput,
  pending: VisualCandidate[],
  signal?: AbortSignal,
): AsyncGenerator<RenderBatchOutput> {
  signal?.throwIfAborted();
  if (!input.assetDir) throw new Error("Missing visual asset directory.");
  const filePath = input.format === "pdf" ? join(input.assetDir, "source.pdf") : undefined;
  if (filePath) await writeFile(filePath, input.base64, { encoding: "base64", mode: 0o600, signal });
  const batchSize = input.format === "pdf" ? 2 : 1;
  for (let i = 0; i < pending.length; i += batchSize) {
    signal?.throwIfAborted();
    const renderPages = pending.slice(i, i + batchSize);
    const figure = renderPages[0];
    let batch: RenderBatchOutput;
    try {
      if (renderPages.length === 1 && figure.sourceKey && /^[a-f0-9]{64}$/.test(figure.sourceKey) && (figure.sourceType === "image/png" || figure.sourceType === "image/jpeg")) {
        const imageBase64 = await readFile(join(input.assetDir, figure.sourceKey), { encoding: "base64", signal });
        batch = { visualPages: [{ ...figure, imageBase64, mediaType: figure.sourceType }], failedVisualPages: [] };
      } else batch = await runInChild<RenderBatchInput, RenderBatchOutput>(
        CHILD, { filePath, assetDir: input.assetDir, renderPages }, { timeoutMs: INGEST_TIMEOUT_MS, label: "document render", logger },
      );
    } catch (error) {
      if (error instanceof IsolationError && error.kind === "busy") throw error;
      batch = { visualPages: [], failedVisualPages: renderPages.map(p => p.page) };
    }
    signal?.throwIfAborted();
    yield batch;
  }
}

async function extractVisualEvidence(
  input: IngestChildInput,
  native: IngestChildOutput,
  modelId: string,
  result: IngestResult,
  warnings: string[],
  beforeVision?: BeforeVision,
  checkpoint?: VisualProcessingCheckpoint,
  signal?: AbortSignal,
): Promise<void> {
  const candidates = native.visualCandidates ?? [];
  if (!candidates.length) return;
  const locations = input.format === "pdf" ? "PDF pages" : "figures";
  const imageModel = imageEmbeddingModelId();
  if (imageModel && candidates.length > MAX_CHUNKS_PER_DOC) throw new Error(`The image index exceeds ${MAX_CHUNKS_PER_DOC} vectors.`);
  if (!modelId && !imageModel) {
    warnings.push(`Visual extraction is disabled. ${locations} ${pageRanges(candidates.map(p => p.page))} contain graphics or scans. Set AGENT_VISION_MODEL for transcription or AGENT_IMAGE_EMBED_MODEL for direct image search.`);
    return;
  }

  const saved = modelId ? await checkpoint?.getPages() ?? new Map<number, SavedVisualPage>() : new Map<number, SavedVisualPage>();
  const imageProfile = modelProfile(imageModel);
  const pageProfile = (input.format === "pdf" ? "jpeg-v2:" : input.format + "-figures-v1:") + imageProfile;
  const images = (imageModel ? await checkpoint?.getPageEmbeddings?.(candidates.map(p => p.page), pageProfile) : undefined) ?? new Map<number, number[]>();
  const issues: PageIssue = { failed: [], incomplete: [], retryLimited: [] };
  const renderFailures: number[] = [];
  const imageFailures: number[] = [];
  const imageProblem = imageModel && imageEmbeddingProblem();
  const indexEntries = native.chunks.length + (imageModel && !imageProblem ? candidates.length : images.size);
  const charge = (count: number) => beforeVision?.(count, indexEntries);
  if (imageProblem) {
    warnings.push(imageProblem);
    result.retryable = true;
  }
  let readBatch: Awaited<ReturnType<typeof import("./vision.ts").createVisualReader>> | undefined;
  if (modelId && candidates.some(p => !saved.has(p.page))) {
    const { createVisualReader } = await import("./vision.ts");
    try {
      readBatch = await createVisualReader(modelId);
    } catch {
      warnings.push("The configured vision model is unavailable. Check AGENT_VISION_MODEL and its provider credentials.");
      result.retryable = true;
    }
  }
  const pending = candidates.filter(({ page }) => (readBatch && !saved.has(page)) || (imageModel && !imageProblem && !images.has(page)));
  if (pending.length) {
    for await (const batch of renderVisualBatches(input, pending, signal)) {
      renderFailures.push(...batch.failedVisualPages);
      if (imageModel && !imageProblem) {
        const missing = batch.visualPages.filter(p => !images.has(p.page));
        if (missing.length) charge(missing.length);
        await Promise.all(missing.map(async (page) => {
          try {
            const build = () => embedPageImage(page, signal);
            const vector = checkpoint?.embedPage ? await checkpoint.embedPage(page.page, pageProfile, build) : await build();
            images.set(page.page, vector);
          } catch {
            imageFailures.push(page.page);
          }
        }));
        signal?.throwIfAborted();
      }
      if (readBatch) {
        await readBatch(batch.visualPages.filter(page => !saved.has(page.page)), charge, async (page, { issue, ...outcome }) => {
          saved.set(page, outcome);
          if (issue) issues[issue].push(page);
          else await checkpoint?.setPage(page, outcome);
        }, signal);
      }
    }
  }
  if (images.size) {
    result.imageEmbeddingProfile = imageProfile;
    result.pageEmbeddings = candidates.flatMap(({ page, context }) => {
      const embedding = images.get(page);
      return embedding ? [{ page, context, embedding }] : [];
    });
  }
  if (imageFailures.length) {
    warnings.push(`The image embedding provider could not index ${locations} ${pageRanges(imageFailures)}.`);
    result.retryable = true;
  }

  if (renderFailures.length) warnings.push(`The server could not render ${locations} ${pageRanges(renderFailures)}.`);
  if (issues.failed.length) warnings.push(`The vision provider could not read ${locations} ${pageRanges(issues.failed)}.`);
  if (issues.incomplete.length) warnings.push(`Visual evidence reached its output limit on ${locations} ${pageRanges(issues.incomplete)}.`);
  if (issues.retryLimited.length) warnings.push(`The document processing allowance prevented a retry on ${locations} ${pageRanges(issues.retryLimited)}.`);
  if (renderFailures.length || issues.failed.length || issues.incomplete.length || issues.retryLimited.length) result.retryable = true;

  const evidence: ExtractedPage[] = [];
  const unreadable: number[] = [];
  for (const { page } of candidates) {
    const outcome = saved.get(page);
    if (outcome?.unreadable) unreadable.push(page);
    if (outcome?.text) {
      result.totalChars += outcome.text.length;
      if (result.totalChars > MAX_EXTRACTED_CHARS) throw new Error(`The extracted text exceeds ${MAX_EXTRACTED_CHARS} characters.`);
      evidence.push({ ...(input.format === "pdf" ? { page } : { figure: page }), text: outcome.text });
    }
  }
  if (unreadable.length) warnings.push(`The vision model reported illegible content on ${locations} ${pageRanges(unreadable)}.`);
  if (evidence.length) {
    signal?.throwIfAborted();
    const extra = await runInChild<{ id: string; pages: ExtractedPage[]; startIndex: number }, DocChunk[]>(
      CHUNK_CHILD, { id: input.id, pages: evidence, startIndex: native.chunks.length }, { timeoutMs: INGEST_TIMEOUT_MS, label: "document chunk", logger },
    );
    if (native.chunks.length + extra.length > MAX_CHUNKS_PER_DOC) throw new Error(`The extracted document exceeds ${MAX_CHUNKS_PER_DOC} passages.`);
    for (const chunk of extra) chunk.kind = "visual";
    result.chunks = [...native.chunks, ...extra];
  }
}

async function readSource(
  input: IngestChildInput,
  beforeVision?: BeforeVision,
  checkpoint?: VisualProcessingCheckpoint,
  signal?: AbortSignal,
): Promise<IngestResult> {
  signal?.throwIfAborted();
  const read = (request: IngestChildInput, timeoutMs: number) =>
    runInChild<IngestChildInput, IngestChildOutput>(CHILD, request, { timeoutMs, label: "document read", logger });
  let parsed: IngestChildOutput;
  try {
    parsed = await read(input, INGEST_TIMEOUT_MS);
  } catch (error) {
    signal?.throwIfAborted();
    if (!(error instanceof IsolationError)) throw error;
    if (error.kind === "busy") throw new Error("the server is busy reading other documents: try again in a moment");
    if (input.format === "pdf") {
      const { chunks, totalChars } = await read({ ...input, skipVisualInspection: true }, 12_000);
      return { chunks, totalChars, warnings: ["The server could not inspect the PDF's visual content. The index covers native text only."], retryable: true };
    }
    if (error.kind === "timeout") throw new Error("it took too long to read and was stopped");
    throw new Error("it could not be read");
  }
  signal?.throwIfAborted();
  const result: IngestResult = { chunks: parsed.chunks, totalChars: parsed.totalChars };
  const warnings: string[] = [];
  if (parsed.failedVisualPages?.length) {
    const locations = input.format === "pdf" ? "PDF pages" : "figures";
    warnings.push(`The server could not inspect ${locations} ${pageRanges(parsed.failedVisualPages)}.`);
    result.retryable = true;
  }
  await extractVisualEvidence(input, parsed, visionModelId(), result, warnings, beforeVision, checkpoint, signal);
  if (!input.figuresOnly && !result.chunks.length && !result.pageEmbeddings?.length) throw new Error(`There is no readable text or visual evidence to search. ${warnings.join(" ")}`.trim());
  if (warnings.length) result.warnings = warnings;
  return result;
}

export async function readAndChunkIsolated(
  input: IngestChildInput,
  beforeVision?: BeforeVision,
  checkpoint?: VisualProcessingCheckpoint,
  signal?: AbortSignal,
): Promise<IngestResult> {
  signal?.throwIfAborted();
  if (input.format === "txt" || (!visionModelId() && !imageEmbeddingModelId())) return readSource(input, beforeVision, checkpoint, signal);
  const assetDir = await mkdtemp(join(tmpdir(), "workspace-visuals-"));
  try {
    return await readSource({ ...input, assetDir }, beforeVision, checkpoint, signal);
  } finally {
    await rm(assetDir, { recursive: true, force: true });
  }
}
