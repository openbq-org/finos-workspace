import { z } from "zod";
import type { VisualPage } from "./pdf-visuals.ts";

import { imageEmbeddingModelId } from "../../../../../src/lib/retrieval-models.ts";
export { imageEmbeddingModelId } from "../../../../../src/lib/retrieval-models.ts";
const responseSchema = z.object({
  data: z.tuple([z.object({ embedding: z.array(z.number()).nonempty().refine(vector => vector.some(value => value !== 0)) })]),
});

export function imageEmbeddingProblem(): string | undefined {
  const model = imageEmbeddingModelId();
  if (!model.startsWith("nvidia:") || !model.slice("nvidia:".length).trim()) {
    return "AGENT_IMAGE_EMBED_MODEL requires an image-capable embedding model written nvidia:<model>.";
  }
  if (!process.env.NVIDIA_API_KEY) return "The configured image embedding model requires NVIDIA_API_KEY.";
}

async function embedInput(input: string, image: boolean, signal?: AbortSignal): Promise<number[]> {
  const problem = imageEmbeddingProblem();
  if (problem) throw new Error(problem);
  const timeout = AbortSignal.timeout(90_000);
  const response = await fetch("https://integrate.api.nvidia.com/v1/embeddings", {
    method: "POST",
    headers: { Authorization: `Bearer ${process.env.NVIDIA_API_KEY}`, "Content-Type": "application/json" },
    redirect: "error",
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
    body: JSON.stringify({
      model: imageEmbeddingModelId().slice("nvidia:".length),
      input: [input],
      input_type: image ? "passage" : "query",
      modality: image ? "image" : "text",
      encoding_format: "float",
      truncate: "NONE",
    }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`The image embedding provider returned HTTP ${response.status}.`);
  }
  const parsed = responseSchema.safeParse(await response.json());
  if (!parsed.success) throw new Error("The image embedding provider returned an invalid vector.");
  return parsed.data.data[0].embedding;
}

export function embedPageImage(page: VisualPage, signal?: AbortSignal): Promise<number[]> {
  return embedInput(`data:${page.mediaType};base64,${page.imageBase64}`, true, signal);
}

export function embedImageQuery(query: string, signal?: AbortSignal): Promise<number[]> {
  return embedInput(query, false, signal);
}
