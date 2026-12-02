import type { ModelMessage, UserContent, TextPart, ImagePart, FilePart } from "ai";
import type {
  Citation,
  CopilotArtifact,
  SSEEvent,
  ToolMessage,
  Widget,
  UploadedDocument,
} from "../protocol/types.ts";
import { parseWidgetRows, WidgetFileReadError, type WidgetItem } from "../widgets/parse.ts";
import { asWidgetDataMessage } from "./workspace-widget-data.ts";
import { analyzeTable, sqlSizeLimit, sanitizeName, type TableInfo } from "../sql/loader.ts";
import { processMcpResult, type McpCitation, type McpResultSummary } from "../mcp/results.ts";
import type { CitedWidget } from "../protocol/citations.ts";
import { readExtraState } from "../protocol/extra-state.ts";
import { reasoningStep } from "../protocol/events.ts";
import { htmlTableArtifact } from "../protocol/html-table.ts";
import { WORKSPACE_BRIDGE_COMMAND_NAMES } from "../protocol/bridge-commands.ts";
import { cacheWidgetItemsFromReboot, forgetRows, rememberRows } from "./row-cache.ts";
import { formatWidgetDataLoadedStatuses } from "./tool-status.ts";
import { mcpDisplayName } from "./mcp-display.ts";
import { extractSkillContent } from "./tools/skills.ts";
import { widgetDocuments } from "./file-docs.ts";
import { getLogger } from "../lib/logger.ts";
import { clipForModel, MAX_INLINE_TEXT_CHARS, MAX_TOOL_RESULT_CHARS } from "./clip.ts";
import { jsonPreview } from "./row-preview.ts";

const logger = getLogger(["app", "round-trip"]);

function detailRecord(value: unknown): Record<string, unknown> {
  return value && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined;
}

function workspaceCommandResult(data: ToolMessage["data"]): Record<string, unknown> {
  const first = Array.isArray(data) ? data[0] : data;
  const firstRecord = detailRecord(first);
  const nested = detailRecord(firstRecord.data);
  return Object.keys(nested).length > 0 ? nested : firstRecord;
}

function workspaceCommandData(data: ToolMessage["data"]): Record<string, unknown> {
  const result = workspaceCommandResult(data);
  const nested = detailRecord(result.data);
  return Object.keys(nested).length > 0 ? nested : result;
}

function workspaceCommandSucceeded(data: ToolMessage["data"]): boolean {
  const first = Array.isArray(data) ? data[0] : data;
  const firstRecord = detailRecord(first);
  if (firstRecord.ok === false || firstRecord.status === "error") return false;
  if (firstRecord.ok === true || firstRecord.status === "success") return true;
  const result = workspaceCommandResult(data);
  if (result.ok === false || result.status === "error") return false;
  if (result.ok === true || result.status === "success") return true;
  return false;
}

function isWorkspaceBridgeResultFunction(functionName: string): boolean {
  return WORKSPACE_BRIDGE_COMMAND_NAMES.has(functionName);
}

function workspaceListWidgetsDetails(data: ToolMessage["data"]): Array<Record<string, unknown>> | undefined {
  const payload = workspaceCommandData(data);
  const widgets = Array.isArray(payload.widgets) ? payload.widgets : [];
  if (widgets.length === 0) return undefined;

  return widgets.map((widget) => {
    const record = detailRecord(widget);
    return {
      backend_name:
        asString(record.backend_name) ??
        asString(record.backend) ??
        asString(record.origin) ??
        null,
      widget_name:
        asString(record.name) ??
        asString(record.widget_name) ??
        null,
      description: asString(record.description) ?? null,
    };
  });
}

function workspaceListWidgetsArtifact(data: ToolMessage["data"]): CopilotArtifact[] | undefined {
  const rows = workspaceListWidgetsDetails(data);
  if (!rows?.length) return undefined;

  return [htmlTableArtifact("Available Widgets", "Widgets available from the selected FINOS Workspace catalog.", rows)];
}

function workspaceWidgetSchema(data: ToolMessage["data"]): Record<string, unknown> | undefined {
  const payload = workspaceCommandData(data);
  const widget = detailRecord(payload.widget);
  return Object.keys(widget).length > 0 ? widget : undefined;
}

function displaySchemaValue(value: unknown): unknown {
  if (value == null) return null;
  if (Array.isArray(value)) return value.map((item) => String(item)).join(", ");
  if (typeof value === "object") return JSON.stringify(value);
  return value;
}

function schemaOptionLabel(option: unknown): string | undefined {
  const record = detailRecord(option);
  const label = asString(record.label);
  const value = asString(record.value);
  if (label && value && label !== value) return `${label} (${value})`;
  if (label) return label;
  if (value) return value;
  if (typeof option === "string") return option;
  return undefined;
}

