import type { ModelMessage } from "ai";
import type { CopilotArtifact, SSEEvent, ToolMessage } from "../protocol/types.ts";
import { messageArtifact } from "../protocol/events.ts";
import { analyzeTable, sanitizeName, sqlSizeLimit, type TableInfo } from "../sql/loader.ts";
import { forgetRows, rememberRows } from "../agent/row-cache.ts";
import { getLogger } from "../lib/logger.ts";
import { clipForModel, MAX_TOOL_RESULT_CHARS } from "../agent/clip.ts";

const logger = getLogger(["app", "mcp", "results"]);

interface WebCitation {
  id: string;
  type: "web";
  url: string;
  title: string;
}

export interface DocumentCitation {
  id: string;
  type: "document";
  uri: string;
  title: string;
  page?: number;
  score?: number;
}

export type McpCitation = WebCitation | DocumentCitation;

type AgentTypedItem =
  | { $agent_kind: "artifact"; artifact: CopilotArtifact }
  | { $agent_kind: "citation"; citation: WebCitationData | DocumentCitationData }
  | { $agent_kind: "sqlite_table"; name: string; rows: Record<string, unknown>[] }
  | { $agent_kind: "error"; error: { code: string; message: string; retryable?: boolean; documentId?: string } }
  | { $agent_kind: "model_context"; summary: string };

const KIND_NAMES: Record<AgentTypedItem["$agent_kind"], true> = {
  artifact: true,
  citation: true,
  sqlite_table: true,
  error: true,
  model_context: true,
};
export const TYPED_ITEM_KINDS = Object.keys(KIND_NAMES) as AgentTypedItem["$agent_kind"][];

interface WebCitationData {
  type: "web";
  url: string;
  title: string;
  id?: string;
}

interface DocumentCitationData {
  type: "document";
  uri: string;
  title: string;
  page?: number;
  score?: number;
  id?: string;
}

function readItemText(rawItem: unknown): string | null {
  if (!rawItem || typeof rawItem !== "object") return null;
  const item = rawItem as { content?: unknown; text?: unknown };
  if (typeof item.text === "string") return item.text;
  if (typeof item.content === "string") return item.content;
  return null;
}

function tryParseJson(text: string): unknown {
  if (text.length === 0 || (text[0] !== "{" && text[0] !== "[")) return null;
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function asTypedItem(value: unknown): AgentTypedItem | null {
  if (
    value &&
    typeof value === "object" &&
    !Array.isArray(value) &&
    typeof (value as { $agent_kind?: unknown }).$agent_kind === "string"
  ) {
    return value as AgentTypedItem;
  }
  return null;
}

export interface McpResultContext {
  tables: TableInfo[];
  artifactQueue: SSEEvent[];
  citations: McpCitation[];
  messages: ModelMessage[];
  pendingTables: Map<string, Record<string, unknown>[]>;
  conversationId: string;
}

export interface McpResultSummary {
  toolName: string;
  serverId: string;
  textChars: number;
  outputPreview: string;
  outputRows?: Record<string, unknown>[];
  outputRowTotal?: number;
  artifactCount: number;
  citationCount: number;
  tableCount: number;
  errorCount: number;
  hasModelContext: boolean;
}

interface Counters {
  addText: (part: string) => void;
  changedTables: Set<string>;
  modelContext: string | null;
  artifactCount: number;
  citationCount: number;
  tableCount: number;
  errorCount: number;
}

const MAX_OUTPUT_ARTIFACT_ROWS = 100;
const MAX_OUTPUT_ARTIFACT_STRING = 2_000;
const MAX_OUTPUT_ARTIFACT_COLUMNS = 64;
const MAX_OUTPUT_ARTIFACT_CHARS = 256_000;
const OUTPUT_ARRAY_KEYS = ["results", "data", "items", "rows"];

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function compactOutputValue(value: unknown, depth = 0): unknown {
  if (typeof value === "string") {
    return value.length <= MAX_OUTPUT_ARTIFACT_STRING
      ? value
      : `${value.slice(0, MAX_OUTPUT_ARTIFACT_STRING)}... [truncated, ${value.length} chars total]`;
  }
  if (typeof value !== "object" || value === null) return value;
  if (Array.isArray(value)) return `[${value.length} items]`;
  if (depth > 1) return "[object]";
  const entries = Object.entries(value);
  if (entries.length > MAX_OUTPUT_ARTIFACT_COLUMNS) return `[object with ${entries.length} properties]`;
  return Object.fromEntries(
    entries.map(([key, nested]) => [key, compactOutputValue(nested, depth + 1)]),
  );
}

function rowFromValue(value: unknown): Record<string, unknown> {
  if (isRecord(value)) {
    return Object.fromEntries(
      Object.entries(value).map(([key, nested]) => [key, compactOutputValue(nested)]),
    );
  }
  return { value: compactOutputValue(value) };
}

function scalarMetadata(record: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(record)
      .filter(([, value]) => value === null || typeof value !== "object")
      .map(([key, value]) => [key, compactOutputValue(value)]),
  );
}

