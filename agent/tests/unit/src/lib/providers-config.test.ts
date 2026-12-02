import { describe, it } from "node:test";
import { generateText } from "ai";
import { expect } from "expect";

const KEYS = ["OPENAI_API_KEY", "NVIDIA_API_KEY"] as const;

async function withProviders<T>(
  env: Partial<Record<(typeof KEYS)[number], string>>,
  fn: (mod: typeof import("../../../../src/lib/providers.ts")) => T,
): Promise<T> {
  const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
  for (const k of KEYS) {
    if (env[k] === undefined) delete process.env[k];
    else process.env[k] = env[k];
  }
  try {
    return await fn(await import(`../../../../src/lib/providers.ts?config=${crypto.randomUUID()}`));
  } finally {
    for (const k of KEYS) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

describe("resolveModel", () => {
  it("strips only the provider prefix, keeping any vendor segment of the model id", async () => {
    const id = await withProviders({ NVIDIA_API_KEY: "test-key" }, (m) => (m.resolveModel("nvidia:vendor/model-one") as { modelId: string }).modelId);
    expect(id).toBe("vendor/model-one");
  });

  it("talks Chat Completions to NVIDIA, which implements it, not the Responses API", async () => {
    const provider = await withProviders({ NVIDIA_API_KEY: "test-key" }, (m) => (m.resolveModel("nvidia:vendor/model-one") as { provider: string }).provider);
    expect(provider).toBe("openai.chat");
  });

  it("uses the key for the request that selected it, including when requests overlap", async (t) => {
    const received = new Set<string>();
    t.mock.method(globalThis, "fetch", async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      expect(String(url)).toBe("https://api.openai.com/v1/responses");
      received.add(new Headers(init?.headers).get("Authorization") ?? "");
      return new Response("mock model response", { status: 400 });
    });
    await withProviders({ OPENAI_API_KEY: "workspace-test" }, async (m) => {
      await Promise.all([undefined, "personal-first", "personal-second"].map(async (key) => {
        await expect(generateText({ model: m.resolveModel("openai:mock", key), prompt: "fixture", maxRetries: 0 })).rejects.toThrow();
      }));
    });
    expect(received).toEqual(new Set(["Bearer workspace-test", "Bearer personal-first", "Bearer personal-second"]));
  });

  it("refuses an id with no known provider rather than guessing OpenAI", async () => {
    await withProviders({ OPENAI_API_KEY: "test-key" }, (m) => {
      expect(() => m.resolveModel("model-without-a-prefix")).toThrow(/No provider for model/);
      expect(() => m.resolveModel("nvidia:vendor/model-one")).toThrow(/No provider for model/);
    });
  });
});