function schemaOptionsSummary(options: unknown): string | null {
  if (!Array.isArray(options) || options.length === 0) return null;
  const labels = options
    .map(schemaOptionLabel)
    .filter((label): label is string => !!label);
  if (labels.length === 0) return null;
  const shown = labels.slice(0, 20);
  return labels.length > shown.length
    ? `${shown.join(", ")} (+${labels.length - shown.length} more)`
    : shown.join(", ");
}

function workspaceWidgetSchemaRows(data: ToolMessage["data"]): Record<string, unknown>[] | undefined {
  const widget = workspaceWidgetSchema(data);
  const params = Array.isArray(widget?.params) ? widget.params : [];
  if (params.length === 0) return undefined;

  return params.map((param) => {
    const record = detailRecord(param);
    return {
      input:
        asString(record.paramName) ??
        asString(record.name) ??
        null,
      label: asString(record.label) ?? null,
      type: asString(record.type) ?? null,
      default_value: displaySchemaValue(record.value),
      multiple: typeof record.multiple === "boolean" ? record.multiple : null,
      visible: typeof record.show === "boolean" ? record.show : null,
      options: schemaOptionsSummary(record.options),
      description: asString(record.description) ?? null,
    };
  });
}

function workspaceWidgetSchemaArtifact(data: ToolMessage["data"]): CopilotArtifact[] | undefined {
  const widget = workspaceWidgetSchema(data);
  const rows = workspaceWidgetSchemaRows(data);
  if (!widget || !rows?.length) return undefined;
  const widgetName = asString(widget.name) ?? "Widget";

  return [htmlTableArtifact(`${widgetName} Schema`, `Input schema for ${widgetName}`, rows)];
}

function dashboardId(record: Record<string, unknown>): string | undefined {
  return asString(record.id) ?? asString(record.uuid) ?? asString(record.dashboard_id);
}

function tabName(tab: Record<string, unknown>): string | null {
  return asString(tab.tab_name) ?? asString(tab.name) ?? null;
}

function widgetName(widget: unknown): string {
  const record = detailRecord(widget);
  const nestedWidget = detailRecord(record.widget);
  return (
    asString(record.name) ??
    asString(record.widget_name) ??
    asString(record.title) ??
    asString(nestedWidget.name) ??
    asString(nestedWidget.widget_name) ??
    asString(nestedWidget.title) ??
    "Unnamed widget"
  );
}

interface SnapshotTab {
  name: string | null;
  id?: string;
  widgets: string[];
}

function tabsFromRecords(tabs: unknown[]): SnapshotTab[] {
  return tabs.map((tab) => {
    const record = detailRecord(tab);
    const id = asString(record.tab_id) ?? asString(record.id);
    const name = tabName(record);
    const widgets = Array.isArray(record.widgets)
      ? record.widgets
      : Array.isArray(record.layout)
        ? record.layout
        : [];
    return {
      name,
      ...(id ? { id } : {}),
      widgets: widgets.map(widgetName),
    };
  });
}

function snapshotTabs(payload: Record<string, unknown>): SnapshotTab[] {
  const composition = detailRecord(payload.dashboard_composition);
  const compositionTabs = Array.isArray(composition.tabs) ? composition.tabs : [];
  const workspaceState = detailRecord(payload.workspace_state);
  const dashboardInfo = detailRecord(workspaceState.current_dashboard_info);
  const stateTabs = Array.isArray(dashboardInfo.tabs) ? dashboardInfo.tabs : [];
  const tabs = compositionTabs.length > 0 ? compositionTabs : stateTabs;
  return tabsFromRecords(tabs);
}

function tabIsCurrent(tab: SnapshotTab, currentTabId: string | undefined): boolean {
  return !!currentTabId && (tab.id === currentTabId || tab.name === currentTabId);
}

function tabDisplayName(tab: SnapshotTab, currentTabId: string | undefined): string {
  const name = tab.name ?? "Unnamed tab";
  return tabIsCurrent(tab, currentTabId) ? `${name} (current)` : name;
}

function cappedStrings(items: string[], limit = 50): string[] {
  if (items.length <= limit) return items;
  return [...items.slice(0, limit), `... ${items.length - limit} more`];
}

function contextItemName(value: unknown, fallback: string): string {
  if (typeof value === "string" && value.trim()) return value;
  const record = detailRecord(value);
  return (
    asString(record.name) ??
    asString(record.title) ??
    asString(record.slug) ??
    asString(record.filename) ??
    asString(record.file_name) ??
    fallback
  );
}

function contextList(value: unknown, fallback: string): string[] {
  return cappedStrings(
    (Array.isArray(value) ? value : [])
      .map((item) => contextItemName(item, fallback)),
  );
}

