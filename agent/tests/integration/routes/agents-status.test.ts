import { describe, it, beforeEach, afterEach } from "node:test";
import { expect } from "expect";
import { Hono } from "hono";
import { agentsRouter } from "../../../src/routes/agents.ts";
import { createStatusRouter } from "../../../src/routes/status.ts";
import { createLocalStore, type Store } from "../../../src/lib/store.ts";
import { createApp } from "../../../src/app.ts";
import { createLimits } from "../../../src/auth/limits.ts";
import type { WorkspaceClient } from "../../../src/auth/workspace-client.ts";
import { loadConfig } from "../../../src/lib/config.ts";
import { agentSkillContent } from "../../../src/skills/index.ts";

function app(store: Store = createLocalStore()) {
  const a = new Hono();
  a.route("/", agentsRouter);
  a.route("/", createStatusRouter(store));
  return a;
}

const savedDefaultModel = process.env.DEFAULT_MODEL;
beforeEach(() => {
  process.env.DEFAULT_MODEL = "test-provider:test-model";
});
afterEach(() => {
  if (savedDefaultModel === undefined) delete process.env.DEFAULT_MODEL;
  else process.env.DEFAULT_MODEL = savedDefaultModel;
});

describe("GET /agents.json", () => {
  it("offers the configured model, and no picker when none is configured", async () => {
    const withModel = (await (await app().request("/agents.json")).json()) as {
      default_agent: { features: { model?: { default: string; options: { value: string }[] } } };
    };
    expect(withModel.default_agent.features.model?.default).toBe("test-provider:test-model");
    expect(withModel.default_agent.features.model?.options.map((o) => o.value)).toEqual([
      "test-provider:test-model",
    ]);

    delete process.env.DEFAULT_MODEL;
    const without = (await (await app().request("/agents.json")).json()) as {
      default_agent: { features: Record<string, unknown> };
    };
    expect(without.default_agent.features).not.toHaveProperty("model");
  });

  it("returns the default_agent descriptor", async () => {
    const res = await app().request("/agents.json");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { default_agent: Record<string, unknown> };
    expect(body.default_agent.name).toBe("Agent");
    expect(body.default_agent).not.toHaveProperty("image");
    expect(body.default_agent).toHaveProperty("endpoints");
    expect(body.default_agent).toHaveProperty("features");
  });

  it("advertises the supported feature flags", async () => {
    const res = await app().request("/agents.json");
    const body = (await res.json()) as {
      default_agent: { features: Record<string, boolean> };
    };
    const features = body.default_agent.features;
    expect(features.streaming).toBe(true);
    expect(features["mcp-tools"]).toBe(true);
    expect(features["prompt-suggestions"]).toHaveProperty("label");
    expect(features["workspace-web-search"]).toMatchObject({ label: "Web Search", default: true });
    expect(features["model"]).toHaveProperty("type", "select");
  });

  it("lists the skills that come with the agent", async () => {
    const body = (await (await app().request("/agents.json")).json()) as {
      default_agent: { skills: { slug: string; description: string }[] };
    };
    expect(body.default_agent.skills.map((s) => s.slug)).toEqual(["html-report", "html-table", "html-chart"]);
    expect(body.default_agent.skills.every((s) => s.description.length > 0)).toBe(true);
  });
});

describe("GET /v1/skills/:slug", () => {
  it("answers the slug, the description and the body of a skill that the descriptor lists", async () => {
    const descriptor = (await (await app().request("/agents.json")).json()) as {
      default_agent: { skills: { slug: string; description: string }[] };
    };
    for (const listed of descriptor.default_agent.skills) {
      const res = await app().request(`/v1/skills/${listed.slug}`);
      expect(res.status).toBe(200);
      expect(await res.json()).toEqual({
        slug: listed.slug,
        description: listed.description,
        content: agentSkillContent(listed.slug),
      });
    }
  });

  it("answers 404 with an error for a slug that the agent does not have", async () => {
    const res = await app().request("/v1/skills/no-such-skill");
    expect(res.status).toBe(404);
    const body = (await res.json()) as { error: string };
    expect(body.error).toContain("no skill");
  });

  it("needs no token, as agents.json needs none, while the other /v1 routes refuse a request without one", async () => {
    const rejecting: WorkspaceClient = {
      async getUser() {
        return { ok: false, reason: "rejected" };
      },
      async recordQuery() {
        return { ok: true, value: undefined };
      },
      async recordTokens() {},
      async authorize() {
        return { ok: true, value: { allowed: true, deniedModel: null, deniedTools: [], disabledCapabilities: [] } };
      },
      async ready() {
        return true;
      },
    };
    const config = loadConfig({
      WORKSPACE_API_URL: "http://api:8000",
      WORKSPACE_ORIGIN: "http://localhost:3000",
      AGENT_METERING_TOKEN: "metering-token",
      AGENT_SCOPE_SECRET: "0123456789abcdef0123",
      AGENT_CORS_ORIGINS: "http://localhost:3000",
    });
    const store = createLocalStore();
    const secured = createApp({ config, workspace: rejecting, store, limits: createLimits({ store, maxConcurrent: 4 }) });
    expect((await secured.request("/v1/skills/html-report")).status).toBe(200);
    expect((await secured.request("/v1/skills/no-such-skill")).status).toBe(404);
    expect((await secured.request("/v1/query", { method: "POST" })).status).toBe(401);
  });
});

describe("GET /status", () => {
  it("returns 200 with status: ok and an ISO timestamp", async () => {
    const res = await app().request("/status");
    expect(res.status).toBe(200);
    const body = (await res.json()) as { status: string; timestamp: string };
    expect(body.status).toBe("ok");
    expect(() => new Date(body.timestamp).toISOString()).not.toThrow();
  });

  it("says whether what the agent keeps is shared between replicas", async () => {
    const alone = (await (await app().request("/status")).json()) as { sharedState: boolean };
    expect(alone.sharedState).toBe(false);

    const sharing = { ...createLocalStore(), shared: true } as Store;
    const together = (await (await app(sharing).request("/status")).json()) as { sharedState: boolean };
    expect(together.sharedState).toBe(true);
  });
});
