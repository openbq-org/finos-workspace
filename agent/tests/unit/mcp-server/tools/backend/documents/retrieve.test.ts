import { describe, it, beforeEach, afterEach } from "node:test";
import { expect } from "expect";
import { MockEmbeddingModelV3 } from "ai/test";
import { modelProfile } from "../../../../../../mcp-server/src/tools/backend/documents/document-index.ts";
import {
  embedChunks,
  retrieve,
  _resetEmbeddingModel,
  _setEmbeddingModelForTest,
} from "../../../../../../mcp-server/src/tools/backend/documents/retrieve.ts";
import {
  upsertDocument,
  _resetDocStoreState,
  type StoredDocument,
} from "../../../../../../mcp-server/src/tools/backend/documents/store.ts";

function makeMock(byText: Record<string, number[]>): MockEmbeddingModelV3 {
  return new MockEmbeddingModelV3({
    doEmbed: async ({ values }) => ({
      embeddings: values.map((v) => byText[v] ?? new Array(8).fill(0)),
      warnings: [],
    }),
  });
}

const VEC_AAPL = [1, 0, 0, 0, 0, 0, 0, 0];
const VEC_MSFT = [0, 1, 0, 0, 0, 0, 0, 0];
const VEC_FOOTBALL = [0, 0, 1, 0, 0, 0, 0, 0];

beforeEach(() => {
  _resetDocStoreState();
});

afterEach(() => {
  _resetEmbeddingModel();
});

describe("embedChunks", () => {
  it("returns one vector per chunk", async () => {
    _setEmbeddingModelForTest(
      makeMock({ "alpha": VEC_AAPL, "beta": VEC_MSFT }),
    );
    const out = await embedChunks([
      { id: "x:0", docId: "x", index: 0, text: "alpha", tokens: 1 },
      { id: "x:1", docId: "x", index: 1, text: "beta", tokens: 1 },
    ]);
    expect(out).toHaveLength(2);
    expect(out[0]).toEqual(VEC_AAPL);
    expect(out[1]).toEqual(VEC_MSFT);
  });

  it("returns [] for empty input without calling the model", async () => {
    _setEmbeddingModelForTest(makeMock({}));
    expect(await embedChunks([])).toEqual([]);
  });
});

describe("retrieve — cosine ranking", () => {
  async function seedConvo(): Promise<void> {
    const docA: StoredDocument = {
      id: "doc-aapl",
      name: "AAPL.pdf",
      format: "pdf",
      chunks: [
        { id: "doc-aapl:0", docId: "doc-aapl", index: 0, text: "AAPL revenue grew", tokens: 4 },
      ],
      embeddings: [VEC_AAPL],
      ingestedAt: Date.now(),
    };
    const docB: StoredDocument = {
      id: "doc-msft",
      name: "MSFT.pdf",
      format: "pdf",
      chunks: [
        { id: "doc-msft:0", docId: "doc-msft", index: 0, text: "MSFT cloud growth", tokens: 4 },
      ],
      embeddings: [VEC_MSFT],
      ingestedAt: Date.now(),
    };
    const docC: StoredDocument = {
      id: "doc-sport",
      name: "Football.pdf",
      format: "pdf",
      chunks: [
        { id: "doc-sport:0", docId: "doc-sport", index: 0, text: "soccer match results", tokens: 4 },
      ],
      embeddings: [VEC_FOOTBALL],
      ingestedAt: Date.now(),
    };
    await upsertDocument("c1", docA);
    await upsertDocument("c1", docB);
    await upsertDocument("c1", docC);
  }

  it("orders results by cosine similarity to the query vector", async () => {
    await seedConvo();
    _setEmbeddingModelForTest(makeMock({ "tell me about AAPL": VEC_AAPL }));

    const hits = await retrieve("c1", "tell me about AAPL", { topK: 3 });
    expect(hits).toHaveLength(3);
    expect(hits[0].doc.id).toBe("doc-aapl");
    expect(hits[0].score).toBeCloseTo(1, 4);
    expect(hits[0].score).toBeGreaterThan(hits[1].score);
  });

  it("respects topK by truncating", async () => {
    await seedConvo();
    _setEmbeddingModelForTest(makeMock({ "x": VEC_AAPL }));
    const hits = await retrieve("c1", "x", { topK: 1 });
    expect(hits).toHaveLength(1);
    expect(hits[0].doc.id).toBe("doc-aapl");
  });

  it("respects docIds filter", async () => {
    await seedConvo();
    _setEmbeddingModelForTest(makeMock({ "anything": VEC_AAPL }));
    const hits = await retrieve("c1", "anything", {
      topK: 5,
      docIds: ["doc-msft"],
    });
    expect(hits).toHaveLength(1);
    expect(hits[0].doc.id).toBe("doc-msft");
  });

  it("returns [] when no docs are loaded for the conversation", async () => {
    _setEmbeddingModelForTest(makeMock({ "x": VEC_AAPL }));
    const hits = await retrieve("never-seen", "x", { topK: 5 });
    expect(hits).toEqual([]);
  });
});

