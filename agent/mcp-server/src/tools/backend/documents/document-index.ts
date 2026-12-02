import { createHash, randomUUID } from "node:crypto";
import { once } from "node:events";
import type { Redis } from "ioredis";
import { z } from "zod";
import { setTimeout as delay } from "node:timers/promises";
import { createBoundedCache } from "../../../../../src/lib/bounded-cache.ts";
import { userOfScope } from "../../../../../src/lib/scope.ts";
import type { UploadedDocumentFormat } from "../../../../../src/protocol/types.ts";
import { getLogger } from "../../../lib/logger.ts";
import { getRedisClient } from "../../../lib/redis.ts";
import type { DocChunk } from "./chunk.ts";
import { MAX_CHUNKS_PER_DOC } from "./limits.ts";

import { embeddingProfile } from "../../../../../src/lib/retrieval-models.ts";
export { embeddingProfile, modelProfile } from "../../../../../src/lib/retrieval-models.ts";

const logger = getLogger(["mcp", "documents", "index"]);
export const INDEX_TTL_SECONDS = 30 * 24 * 3600;
const LEASE_MS = 45_000;
const holdsLease = "redis.call('get', KEYS[1]) == ARGV[1]";

export interface DocumentPassages {
  chunks: DocChunk[];
  embeddings: number[][];
  lexical?: true;
  pageEmbeddings?: PageEmbedding[];
  imageEmbeddingProfile?: string;
  warnings?: string[];
  retryable?: boolean;
}

export interface PageEmbedding {
  page: number;
  context: string;
  embedding: number[];
}

const savedVisualPage = z.strictObject({ text: z.string().optional(), unreadable: z.boolean().optional() });
export type SavedVisualPage = z.infer<typeof savedVisualPage>;

export interface VisualPageCheckpoint {
  getPages(): Promise<Map<number, SavedVisualPage>>;
  setPage(page: number, outcome: SavedVisualPage): Promise<void>;
}

export interface DocumentCheckpoint extends VisualPageCheckpoint {
  embedBatch(texts: string[], build: () => Promise<number[][]>): Promise<number[][]>;
  getPageEmbeddings(pages: number[], modelProfile: string): Promise<Map<number, number[]>>;
  embedPage(page: number, modelProfile: string, build: () => Promise<number[]>): Promise<number[]>;
}

const localPages = createBoundedCache<string, { pages: Map<number, SavedVisualPage>; bytes: number }>({
  ttlMs: 30 * 60_000, maxEntries: 300, maxWeight: 64 * 1024 * 1024, weigh: (entry) => entry.bytes,
});

const localBatches = createBoundedCache<string, string>({
  ttlMs: 30 * 60_000, maxEntries: 1024, maxWeight: 32 * 1024 * 1024, weigh: (raw) => raw.length * 2,
});

const SAVE_CHECKPOINT = "redis.call('hset', KEYS[1], ARGV[1], ARGV[2]); return redis.call('expire', KEYS[1], ARGV[3])";

const local = createBoundedCache<string, DocumentPassages>({
  ttlMs: 30 * 60_000,
  maxEntries: 300,
  maxWeight: 128 * 1024 * 1024,
  weigh: ({ chunks, embeddings, pageEmbeddings = [] }) =>
    chunks.reduce((n, c, i) => n + 128 + c.text.length * 2 + (embeddings[i]?.length ?? 0) * 8, 0) +
    pageEmbeddings.reduce((n, p) => n + 128 + p.context.length * 2 + p.embedding.length * 8, 0),
});
const pending = new Map<string, { promise: Promise<DocumentPassages>; signal?: AbortSignal }>();

const connections = new WeakMap<Redis, Promise<void>>();

export async function documentRedis(): Promise<Redis | null> {
  const redis = getRedisClient();
  if (!redis || !redis.status || redis.status === "ready") return redis;
  let connection = connections.get(redis);
  if (!connection) {
    connection = once(redis, "ready", { signal: AbortSignal.timeout(1500) }).then(() => {}, () => {});
    connections.set(redis, connection);
    void connection.finally(() => connections.delete(redis));
  }
  await connection;
  return redis;
}

