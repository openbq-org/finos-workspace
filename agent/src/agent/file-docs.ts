import type {
  Message,
  ToolMessage,
  UploadedDocument,
  Widget,
} from "../protocol/types.ts";
import { documentSearchOutcome } from "../mcp/results.ts";
import { createHash } from "node:crypto";
import { documentFormat, itemDocumentFormat } from "../protocol/document-formats.ts";
import { asWidgetDataMessage, isWidgetDataMcpResult } from "./workspace-widget-data.ts";
import { currentTurnStart } from "./history.ts";
import { MAX_DOC_BYTES } from "./documents.ts";
import { getLogger } from "../lib/logger.ts";

const logger = getLogger(["app", "agent", "file-docs"]);

export function fileWidgetExtension(widget: Widget): string | undefined {
  const metadata = widget.metadata?.extension ?? widget.metadata?.fileType;
  const extension = typeof metadata === "string" ? /^\.?([a-z0-9]{1,12})(?:[?#]|$)/i.exec(metadata)?.[1] : undefined;
  const fromName = widget.widget_id?.startsWith("file-") ? /\.([a-z0-9]{1,12})$/i.exec(widget.name)?.[1] : undefined;
  const format = (extension ?? fromName)?.toLowerCase();
  if (format === "markdown") return "md";
  if (format === "htm") return "html";
  return format;
}

export function attachmentMetadata(primary: Widget[], loaded: Iterable<UploadedDocument>) {
  const files = new Map<string, { id: string; name: string; format: string }>();
  for (const widget of primary) {
    if (!widget.widget_id?.startsWith("file-")) continue;
    const id = widget.uuid ?? widget.widget_id;
    files.set(id, { id, name: widget.name || id, format: fileWidgetExtension(widget) ?? "unknown" });
  }
  for (const { id, name, format } of loaded) files.set(id, { id, name, format });
  return [...files.values()];
}

export function widgetDocumentSource(widgetUuid: string, inputArgs: Record<string, unknown>): string {
  const args = Object.entries(inputArgs)
    .filter(([, value]) => value != null && value !== "")
    .sort(([a], [b]) => a.localeCompare(b));
  if (!args.length) return widgetUuid;
  return `${widgetUuid}::data:${createHash("sha256").update(JSON.stringify(args)).digest("hex")}`;
}

export type WidgetDataItem = ToolMessage["data"][number]["items"][number];

function widgetTextFormat(widget: Widget, item: WidgetDataItem) {
  if (item.data_format?.data_type !== "object") return undefined;
  const parsed = item.data_format.parse_as;
  if (parsed !== "text" && parsed !== "html") return undefined;
  if (parsed === "html" || widget.widget_type === "html") return "html";
  if (widget.widget_type === "markdown") return "md";
  if (widget.origin !== "Workspace" || !widget.widget_id.startsWith("chat-artifact:")) return undefined;
  if (widget.widget_type === "text") return "md";
  if (widget.widget_type === "plugin") return "txt";
  return undefined;
}

export function widgetDocuments(
  toolMsg: ToolMessage,
  allWidgets: Widget[],
  formats: ReadonlySet<string>,
): Map<WidgetDataItem, UploadedDocument> {
  const documents = new Map<WidgetDataItem, UploadedDocument>();
  const queries = toolMsg.input_arguments?.data_sources;
  if (!Array.isArray(queries)) return documents;
  for (const [index, entry] of (toolMsg.data ?? []).entries()) {
    const query = queries[index];
    const widget = allWidgets.find((w) => (w.uuid ?? w.widget_id) === query?.widget_uuid);
    if (!widget) continue;
    const uuid = widget.uuid ?? widget.widget_id;
    const inputArgs = Object.fromEntries(widget.params.map((param) => [param.name, param.current_value ?? param.default_value]));
    const source = widgetDocumentSource(uuid, { ...inputArgs, ...query.input_args });
    const items = entry.items ?? [];
    for (const [i, item] of items.entries()) {
      const dt = item.data_format?.data_type;
      const textFormat = widgetTextFormat(widget, item);
      const format = textFormat ?? itemDocumentFormat(dt, item.url) ??
        (widget.widget_id.startsWith("file-") ? documentFormat(fileWidgetExtension(widget)) : undefined);
      if (!format || !formats.has(format)) continue;
      const id = items.length > 1 ? `${source}::item:${i + 1}` : source;
      const name = items.length > 1 ? `${widget.name} (${i + 1})` : widget.name;
      if (typeof item.content === "string" && item.content) {
        const bytes = Buffer.byteLength(item.content, textFormat ? "utf8" : "base64");
        if (bytes > MAX_DOC_BYTES) {
          logger.warn("Widget source exceeds file size limit", { widgetUuid: uuid, bytes });
          continue;
        }
        const content_b64 = textFormat ? Buffer.from(item.content).toString("base64") : item.content;
        documents.set(item, { id, name, format, content_b64 });
      } else if (item.url) {
        documents.set(item, { id, name, format, url: item.url });
      }
    }
  }
  return documents;
}

export function documentSearchHistory(messages: Message[]) {
  const indexed = new Set<string>();
  const failures = new Map<string, number>();
  let retryIds = new Set<string>();
  for (const message of messages) {
    if (message.role === "human") failures.clear();
    if (message.role !== "tool" || message.function !== "execute_agent_tool") continue;
    const name = message.input_arguments.tool_name;
    if (typeof name !== "string" || (name !== "query_documents" && !name.endsWith("_query_documents"))) continue;
    const outcome = documentSearchOutcome(message);
    for (const id of outcome.failed) {
      indexed.delete(id);
      failures.set(id, (failures.get(id) ?? 0) + 1);
    }
    for (const id of outcome.indexed) {
      indexed.add(id);
      failures.delete(id);
    }
    if (message === messages.at(-1)) retryIds = outcome.failed;
  }
  return { indexed, failures, retryIds };
}

export function restoreFileDocuments(
  messages: Message[],
  allWidgets: Widget[],
  pending: Map<string, UploadedDocument>,
  formats: ReadonlySet<string>,
): void {
  if (!allWidgets.length) return;
  const start = currentTurnStart(messages);
  for (let i = messages.length - 2; i >= start; i--) {
    const message = messages[i];
    if (message.role !== "tool") continue;
    const result = isWidgetDataMcpResult(message) ? asWidgetDataMessage(message, allWidgets) : message;
    if (result?.function !== "get_widget_data") continue;
    for (const doc of widgetDocuments(result, allWidgets, formats).values()) {
      if (!pending.has(doc.id)) pending.set(doc.id, doc);
    }
  }
}
