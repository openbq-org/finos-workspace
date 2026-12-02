import type { DocChunk } from "./chunk.ts";
import {
  documentIndexKey, documentRedis, embeddingProfile, getOrBuildIndex, INDEX_TTL_SECONDS, readIndex, resetIndexCache, savePartialIndex,
  documentCheckpoint, type DocumentCheckpoint, type DocumentPassages,
} from "./document-index.ts";
import type { UploadedDocumentFormat } from "../../../../../src/protocol/types.ts";
import { createBoundedCache } from "../../../../../src/lib/bounded-cache.ts";
import { userOfScope } from "../../../../../src/lib/scope.ts";
import { getLogger } from "../../../lib/logger.ts";
import { getRedisClient } from "../../../lib/redis.ts";
import { MAX_CHUNKS_PER_DOC } from "./limits.ts";

const logger = getLogger(["mcp", "documents", "store"]);

const TTL_MS = 30 * 60 * 1000;
export const MAX_DOCS_PER_CHAT = 50;
const MAX_CHUNKS_PER_CHAT = 5000;
export const MAX_STORES = 300;
export const MAX_TOTAL_CHUNKS = 120_000;
const MAX_RESIDENT_VECTOR_BYTES = 256 * 1024 * 1024;
const REDIS_TTL_S = 48 * 3600;
const REMOVE_BINDING = `
  if redis.call('hget', KEYS[1], ARGV[1]) == ARGV[2] then
    redis.call('hdel', KEYS[2], ARGV[1])
    return redis.call('hdel', KEYS[1], ARGV[1])
  end
`;
const SAVE_BINDING = `
  local old = redis.call('hget', KEYS[1], ARGV[1])
  if not old and ARGV[2] ~= '' then return 0 end
  if old and old ~= ARGV[2] and old ~= ARGV[3] then
    local stored = cjson.decode(old)
    local proposed = cjson.decode(ARGV[3])
    if not proposed.indexKey or stored.indexKey ~= proposed.indexKey or stored.name ~= proposed.name then return 0 end
  end
  if not old and redis.call('hlen', KEYS[1]) >= tonumber(ARGV[6]) then return -1 end
  if redis.call('hlen', KEYS[1]) ~= redis.call('hlen', KEYS[2]) then
    for id, count in pairs(cjson.decode(ARGV[8])) do
      if redis.call('hexists', KEYS[1], id) == 1 then redis.call('hsetnx', KEYS[2], id, count) end
    end
  end
  local count = tonumber(ARGV[5]) - tonumber(redis.call('hget', KEYS[2], ARGV[1]) or 0)
  for _, value in ipairs(redis.call('hvals', KEYS[2])) do count = count + tonumber(value) end
  if count > tonumber(ARGV[7]) then return -2 end
  redis.call('hset', KEYS[1], ARGV[1], ARGV[3])
  redis.call('hset', KEYS[2], ARGV[1], ARGV[5])
  redis.call('expire', KEYS[1], ARGV[4])
  redis.call('expire', KEYS[2], ARGV[4])
  return 1
`;

function ingestChunksPerHour(): number {
  const configured = Number(process.env.AGENT_INGEST_CHUNKS_PER_HOUR);
  return Number.isFinite(configured) && configured > 0 ? configured : 20_000;
}
const ingestUsed = createBoundedCache<string, { chunks: number }>({ ttlMs: 60 * 60 * 1000, maxEntries: 20_000 });

function redisKey(conversationId: string): string {
  return `agent:doc:${conversationId}`;
}

function countsKey(conversationId: string): string {
  return `agent:doc-counts:${conversationId}`;
}

type Attachment = Pick<StoredDocument, "id" | "name" | "format">;

interface DocumentBinding {
  id: string;
  name: string;
  format: UploadedDocumentFormat;
  indexKey?: string;
  chunkCount?: number;
  pageEmbeddingCount?: number;
  partial?: boolean;
  extractionProfile?: string;
  embeddingProfile?: string;
  ingestedAt: number;
}

export type StoredDocument = DocumentBinding & DocumentPassages;

interface DocStore {
  conversationId: string;
  docs: Map<string, StoredDocument>;
  lastTouched: number;
  hydrating?: Promise<void>;
}

const stores = new Map<string, DocStore>();

