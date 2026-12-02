import { afterEach, beforeEach, describe, it } from "node:test";
import { expect } from "expect";
import type { Redis } from "ioredis";
import { _setRedisClientForTest } from "../../../../../../mcp-server/src/lib/redis.ts";
import { INDEX_TTL_SECONDS, documentCheckpoint, documentIndexKey } from "../../../../../../mcp-server/src/tools/backend/documents/document-index.ts";
import {
  documentProfileMatches, ensureHydrated, indexDocument, listDocumentMetadata, listDocuments, removeDocument, _resetDocStoreState,
} from "../../../../../../mcp-server/src/tools/backend/documents/store.ts";

const source = Buffer.from("Annual report");
const attachment = { id: "upload", name: "report.pdf", format: "pdf" as const };
const passages = {
  chunks: [{ id: "upload:0", docId: "upload", index: 0, page: 3, text: "Net sales", tokens: 2 }],
  embeddings: [[0.5, 1]],
};
const oldAuth = process.env.AGENT_AUTH;
const oldModel = process.env.AGENT_EMBED_MODEL;

function checkpointFor(scope: string, bytes: Buffer, profile: string) {
  return documentCheckpoint(scope, bytes, profile, documentIndexKey(scope, "pdf", bytes, profile));
}
beforeEach(() => {
  process.env.AGENT_AUTH = "workspace";
  _setRedisClientForTest(null);
  _resetDocStoreState();
});
afterEach(() => {
  if (oldAuth === undefined) delete process.env.AGENT_AUTH;
  else process.env.AGENT_AUTH = oldAuth;
  if (oldModel === undefined) delete process.env.AGENT_EMBED_MODEL;
  else process.env.AGENT_EMBED_MODEL = oldModel;
  _setRedisClientForTest(undefined);
  _resetDocStoreState();
});

