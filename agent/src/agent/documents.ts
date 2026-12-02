import { z } from "zod";
import { DOCUMENT_FORMATS, IMAGE_FORMATS } from "../protocol/document-formats.ts";
import type { AgentTool, UploadedDocument } from "../protocol/types.ts";

export const MAX_DOC_BYTES = 25 * 1024 * 1024;

const shippedFormatsSchema = z.object({
  items: z.object({ properties: z.object({ format: z.object({ enum: z.array(z.string()) }) }) }),
});

export function searchableFormats(tool: AgentTool | undefined): Set<string> {
  const formats = new Set(["pdf", "docx", "txt", "md", "html"]);
  const properties = tool?.input_schema?.properties;
  if (!properties) return formats;
  if (properties["x-agent-image-search"]?.const === true) {
    for (const format of IMAGE_FORMATS) formats.add(format);
  }
  const shipped = shippedFormatsSchema.safeParse(properties["x-agent-documents"]);
  if (shipped.success && shipped.data.items.properties.format.enum.includes("xlsx")) formats.add("xlsx");
  return formats;
}

export function loadUploadedDocuments(documents: UploadedDocument[] = []): Map<string, UploadedDocument> {
  const pending = new Map<string, UploadedDocument>();
  for (const { id, name, format, url, content_b64 } of documents) {
    if (content_b64) {
      if (Buffer.byteLength(content_b64, "base64") <= MAX_DOC_BYTES) pending.set(id, { id, name, format, content_b64 });
    } else if (url) {
      pending.set(id, { id, name, format, url });
    }
  }
  return pending;
}

export function buildDocumentsDecoration(
  pending: ReadonlyMap<string, UploadedDocument>,
  shippedIds: ReadonlySet<string>,
  formats: ReadonlySet<string> = new Set(DOCUMENT_FORMATS),
): UploadedDocument[] | null {
  const delta = [...pending.values()].filter((doc) => !shippedIds.has(doc.id) && formats.has(doc.format));
  return delta.length ? delta : null;
}
