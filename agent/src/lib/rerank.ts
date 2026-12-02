import { z } from "zod";
import { rerankModelId } from "./retrieval-models.ts";

export interface RankedPassage {
  index: number;
  score?: number;
}

interface RerankResult {
  rankings: RankedPassage[];
  warning?: string;
}

const responseSchema = z.object({
  rankings: z.array(z.object({ index: z.number().int().nonnegative(), logit: z.number().finite() })),
});

export function rerankCandidateCount(topK: number): number {
  return rerankModelId() ? Math.min(512, topK * 4) : topK;
}

const nvidiaReranker = /^nvidia:([a-zA-Z0-9][a-zA-Z0-9_-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*)$/;

export function hasReranker(): boolean {
  return !!process.env.NVIDIA_API_KEY && nvidiaReranker.test(rerankModelId());
}

async function rerankBatch(query: string, passages: string[], signal?: AbortSignal): Promise<RerankResult> {
  signal?.throwIfAborted();
  const fallback = passages.map((_, index) => ({ index }));
  const configured = rerankModelId();
  if (!configured || !passages.length) return { rankings: fallback };
  const match = nvidiaReranker.exec(configured);
  if (!match || !process.env.NVIDIA_API_KEY) {
    return { rankings: fallback, warning: "Reranking needs an NVIDIA reranking model and NVIDIA_API_KEY. Results use the original retrieval order." };
  }
  const model = match[1];
  try {
    const deadline = AbortSignal.timeout(90_000);
    const response = await fetch(`https://ai.api.nvidia.com/v1/retrieval/${model}/reranking`, {
      method: "POST",
      headers: { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}`, "Content-Type": "application/json" },
      body: JSON.stringify({ model, query: { text: query }, passages: passages.map(text => ({ text })) }),
      redirect: "error",
      signal: signal ? AbortSignal.any([signal, deadline]) : deadline,
    });
    if (!response.ok) {
      await response.body?.cancel();
      return { rankings: fallback, warning: `The reranker returned HTTP ${response.status}. Results use the original retrieval order.` };
    }
    const { rankings } = responseSchema.parse(await response.json());
    const unique = new Set(rankings.map(item => item.index));
    if (rankings.length !== passages.length || unique.size !== passages.length || rankings.some(item => item.index >= passages.length)) {
      return { rankings: fallback, warning: "The reranker returned an incomplete ranking. Results use the original retrieval order." };
    }
    rankings.sort((a, b) => b.logit - a.logit || a.index - b.index);
    return { rankings: rankings.map(({ index, logit }) => ({ index, score: logit })) };
  } catch {
    signal?.throwIfAborted();
    return { rankings: fallback, warning: "The reranker could not score the candidates. Results use the original retrieval order." };
  }
}

export async function rerankPassages(query: string, passages: string[], signal?: AbortSignal): Promise<RerankResult> {
  if (passages.length <= 128 || !rerankModelId()) return rerankBatch(query, passages, signal);
  const rankings: RankedPassage[] = [];
  for (let offset = 0; offset < passages.length; offset += 128) {
    const batch = await rerankBatch(query, passages.slice(offset, offset + 128), signal);
    if (batch.warning) return { rankings: passages.map((_, index) => ({ index })), warning: batch.warning };
    for (const item of batch.rankings) rankings.push({ ...item, index: item.index + offset });
  }
  rankings.sort((a, b) => (b.score ?? 0) - (a.score ?? 0) || a.index - b.index);
  return { rankings };
}