function rowsFromArray(
  values: unknown[],
  metadata: Record<string, unknown> = {},
): Pick<McpResultSummary, "outputRows" | "outputRowTotal"> {
  const rows: Record<string, unknown>[] = [];
  const columns = new Set(Object.keys(metadata));
  let remaining = MAX_OUTPUT_ARTIFACT_CHARS;
  for (const value of values.slice(0, MAX_OUTPUT_ARTIFACT_ROWS)) {
    for (const key of isRecord(value) ? Object.keys(value) : ["value"]) {
      columns.add(key);
      if (columns.size > MAX_OUTPUT_ARTIFACT_COLUMNS) break;
    }
    if (columns.size > MAX_OUTPUT_ARTIFACT_COLUMNS) break;
    const row = { ...metadata, ...rowFromValue(value) };
    remaining -= JSON.stringify(row).length;
    if (remaining < 0) break;
    rows.push(row);
  }
  return rows.length ? { outputRows: rows, outputRowTotal: values.length } : {};
}

function outputRowsFromJson(value: unknown): Pick<McpResultSummary, "outputRows" | "outputRowTotal"> {
  if (Array.isArray(value)) return rowsFromArray(value);
  if (isRecord(value)) {
    for (const key of OUTPUT_ARRAY_KEYS) {
      const nested = value[key];
      if (Array.isArray(nested)) return rowsFromArray(nested, scalarMetadata(value));
    }
  }
  return rowsFromArray([value]);
}

function isEmptyArtifactContent(artifact: CopilotArtifact): boolean {
  const content = "content" in artifact ? artifact.content : undefined;
  return (
    content === "" ||
    content === undefined ||
    content === null ||
    (Array.isArray(content) && content.length === 0)
  );
}

function artifactAckText(artifact: CopilotArtifact): string {
  return `[Artifact "${artifact.name}" (${artifact.type}) delivered to the user — already rendered in the chat, do not regenerate it]`;
}

function dispatchTyped(typed: AgentTypedItem, ctx: McpResultContext, c: Counters): void {
  switch (typed.$agent_kind) {
    case "artifact": {
      if (isEmptyArtifactContent(typed.artifact)) return;
      ctx.artifactQueue.push(messageArtifact(typed.artifact));
      c.artifactCount++;
      c.addText(artifactAckText(typed.artifact));
      return;
    }

    case "citation": {
      const id = typed.citation.id ?? crypto.randomUUID();
      if (typed.citation.type === "web") {
        ctx.citations.push({ id, type: "web", url: typed.citation.url, title: typed.citation.title });
      } else {
        ctx.citations.push({
          id,
          type: "document",
          uri: typed.citation.uri,
          title: typed.citation.title,
          ...(typed.citation.page != null ? { page: typed.citation.page } : {}),
          ...(typeof typed.citation.score === "number" ? { score: typed.citation.score } : {}),
        });
      }
      c.citationCount++;
      return;
    }

    case "sqlite_table": {
      const tableName = sanitizeName(typed.name) || "data";
      const existing = ctx.tables.findIndex((table) => table.tableName === tableName);
      if (existing !== -1) ctx.tables.splice(existing, 1);
      c.changedTables.add(tableName);
      if (typed.rows.length === 0) {
        ctx.pendingTables.delete(tableName);
        c.addText(`[Table "${tableName}" returned 0 rows. No rows are loaded for this table.]`);
        return;
      }
      ctx.pendingTables.set(tableName, typed.rows);
      const limit = sqlSizeLimit(tableName, typed.rows.length);
      if (limit) {
        c.addText(limit);
        return;
      }
      const table = analyzeTable(typed.name, typed.rows);
      ctx.tables.push(table);
      c.tableCount++;
      const colLines = table.columns.map((col) => `  - "${col.name}" (${col.type})`).join("\n");
      c.addText(
        `[${table.rowCount} rows available as table "${tableName}"]\n` +
        `Columns:\n${clipForModel(colLines, 2_000)}\nQuery via execute_sql.`,
      );
      return;
    }

    case "error": {
      const retryable = typed.error.retryable ?? false;
      c.errorCount++;
      c.addText(
        `[ERROR ${typed.error.code}${retryable ? " retryable" : ""}] ${typed.error.message}`,
      );
      return;
    }

    case "model_context": {
      c.modelContext = typed.summary;
      return;
    }
  }
}