function indexNamespace(conversationId: string): string {
  const scopedUser = (process.env.AGENT_AUTH ?? "workspace").trim() === "none"
    ? ["chat", conversationId]
    : ["user", userOfScope(conversationId)];
  return "agent:doc-index:1:" + createHash("sha256").update(JSON.stringify(scopedUser)).digest("hex") + ":";
}

function visualPageCheckpoint(key: string): VisualPageCheckpoint {
  return {
    async getPages() {
      const found = new Map(localPages.get(key)?.pages);
      const redis = await documentRedis();
      if (!redis) return found;
      try {
        const stored = await redis.hgetall(key);
        for (const [field, raw] of Object.entries(stored)) {
          const page = Number(field);
          if (!Number.isSafeInteger(page) || page < 1) continue;
          try {
            found.set(page, savedVisualPage.parse(JSON.parse(raw)));
          } catch {
            logger.warn("Ignoring unreadable PDF page checkpoint", { page });
          }
        }
      } catch {
        logger.warn("PDF page checkpoints could not be read");
      }
      return found;
    },
    async setPage(page, outcome) {
      const entry = localPages.get(key) ?? { pages: new Map<number, SavedVisualPage>(), bytes: 0 };
      const previous = entry.pages.get(page);
      if (!previous) entry.bytes += 128;
      entry.bytes += ((outcome.text?.length ?? 0) - (previous?.text?.length ?? 0)) * 2;
      entry.pages.set(page, outcome);
      localPages.set(key, entry);
      const redis = getRedisClient();
      if (redis) {
        await redis.eval(SAVE_CHECKPOINT, 1, key, page, JSON.stringify(outcome), INDEX_TTL_SECONDS)
          .catch(() => logger.warn("PDF page checkpoint could not be persisted", { page }));
      }
    },
  };
}

async function loadVectorFields(key: string, fields: string[]): Promise<Map<string, string>> {
  const found = new Map<string, string>();
  const missing: string[] = [];
  for (const field of fields) {
    const cached = localBatches.get(key + ":" + field);
    if (cached) found.set(field, cached);
    else missing.push(field);
  }
  const redis = getRedisClient();
  if (missing.length && redis) {
    try {
      const values = await redis.hmget(key, ...missing);
      for (const [i, raw] of values.entries()) {
        if (raw) {
          found.set(missing[i], raw);
          localBatches.set(key + ":" + missing[i], raw);
        }
      }
    } catch {
      logger.warn("Embedding checkpoints could not be read");
    }
  }
  return found;
}

async function saveVectorField(key: string, field: string, raw: string): Promise<void> {
  localBatches.set(key + ":" + field, raw);
  const redis = getRedisClient();
  if (redis) {
    await redis.eval(SAVE_CHECKPOINT, 1, key, field, raw, INDEX_TTL_SECONDS)
      .catch(() => logger.warn("Embedding checkpoint could not be persisted"));
  }
}

export function documentCheckpoint(conversationId: string, bytes: Uint8Array, extractionProfile: string, indexKey: string): DocumentCheckpoint {
  const fileKey = indexNamespace(conversationId) + "pdf-pages:" + createHash("sha256").update(bytes).digest("hex");
  const key = indexKey + ":embedding-batches";
  const profileKey = (model: string) => fileKey + ":images:" + createHash("sha256").update(model).digest("hex");
  async function getPageEmbeddings(pages: number[], model: string): Promise<Map<number, number[]>> {
    const values = await loadVectorFields(profileKey(model), pages.map(String));
    const found = new Map<number, number[]>();
    for (const [page, raw] of values) {
      try {
        const vectors = decodeVectors([raw]);
        validateVectors(vectors, 1);
        found.set(Number(page), vectors[0]);
      } catch {
        logger.warn("Ignoring unreadable image embedding checkpoint", { page });
      }
    }
    return found;
  }
  return {
    ...visualPageCheckpoint(fileKey + ":ocr:" + createHash("sha256").update(extractionProfile).digest("hex")),
    getPageEmbeddings,
    async embedPage(page, model, build) {
      const found = await getPageEmbeddings([page], model);
      const cached = found.get(page);
      if (cached) return cached;
      const embedding = await build();
      validateVectors([embedding], 1);
      await saveVectorField(profileKey(model), String(page), encodeVectors([embedding])[0]);
      return embedding;
    },
    async embedBatch(texts, build) {
      const field = createHash("sha256").update(JSON.stringify(texts)).digest("hex");
      const raw = (await loadVectorFields(key, [field])).get(field);
      if (raw) {
        try {
          const vectors = decodeVectors(JSON.parse(raw));
          validateVectors(vectors, texts.length);
          return vectors;
        } catch {
          logger.warn("Ignoring unreadable embedding batch checkpoint");
        }
      }
      const vectors = await build();
      validateVectors(vectors, texts.length);
      await saveVectorField(key, field, JSON.stringify(encodeVectors(vectors)));
      return vectors;
    },
  };
}