function dashboardTabsObject(
  tabs: SnapshotTab[],
  currentTabId: string | undefined,
): Record<string, string[]> {
  const out: Record<string, string[]> = {};
  for (const tab of tabs) {
    out[tabDisplayName(tab, currentTabId)] = cappedStrings(tab.widgets);
  }
  return out;
}

function workspaceSnapshotDetails(data: ToolMessage["data"]): Record<string, unknown> | undefined {
  const payload = workspaceCommandData(data);
  if (Object.keys(payload).length === 0) return undefined;
  const workspaceState = detailRecord(payload.workspace_state);
  const dashboardInfo = detailRecord(workspaceState.current_dashboard_info);
  const sessionContext = detailRecord(payload.session_context);
  const currentDashboardId =
    asString(sessionContext.current_dashboard_uuid) ??
    asString(workspaceState.current_dashboard_uuid) ??
    dashboardId(dashboardInfo);
  const currentDashboardName = asString(dashboardInfo.name) ?? null;
  const currentTabId =
    asString(sessionContext.current_tab_id) ??
    asString(workspaceState.current_tab_id) ??
    asString(dashboardInfo.current_tab_id);
  const currentTabs = snapshotTabs(payload);
  const dashboardRecords = Array.isArray(payload.dashboards) ? payload.dashboards : [];
  const dashboards: Record<string, Record<string, string[]> | Record<string, never>> = {};
  let currentDashboardIncluded = false;
  for (const dashboard of dashboardRecords) {
    const record = detailRecord(dashboard);
    const id = dashboardId(record);
    const name = asString(record.name) ?? asString(record.title) ?? "Unnamed dashboard";
    const active = currentDashboardId && id
      ? id === currentDashboardId
      : !!currentDashboardName && name === currentDashboardName;
    if (active) currentDashboardIncluded = true;
    const recordTabs = Array.isArray(record.tabs) ? tabsFromRecords(record.tabs) : [];
    const tabs = active && currentTabs.length > 0 ? currentTabs : recordTabs;
    dashboards[name] = tabs.length > 0
      ? dashboardTabsObject(tabs, active ? currentTabId : undefined)
      : {};
  }
  if (!currentDashboardIncluded && currentDashboardName) {
    dashboards[currentDashboardName] = currentTabs.length > 0
      ? dashboardTabsObject(currentTabs, currentTabId)
      : {};
  }

  return {
    Dashboards: dashboards,
    Skills: contextList(payload.skills, "Unnamed skill"),
    Tools: contextList(payload.tools, "Unnamed tool"),
    Files: contextList(payload.files, "Unnamed file"),
    Artifacts: contextList(payload.artifacts, "Unnamed artifact"),
  };
}

function workspaceBridgeStatusDetails(
  toolMsg: ToolMessage,
): Record<string, unknown> | Array<Record<string, unknown>> | string | undefined {
  if (toolMsg.function === "get_workspace_snapshot") {
    return workspaceSnapshotDetails(toolMsg.data);
  }
  if (toolMsg.function === "list_available_widgets") {
    return undefined;
  }
  if (toolMsg.function === "get_widget_schema") {
    return undefined;
  }
  if (toolMsg.function === "add_widget_to_dashboard") {
    return undefined;
  }
  if (toolMsg.function === "manage_dashboard") {
    return workspaceCommandSucceeded(toolMsg.data)
      ? undefined
      : firstToolDataMessage(toolMsg.data) ?? "Dashboard command failed.";
  }
  if (toolMsg.function === "manage_navigation_bar") {
    return workspaceCommandSucceeded(toolMsg.data)
      ? undefined
      : firstToolDataMessage(toolMsg.data) ?? "Navigation update failed.";
  }
  if (toolMsg.function === "update_widget_in_dashboard") {
    return workspaceCommandSucceeded(toolMsg.data)
      ? undefined
      : firstToolDataMessage(toolMsg.data) ?? "Widget update failed.";
  }
  if (toolMsg.function === "add_generative_widget") {
    return workspaceCommandSucceeded(toolMsg.data)
      ? undefined
      : firstToolDataMessage(toolMsg.data) ?? "Generative widget creation failed.";
  }
  return {
    phase: "output",
    category: "tool_output",
    tool_name: toolMsg.function,
    input_params: toolMsg.input_arguments ?? {},
    output_preview: stringifyToolData(toolMsg.data, 4_000),
  };
}

function workspaceBridgeStatusArtifacts(toolMsg: ToolMessage): CopilotArtifact[] | undefined {
  if (toolMsg.function === "list_available_widgets") {
    return workspaceListWidgetsArtifact(toolMsg.data);
  }
  if (toolMsg.function === "get_widget_schema") {
    return workspaceWidgetSchemaArtifact(toolMsg.data);
  }
  return undefined;
}

