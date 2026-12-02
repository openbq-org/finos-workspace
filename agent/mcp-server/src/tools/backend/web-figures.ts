import type { HeldPage } from "../../lib/page-store.ts";
import { textItem, webCitationItem, type ContentItem } from "../../lib/typed.ts";
import { documentCheckpoint, documentIndexKey, getOrBuildIndex } from "./documents/document-index.ts";
import { indexPassages } from "./documents/index-passages.ts";
import { documentExtractionProfile, documentVisionProfile } from "./documents/ingest.ts";
import { retrieveFromDocuments } from "./documents/retrieve.ts";
import type { StoredDocument } from "./documents/store.ts";

class NoFigureEvidence extends Error {}

interface FigurePassage {
  figure?: number;
  text: string;
}

function browseFigures(doc: StoredDocument): FigurePassage[] {
  const chunks: FigurePassage[] = [...doc.chunks];
  const figures = new Set(chunks.map(chunk => chunk.figure));
  for (const item of doc.pageEmbeddings ?? []) {
    if (!figures.has(item.page)) chunks.push({ figure: item.page, text: item.context || "An image is indexed without a transcription." });
  }
  return chunks.sort((a, b) => (a.figure ?? 0) - (b.figure ?? 0));
}

export async function inspectFigures(
  page: HeldPage, scope: string, query: string | undefined, offset: number, limit: number, signal?: AbortSignal,
): Promise<ContentItem[]> {
  const format = page.image?.format ?? "html";
  const bytes = page.image ? Buffer.from(page.image.base64, "base64") : Buffer.from(page.source);
  const profile = (page.image ? "" : "held-figures-v1:") + documentExtractionProfile(format);
  const key = documentIndexKey(scope, format, bytes, profile);
  try {
    const index = await getOrBuildIndex(scope, key, async () => {
      const checkpoint = documentCheckpoint(scope, bytes, documentVisionProfile(format), key);
      const result = await indexPassages({ id: page.id, format, base64: page.image?.base64 ?? bytes.toString("base64"), figuresOnly: !page.image },
        checkpoint, { conversationId: scope, signal });
      if (!result.chunks.length && !result.pageEmbeddings?.length) {
        throw new NoFigureEvidence(["No readable inline figures were found.", ...result.warnings ?? []].join(" "));
      }
      return result;
    }, signal);
    const doc: StoredDocument = { ...index, id: page.id, name: page.title, format, ingestedAt: page.fetchedAt };
    const warnings = [...index.warnings ?? []];
    const question = query?.trim();
    const passages = question
      ? (await retrieveFromDocuments(scope, question, [doc], {
        topK: doc.chunks.length + (doc.pageEmbeddings?.length ?? 0), rerankLimit: 48, signal, onWarning: warning => warnings.push(warning),
      })).map(hit => hit.chunk)
      : browseFigures(doc);
    const items: ContentItem[] = warnings.map(textItem);
    if (!passages.length || offset >= passages.length) return [...items, textItem("There are no more figure passages.")];
    const lines: string[] = [];
    let chars = 0;
    for (const passage of passages.slice(offset, offset + limit)) {
      const line = `[Figure ${passage.figure}] ${passage.text}`;
      if (lines.length && chars + line.length > 12_000) break;
      lines.push(line);
      chars += line.length + 2;
    }
    if (offset + lines.length < passages.length) lines.push(`Continue at offset ${offset + lines.length}.`);
    items.push(textItem(lines.join("\n\n")), webCitationItem({ url: page.url, title: page.title }));
    return items;
  } catch (error) {
    if (error instanceof NoFigureEvidence) return [textItem(error.message)];
    throw error;
  }
}