export function documentIndexKey(conversationId: string, format: UploadedDocumentFormat, bytes: Uint8Array, profile: string): string {
  const digest = createHash("sha256").update(JSON.stringify([format, embeddingProfile(), profile])).update(bytes).digest("hex");
  return indexNamespace(conversationId) + digest;
}

function validateVectors(embeddings: number[][], count: number): void {
  const dim = embeddings[0]?.length ?? 0;
  if (!count || count > MAX_CHUNKS_PER_DOC || count !== embeddings.length ||
      embeddings.some((row) => !row.length || row.length !== dim || !row.every(Number.isFinite))) {
    throw new Error("The embedding provider returned incomplete or incompatible passage vectors.");
  }
}

function encodeVectors(embeddings: number[][]): string[] {
  return embeddings.map((row) => Buffer.from(Float32Array.from(row).buffer).toString("base64"));
}

function decodeVectors(vectors: string[]): number[][] {
  return vectors.map((row) => {
    const buf = Buffer.from(row, "base64");
    if (buf.length % Float32Array.BYTES_PER_ELEMENT) throw new Error("Invalid vector byte length");
    return Array.from(new Float32Array(buf.buffer, buf.byteOffset, buf.length / Float32Array.BYTES_PER_ELEMENT));
  });
}

function validateIndex(value: DocumentPassages): void {
  const pages = value.pageEmbeddings ?? [];
  if (value.lexical === true) {
    if (!value.chunks.length || value.chunks.length > MAX_CHUNKS_PER_DOC || value.embeddings.length) throw new Error("Invalid lexical passage index.");
  } else if (value.chunks.length || value.embeddings.length || !pages.length) {
    validateVectors(value.embeddings, value.chunks.length);
  }
  if (pages.length) {
    if (!value.imageEmbeddingProfile || new Set(pages.map((p) => p.page)).size !== pages.length ||
        pages.some((p) => !Number.isSafeInteger(p.page) || p.page < 1 || typeof p.context !== "string")) {
      throw new Error("Invalid page embedding index.");
    }
    validateVectors(pages.map((p) => p.embedding), pages.length);
  }
}

function serialize({ chunks, embeddings, lexical, pageEmbeddings, imageEmbeddingProfile, warnings, retryable }: DocumentPassages): string {
  const images = pageEmbeddings?.map(({ page, context, embedding }) => ({ page, context, vector: encodeVectors([embedding])[0] }));
  return JSON.stringify({ chunks, lexical, vectors: encodeVectors(embeddings), images, imageEmbeddingProfile, warnings, retryable });
}

function deserialize(raw: string): DocumentPassages {
  const record: Omit<DocumentPassages, "embeddings" | "pageEmbeddings"> & {
    vectors: string[]; images?: { page: number; context: string; vector: string }[];
  } = JSON.parse(raw);
  const embeddings = decodeVectors(record.vectors);
  const pageEmbeddings = record.images?.map(({ page, context, vector }) => ({ page, context, embedding: decodeVectors([vector])[0] }));
  const value = { chunks: record.chunks, embeddings, lexical: record.lexical, pageEmbeddings, imageEmbeddingProfile: record.imageEmbeddingProfile, warnings: record.warnings, retryable: record.retryable };
  validateIndex(value);
  return value;
}

export async function readIndex(conversationId: string, key: string): Promise<DocumentPassages | undefined> {
  if (!key.startsWith(indexNamespace(conversationId))) return;
  const cached = local.get(key);
  const redis = getRedisClient();
  if (!redis) return cached;
  if (cached) {
    if (!await redis.expire(key, INDEX_TTL_SECONDS)) {
      await redis.set(key, serialize(cached), "EX", INDEX_TTL_SECONDS, "NX");
    }
    return cached;
  }
  const raw = await redis.getex(key, "EX", INDEX_TTL_SECONDS);
  if (!raw) return;
  try {
    const value = deserialize(raw);
    local.set(key, value);
    return value;
  } catch {
    logger.warn("Ignoring unreadable document index");
    return;
  }
}