describe("reusable document indexes", () => {
  it("resumes completed PDF pages after an interrupted build and a process restart", async () => {
    const hashes = new Map<string, Record<string, string>>();
    const ttls = new Map<string, number>();
    _setRedisClientForTest({
      async hgetall(key: string) { return hashes.get(key) ?? {}; },
      async getex() { return null; },
      async set() { return "OK"; },
      async eval(command: string, _keys: number, key: string, field: number, raw: string, ttl: number) {
        if (command.includes("'hset'")) {
          hashes.set(key, { ...hashes.get(key), [field]: raw });
          ttls.set(key, ttl);
        }
        return 1;
      },
    } as unknown as Redis);
    await expect(indexDocument("alice:first", attachment, source, "visual-v2", async (checkpoint) => {
      await Promise.all([checkpoint.setPage(1, {}), checkpoint.setPage(13, { text: "Chart caption" })]);
      throw new Error("interrupted");
    })).rejects.toThrow("interrupted");
    expect([...ttls.values()]).toEqual([INDEX_TTL_SECONDS]);
    _resetDocStoreState();
    process.env.AGENT_EMBED_MODEL = "ollama:another-embedding-model";
    const resume = checkpointFor("alice:later", source, "visual-v2");
    expect(await resume.getPages()).toEqual(new Map([[1, {}], [13, { text: "Chart caption" }]]));
    expect(await checkpointFor("bob:first", source, "visual-v2").getPages()).toHaveProperty("size", 0);
    expect(await checkpointFor("alice:first", source, "visual-v3").getPages()).toHaveProperty("size", 0);
    expect(await checkpointFor("alice:first", Buffer.from("revised report"), "visual-v2").getPages()).toHaveProperty("size", 0);
    process.env.AGENT_AUTH = "none";
    await checkpointFor("alice:first", source, "visual-v2").setPage(1, { unreadable: true });
    expect(await checkpointFor("alice:later", source, "visual-v2").getPages()).toHaveProperty("size", 0);
  });

  it("reuses interrupted batches by their exact ordered inputs and stores page vectors in their own model space", async () => {
    const hashes = new Map<string, Record<string, string>>();
    _setRedisClientForTest({
      async hmget(key: string, ...fields: string[]) { return fields.map(f => hashes.get(key)?.[f] ?? null); },
      async eval(_command: string, _keys: number, key: string, field: string, raw: string) {
        hashes.set(key, { ...hashes.get(key), [field]: raw });
        return 1;
      },
    } as unknown as Redis);
    let calls = 0;
    const embed = async () => { calls++; return [[1, 0.25], [0.25, 1]]; };
    const checkpoint = checkpointFor("alice:first", source, "v1");
    await checkpoint.embedBatch(["A", "B"], embed);
    await checkpoint.embedPage(14, "image-model", async () => [0.5, 1, 0.25]);
    _resetDocStoreState();
    const resumed = checkpointFor("alice:second", source, "v1");
    expect(await resumed.embedBatch(["A", "B"], embed)).toEqual([[1, 0.25], [0.25, 1]]);
    expect(await resumed.getPageEmbeddings([2, 14], "image-model")).toEqual(new Map([[14, [0.5, 1, 0.25]]]));
    expect(await resumed.getPageEmbeddings([14], "new-image-model")).toHaveProperty("size", 0);
    expect(await checkpointFor("bob:second", source, "v1").getPageEmbeddings([14], "image-model")).toHaveProperty("size", 0);
    expect(await checkpointFor("alice:second", source, "changed-ocr").getPageEmbeddings([14], "image-model")).toHaveProperty("size", 1);
    await resumed.embedBatch(["B", "A"], embed);
    process.env.AGENT_EMBED_MODEL = "ollama:different";
    await checkpointFor("alice:first", source, "v1").embedBatch(["A", "B"], embed);
    expect(calls).toBe(3);
  });

  it("lets a waiting chat take over from a cancelled build and reuse completed pages", async () => {
    const started = Promise.withResolvers<void>();
    const cancelled = Promise.withResolvers<void>();
    const controller = new AbortController();
    const first = indexDocument("alice:a", attachment, source, "v1", async (checkpoint) => {
      await checkpoint.setPage(10, { text: "completed" });
      started.resolve();
      await cancelled.promise;
      controller.signal.throwIfAborted();
      return passages;
    }, controller.signal);
    await started.promise;
    const survivor = indexDocument("alice:b", attachment, source, "v1", async (checkpoint) => {
      expect((await checkpoint.getPages()).get(10)?.text).toBe("completed");
      return passages;
    });
    controller.abort(new Error("owner cancelled"));
    cancelled.resolve();
    await expect(first).rejects.toThrow("owner cancelled");
    expect((await survivor).chunks).toEqual(passages.chunks);
  });

  it("lets a waiting caller cancel independently", async () => {
    const gate = Promise.withResolvers<void>();
    const first = indexDocument("alice:a", attachment, source, "v1", async () => { await gate.promise; return passages; });
    const controller = new AbortController();
    const waiter = indexDocument("alice:b", attachment, source, "v1", async () => passages, controller.signal);
    controller.abort(new Error("waiter cancelled"));
    try {
      await expect(waiter).rejects.toThrow("waiter cancelled");
    } finally {
      gate.resolve();
    }
    expect((await first).chunks).toEqual(passages.chunks);
    expect(listDocuments("alice:b")).toEqual([]);
  });

  it("shares concurrent work for the same user's authorized bytes and binds citations to each chat", async () => {
    let builds = 0;
    const build = async () => { builds++; return passages; };
    const [first, second] = await Promise.all([
      indexDocument("alice:a", attachment, source, "reader-v1", build),
      indexDocument("alice:b", { ...attachment, id: "other", name: "renamed.pdf" }, source, "reader-v1", build),
    ]);
    expect(builds).toBe(1);
    expect(first.chunks[0].docId).toBe("upload");
    expect(second.chunks[0]).toMatchObject({ id: "other:0", docId: "other", page: 3 });
    expect(listDocuments("alice:b").map((d) => d.name)).toEqual(["renamed.pdf"]);
    expect(listDocuments("alice:c")).toEqual([]);
    await indexDocument("bob:a", attachment, source, "reader-v1", build);
    expect(builds).toBe(2);
  });

  it("loads persisted passages and vectors from a compact chat binding after the MCP cache is cleared", async () => {
    const records = new Map<string, string>();
    const bindings = new Map<string, Record<string, string>>();
    let reads = 0;
    _setRedisClientForTest({
      async set(key: string, value: string) { records.set(key, value); return "OK"; },
      async getex(key: string) { reads++; return records.get(key) ?? null; },
      async expire(key: string) { return Number(records.has(key) || bindings.has(key)); },
      async hgetall(key: string) { return bindings.get(key) ?? {}; },
      async eval(command: string, keys: number, key: string, ...args: string[]) {
        if (command.includes("'hset'")) {
          const [, id, , value] = args;
          bindings.set(key, { ...bindings.get(key), [id]: value });
        } else if (keys === 2) {
          const [index, , value] = args;
          records.set(index, value);
        } else {
          records.delete(key);
        }
        return 1;
      },
    } as unknown as Redis);
    const pageEmbeddings = [{ page: 12, context: "Weather map", embedding: [0.25, 0.75, 1] }];
    const mixed = { ...passages, imageEmbeddingProfile: "multimodal", pageEmbeddings };
    await indexDocument("alice:a", attachment, source, "v1", async () => mixed);
    const binding = JSON.parse(bindings.get("agent:doc:alice:a")!.upload);
    expect(binding.indexKey).toBeDefined();
    expect(binding.chunks).toBeUndefined();
    expect(binding.embeddings).toBeUndefined();
    _resetDocStoreState();
    const initialReads = reads;
    expect(await listDocumentMetadata("alice:a")).toMatchObject([{ id: attachment.id, chunkCount: 1 }]);
    expect(reads).toBe(initialReads);
    expect(listDocuments("alice:a")).toEqual([]);
    await ensureHydrated("alice:a");
    expect(listDocuments("alice:a")[0]).toMatchObject(passages);
    expect(listDocuments("alice:a")[0].pageEmbeddings).toEqual(pageEmbeddings);
    const renamed = { ...attachment, id: "copy", name: "second.pdf" };
    const restored = await indexDocument("alice:b", renamed, source, "v1", async () => {
      throw new Error("Persisted index must be reused");
    });
    expect(restored.chunks[0]).toMatchObject({ docId: "copy", text: "Net sales", page: 3 });
  });

  it("indexes an image-only document and lists its page embeddings", async () => {
    const images = { pageEmbeddings: [{ page: 1, context: "", embedding: [0.25, 1] }], imageEmbeddingProfile: "images-v1" };
    const doc = await indexDocument("alice:first", attachment, source, "v1", async () => ({ ...images, chunks: [], embeddings: [] }));
    expect(doc).toMatchObject(images);
    expect(await listDocumentMetadata("alice:first")).toMatchObject([{ chunkCount: 0, pageEmbeddingCount: 1 }]);
    await expect(indexDocument("alice:invalid", attachment, source, "v2", async () => ({
      ...images, pageEmbeddings: [{ page: 1, context: "", embedding: [NaN] }], chunks: [], embeddings: [],
    }))).rejects.toThrow("incompatible passage vectors");
  });

  it("keeps unsigned chats separate even when they supply scope keys with the same prefix", async () => {
    process.env.AGENT_AUTH = "none";
    let builds = 0;
    const build = async () => { builds++; return passages; };
    for (const chat of ["alice:a", "alice:b"]) await indexDocument(chat, attachment, source, "v1", build);
    expect(builds).toBe(2);
  });

  it("reindexes replaced bytes or changed extraction and embedding settings", async () => {
    let builds = 0;
    const build = async () => { builds++; return passages; };
    const changed = Buffer.from("Revised annual report");
    await indexDocument("alice:a", attachment, source, "v1", build);
    await indexDocument("alice:a", attachment, changed, "v1", build);
    const previous = await indexDocument("alice:a", attachment, changed, "v2", build);
    expect(documentProfileMatches(previous, "v1")).toBe(false);
    process.env.AGENT_EMBED_MODEL = "ollama:other";
    expect(documentProfileMatches(previous, "v2")).toBe(false);
    const latest = await indexDocument("alice:a", attachment, changed, "v2", build);
    expect(documentProfileMatches(latest, "v2")).toBe(true);
    expect(builds).toBe(4);
    await removeDocument("alice:a", previous);
    expect(listDocuments("alice:a")).toEqual([latest]);
    await removeDocument("alice:a", latest);
    expect(listDocuments("alice:a")).toEqual([]);
  });

  it("preserves partial coverage in the chat and retries it on authorized reattachment", async () => {
    const partial = await indexDocument("alice:a", attachment, source, "v1", async () => ({
      ...passages, warnings: ["Page 2 could not be read."], retryable: true,
    }));
    expect(listDocuments("alice:a")[0].warnings).toEqual(partial.warnings);
    const complete = await indexDocument("alice:b", attachment, source, "v1", async () => passages);
    expect(complete.warnings).toBeUndefined();
    expect(complete.indexKey).toBeDefined();
  });

  it("rejects incomplete embeddings and releases failed work for retry", async () => {
    await expect(indexDocument("alice:a", attachment, source, "v1", async () => ({
      ...passages, embeddings: [],
    }))).rejects.toThrow("incompatible passage vectors");
    expect(listDocuments("alice:a")).toEqual([]);
    const complete = await indexDocument("alice:a", attachment, source, "v1", async () => passages);
    expect(complete.embeddings).toEqual([[0.5, 1]]);
  });
});
