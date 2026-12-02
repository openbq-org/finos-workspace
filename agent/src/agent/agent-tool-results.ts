import { getLogger } from "../lib/logger.ts";
import type { Message, ToolMessage } from "../protocol/types.ts";
import { chatDataStore } from "./row-cache.ts";

const logger = getLogger(["app", "agent", "agent-tool-results"]);

export const AGENT_TOOL_RESULTS_TTL_SECONDS = 24 * 60 * 60;
const MAX_KEPT = 40;
const MAX_CONTENT_CHARS = 64_000;

export interface KeptToolResult {
  at: number;
  message: ToolMessage;
}

const keyOf = (conversationId: string) => `agent-tool-results:${conversationId}`;

function isKept(value: unknown): value is KeptToolResult {
  if (!value || typeof value !== "object") return false;
  const { at, message } = value as { at?: unknown; message?: Partial<ToolMessage> };
  return (
    typeof at === "number" &&
    Number.isInteger(at) &&
    at >= 0 &&
    message?.role === "tool" &&
    message.function === "execute_agent_tool" &&
    typeof message.input_arguments === "object" &&
    Array.isArray(message.data)
  );
}

function clipped(message: ToolMessage): ToolMessage {
  return {
    ...message,
    data: message.data.map((entry) => ({
      ...entry,
      items: entry.items.map((item) =>
        typeof item.content === "string" && item.content.length > MAX_CONTENT_CHARS
          ? { ...item, content: item.content.slice(0, MAX_CONTENT_CHARS) }
          : item,
      ),
    })),
  };
}

export async function keptToolResults(conversationId: string): Promise<KeptToolResult[]> {
  const store = chatDataStore();
  if (!store || !conversationId) return [];
  try {
    const raw = await store.get(keyOf(conversationId));
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter(isKept) : [];
  } catch (error) {
    logger.warn("Could not read the agent's tool results for a chat", { conversationId, error: error instanceof Error ? error.message : String(error) });
    return [];
  }
}

export async function keepToolResult(conversationId: string, result: KeptToolResult): Promise<void> {
  const store = chatDataStore();
  if (!store || !conversationId) return;
  try {
    const next = [...(await keptToolResults(conversationId)), { at: result.at, message: clipped(result.message) }].slice(-MAX_KEPT);
    await store.set(keyOf(conversationId), JSON.stringify(next), AGENT_TOOL_RESULTS_TTL_SECONDS);
  } catch (error) {
    logger.warn("Could not keep the agent's tool result for a chat", { conversationId, error: error instanceof Error ? error.message : String(error) });
  }
}

export function withKeptToolResults(messages: readonly Message[], kept: readonly KeptToolResult[]): Message[] {
  const placed = kept.filter((result) => result.at < messages.length).sort((a, b) => a.at - b.at);
  if (placed.length === 0) return [...messages];
  const merged: Message[] = [];
  let next = 0;
  messages.forEach((message, index) => {
    while (next < placed.length && placed[next].at <= index) merged.push(placed[next++].message);
    merged.push(message);
  });
  return merged;
}