export async function savePartialIndex(key: string, value: DocumentPassages): Promise<string> {
  const raw = serialize(value);
  const partial = key + ":partial:" + createHash("sha256").update(raw).digest("hex");
  local.set(partial, value);
  const redis = getRedisClient();
  if (redis) {
    await redis.set(partial, raw, "EX", INDEX_TTL_SECONDS)
      .catch(() => logger.warn("Partial document index could not be persisted"));
  }
  return partial;
}

async function loadOrBuild(conversationId: string, key: string, build: () => Promise<DocumentPassages>, signal?: AbortSignal): Promise<DocumentPassages> {
  const redis = await documentRedis();
  const lock = key + ":lease";
  const owner = randomUUID();
  let locked = false;
  let renew: NodeJS.Timeout | undefined;
  try {
    if (redis?.status && redis.status !== "ready") {
      const saved = local.get(key);
      if (saved) return saved;
    } else {
      while (true) {
        signal?.throwIfAborted();
        const saved = await readIndex(conversationId, key);
        if (saved) return saved;
        if (!redis) break;
        locked = (await redis.set(lock, owner, "PX", LEASE_MS, "NX")) === "OK";
        if (locked) {
          const published = await readIndex(conversationId, key);
          if (published) return published;
          renew = setInterval(() => {
            void redis.eval(`if ${holdsLease} then return redis.call('pexpire', KEYS[1], ARGV[2]) end`, 1, lock, owner, LEASE_MS)
              .catch(() => logger.warn("Document indexing lease renewal failed"));
          }, LEASE_MS / 3);
          renew.unref();
          break;
        }
        await delay(500, undefined, { signal });
      }
    }
    signal?.throwIfAborted();
    const value = await build();
    signal?.throwIfAborted();
    validateIndex(value);
    if (value.retryable) return value;
    if (redis) {
      const raw = serialize(value);
      const save = locked
        ? redis.eval(`if ${holdsLease} then return redis.call('set', KEYS[2], ARGV[2], 'EX', ARGV[3]) end`,
          2, lock, key, owner, raw, INDEX_TTL_SECONDS)
        : redis.set(key, raw, "EX", INDEX_TTL_SECONDS, "NX");
      try {
        if (await save) await redis.del(key + ":embedding-batches");
      } catch {
        logger.warn("Document index persistence or checkpoint cleanup failed");
      }
    }
    local.set(key, value);
    return value;
  } finally {
    clearInterval(renew);
    if (redis && locked) {
      await redis.eval(`if ${holdsLease} then return redis.call('del', KEYS[1]) end`, 1, lock, owner)
        .catch(() => logger.warn("Document indexing lease release failed"));
    }
  }
}

async function waitForIndex(promise: Promise<DocumentPassages>, signal?: AbortSignal): Promise<DocumentPassages> {
  if (!signal) return promise;
  signal.throwIfAborted();
  const { promise: cancelled, reject } = Promise.withResolvers<never>();
  const onAbort = () => reject(signal.reason);
  signal.addEventListener("abort", onAbort, { once: true });
  try {
    return await Promise.race([promise, cancelled]);
  } finally {
    signal.removeEventListener("abort", onAbort);
  }
}

export async function getOrBuildIndex(conversationId: string, key: string, build: () => Promise<DocumentPassages>, signal?: AbortSignal): Promise<DocumentPassages> {
  signal?.throwIfAborted();
  let existing = pending.get(key);
  while (existing) {
    try {
      return await waitForIndex(existing.promise, signal);
    } catch (error) {
      if (signal?.aborted || !existing.signal?.aborted) throw error;
    }
    existing = pending.get(key);
  }
  if (pending.size >= 64) throw new Error("Document indexing is busy. Retry the search shortly.");
  const promise = loadOrBuild(conversationId, key, build, signal);
  pending.set(key, { promise, signal });
  try {
    return await promise;
  } finally {
    pending.delete(key);
  }
}

export function resetIndexCache(): void {
  local.clear();
  localPages.clear();
  localBatches.clear();
}