function collectText(limit: number) {
  let prefix = "";
  let length = 0;
  let count = 0;
  let singleJson: unknown = null;
  return {
    add(part: string, parsed: unknown = null) {
      const separator = count++ ? "\n\n" : "";
      singleJson = count === 1 ? parsed : null;
      if (prefix.length < limit) {
        prefix += separator.slice(0, limit - prefix.length);
        prefix += part.slice(0, limit - prefix.length);
      }
      length += separator.length + part.length;
    },
    result(override: string | null) {
      return override === null
        ? { prefix, length, singleJson, present: count > 0 }
        : { prefix: override.slice(0, limit), length: override.length, singleJson: null, present: true };
    },
  };
}

function visitResult(
  toolMsg: ToolMessage,
  onText: (text: string, parsed?: unknown) => void,
  onTyped: (typed: AgentTypedItem) => void,
): void {
  function visit(value: unknown, depth: number, raw?: string): void {
    if (depth > 32) {
      onText("[Nested MCP content exceeds the depth limit]");
      return;
    }
    if (Array.isArray(value)) {
      for (const sub of value) {
        if (typeof sub === "string") read(sub, depth + 1);
        else visit(sub, depth + 1);
      }
      return;
    }

    const typed = asTypedItem(value);
    if (typed) {
      onTyped(typed);
      return;
    }
    if (isRecord(value)) {
      if ((value.type === "image" || value.type === "audio") && typeof value.data === "string") {
        onText(`[MCP ${value.type} content omitted: ${value.data.length} encoded characters]`);
        return;
      }
      if (value.type === "resource" && isRecord(value.resource) && typeof value.resource.blob === "string") {
        onText(`[MCP resource content omitted: ${value.resource.blob.length} encoded characters]`);
        return;
      }
      if (value.isError === true && Array.isArray(value.content)) {
        onTyped({ $agent_kind: "error", error: { code: "MCP_ERROR", message: "Tool returned an error." } });
        visit(value.content, depth + 1);
        return;
      }
      if (value.type === "text" && typeof value.text === "string") {
        read(value.text, depth + 1);
        return;
      }
    }
    onText(raw ?? JSON.stringify(value), value);
  }

  function read(text: string, depth: number): void {
    visit(tryParseJson(text.trimStart()), depth, text);
  }

  for (const entry of toolMsg.data ?? []) {
    for (const item of entry.items ?? []) {
      const text = readItemText(item);
      if (text !== null) {
        if (text) read(text, 0);
      } else if (isRecord(item) && typeof item.type === "string") {
        visit(item, 0);
      }
    }
  }
}

export function documentSearchOutcome(message: ToolMessage): { indexed: Set<string>; failed: Set<string> } {
  const indexed = new Set<string>();
  const failed = new Set<string>();
  let callFailed = false;
  visitResult(message, () => {}, (item) => {
    if (item.$agent_kind === "citation" && item.citation?.type === "document" && typeof item.citation.id === "string") {
      indexed.add(item.citation.id);
    }
    if (item.$agent_kind === "error" && item.error) {
      if (typeof item.error.documentId === "string") failed.add(item.error.documentId);
      else callFailed = true;
    }
  });
  if (callFailed) {
    const params = message.input_arguments?.parameters;
    if (isRecord(params)) {
      if (Array.isArray(params.doc_ids)) {
        for (const id of params.doc_ids) if (typeof id === "string") failed.add(id);
      }
      if (Array.isArray(params["x-agent-documents"])) {
        for (const doc of params["x-agent-documents"]) if (isRecord(doc) && typeof doc.id === "string") failed.add(doc.id);
      }
    }
    if (!failed.size && Array.isArray(message.extra_state?.documents_shipped)) {
      for (const id of message.extra_state.documents_shipped) if (typeof id === "string") failed.add(id);
    }
  }
  return { indexed, failed };
}

