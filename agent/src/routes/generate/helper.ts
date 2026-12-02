import type { Context } from "hono";
import { z } from "zod";
import { ANONYMOUS, type AppEnv } from "../../auth/middleware.ts";
import { singleShotLlm } from "../../lib/llm.ts";
import { metrics } from "../../lib/metrics.ts";
import { AGENT_ID } from "../agents.ts";

export const MAX_HELPER_TEXT_CHARS = 4_000;

export const modelField = z
  .string()
  .max(200)
  .optional()
  .describe(
    "A model to use instead of DEFAULT_MODEL, written <provider>:<model>. The agent uses it only when this deployment offers it and the user's roles allow it.",
  );

export async function readJson(c: Context<AppEnv>): Promise<unknown | null> {
  try {
    return await c.req.json();
  } catch {
    return null;
  }
}

export const invalidJson = (c: Context<AppEnv>) => c.json({ error: "Invalid JSON" }, 400);

async function modelFor(c: Context<AppEnv>, requested: string | undefined) {
  const services = c.get("services");
  const principal = c.get("principal") ?? ANONYMOUS;
  for (const model of new Set([requested, process.env.DEFAULT_MODEL])) {
    if (!model || (services && !services.config.models.includes(model))) continue;
    if (!services?.workspace) return { model };
    const authorization = await services.workspace.authorize(principal.token, { agentId: AGENT_ID, model, tools: [] });
    if (!authorization.ok) throw new Error("Could not authorize the helper model.");
    if (authorization.value.allowed && !authorization.value.deniedModel) {
      return { model, personalOpenAiKey: authorization.value.personalOpenAiKey };
    }
  }
  throw new Error("No authorized model is available for this helper.");
}

export async function helperLlm(
  c: Context<AppEnv>,
  prompt: string,
  opts: { model?: string; maxTokens?: number; functionId: string },
): Promise<string> {
  const services = c.get("services");
  const principal = c.get("principal") ?? ANONYMOUS;
  const model = await modelFor(c, opts.model);
  return singleShotLlm(prompt, {
    ...model,
    maxTokens: opts.maxTokens,
    functionId: opts.functionId,
    onUsage: (usage) => {
      metrics.modelTokens.inc({ direction: "input" }, usage.inputTokens);
      metrics.modelTokens.inc({ direction: "output" }, usage.outputTokens);
      if (services?.workspace && !model.personalOpenAiKey) void services.workspace.recordTokens(principal.token, usage.totalTokens);
    },
  });
}