function queryablePreviewRows(
  rows: Record<string, unknown>[],
  columns: TableInfo["columns"],
): Record<string, unknown>[] {
  return rows.slice(0, 5).map((row) =>
    Object.fromEntries(
      columns.map((col) => [col.name, row[col.originalName]]),
    ),
  );
}

function peekQueuedArtifacts(queue: SSEEvent[], startIdx: number): CopilotArtifact[] {
  return queue.slice(startIdx)
    .filter((event) => event.event === "copilotMessageArtifact")
    .map((event) => event.data as unknown as CopilotArtifact);
}

function mcpResultDetails(summary: McpResultSummary, displayName: string): Record<string, unknown> | string {
  const output = summary.outputPreview.trim();
  if (output) return output;
  return {
    tool: displayName,
    textChars: summary.textChars,
    artifactCount: summary.artifactCount,
    citationCount: summary.citationCount,
    tableCount: summary.tableCount,
    errorCount: summary.errorCount,
    hasModelContext: summary.hasModelContext,
  };
}

function mcpResultMessage(summary: McpResultSummary, displayName: string): string {
  if (summary.errorCount > 0) return `${displayName} returned an error`;
  if (summary.tableCount > 0) return `Data from ${displayName} loaded`;
  if (summary.artifactCount > 0) return `Output from ${displayName}`;
  return `${displayName} completed`;
}

function mcpOutputArtifacts(summary: McpResultSummary, displayName: string): CopilotArtifact[] {
  if (summary.errorCount > 0 || !summary.outputRows || summary.outputRows.length === 0) {
    return [];
  }
  const caption = summary.outputRowTotal && summary.outputRowTotal > summary.outputRows.length
    ? `Showing ${summary.outputRows.length} of ${summary.outputRowTotal} returned rows`
    : undefined;
  return [htmlTableArtifact(`${displayName} Output`, `Output returned by ${displayName}`, summary.outputRows, caption)];
}

function shouldEmitMcpResultStatus(
  summary: McpResultSummary,
  artifacts: CopilotArtifact[],
): boolean {
  return (
    summary.errorCount > 0 ||
    summary.tableCount > 0 ||
    artifacts.length > 0 ||
    summary.textChars > 0 ||
    summary.citationCount > 0 ||
    summary.hasModelContext
  );
}

function stringifyToolData(data: unknown, maxChars = MAX_TOOL_RESULT_CHARS): string {
  return clipForModel(JSON.stringify(data ?? [], null, 2), maxChars);
}

function firstToolDataMessage(value: unknown, depth = 0): string | undefined {
  if (depth > 4 || value == null) return undefined;
  if (typeof value === "string") return value;
  if (Array.isArray(value)) {
    for (const item of value) {
      const found = firstToolDataMessage(item, depth + 1);
      if (found) return found;
    }
    return undefined;
  }
  if (typeof value !== "object") return undefined;
  const record = value as Record<string, unknown>;
  for (const key of ["error", "message", "detail", "content"]) {
    if (typeof record[key] === "string" && record[key]) return record[key] as string;
  }
  for (const key of ["data", "result", "response"]) {
    const found = firstToolDataMessage(record[key], depth + 1);
    if (found) return found;
  }
  return undefined;
}

function toolDataMessageTitle(value: unknown): string | undefined {
  const message = firstToolDataMessage(value)?.trim();
  if (!message) return undefined;
  return message.replace(/[.!?]+$/, "");
}

function workspaceBridgeResultMessage(functionName: string, data?: ToolMessage["data"]): string {
  switch (functionName) {
    case "get_workspace_snapshot":
      return "FINOS Workspace snapshot loaded";
    case "list_available_widgets":
      return "Available widgets listed";
    case "get_widget_schema":
      return "Widget schema loaded";
    case "get_params_options":
      return "Parameter options resolved";
    case "add_widget_to_dashboard":
      return "Widget creation result received";
    case "manage_dashboard":
      return data && workspaceCommandSucceeded(data)
        ? (toolDataMessageTitle(data) ?? "Dashboard command completed")
        : "Dashboard command failed";
    case "manage_navigation_bar":
      return data && workspaceCommandSucceeded(data)
        ? (toolDataMessageTitle(data) ?? "Navigation updated")
        : "Navigation update failed";
    case "update_widget_in_dashboard":
      return data && workspaceCommandSucceeded(data) ? "Widget update succeeded" : "Widget update failed";
    case "add_generative_widget":
      return data && workspaceCommandSucceeded(data)
        ? (toolDataMessageTitle(data) ?? "Generative widget created")
        : "Generative widget creation failed";
    case "read_widget":
      return "Widget read result received";
    default:
      return `FINOS Workspace command result received: ${functionName}`;
  }
}

