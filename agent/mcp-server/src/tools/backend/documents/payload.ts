import { DOCUMENT_FORMATS } from "../../../../../src/protocol/document-formats.ts";
import { z } from "zod";
import { fetchClientUrl } from "../../../../../src/lib/safe-fetch.ts";

const MAX_DOC_BYTES = 25 * 1024 * 1024;
const FETCH_TIMEOUT_MS = 60_000;

type DocumentFormat = (typeof DOCUMENT_FORMATS)[number];

export interface ShippedDocument {
  id: string;
  name: string;
  format: DocumentFormat;
  content_b64?: string;
  url?: string;
}

export const documentMetadataSchema = z.object({
  id: z.string().describe("The id of the document."),
  name: z.string().describe("The file name."),
  format: z.string().describe("The file extension or format."),
});

const shippedDocumentSchema = documentMetadataSchema
  .extend({
    format: z.enum(DOCUMENT_FORMATS).describe("The searchable format of the file."),
    content_b64: z.string().optional().describe("The content of the file, in base64. A document has this or url."),
    url: z.string().optional().describe("The signed link of the file. A document has this or content_b64."),
  })
  .refine((doc) => Boolean(doc.content_b64) !== Boolean(doc.url), {
    message: "A document has either content_b64 or url",
  });

export const shippedDocumentsSchema = z
  .array(shippedDocumentSchema)
  .optional()
  .describe("The documents that the agent has not yet sent for this chat. The agent sets it.");

export async function documentBytes(doc: ShippedDocument, signal?: AbortSignal): Promise<Uint8Array> {
  if (doc.content_b64) {
    if (Buffer.byteLength(doc.content_b64, "base64") > MAX_DOC_BYTES) throw new Error("The document exceeds the 25 MiB limit");
    return Buffer.from(doc.content_b64, "base64");
  }
  if (!doc.url) throw new Error("The document has neither bytes nor a link");
  const timeout = AbortSignal.timeout(FETCH_TIMEOUT_MS);
  const res = await fetchClientUrl(doc.url, { maxBytes: MAX_DOC_BYTES, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  if (!res.ok) throw new Error(`HTTP ${res.status} fetching the file`);
  return new Uint8Array(await res.arrayBuffer());
}