function touch(s: DocStore): void {
  s.lastTouched = Date.now();
  if (stores.get(s.conversationId) === s) {
    stores.delete(s.conversationId);
    stores.set(s.conversationId, s);
  }
}

function vectorBytes(doc: StoredDocument): number {
  const pages = doc.pageEmbeddings ?? [];
  return (doc.embeddings.length * (doc.embeddings[0]?.length ?? 0) +
    pages.length * (pages[0]?.embedding.length ?? 0)) * Float64Array.BYTES_PER_ELEMENT;
}

function indexedCount(doc: StoredDocument): number {
  return doc.chunks.length + (doc.pageEmbeddings?.length ?? 0);
}

function enforceGlobalBounds(keep: string): void {
  let chunks = 0;
  let bytes = 0;
  for (const s of stores.values()) {
    for (const doc of s.docs.values()) {
      chunks += indexedCount(doc);
      bytes += vectorBytes(doc);
    }
  }
  for (const [key, s] of stores) {
    if (stores.size <= MAX_STORES && chunks <= MAX_TOTAL_CHUNKS && bytes <= MAX_RESIDENT_VECTOR_BYTES) break;
    if (key === keep) continue;
    stores.delete(key);
    for (const doc of s.docs.values()) {
      chunks -= indexedCount(doc);
      bytes -= vectorBytes(doc);
    }
    logger.info("Evicted a doc store to stay within bounds", { conversationId: key });
  }
}

export function assertRoom(conversationId: string, docId: string, chunks: number): void {
  if (chunks > MAX_CHUNKS_PER_DOC) {
    throw new Error(`it is too long to search: ${chunks} passages, and the most for one document is ${MAX_CHUNKS_PER_DOC}`);
  }
  const s = stores.get(conversationId);
  if (!s) return;
  if (!s.docs.has(docId) && s.docs.size >= MAX_DOCS_PER_CHAT) {
    throw new Error(`this chat already holds ${MAX_DOCS_PER_CHAT} documents, the most there can be`);
  }
  const would = [...s.docs.values()].reduce((n, d) => d.id === docId ? n : n + indexedCount(d), chunks);
  if (would > MAX_CHUNKS_PER_CHAT) {
    throw new Error(`this chat's documents would be ${would} passages, and the most there can be is ${MAX_CHUNKS_PER_CHAT}`);
  }
}

export function chargeIngest(conversationId: string, chunks: number): void {
  const user = userOfScope(conversationId);
  const used = ingestUsed.get(user)?.chunks ?? 0;
  if (used + chunks > ingestChunksPerHour()) {
    throw new Error("you have reached the limit on documents read in the last hour: try again later");
  }
  const entry = ingestUsed.get(user) ?? { chunks: 0 };
  entry.chunks = used + chunks;
  if (!ingestUsed.has(user)) ingestUsed.set(user, entry);
}

function evictExpired(): void {
  const cutoff = Date.now() - TTL_MS;
  for (const [k, s] of stores) {
    if (s.lastTouched < cutoff) {
      stores.delete(k);
      logger.debug("Evicted expired doc store", { conversationId: k });
    }
  }
}

function getStore(conversationId: string): DocStore {
  evictExpired();
  let s = stores.get(conversationId);
  if (!s) {
    s = {
      conversationId,
      docs: new Map(),
      lastTouched: Date.now(),
    };
    stores.set(conversationId, s);
    enforceGlobalBounds(conversationId);
  } else {
    touch(s);
  }
  return s;
}

function attach(binding: DocumentBinding, index: DocumentPassages): StoredDocument {
  const chunks = index.chunks.map((chunk) => ({
    ...chunk, id: `${binding.id}:${chunk.index}`, docId: binding.id,
  }));
  return { ...binding, ...index, chunks };
}

function bindingOf(doc: StoredDocument): string {
  if (!doc.indexKey) return JSON.stringify(doc);
  const { id, name, format, indexKey, embeddingProfile, extractionProfile, ingestedAt } = doc;
  const pageEmbeddingCount = doc.pageEmbeddings?.length || undefined;
  return JSON.stringify({ id, name, format, indexKey, embeddingProfile, extractionProfile, ingestedAt, chunkCount: doc.chunks.length, pageEmbeddingCount, partial: !!(doc.warnings?.length || doc.retryable) });
}

