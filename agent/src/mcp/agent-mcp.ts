import { Client, SdkError, SdkErrorCode, StreamableHTTPClientTransport } from "@modelcontextprotocol/client";
import { getLogger } from "../lib/logger.ts";

const logger = getLogger(["app", "mcp", "direct"]);

const CALL_TIMEOUT_MS = 300_000;

export interface AgentMcp {
  url: string;
  call(toolName: string, args: Record<string, unknown>, signal?: AbortSignal): Promise<{ content: string; reached: boolean }>;
}

type FetchLike = (url: string | URL, init?: RequestInit) => Promise<Response>;

export function normalizeMcpUrl(url: string): string | null {
  let parsed: URL;
  try {
    parsed = new URL(url.trim());
  } catch {
    return null;
  }
  const user = parsed.username ? `${parsed.username}${parsed.password ? `:${parsed.password}` : ""}@`.toLowerCase() : "";
  const host = parsed.hostname.replace(/\.+$/, "");
  return `${parsed.protocol}//${user}${host}${parsed.port ? `:${parsed.port}` : ""}${parsed.pathname.replace(/\/+$/, "")}`;
}

export function sameMcpServer(a: string | undefined, b: string): boolean {
  if (!a) return false;
  const left = normalizeMcpUrl(a);
  return left !== null && left === normalizeMcpUrl(b);
}

export function agentToolError(code: string, message: string, retryable: boolean): string {
  return JSON.stringify([JSON.stringify({ $agent_kind: "error", error: { code, message, retryable } })]);
}

export function flattenToolResult(result: unknown): string {
  const content = (() => {
    if (result && typeof result === "object") {
      if ("isError" in result && result.isError === true) return result;
      const structured = "structuredContent" in result ? (result.structuredContent as { results?: unknown } | null) : null;
      if (typeof structured?.results === "object") return structured;
      if ("content" in result && typeof result.content === "object") {
        const flat = (item: unknown): unknown => {
          if (item === null || item === undefined) return item;
          if (Array.isArray(item)) return item.map(flat);
          if (typeof item === "object" && "text" in item) return item.text;
          return item;
        };
        return flat(result.content);
      }
    }
    return result;
  })();
  return typeof content === "string" ? content : JSON.stringify(content, null, 2);
}

export function connectAgentMcp(url: string, fetch?: FetchLike): AgentMcp {
  let connecting: Promise<Client> | null = null;

  const client = () => {
    connecting ??= (async () => {
      const next = new Client({ name: "finos-workspace-agent", version: "1.0.0" }, { versionNegotiation: { mode: "auto" } });
      await next.connect(new StreamableHTTPClientTransport(new URL(url), fetch ? { fetch } : undefined));
      return next;
    })().catch((error: unknown) => {
      connecting = null;
      throw error;
    });
    return connecting;
  };

  return {
    url,
    async call(toolName, args, signal) {
      const started = Date.now();
      try {
        const result = await (await client()).callTool({ name: toolName, arguments: args }, { signal, timeout: CALL_TIMEOUT_MS });
        logger.info("Agent tool called", { tool: toolName, paramsKeys: Object.keys(args), outcome: result.isError ? "error" : "ok", durationMs: Date.now() - started });
        return { content: flattenToolResult(result), reached: true };
      } catch (error) {
        const aborted = signal?.aborted === true;
        const timedOut = !aborted && error instanceof SdkError && error.code === SdkErrorCode.RequestTimeout;
        if (!aborted) connecting = null;
        logger.warn("Agent tool call failed", { tool: toolName, outcome: aborted ? "aborted" : timedOut ? "timeout" : "unreachable", durationMs: Date.now() - started });
        if (timedOut) return { content: agentToolError("AGENT_TOOL_TIMEOUT", `${toolName} did not finish in time.`, true), reached: false };
        return { content: agentToolError("AGENT_TOOLS_UNREACHABLE", `The agent's tools could not be reached to run ${toolName}.`, true), reached: false };
      }
    },
  };
}
