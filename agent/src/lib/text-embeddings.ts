import type { EmbeddingModel } from "ai";
import { createOpenAI } from "@ai-sdk/openai";
import { createOpenRouter } from "@openrouter/ai-sdk-provider";
import { createOllama } from "ollama-ai-provider-v2";
import { embeddingProfile, textEmbeddingModelId } from "./retrieval-models.ts";

type EmbedKind = "query" | "passage";

function withInputType(kind: EmbedKind): typeof fetch {
  return ((input: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body));
    return fetch(input, {
      ...init,
      body: JSON.stringify({ ...body, input_type: kind, truncate: "NONE" }),
    });
  }) as typeof fetch;
}

interface EmbeddingProvider {
  keyEnv?: string;
  model: (modelId: string, kind: EmbedKind, apiKey: string) => EmbeddingModel;
}

const EMBEDDING_PROVIDERS: Record<string, EmbeddingProvider> = {
  openai: {
    keyEnv: "OPENAI_API_KEY",
    model: (id, _kind, apiKey) => createOpenAI({ apiKey }).textEmbeddingModel(id),
  },
  openrouter: {
    keyEnv: "OPENROUTER_API_KEY",
    model: (id, _kind, apiKey) => createOpenRouter({ apiKey }).textEmbeddingModel(id),
  },
  nvidia: {
    keyEnv: "NVIDIA_API_KEY",
    model: (id, kind, apiKey) =>
      createOpenAI({
        apiKey,
        baseURL: "https://integrate.api.nvidia.com/v1",
        fetch: withInputType(kind),
      }).textEmbeddingModel(id),
  },
  ollama: {
    model: (id) =>
      createOllama({ baseURL: process.env.OLLAMA_BASE_URL || "http://localhost:11434/api" }).textEmbeddingModel(id),
  },
};

export const EMBEDDING_PROVIDER_NAMES = Object.keys(EMBEDDING_PROVIDERS);

function splitModelId(raw: string): { provider: string; modelId: string } | null {
  const colon = raw.indexOf(":");
  if (colon <= 0 || colon === raw.length - 1) return null;
  return { provider: raw.slice(0, colon), modelId: raw.slice(colon + 1) };
}

export function embeddingProblem(): string | null {
  const raw = textEmbeddingModelId();
  if (!raw) return "AGENT_EMBED_MODEL is not set: text search needs an embedding model, written <provider>:<model>.";
  const parsed = splitModelId(raw);
  const provider = parsed && EMBEDDING_PROVIDERS[parsed.provider];
  if (!parsed || !provider) {
    return `AGENT_EMBED_MODEL "${raw}" must be <provider>:<model> with a provider that embeds (${Object.keys(EMBEDDING_PROVIDERS).join(", ")}).`;
  }
  if (provider.keyEnv && !process.env[provider.keyEnv]) {
    return `AGENT_EMBED_MODEL names ${parsed.provider}, which needs ${provider.keyEnv}.`;
  }
  return null;
}

const _embedModels: Partial<Record<EmbedKind, EmbeddingModel>> = {};
let cachedEmbeddingProfile: string | undefined;

export function hasEmbeddingModel(): boolean {
  return (cachedEmbeddingProfile === embeddingProfile() && !!_embedModels.query) || !embeddingProblem();
}

export function getEmbeddingModel(kind: EmbedKind): EmbeddingModel {
  const profile = embeddingProfile();
  if (profile !== cachedEmbeddingProfile) {
    _resetEmbeddingModel();
    cachedEmbeddingProfile = profile;
  }
  const memoized = _embedModels[kind];
  if (memoized) return memoized;
  const problem = embeddingProblem();
  if (problem) throw new Error(problem);
  const { provider, modelId } = splitModelId(textEmbeddingModelId())!;
  const { keyEnv, model } = EMBEDDING_PROVIDERS[provider];
  return (_embedModels[kind] = model(modelId, kind, keyEnv ? process.env[keyEnv]! : ""));
}

export function _resetEmbeddingModel(): void {
  delete _embedModels.query;
  delete _embedModels.passage;
}

export function _setEmbeddingModelForTest(model: EmbeddingModel): void {
  cachedEmbeddingProfile = embeddingProfile();
  _embedModels.query = model;
  _embedModels.passage = model;
}
