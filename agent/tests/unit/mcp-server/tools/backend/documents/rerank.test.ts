import { afterEach, beforeEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { rerankCandidateCount, rerankPassages } from "../../../../../../src/lib/rerank.ts";

const model = "nvidia/nemotron-3.5-rerank-8b";
const priorModel = process.env.AGENT_RERANK_MODEL;
const priorKey = process.env.NVIDIA_API_KEY;
const priorFetch = globalThis.fetch;
const passages = ["A table about costs", "A chart about growth", "Supply volumes"];

beforeEach(() => {
  process.env.AGENT_RERANK_MODEL = "nvidia:" + model;
  process.env.NVIDIA_API_KEY = "test-only";
});
afterEach(() => {
  if (priorModel === undefined) delete process.env.AGENT_RERANK_MODEL;
  else process.env.AGENT_RERANK_MODEL = priorModel;
  if (priorKey === undefined) delete process.env.NVIDIA_API_KEY;
  else process.env.NVIDIA_API_KEY = priorKey;
  globalThis.fetch = priorFetch;
});

describe("document reranking", () => {
  it("sends the question and candidate passages to the configured model and orders by its logits", async () => {
    assert.equal(rerankCandidateCount(5), 20);
    globalThis.fetch = async (url, init) => {
      assert.equal(url, `https://ai.api.nvidia.com/v1/retrieval/${model}/reranking`);
      assert.equal(new Headers(init?.headers).get("Authorization"), "Bearer test-only");
      assert.deepEqual(JSON.parse(String(init?.body)), { model, query: { text: "growth" }, passages: passages.map(text => ({ text })) });
      return Response.json({ rankings: [{ index: 2, logit: -10 }, { index: 0, logit: -3 }, { index: 1, logit: 4 }] });
    };
    assert.deepEqual(await rerankPassages("growth", passages), { rankings: [{ index: 1, score: 4 }, { index: 0, score: -3 }, { index: 2, score: -10 }] });
  });

  it("keeps all candidates in their original order and reports a missing or repeated index", async () => {
    for (const rankings of [[{ index: 1, logit: 4 }], [0, 1, 1].map(index => ({ index, logit: 1 })), [1, 2, 3].map(index => ({ index, logit: 1 }))]) {
      globalThis.fetch = async () => Response.json({ rankings });
      const result = await rerankPassages("growth", passages);
      assert.match(result.warning ?? "", /incomplete ranking/);
      assert.deepEqual(result.rankings, [{ index: 0 }, { index: 1 }, { index: 2 }]);
    }
  });

  it("preserves retrieval results when the provider is unavailable", async () => {
    globalThis.fetch = async () => new Response(null, { status: 503 });
    const result = await rerankPassages("growth", passages);
    assert.match(result.warning ?? "", /HTTP 503/);
    assert.deepEqual(result.rankings, [{ index: 0 }, { index: 1 }, { index: 2 }]);
  });

  it("honors user cancellation without returning fallback results", async () => {
    const controller = new AbortController();
    globalThis.fetch = async () => {
      controller.abort(new Error("cancelled"));
      throw controller.signal.reason;
    };
    await assert.rejects(rerankPassages("growth", passages, controller.signal), /cancelled/);
  });

  it("makes no requests when reranking is disabled or misconfigured", async () => {
    let calls = 0;
    globalThis.fetch = async () => { calls++; throw new Error("unexpected fetch"); };
    delete process.env.AGENT_RERANK_MODEL;
    assert.equal(rerankCandidateCount(5), 5);
    assert.equal((await rerankPassages("growth", passages)).warning, undefined);
    process.env.AGENT_RERANK_MODEL = "nvidia:../../bogus";
    assert.ok((await rerankPassages("growth", passages)).warning);
    assert.equal(calls, 0);
  });
});
