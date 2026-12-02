import { metrics } from "../../../src/lib/metrics.ts";
import { getLogger } from "./logger.ts";

const logger = getLogger(["mcp", "tools"]);

function isErrorResult(result: unknown): boolean {
  const content = (result as { content?: { text?: unknown }[] } | null)?.content;
  return (content ?? []).some((item) => typeof item.text === "string" && item.text.includes('"$agent_kind":"error"'));
}

export function observed<A, Rest extends unknown[], R>(tool: string, handler: (args: A, ...rest: Rest) => Promise<R>) {
  return async (args: A, ...rest: Rest) => {
    const started = performance.now();
    let outcome = "ok";
    try {
      const result = await handler(args, ...rest);
      if (isErrorResult(result)) outcome = "error";
      return result;
    } catch (error) {
      outcome = "error";
      throw error;
    } finally {
      const seconds = (performance.now() - started) / 1000;
      metrics.toolCalls.inc({ tool, outcome });
      metrics.toolDuration.observe(seconds, { tool });
      logger.info("Tool {tool} finished: {outcome}", {
        tool,
        outcome,
        durationMs: Math.round(seconds * 1000),
        conversationId: (args as { "x-agent-conversation-id"?: string } | null)?.["x-agent-conversation-id"] ?? null,
      });
    }
  };
}
