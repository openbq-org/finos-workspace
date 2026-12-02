import { z } from "zod";
import {
  textItem,
  documentCitationItem,
  errorItem,
  type ContentItem,
} from "../../../lib/typed.ts";
import type { ServerContext } from "@modelcontextprotocol/server";
import { documentExtractionProfile, documentVisionProfile } from "./ingest.ts";
import { indexPassages } from "./index-passages.ts";
import { retrieve } from "./retrieve.ts";
import { assertRoom, documentProfileMatches, ensureHydrated, indexDocument, listDocuments, removeDocument } from "./store.ts";
import { getLogger } from "../../../lib/logger.ts";
import { conversationIdSchema, scopeSigSchema } from "../../../lib/scope-check.ts";
import { documentBytes, shippedDocumentsSchema, type ShippedDocument } from "./payload.ts";

import { resolveModel } from "../../../../../src/lib/providers.ts";
import { hasReranker } from "../../../../../src/lib/rerank.ts";
import { embeddingProblem } from "../../../../../src/lib/text-embeddings.ts";
import { imageEmbeddingProblem } from "./image-embeddings.ts";
import { visionModelId } from "./vision.ts";

export function visualSearchAvailable(): boolean {
  if (!imageEmbeddingProblem()) return true;
  const vision = visionModelId();
  if (!vision || !vision.split(":")[1]) return false;
  try {
    resolveModel(vision);
    return true;
  } catch {
    return false;
  }
}

export function documentSearchAvailable(): boolean {
  return !embeddingProblem() || visualSearchAvailable() || hasReranker();
}

const logger = getLogger(["mcp", "documents", "query"]);

const DEFAULT_TOP_K = 5;
const MAX_TOP_K = 12;

export const queryDocumentsSchema = {
  ...(visualSearchAvailable() && { "x-agent-image-search": z.literal(true).optional().describe("Image indexing is available.") }),
  query: z
    .string()
    .min(1)
    .describe(
      "Natural-language question to search the uploaded documents for. " +
        "The tool returns the top-K most relevant chunks plus citations.",
    ),
  doc_ids: z
    .array(z.string())
    .optional()
    .describe(
      "Restrict the search to specific document ids. Omit to search every uploaded doc in this chat.",
    ),
  top_k: z
    .number()
    .int()
    .min(1)
    .max(MAX_TOP_K)
    .optional()
    .describe(`How many chunks to return (default ${DEFAULT_TOP_K}, max ${MAX_TOP_K}).`),
  "x-agent-conversation-id": conversationIdSchema,
  "x-agent-scope-sig": scopeSigSchema,
  "x-agent-documents": shippedDocumentsSchema,
};

export const queryDocumentsDescription =
  "Search this chat's files for passages and visual evidence with citations. Use doc_ids for a particular file. " +
  "Search uploads and previously indexed files directly, including on follow-up questions. " +
  "For a file widget being read for the first time, load it with get_widget_data first.";

type NewDocPayload = ShippedDocument;
type ToolContext = { mcpReq: Pick<ServerContext["mcpReq"], "signal" | "_meta" | "notify"> };

async function ingestDocument(
  conversationId: string,
  payload: NewDocPayload,
  progress: (message: string) => void,
  signal?: AbortSignal,
): Promise<void> {
  const startedAt = Date.now();
  signal?.throwIfAborted();
  const bytes = await documentBytes(payload, signal);
  const { id, name, format } = payload;
  const doc = await indexDocument(conversationId, { id, name, format }, bytes, documentExtractionProfile(format), checkpoint =>
    indexPassages({ id, format, base64: Buffer.from(bytes).toString("base64") }, checkpoint, {
      conversationId, progress, signal, checkCapacity: count => assertRoom(conversationId, id, count),
    }), signal, documentVisionProfile(format));
  logger.info("Document indexed for chat", {
    conversationId,
    docId: payload.id,
    chunks: doc.chunks.length,
    ms: Date.now() - startedAt,
  });
}

async function ingestNewDocs(
  conversationId: string,
  payloads: NewDocPayload[],
  progress: (message: string) => void,
  signal?: AbortSignal,
): Promise<ContentItem[]> {
  const errors: ContentItem[] = [];
  for (const p of payloads) {
    const previous = listDocuments(conversationId).find((doc) => doc.id === p.id);
    try {
      await ingestDocument(conversationId, p, progress, signal);
    } catch (err) {
      signal?.throwIfAborted();
      await removeDocument(conversationId, previous);
      const msg = err instanceof Error ? err.message : String(err);
      logger.warn("Document indexing failed", {
        conversationId,
        docId: p.id,
      });
      errors.push(errorItem({ code: "DOCUMENT_INGEST_FAILED", documentId: p.id,
        message: `${p.name}: ${msg}. If a refreshed source fails again, report this issue to the user.`,
      }));
    }
  }
  return errors;
}

