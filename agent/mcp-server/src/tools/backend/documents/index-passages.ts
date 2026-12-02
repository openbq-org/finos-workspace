import { APICallError, RetryError } from "ai";
import { textEmbeddingModelId } from "../../../../../src/lib/retrieval-models.ts";
import { embeddingProblem, hasEmbeddingModel } from "../../../../../src/lib/text-embeddings.ts";
import type { DocumentCheckpoint, DocumentPassages } from "./document-index.ts";
import type { IngestChildInput } from "./ingest-child.ts";
import { readAndChunkIsolated } from "./ingest.ts";
import { embedDocumentPassages } from "./retrieve.ts";
import { chargeIngest } from "./store.ts";

interface IndexOptions {
  conversationId: string;
  signal?: AbortSignal;
  progress?: (message: string) => void;
  checkCapacity?: (count: number) => void;
}

export async function indexPassages(input: IngestChildInput, checkpoint: DocumentCheckpoint, options: IndexOptions): Promise<DocumentPassages> {
  const { conversationId, signal, progress, checkCapacity } = options;
  progress?.("Reading the file");
  const { chunks, warnings, retryable, pageEmbeddings, imageEmbeddingProfile } = await readAndChunkIsolated(input, (pages, count) => {
    checkCapacity?.(count);
    chargeIngest(conversationId, pages);
    progress?.("Indexing visual evidence");
  }, checkpoint, signal);
  const imageCount = pageEmbeddings?.length ?? 0;
  checkCapacity?.(chunks.length + imageCount);
  const coverage = [...warnings ?? []];
  let retryIndex = retryable;
  let indexed: Pick<DocumentPassages, "chunks" | "embeddings" | "lexical"> = {
    chunks, embeddings: [], ...(chunks.length > 0 && { lexical: true }),
  };
  if (hasEmbeddingModel()) {
    try {
      indexed = await embedDocumentPassages(chunks, { signal, checkpoint, beforeRequest(count) {
        chargeIngest(conversationId, count);
        progress?.("Embedding document passages");
      } });
    } catch (error) {
      signal?.throwIfAborted();
      const cause = RetryError.isInstance(error) ? error.lastError : error;
      if (!APICallError.isInstance(cause)) throw error;
      coverage.push("The text embedding provider could not index these passages. The extracted text remains searchable by word match and configured reranking.");
      if (cause.isRetryable) retryIndex = true;
    }
  } else if (textEmbeddingModelId()) {
    coverage.push(embeddingProblem() ?? "Text embeddings are unavailable.");
    retryIndex = true;
  }
  checkCapacity?.(indexed.chunks.length + imageCount);
  return { ...indexed, warnings: coverage.length ? coverage : undefined, retryable: retryIndex, pageEmbeddings, imageEmbeddingProfile };
}