export function documentProfileMatches(doc: DocumentBinding, extractionProfile: string): boolean {
  return doc.embeddingProfile === embeddingProfile() && doc.extractionProfile === extractionProfile;
}

async function hydrate(s: DocStore): Promise<void> {
  const redis = await documentRedis();
  if (!redis) return;
  const key = redisKey(s.conversationId);
  const initial = new Map(s.docs);
  try {
    const all = await redis.hgetall(key);
    for (const [id, doc] of initial) {
      if (!Object.hasOwn(all, id) && s.docs.get(id) === doc) s.docs.delete(id);
    }
    for (const [id, raw] of Object.entries(all)) {
      try {
        const binding: DocumentBinding | StoredDocument = JSON.parse(raw);
        let doc: StoredDocument;
        if (binding.indexKey) {
          const index = await readIndex(s.conversationId, binding.indexKey);
          if (!index) {
            if (initial.get(id) === s.docs.get(id)) s.docs.delete(id);
            await redis.eval(REMOVE_BINDING, 2, key, countsKey(s.conversationId), id, raw);
            continue;
          }
          const existing = initial.get(id);
          doc = existing?.indexKey === binding.indexKey && existing.ingestedAt === binding.ingestedAt
            ? existing : attach(binding, index);
        } else {
          if (!("chunks" in binding) || !Array.isArray(binding.chunks)) continue;
          doc = binding;
        }
        if (initial.get(id) !== s.docs.get(id)) continue;
        assertRoom(s.conversationId, id, indexedCount(doc));
        s.docs.set(id, doc);
      } catch {
        logger.warn("Skipped unreadable document binding", { conversationId: s.conversationId, docId: id });
      }
    }
    if (Object.keys(all).length) {
      await Promise.all([redis.expire(key, INDEX_TTL_SECONDS), redis.expire(countsKey(s.conversationId), INDEX_TTL_SECONDS)]);
    }
    enforceGlobalBounds(s.conversationId);
  } catch {
    logger.warn("Redis hydrate failed", { conversationId: s.conversationId });
  }
}

export async function ensureHydrated(conversationId: string): Promise<void> {
  const s = getStore(conversationId);
  if (s.hydrating) return s.hydrating;
  s.hydrating = hydrate(s);
  try {
    await s.hydrating;
  } finally {
    delete s.hydrating;
  }
}

export async function indexDocument(
  conversationId: string, attachment: Attachment, bytes: Uint8Array, extractionProfile: string,
  build: (checkpoint: DocumentCheckpoint) => Promise<DocumentPassages>,
  signal?: AbortSignal,
  visionProfile = extractionProfile,
): Promise<StoredDocument> {
  signal?.throwIfAborted();
  const key = documentIndexKey(conversationId, attachment.format, bytes, extractionProfile);
  const s = getStore(conversationId);
  const previous = s.docs.get(attachment.id);
  if (previous?.indexKey === key && previous.name === attachment.name) return previous;
  const index = await getOrBuildIndex(conversationId, key, () => build(documentCheckpoint(conversationId, bytes, visionProfile, key)), signal);
  signal?.throwIfAborted();
  const current = s.docs.get(attachment.id);
  if (current?.indexKey === key && current.name === attachment.name) return current;
  if (current !== previous) {
    throw new Error("This attachment changed during indexing. Retry the search.");
  }
  assertRoom(conversationId, attachment.id, index.chunks.length + (index.pageEmbeddings?.length ?? 0));
  const indexKey = index.retryable ? await savePartialIndex(key, index) : key;
  const doc = attach({
    id: attachment.id, name: attachment.name, format: attachment.format, ingestedAt: Date.now(),
    indexKey, embeddingProfile: embeddingProfile(), extractionProfile,
  }, index);
  await upsertDocument(conversationId, doc, previous);
  return doc;
}

export async function removeDocument(conversationId: string, previous: StoredDocument | undefined): Promise<void> {
  if (!previous) return;
  const s = stores.get(conversationId);
  if (s?.docs.get(previous.id) !== previous) return;
  s.docs.delete(previous.id);
  const redis = getRedisClient();
  if (redis) {
    await redis.eval(REMOVE_BINDING, 2, redisKey(conversationId), countsKey(conversationId), previous.id, bindingOf(previous))
      .catch(() => logger.warn("Removing persisted document binding failed", { conversationId, docId: previous.id }));
  }
}