export interface RoundTripContext {
  tables: TableInfo[];
  messages: ModelMessage[];
  allWidgets: Widget[];
  citedWidgets: Map<string, CitedWidget>;
  mcpCitations: McpCitation[];
  artifactQueue: SSEEvent[];
  intermediateCitations: Citation[];
  pendingTables: Map<string, Record<string, unknown>[]>;
  conversationId: string;
  pendingDocuments?: Map<string, UploadedDocument>;
  documentSearchTool?: string;
  searchableFormats?: ReadonlySet<string>;
}

function resolveInputArgs(widget: Widget): Record<string, unknown> {
  return Object.fromEntries(
    widget.params.map((p) => [p.name, p.current_value ?? p.default_value]),
  );
}

function inputArgsForWidgetItem(item: WidgetItem): Record<string, unknown> {
  return {
    ...(item.widget ? resolveInputArgs(item.widget) : {}),
    ...detailRecord(item.inputArgs),
  };
}

function compactInputArgs(args: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(args).filter(([, value]) => value != null && value !== ""),
  );
}

function widgetInputArgsLine(args: Record<string, unknown>): string {
  const compact = compactInputArgs(args);
  if (Object.keys(compact).length === 0) return "";
  return `Loaded with input parameters: ${clipForModel(JSON.stringify(compact), 2_000)}\n`;
}

function stableInputArgsKey(args: Record<string, unknown>): string {
  const compact = compactInputArgs(args);
  return JSON.stringify(
    Object.keys(compact)
      .sort()
      .reduce<Record<string, unknown>>((acc, key) => {
        acc[key] = compact[key];
        return acc;
      }, {}),
  );
}

function citedWidgetKey(widgetUuid: string, inputArgs: Record<string, unknown>): string {
  return `${widgetUuid}|${stableInputArgsKey(inputArgs)}`;
}

function findWidgetForDataSource(
  dataSource: Record<string, unknown>,
  allWidgets: Widget[],
): Widget | undefined {
  const widgetUuid = asString(dataSource.widget_uuid);
  const widgetId = asString(dataSource.id) ?? asString(dataSource.widget_id);
  return allWidgets.find((widget) =>
    (widgetUuid && widget.uuid === widgetUuid) ||
    (widgetId && widget.widget_id === widgetId),
  );
}

function djb2(input: string): string {
  let h = 5381;
  for (let i = 0; i < input.length; i++) h = ((h << 5) + h + input.charCodeAt(i)) >>> 0;
  return h.toString(36);
}

function tableNameToken(inputArgs: Record<string, unknown>): string {
  const parts: string[] = [];
  for (const [key, value] of Object.entries(inputArgs)) {
    if (key === "query" || value == null || value === "") continue;
    parts.push(Array.isArray(value) ? value.join("_") : String(value));
  }
  return sanitizeName(parts.join("_")) || djb2(stableInputArgsKey(inputArgs));
}

function resolveTableNames(widgetItems: WidgetItem[]): Map<WidgetItem, string> {
  const datasetKeysByBase = new Map<string, Set<string>>();
  for (const item of widgetItems) {
    const base = sanitizeName(item.name);
    const keys = datasetKeysByBase.get(base) ?? new Set<string>();
    keys.add(stableInputArgsKey(inputArgsForWidgetItem(item)));
    datasetKeysByBase.set(base, keys);
  }
  const names = new Map<WidgetItem, string>();
  for (const item of widgetItems) {
    const base = sanitizeName(item.name);
    const collides = (datasetKeysByBase.get(base)?.size ?? 0) > 1;
    names.set(
      item,
      collides ? `${item.name} ${tableNameToken(inputArgsForWidgetItem(item))}` : item.name,
    );
  }
  return names;
}

function requestedDataSources(toolMsg: ToolMessage): Record<string, unknown>[] {
  const dataSources = toolMsg.input_arguments?.data_sources;
  return Array.isArray(dataSources)
    ? dataSources.filter((source): source is Record<string, unknown> =>
        source !== null && typeof source === "object" && !Array.isArray(source),
      )
    : [];
}

function candidateTableNamesForEmptyFetch(toolMsg: ToolMessage, allWidgets: Widget[]): string[] {
  const names = new Set<string>();
  for (const dataSource of requestedDataSources(toolMsg)) {
    const widget = findWidgetForDataSource(dataSource, allWidgets);
    if (!widget) continue;
    const baseName = sanitizeName(widget.name) || "data";
    names.add(baseName);

    const inputArgs = detailRecord(dataSource.input_args);
    if (Object.keys(compactInputArgs(inputArgs)).length > 0) {
      names.add(sanitizeName(`${widget.name} ${tableNameToken(inputArgs)}`) || "data");
    }
  }
  return [...names];
}

