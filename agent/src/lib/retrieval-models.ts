import { createHash } from "node:crypto";

export function imageEmbeddingModelId(): string {
  return process.env.AGENT_IMAGE_EMBED_MODEL?.trim() ?? "";
}

export function rerankModelId(): string {
  return process.env.AGENT_RERANK_MODEL?.trim() ?? "";
}

export function modelProfile(model: string): string {
  const endpoints: Record<string, string | undefined> = {
    ollama: process.env.OLLAMA_BASE_URL || "http://localhost:11434/api",
    openai: process.env.OPENAI_BASE_URL || "https://api.openai.com/v1",
  };
  const endpoint = endpoints[model.split(":", 1)[0]] ?? "";
  return createHash("sha256").update(JSON.stringify([model, endpoint])).digest("hex");
}

export function textEmbeddingModelId(): string {
  return process.env.AGENT_EMBED_MODEL?.trim() || imageEmbeddingModelId();
}

export function embeddingProfile(): string {
  return "complete-passages-v2:" + modelProfile(textEmbeddingModelId());
}