export async function upsertDocument(
  conversationId: string,
  doc: StoredDocument,
  previous?: StoredDocument,
): Promise<void> {
  const s = getStore(conversationId);
  if (!s.docs.has(doc.id) && s.docs.size >= MAX_DOCS_PER_CHAT) {
    throw new Error(
      `Document cap (${MAX_DOCS_PER_CHAT}) reached for conversation ${conversationId}`,
    );
  }
  const totalChunks = [...s.docs.values()].reduce((acc, d) => d.id === doc.id ? acc : acc + indexedCount(d), indexedCount(doc));
  if (totalChunks > MAX_CHUNKS_PER_CHAT) {
    throw new Error(
      `Chunk cap (${MAX_CHUNKS_PER_CHAT}) reached for conversation ${conversationId} (would be ${totalChunks})`,
    );
  }
  const redis = getRedisClient();
  if (redis && doc.extractionProfile !== undefined) {
    const counts = Object.fromEntries([...s.docs].map(([id, stored]) => [id, indexedCount(stored)]));
    const result = await redis.eval(
      SAVE_BINDING, 2, redisKey(conversationId), countsKey(conversationId),
      doc.id, previous ? bindingOf(previous) : "", bindingOf(doc), INDEX_TTL_SECONDS,
      indexedCount(doc), MAX_DOCS_PER_CHAT, MAX_CHUNKS_PER_CHAT, JSON.stringify(counts),
    ).catch(() => {
      logger.warn("Document binding could not be persisted", { conversationId, docId: doc.id });
      return null;
    });
    if (result === -1) throw new Error(`This chat already holds the maximum of ${MAX_DOCS_PER_CHAT} documents.`);
    if (result === -2) throw new Error(`This chat would exceed its limit of ${MAX_CHUNKS_PER_CHAT} passages.`);
    if (result === 0) throw new Error("This attachment changed during indexing. Retry the search.");
  } else if (redis) {
    try {
      const key = redisKey(conversationId);
      await redis.hset(key, doc.id, JSON.stringify(doc));
      await redis.expire(key, REDIS_TTL_S);
    } catch {
      logger.warn("Redis upsert failed", { conversationId, docId: doc.id });
    }
  }
  s.docs.set(doc.id, doc);
  touch(s);
  enforceGlobalBounds(conversationId);
}

export function listDocuments(conversationId: string): StoredDocument[] {
  const s = stores.get(conversationId);
  if (!s) return [];
  touch(s);
  return [...s.docs.values()];
}

export async function listDocumentMetadata(conversationId: string): Promise<DocumentBinding[]> {
  const redis = await documentRedis();
  if (redis) {
    try {
      const all = await redis.hgetall(redisKey(conversationId));
      return Object.values(all).flatMap((raw) => {
        try {
          const record: DocumentBinding | StoredDocument = JSON.parse(raw);
          if (!("chunks" in record)) return [record];
          const { chunks, embeddings, pageEmbeddings, warnings, ...binding } = record;
          return [{ ...binding, chunkCount: chunks.length, pageEmbeddingCount: pageEmbeddings?.length, partial: !!(warnings?.length || binding.retryable) }];
        } catch {
          return [];
        }
      });
    } catch {
      logger.warn("Document metadata could not be read", { conversationId });
    }
  }
  return listDocuments(conversationId).map(({ chunks, embeddings, pageEmbeddings, warnings, ...binding }) => ({
    ...binding, chunkCount: chunks.length, pageEmbeddingCount: pageEmbeddings?.length, partial: !!(warnings?.length || binding.retryable),
  }));
}

export function hasDocument(conversationId: string, docId: string): boolean {
  return stores.get(conversationId)?.docs.has(docId) ?? false;
}

export function* iterChunks(
  conversationId: string,
): Generator<{ chunk: DocChunk; doc: StoredDocument; embedding: number[] | undefined }> {
  const s = stores.get(conversationId);
  if (!s) return;
  touch(s);
  for (const doc of s.docs.values()) {
    for (let i = 0; i < doc.chunks.length; i++) {
      yield { chunk: doc.chunks[i], doc, embedding: doc.embeddings[i] };
    }
  }
}

export function _resetDocStoreState(): void {
  stores.clear();
  ingestUsed.clear();
  resetIndexCache();
}