function stripLoadedTableInventoryLines(messages: ModelMessage[], tableNames: string[]): void {
  if (tableNames.length === 0) return;
  const stalePrefixes = tableNames.map((name) => `- "${name}" (`);
  for (const message of messages) {
    if (typeof message.content !== "string") continue;
    const lines = message.content.split("\n");
    const filtered = lines.filter((line) =>
      !stalePrefixes.some((prefix) => line.startsWith(prefix)),
    );
    if (filtered.length !== lines.length) {
      message.content = filtered.join("\n");
    }
  }
}

async function invalidateEmptyWidgetFetchTables(toolMsg: ToolMessage, ctx: RoundTripContext): Promise<string[]> {
  const tableNames = candidateTableNamesForEmptyFetch(toolMsg, ctx.allWidgets);
  const removed: string[] = [];
  for (const tableName of tableNames) {
    const wasPending = ctx.pendingTables.delete(tableName);
    const hadTableInfo = ctx.tables.some((table) => table.tableName === tableName);
    if (hadTableInfo) {
      ctx.tables.splice(0, ctx.tables.length, ...ctx.tables.filter((table) => table.tableName !== tableName));
    }
    await forgetRows(ctx.conversationId, tableName);
    if (wasPending || hadTableInfo) removed.push(tableName);
  }
  stripLoadedTableInventoryLines(ctx.messages, removed);
  return removed;
}

export function mcpResultStatus(summary: McpResultSummary, queue: SSEEvent[], artifactStartIdx: number): SSEEvent | null {
  const displayName = mcpDisplayName(summary.serverId, summary.toolName);
  const queuedArtifacts = peekQueuedArtifacts(queue, artifactStartIdx);
  const artifacts = [
    ...queuedArtifacts,
    ...(queuedArtifacts.length === 0 ? mcpOutputArtifacts(summary, displayName) : []),
  ];
  if (!shouldEmitMcpResultStatus(summary, artifacts)) return null;
  const details = artifacts.length > 0 && summary.errorCount === 0 ? undefined : mcpResultDetails(summary, displayName);
  return reasoningStep(mcpResultMessage(summary, displayName), summary.errorCount > 0 ? "WARNING" : "INFO", details, artifacts);
}

export async function injectWidgetData(
  widgetItems: WidgetItem[],
  ctx: RoundTripContext,
): Promise<Map<WidgetItem, TableInfo>> {
  const preparedTables = new Map<WidgetItem, TableInfo>();
  if (widgetItems.length === 0) return preparedTables;

  const tableNames = resolveTableNames(widgetItems);

  const parts: Array<TextPart | ImagePart | FilePart> = [
    {
      type: "text",
      text:
        "The following widget data has been fetched and loaded. Use it to answer the user's question.\n" +
        "Structured rows are queryable via the execute_sql tool (SQLite dialect).\n" +
        "Do NOT call get_widget_data again for these exact widgets. If the user's request needs fields that are not present in the loaded tables, fetch a different relevant widget. The listed table and column names are authoritative; never infer column names from table/display names.",
    },
  ];

  for (const item of widgetItems) {
    const inputArgs = inputArgsForWidgetItem(item);
    const inputArgsLine = widgetInputArgsLine(inputArgs);

    const citationKey = citedWidgetKey(item.uuid, inputArgs);
    if (item.widget && !ctx.citedWidgets.has(citationKey)) {
      ctx.citedWidgets.set(citationKey, {
        widget: item.widget,
        inputArgs,
        widgetUuid: item.uuid,
      });
    }

    const rows = parseWidgetRows(item.content);
    if (rows) {
      const table = analyzeTable(tableNames.get(item) ?? item.name, rows);
      ctx.tables.push(table);
      ctx.pendingTables.set(table.tableName, rows);
      await rememberRows(ctx.conversationId, table.tableName, rows, {
        widgetUuid: item.uuid,
        inputArgs,
      });
      preparedTables.set(item, table);

      const visibleColumns = table.columns.slice(0, 16).filter((col) => col.name.length <= 200);
      const colLines = visibleColumns
        .map((col) => {
          const mapping = col.name !== col.originalName && col.originalName.length <= 200
            ? `; original label "${col.originalName}"`
            : "";
          return `  - "${col.name}" (${col.type}${mapping})`;
        })
        .join("\n");
      const sample = jsonPreview(queryablePreviewRows(rows, visibleColumns), 5, 4_000);
      const preview = `${sample.json}\nShowing ${sample.shown} of ${rows.length} rows and ${visibleColumns.length} of ${table.columns.length} columns.`;
      const limit = sqlSizeLimit(table.tableName, table.rowCount);
      const description = limit
        ? `${limit}\nSource preview:\n${preview}`
        : `[Structured data: ${table.rowCount} rows available as queryable table "${table.tableName}"]\n` +
          `Queryable columns — use these exact names in SQL and artifact xKey/yKey values:\n${colLines}\n` +
          `Preview with queryable column names:\n${preview}\n\n` +
          `Original labels are shown only for reference; do not use them as SQL identifiers unless you alias queryable columns to those names. ` +
          `Never infer a column from the table/display name; if the metric is stored in a generic column such as "value", select that exact column and alias it in SQL. ` +
          `If table or column names are uncertain, call peek_table before querying or displaying rows. ` +
          `Query via the execute_sql tool (SQLite dialect). Use double-quotes for identifiers.`;
      parts.push({
        type: "text",
        text: `--- ${item.name} (uuid: ${item.uuid}) ---\n${inputArgsLine}${item.firstWorksheetOnly ? "Data covers the first worksheet only.\n" : ""}${description}`,
      });

      logger.debug("Widget table prepared", {
        name: item.name,
        tableName: table.tableName,
        rows: table.rowCount,
      });
    }

    if (!rows && item.content.trim()) {
      const searchable = ctx.documentSearchTool && ctx.pendingDocuments?.has(item.uuid);
      const content = clipForModel(
        item.content,
        MAX_INLINE_TEXT_CHARS,
        searchable ? `read the rest of this file with ${ctx.documentSearchTool}, passing doc_ids ["${item.uuid}"]` : "",
      );
      parts.push({
        type: "text",
        text: `--- ${item.name} (uuid: ${item.uuid}) ---\n${inputArgsLine}${content}`,
      });
    }

    if (item.documentFormat) {
      parts.push({
        type: "text",
        text:
          `--- ${item.name} (uuid: ${item.uuid}) [FILE: ${item.documentFormat}] ---\n` +
          (ctx.documentSearchTool
            ? `This ${item.documentFormat.toUpperCase()} file is loaded for searching; its text is not shown to you here. ` +
              `Read it with ${ctx.documentSearchTool}, passing the question and doc_ids ["${item.documentId ?? item.uuid}"] to search this source. ` +
              (item.documentFormat === "pdf" ? "Each result says which page it is on: give the page with what you took from it. " : "") +
              `Search again with other words when a result does not answer the question.`
            : `This ${item.documentFormat.toUpperCase()} file cannot be read: document search is not available here. ` +
              `Tell the user so; do not guess what is in it.`),
      });
    }

    if (item.parts?.length) {
      parts.push({ type: "text", text: `--- ${item.name} [media] ---` });
      parts.push(...item.parts);
    }
  }

  ctx.messages.push({ role: "user" as const, content: parts as UserContent });
  logger.debug("Widget data injected", {
    widgetCount: widgetItems.length,
    tableCount: ctx.tables.length,
  });
  return preparedTables;
}