export async function processMcpResult(
  toolMsg: ToolMessage,
  ctx: McpResultContext,
): Promise<McpResultSummary> {
  const toolName = (toolMsg.input_arguments?.tool_name as string) ?? "unknown";
  const serverId = (toolMsg.input_arguments?.server_id as string) ?? "unknown";

  const collected = collectText(MAX_TOOL_RESULT_CHARS);
  const counters: Counters = {
    addText: collected.add,
    changedTables: new Set(),
    modelContext: null,
    artifactCount: 0,
    citationCount: 0,
    tableCount: 0,
    errorCount: 0,
  };

  visitResult(toolMsg, collected.add, (typed) => dispatchTyped(typed, ctx, counters));
  for (const tableName of counters.changedTables) {
    const rows = ctx.pendingTables.get(tableName);
    if (rows) await rememberRows(ctx.conversationId, tableName, rows);
    else await forgetRows(ctx.conversationId, tableName);
  }

  const { modelContext, artifactCount, citationCount, tableCount, errorCount } = counters;
  const content = collected.result(modelContext);
  const parsedOutput = content.singleJson ?? tryParseJson(modelContext ?? content.prefix);
  const output = parsedOutput === null ? {} : outputRowsFromJson(parsedOutput);
  if (content.present) {
    const omitted = content.length - content.prefix.length;
    const note = omitted ? `\n[… ${omitted} more characters are not shown; ask for less, or for a part of it]` : "";
    ctx.messages.push({
      role: "user",
      content: `MCP tool result from ${toolName}:\n\n${content.prefix}${note}`,
    });
  }

  const metadata = {
    toolName,
    serverId,
    textChars: content.length,
    artifactCount,
    citationCount,
    tableCount,
    errorCount,
    hasModelContext: modelContext !== null,
  };

  logger.info("MCP result processed", {
    ...metadata,
    outputRowCount: output.outputRows?.length ?? 0,
  });
  return {
    ...metadata,
    outputPreview: content.prefix.slice(0, HISTORY_RENDER_MAX_CHARS),
    ...output,
  };
}

export const HISTORY_RENDER_MAX_CHARS = 2_000;

export function toolResultHasError(toolMsg: ToolMessage): boolean {
  const isError = (value: unknown): boolean =>
    Array.isArray(value)
      ? value.some((sub) => isError(typeof sub === "string" ? tryParseJson(sub) : sub))
      : asTypedItem(value)?.$agent_kind === "error";
  return (toolMsg.data ?? []).some((entry) =>
    (entry.items ?? []).some((rawItem) => {
      const text = readItemText(rawItem);
      return text !== null && isError(tryParseJson(text));
    }),
  );
}

export function renderToolResultForHistory(toolMsg: ToolMessage): string | null {
  const collected = collectText(HISTORY_RENDER_MAX_CHARS);
  let modelContext: string | null = null;

  function visitTyped(typed: AgentTypedItem): void {
    switch (typed.$agent_kind) {
      case "artifact":
        if (!isEmptyArtifactContent(typed.artifact)) collected.add(artifactAckText(typed.artifact));
        return;
      case "sqlite_table": {
        const name = sanitizeName(typed.name) || "data";
        collected.add(sqlSizeLimit(name, typed.rows.length) ?? (typed.rows.length
          ? `[${typed.rows.length} rows returned as table "${name}"]`
          : `[Table "${name}" returned 0 rows.]`));
        return;
      }
      case "error":
        collected.add(`[ERROR ${typed.error.code}] ${typed.error.message}`);
        return;
      case "model_context":
        modelContext = typed.summary;
        return;
      case "citation":
        return;
    }
  }

  visitResult(toolMsg, collected.add, visitTyped);
  const content = collected.result(modelContext);
  if (!content.present) return null;
  return content.prefix.length < content.length ? `${content.prefix}\n… [truncated]` : content.prefix;
}
