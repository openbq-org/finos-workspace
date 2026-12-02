import { createHash } from "node:crypto";
import { cosineSimilarity, embed, embedMany } from "ai";
import { createBoundedCache } from "./bounded-cache.ts";
import { hasReranker, rerankCandidateCount, rerankPassages } from "./rerank.ts";
import { embeddingProfile, rerankModelId } from "./retrieval-models.ts";
import { embeddingProblem, getEmbeddingModel } from "./text-embeddings.ts";

const cache = createBoundedCache<string, number[]>({
  maxEntries: 8192, ttlMs: 30 * 60_000, maxWeight: 64 * 1024 * 1024, weigh: vector => vector.length * 8,
});

export function canRankCandidates(): boolean {
  return !embeddingProblem() || hasReranker();
}

interface RankOptions {
  scope?: string;
  signal?: AbortSignal;
  limit?: number;
  rerankLimit?: number;
}

async function passageVectors(passages: readonly string[], scope: string | undefined, signal: AbortSignal) {
  const profile = embeddingProfile();
  const keys = passages.map(text => createHash("sha256").update(JSON.stringify([scope, profile, text])).digest("hex"));
  const vectors = new Map<string, number[]>();
  const missing = new Map<string, string>();
  for (const [i, key] of keys.entries()) {
    const vector = scope ? cache.get(key) : undefined;
    if (vector) vectors.set(key, vector);
    else missing.set(key, passages[i]);
  }
  const entries = [...missing];
  for (let offset = 0; offset < entries.length; offset += 128) {
    const batch = entries.slice(offset, offset + 128);
    const result = await embedMany({
      model: getEmbeddingModel("passage"), values: batch.map(([, text]) => text),
      abortSignal: signal, maxRetries: 0, providerOptions: { ollama: { truncate: false } },
    });
    if (result.embeddings.length !== batch.length) throw new Error("Incomplete passage vectors.");
    for (const [i, [key]] of batch.entries()) {
      const vector = result.embeddings[i];
      if (!vector.some(value => value !== 0) || !vector.every(Number.isFinite)) throw new Error("Invalid passage vector.");
      vectors.set(key, vector);
      if (scope) cache.set(key, vector);
    }
  }
  return keys.map(key => vectors.get(key)!);
}

export async function rankCandidates(query: string, passages: readonly string[], options: RankOptions = {}) {
  options.signal?.throwIfAborted();
  let indexes = passages.map((_, index) => index);
  const limit = options.limit ?? indexes.length;
  let ranked = false;
  if (!query.trim() || !indexes.length || !limit || !canRankCandidates()) return { indexes: indexes.slice(0, limit), ranked };
  const deadline = AbortSignal.timeout(30_000);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  if (!embeddingProblem()) {
    try {
      const { embedding } = await embed({ model: getEmbeddingModel("query"), value: query, abortSignal: signal,
        maxRetries: 0, providerOptions: { ollama: { truncate: false } } });
      if (!embedding.some(value => value !== 0) || !embedding.every(Number.isFinite)) throw new Error("Invalid query vector.");
      const vectors = await passageVectors(passages, options.scope, signal);
      const scores = vectors.map(vector => cosineSimilarity(embedding, vector));
      if (scores.every(Number.isFinite)) {
        indexes.sort((a, b) => scores[b] - scores[a] || a - b);
        ranked = true;
      }
    } catch {
      options.signal?.throwIfAborted();
    }
  }
  if (rerankModelId() && !signal.aborted) {
    const size = ranked ? (options.rerankLimit ?? rerankCandidateCount(limit)) : indexes.length;
    const candidates = indexes.slice(0, size);
    const result = await rerankPassages(query, candidates.map(index => passages[index]), signal).catch(() => undefined);
    options.signal?.throwIfAborted();
    if (result && !result.warning) {
      indexes = [...result.rankings.map(item => candidates[item.index]), ...indexes.slice(candidates.length)];
      ranked = true;
    }
  }
  return { indexes: indexes.slice(0, limit), ranked };
}