export function injectSkill(slug: string, content: string, ctx: RoundTripContext): SSEEvent {
  ctx.messages.push({
    role: "user" as const,
    content: `Follow these skill instructions:\n\n${clipForModel(content, MAX_INLINE_TEXT_CHARS)}`,
  });
  return reasoningStep(`Skill "${slug}" loaded`, "INFO", {
    output_preview: content.slice(0, 4_000),
  });
}

interface InjectFromRebootResult {
  terminal?: boolean;
  terminalMessage?: string;
  suppressWidgetDataTool?: boolean;
  suppressWidgetDiscoveryTools?: boolean;
}

export async function* injectFromReboot(
  toolMsg: ToolMessage,
  ctx: RoundTripContext,
): AsyncGenerator<SSEEvent, InjectFromRebootResult> {
  toolMsg = asWidgetDataMessage(toolMsg, ctx.allWidgets) ?? toolMsg;

  const extra = readExtraState(toolMsg);
  if (extra.intermediate_citations?.length) {
    for (const c of extra.intermediate_citations) {
      ctx.intermediateCitations.push(c);
    }
    logger.debug("Restored intermediate citations", { count: extra.intermediate_citations.length });
  }
  if (extra.document_hits?.length) {
    ctx.mcpCitations.push(...extra.document_hits);
    logger.debug("Restored document hits", { count: extra.document_hits.length });
  }

  switch (toolMsg.function) {
    case "get_skill_content": {
      const { slug, content, loaded } = extractSkillContent(toolMsg);
      if (loaded) yield injectSkill(slug, content, ctx);
      else {
        ctx.messages.push({ role: "user", content });
        yield reasoningStep(content, "WARNING");
      }
      return {};
    }

    case "get_params_options": {
      const payload = stringifyToolData(toolMsg.data);
      ctx.messages.push({
        role: "user" as const,
        content:
          "FINOS Workspace bridge result from get_params_options:\n\n" +
          `Input:\n${stringifyToolData(toolMsg.input_arguments ?? {}, 2_000)}\n\n` +
          `Output:\n${payload}`,
      });
      yield reasoningStep("Parameter options resolved", "INFO", {
        phase: "output",
        category: "tool_output",
        tool_name: "get_params_options",
        input_params: toolMsg.input_arguments ?? {},
        output_preview: payload.slice(0, 4_000),
      });
      return {};
    }

    case "execute_agent_tool": {
      const artifactStartIdx = ctx.artifactQueue.length;
      const summary = await processMcpResult(toolMsg, {
        tables: ctx.tables,
        artifactQueue: ctx.artifactQueue,
        citations: ctx.mcpCitations,
        messages: ctx.messages,
        pendingTables: ctx.pendingTables,
        conversationId: ctx.conversationId,
      });
      const status = mcpResultStatus(summary, ctx.artifactQueue, artifactStartIdx);
      if (status) yield status;
      return {};
    }

    default: {
      if (isWorkspaceBridgeResultFunction(toolMsg.function)) {
        const payload = stringifyToolData(toolMsg.data);
        ctx.messages.push({
          role: "user" as const,
          content:
            `FINOS Workspace bridge result from ${toolMsg.function}:\n\n` +
            `Input:\n${stringifyToolData(toolMsg.input_arguments ?? {}, 2_000)}\n\n` +
            `Output:\n${payload}`,
        });
        yield reasoningStep(
          workspaceBridgeResultMessage(toolMsg.function, toolMsg.data),
          "INFO",
          workspaceBridgeStatusDetails(toolMsg),
          workspaceBridgeStatusArtifacts(toolMsg),
        );
        const terminalUpdateSucceeded =
          toolMsg.function === "update_widget_in_dashboard" &&
          workspaceCommandSucceeded(toolMsg.data);
        return {
          terminal: terminalUpdateSucceeded,
          terminalMessage: terminalUpdateSucceeded
            ? "Widget update succeeded."
            : undefined,
        };
      }

      const documents = widgetDocuments(toolMsg, ctx.allWidgets, ctx.searchableFormats ?? new Set());
      let widgetItems: WidgetItem[];
      try {
        widgetItems = await cacheWidgetItemsFromReboot(toolMsg, ctx.allWidgets, ctx.conversationId, documents);
      } catch (error) {
        if (!(error instanceof WidgetFileReadError)) throw error;
        const sources = requestedDataSources(toolMsg).filter((source) => source.widget_uuid === error.widgetUuid);
        await invalidateEmptyWidgetFetchTables({ ...toolMsg, input_arguments: { data_sources: sources } }, ctx);
        yield reasoningStep(error.message, "WARNING");
        return { terminal: true, terminalMessage: error.message };
      }
      for (const doc of documents.values()) ctx.pendingDocuments?.set(doc.id, doc);
      if (widgetItems.length > 0) {
        const knownTables = new Set(ctx.tables.map((table) => table.tableName));
        const preparedTables = await injectWidgetData(widgetItems, ctx);
        const newTables = ctx.tables.filter((table) => !knownTables.has(table.tableName));
        const statuses = formatWidgetDataLoadedStatuses(widgetItems, newTables, {
          preparedTables,
          tableRows: ctx.pendingTables,
        });
        for (const status of statuses) {
          yield reasoningStep(status.message, status.eventType ?? "INFO", status.details, status.artifacts);
        }
      } else if (toolMsg.function === "get_widget_data" && documents.size === 0) {
        const removedTables = await invalidateEmptyWidgetFetchTables(toolMsg, ctx);
        const payload = stringifyToolData(toolMsg.data, 4_000);
        const staleTableNote = removedTables.length > 0
          ? `\n\nThe latest get_widget_data fetch returned no usable rows for the requested widget data. Stale table names removed from SQL state: ${removedTables.map((name) => `"${name}"`).join(", ")}. Do not query those stale tables for this filtered request.`
          : "\n\nThe latest get_widget_data fetch returned no usable rows for the requested widget data.";
        ctx.messages.push({
          role: "user" as const,
          content:
            "get_widget_data bridge result:\n\n" +
            `Input:\n${stringifyToolData(toolMsg.input_arguments ?? {}, 2_000)}\n\n` +
            `Output:\n${payload}` +
            staleTableNote,
        });
        logger.warn("get_widget_data returned no usable widget content", {
          resultCount: toolMsg.data?.length ?? 0,
          removedTableCount: removedTables.length,
        });
        const noDataDetail =
          firstToolDataMessage(toolMsg.data) ??
          "The widget data bridge returned no usable rows, text, files, or media.";
        yield reasoningStep(
          "get_widget_data: no usable data returned",
          "WARNING",
          noDataDetail,
        );
        const terminalMessage = firstToolDataMessage(toolMsg.data)
          ? `The widget data request returned no usable data: ${noDataDetail}`
          : "No values were returned for the requested widget data.";
        return {
          terminal: true,
          terminalMessage,
          suppressWidgetDataTool: true,
          suppressWidgetDiscoveryTools: true,
        };
      }
      return {};
    }
  }
}