function formatRetrievedChunks(
  hits: Awaited<ReturnType<typeof retrieve>>,
): string {
  if (hits.length === 0) return "No matching chunks found.";
  const lines: string[] = [];
  for (let i = 0; i < hits.length; i++) {
    const h = hits[i];
    const pageRef = h.chunk.page != null ? ` p.${h.chunk.page}` : h.chunk.figure != null ? ` figure ${h.chunk.figure}` : "";
    lines.push(
      `### Hit ${i + 1} — ${h.doc.name}${pageRef} (score=${h.score.toFixed(3)})\n${h.chunk.text}`,
    );
  }
  return lines.join("\n\n---\n\n");
}

export async function queryDocumentsHandler(args: {
  query: string;
  doc_ids?: string[];
  top_k?: number;
  "x-agent-conversation-id"?: string;
  "x-agent-documents"?: NewDocPayload[];
}, context?: ToolContext): Promise<{ content: ContentItem[] }> {
  const conversationId = args["x-agent-conversation-id"];
  const newDocs = args["x-agent-documents"] ?? [];
  const topK = args.top_k ?? DEFAULT_TOP_K;
  const startedAt = Date.now();

  if (!conversationId) {
    logger.warn("query_documents missing conversation id");
    return {
      content: [
        errorItem({
          code: "MISSING_CONVERSATION_ID",
          message:
            "Document query requires a conversation id (X-Trace-Id). Documents cannot be retrieved without it.",
        }),
      ],
    };
  }

  const signal = context?.mcpReq.signal;
  signal?.throwIfAborted();
  const progressToken = context?.mcpReq._meta?.progressToken;
  let step = 0;
  const progress = (message: string) => {
    if (context && progressToken !== undefined && !signal?.aborted) {
      void context.mcpReq.notify({ method: "notifications/progress", params: { progressToken, progress: ++step, message } })
        .catch(() => logger.debug("Document progress notification could not be delivered", { conversationId }));
    }
  };
  progress("Opening the document index");
  await ensureHydrated(conversationId);
  const ingestErrors = await ingestNewDocs(conversationId, newDocs, progress, signal);

  const loaded = listDocuments(conversationId);
  if (loaded.length === 0) {
    return { content: ingestErrors.length ? ingestErrors : [errorItem({
      code: "NO_DOCUMENTS_LOADED",
      message: "No documents are loaded for this conversation. Load an existing file widget with get_widget_data once and retry, or ask the user to attach a file.",
    })] };
  }

  const requestedIds = new Set(args.doc_ids);
  const searchable: string[] = [];
  const items: ContentItem[] = [];
  for (const id of requestedIds) {
    if (!loaded.some(doc => doc.id === id)) {
      items.push(textItem("A requested file is missing from this chat's index. Load its file widget with get_widget_data once and retry."));
      break;
    }
  }
  for (const doc of loaded) {
    if (requestedIds.size && !requestedIds.has(doc.id)) continue;
    if (!documentProfileMatches(doc, documentExtractionProfile(doc.format))) {
      items.push(textItem(`Reload ${doc.name}: this document was indexed with a different configuration.`));
      continue;
    }
    searchable.push(doc.id);
    if (doc.warnings?.length) {
      items.push(textItem(`Extraction coverage for ${doc.name}: ${doc.warnings.join(" ")}`));
    }
  }
  items.push(...ingestErrors);
  progress("Searching the document index");
  const hits = searchable.length ? await retrieve(conversationId, args.query, {
    topK, docIds: searchable, signal, onWarning: warning => items.push(textItem(warning)),
  }) : [];
  items.push(textItem(formatRetrievedChunks(hits)));

  const seen = new Map<string, number>();
  for (const h of hits) {
    const key = `${h.doc.id}\u0000${h.chunk.page ?? ""}`;
    if (seen.has(key)) continue;
    seen.set(key, h.score);
    items.push(
      documentCitationItem({
        id: h.doc.id,
        uri: `agent-doc://${conversationId}/${h.doc.id}`,
        title: h.doc.name,
        ...(h.chunk.page != null ? { page: h.chunk.page } : {}),
        score: h.score,
      }),
    );
  }

  logger.info("query_documents complete", {
    conversationId,
    topK,
    docCount: loaded.length,
    hitCount: hits.length,
    pagesReturned: seen.size,
    totalMs: Date.now() - startedAt,
  });
  return { content: items };
}
