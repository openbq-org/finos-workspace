import { textItem, type ContentItem } from "../../../lib/typed.ts";
import { documentProfileMatches, listDocumentMetadata } from "./store.ts";
import { documentExtractionProfile } from "./ingest.ts";
import { getLogger } from "../../../lib/logger.ts";
import { conversationIdSchema, scopeSigSchema } from "../../../lib/scope-check.ts";
import type { z } from "zod";
import { documentMetadataSchema } from "./payload.ts";

const logger = getLogger(["mcp", "documents", "list"]);

export const listDocumentsSchema = {
  "x-agent-conversation-id": conversationIdSchema,
  "x-agent-scope-sig": scopeSigSchema,
  "x-agent-documents": documentMetadataSchema.array().optional().describe("Attachments known to the agent in this turn."),
};

export const listDocumentsDescription =
  "List documents currently uploaded in this conversation. " +
  "Returns each document's id, name, format, and its chunk count when already indexed. " +
  "Use this when the user asks which files are attached. Listing needs only their metadata.";

export async function listDocumentsHandler(args: {
  "x-agent-conversation-id"?: string;
  "x-agent-documents"?: z.infer<typeof documentMetadataSchema>[];
}): Promise<{ content: ContentItem[] }> {
  const conversationId = args["x-agent-conversation-id"];
  if (!conversationId) {
    return {
      content: [
        textItem("Document listing requires a conversation id (X-Trace-Id)."),
      ],
    };
  }

  const docs = new Map<string, string>();
  for (const doc of args["x-agent-documents"] ?? []) {
    docs.set(doc.id, `- "${doc.name}" (id=${doc.id}, format=${doc.format})`);
  }
  for (const doc of await listDocumentMetadata(conversationId)) {
    const imageCount = doc.pageEmbeddingCount ?? 0;
    const images = imageCount ? `, ${imageCount} indexed page image${imageCount === 1 ? "" : "s"}` : "";
    const status = documentProfileMatches(doc, documentExtractionProfile(doc.format))
      ? `${doc.chunkCount} chunks${images}${doc.partial ? ", partial extraction" : ""}`
      : "reload to search with the current configuration";
    docs.set(doc.id, `- "${doc.name}" (id=${doc.id}, format=${doc.format}, ${status})`);
  }
  if (docs.size === 0) {
    return { content: [textItem("No documents are currently loaded in this conversation.")] };
  }
  const lines = [`${docs.size} document${docs.size === 1 ? "" : "s"} attached:`, ...docs.values()];
  logger.info("Listed documents", { conversationId, count: docs.size });
  return { content: [textItem(lines.join("\n"))] };
}