it("combines matching page images and passages, then uses the reranker's order and scores", async () => {
  const env = { ...process.env };
  const fetch = globalThis.fetch;
  try {
    const model = "nvidia:synthetic/multimodal";
    process.env.AGENT_EMBED_MODEL = model;
    process.env.AGENT_IMAGE_EMBED_MODEL = model;
    process.env.NVIDIA_API_KEY = "test-only";
    delete process.env.AGENT_RERANK_MODEL;
    _setEmbeddingModelForTest(makeMock({ costs: [1, 0] }));
    const chunks = [
      { id: "file:0", docId: "file", index: 0, page: 1, text: "Budget", tokens: 1 },
      { id: "file:1", docId: "file", index: 1, page: 13, text: "East cost chart", tokens: 3, kind: "visual" as const },
    ];
    await upsertDocument("scope", {
      id: "file", name: "costs.pdf", format: "pdf", ingestedAt: Date.now(), chunks, embeddings: [[1, 0], [0.1, 1]],
      imageEmbeddingProfile: modelProfile(model), pageEmbeddings: [{ page: 13, context: "Figure 2", embedding: [1, 0] }],
    });
    const fused = await retrieve("scope", "costs", { topK: 2 });
    expect(fused.map(h => h.chunk.page)).toEqual([13, 1]);
    process.env.AGENT_RERANK_MODEL = "nvidia:synthetic/reranker";
    globalThis.fetch = async (_url, init) => {
      expect(JSON.parse(String(init?.body)).passages).toEqual([{ text: "East cost chart" }, { text: "Budget" }]);
      return Response.json({ rankings: [{ index: 1, logit: -1 }, { index: 0, logit: -3 }] });
    };
    const ranked = await retrieve("scope", "costs", { topK: 1 });
    expect(ranked.map(h => [h.chunk.page, h.score])).toEqual([[1, -1]]);
  } finally {
    for (const key of ["AGENT_EMBED_MODEL", "AGENT_IMAGE_EMBED_MODEL", "NVIDIA_API_KEY", "AGENT_RERANK_MODEL"]) {
      if (env[key] === undefined) delete process.env[key];
      else process.env[key] = env[key];
    }
    globalThis.fetch = fetch;
  }
});

it("retrieves a scan by pixels alone and preserves its visual rank without text to rerank", async () => {
  const saved = { ...process.env };
  const fetch = globalThis.fetch;
  try {
    const model = "nvidia:synthetic/image-encoder";
    process.env.AGENT_IMAGE_EMBED_MODEL = model;
    process.env.AGENT_RERANK_MODEL = "nvidia:synthetic/reranker";
    process.env.NVIDIA_API_KEY = "test-only";
    const requests: string[] = [];
    globalThis.fetch = async (url, init) => {
      requests.push(String(url));
      expect(JSON.parse(String(init?.body))).toMatchObject({ model: "synthetic/image-encoder", input_type: "query" });
      return Response.json({ data: [{ embedding: [0, 1] }] });
    };
    await upsertDocument("scan-search", {
      id: "scan", name: "plots.pdf", format: "pdf", chunks: [], embeddings: [], ingestedAt: Date.now(),
      imageEmbeddingProfile: modelProfile(model),
      pageEmbeddings: [{ page: 1, context: "", embedding: [1, 0] }, { page: 15, context: "", embedding: [0, 1] }],
    });
    const [match] = await retrieve("scan-search", "scatterplot", { topK: 1 });
    expect(match.chunk.page).toBe(15);
    expect(match.chunk.text).toContain("No transcribed text");
    expect(requests).toEqual(["https://integrate.api.nvidia.com/v1/embeddings"]);
  } finally {
    for (const key of ["AGENT_IMAGE_EMBED_MODEL", "AGENT_RERANK_MODEL", "NVIDIA_API_KEY"]) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
    globalThis.fetch = fetch;
  }
});
