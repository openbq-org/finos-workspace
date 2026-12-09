import { createMcpHandler, McpServer, type ToolAnnotations, type ToolCallback } from "@modelcontextprotocol/server";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { z, type ZodRawShape } from "zod";
import { mountBridgeRoutes } from "./bridge/routes.ts";
import { bridgeManager } from "./bridge/singleton.ts";
import type { BridgeSessionManager } from "./bridge/state.ts";
import { honoLogger } from "./lib/logger.ts";
import { observed } from "./lib/observe.ts";
import { requireScope } from "./lib/scope-check.ts";
import { registerWorkspacePrompts } from "./prompts/workspace.ts";
import { listAppBuilderResourceUris, registerAppBuilderResources } from "./resources/app-builder.ts";
import { registerWidgetsSchemaResource } from "./resources/widgets-schema.ts";
import {
  webSearchSchema,
  webSearchHandler,
  webSearchDescription,
} from "./tools/backend/web-search.ts";
import {
  fetchWebpageSchema,
  fetchWebpageHandler,
  fetchWebpageDescription,
} from "./tools/backend/fetch-webpage.ts";
import {
  inspectWebpageSchema,
  inspectWebpageHandler,
  inspectWebpageDescription,
} from "./tools/backend/inspect-webpage.ts";
import {
  queryDocumentsSchema,
  queryDocumentsHandler,
  queryDocumentsDescription,
} from "./tools/backend/documents/query-documents.ts";
import {
  listDocumentsSchema,
  listDocumentsHandler,
  listDocumentsDescription,
} from "./tools/backend/documents/list-documents.ts";
import {
  getWorkspaceSnapshotSchema,
  getWorkspaceSnapshotHandler,
  getWorkspaceSnapshotDescription,
} from "./tools/workspace/get-workspace-snapshot.ts";
import {
  listAvailableWidgetsSchema,
  listAvailableWidgetsHandler,
  listAvailableWidgetsDescription,
} from "./tools/workspace/list-available-widgets.ts";
import {
  getWidgetSchemaSchema,
  getWidgetSchemaHandler,
  getWidgetSchemaDescription,
} from "./tools/workspace/get-widget-schema.ts";
import {
  readWidgetSchema,
  readWidgetHandler,
  readWidgetDescription,
} from "./tools/workspace/read-widget.ts";
import {
  deleteWidgetSchema,
  deleteWidgetHandler,
  deleteWidgetDescription,
} from "./tools/workspace/delete-widget.ts";
import {
  manageDashboardSchema,
  manageDashboardHandler,
  manageDashboardDescription,
} from "./tools/workspace/manage-dashboard.ts";
import {
  navigateWorkspaceSchema,
  navigateWorkspaceHandler,
  navigateWorkspaceDescription,
} from "./tools/workspace/navigate-workspace.ts";
import {
  manageNavigationBarSchema,
  manageNavigationBarHandler,
  manageNavigationBarDescription,
} from "./tools/workspace/manage-navigation-bar.ts";
import {
  createWidgetSchema,
  createWidgetHandler,
  createWidgetDescription,
} from "./tools/workspace/create-widget.ts";
import {
  updateWidgetSchema,
  updateWidgetHandler,
  updateWidgetDescription,
} from "./tools/workspace/update-widget.ts";
import {
  updateWidgetLayoutSchema,
  updateWidgetLayoutHandler,
  updateWidgetLayoutDescription,
} from "./tools/workspace/update-widget-layout.ts";
import {
  addGenerativeWidgetSchema,
  addGenerativeWidgetHandler,
  addGenerativeWidgetDescription,
} from "./tools/workspace/add-generative-widget.ts";
import {
  getWidgetDataSchema,
  getWidgetDataHandler,
  getWidgetDataDescription,
} from "./tools/workspace/get-widget-data.ts";
import {
  getParamsOptionsSchema,
  getParamsOptionsHandler,
  getParamsOptionsDescription,
} from "./tools/workspace/get-params-options.ts";
import {
  getSkillContentSchema,
  getSkillContentHandler,
  getSkillContentDescription,
} from "./tools/workspace/get-skill-content.ts";
import {
  manageBackendsSchema,
  manageBackendsHandler,
  manageBackendsDescription,
} from "./tools/workspace/manage-backends.ts";
import {
  manageAppsSchema,
  manageAppsHandler,
  manageAppsDescription,
} from "./tools/workspace/manage-apps.ts";
import {
  listMcpServersSchema,
  listMcpServersHandler,
  listMcpServersDescription,
} from "./tools/workspace/list-mcp-servers.ts";
import {
  saveMcpServerSchema,
  saveMcpServerHandler,
  saveMcpServerDescription,
} from "./tools/workspace/save-mcp-server.ts";
import {
  removeMcpServersSchema,
  removeMcpServersHandler,
  removeMcpServersDescription,
} from "./tools/workspace/remove-mcp-servers.ts";
import {
  searchMcpToolsSchema,
  searchMcpToolsHandler,
  searchMcpToolsDescription,
} from "./tools/workspace/search-mcp-tools.ts";
import {
  callMcpToolSchema,
  callMcpToolHandler,
  callMcpToolDescription,
} from "./tools/workspace/call-mcp-tool.ts";
import {
  listSkillsSchema,
  listSkillsHandler,
  listSkillsDescription,
} from "./tools/workspace/list-skills.ts";
import {
  saveSkillSchema,
  saveSkillHandler,
  saveSkillDescription,
} from "./tools/workspace/save-skill.ts";
import {
  deleteSkillsSchema,
  deleteSkillsHandler,
  deleteSkillsDescription,
} from "./tools/workspace/delete-skills.ts";
import {
  listPromptsSchema,
  listPromptsHandler,
  listPromptsDescription,
} from "./tools/workspace/list-prompts.ts";
import {
  savePromptSchema,
  savePromptHandler,
  savePromptDescription,
} from "./tools/workspace/save-prompt.ts";
import {
  deletePromptsSchema,
  deletePromptsHandler,
  deletePromptsDescription,
} from "./tools/workspace/delete-prompts.ts";

interface McpFeatures {
  documents: boolean;
  companion: boolean;
  webSearch: boolean;
}

export type ToolGroup = "backend" | "search" | "documents" | "workspace";

interface Tool {
  name: string;
  group: ToolGroup;
  scoped: boolean;
  register(mcp: McpServer): void;
}

function tool<Shape extends ZodRawShape>(
  group: ToolGroup,
  name: string,
  description: string,
  schema: Shape,
  handler: ToolCallback<z.ZodObject<Shape>>,
  scoped = false,
  annotations?: ToolAnnotations,
): Tool {
  return {
    name,
    group,
    scoped,
    register: (mcp) =>
      void mcp.registerTool(name, { description, inputSchema: z.object(schema), ...(annotations && { annotations }) }, handler),
  };
}

const READ: ToolAnnotations = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
const WRITE: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };
const DESTRUCTIVE: ToolAnnotations = { readOnlyHint: false, destructiveHint: true, openWorldHint: false };
const OPEN_WORLD: ToolAnnotations = { readOnlyHint: false, destructiveHint: false, openWorldHint: true };

function workspaceTool<Shape extends ZodRawShape>(
  name: string,
  description: string,
  schema: Shape,
  handler: ToolCallback<z.ZodObject<Shape>>,
  annotations: ToolAnnotations,
): Tool {
  return tool("workspace", name, description, schema, handler, false, annotations);
}

export const TOOLS: readonly Tool[] = [
  tool("search", "web_search", webSearchDescription, webSearchSchema, observed("web_search", webSearchHandler)),
  tool("backend", "fetch_webpage", fetchWebpageDescription, fetchWebpageSchema, observed("fetch_webpage", fetchWebpageHandler)),
  tool(
    "backend",
    "inspect_webpage",
    inspectWebpageDescription,
    inspectWebpageSchema,
    observed("inspect_webpage", requireScope(inspectWebpageHandler)),
    true,
  ),
  tool(
    "documents",
    "query_documents",
    queryDocumentsDescription,
    queryDocumentsSchema,
    observed("query_documents", requireScope(queryDocumentsHandler)),
    true,
  ),
  tool(
    "documents",
    "list_documents",
    listDocumentsDescription,
    listDocumentsSchema,
    observed("list_documents", requireScope(listDocumentsHandler)),
    true,
  ),
  workspaceTool("get_workspace_snapshot", getWorkspaceSnapshotDescription, getWorkspaceSnapshotSchema, getWorkspaceSnapshotHandler, READ),
  workspaceTool("list_available_widgets", listAvailableWidgetsDescription, listAvailableWidgetsSchema, listAvailableWidgetsHandler, READ),
  workspaceTool("get_widget_schema", getWidgetSchemaDescription, getWidgetSchemaSchema, getWidgetSchemaHandler, READ),
  workspaceTool("read_widget", readWidgetDescription, readWidgetSchema, readWidgetHandler, READ),
  workspaceTool("delete_widget", deleteWidgetDescription, deleteWidgetSchema, deleteWidgetHandler, DESTRUCTIVE),
  workspaceTool("manage_dashboard", manageDashboardDescription, manageDashboardSchema, manageDashboardHandler, WRITE),
  workspaceTool("navigate_workspace", navigateWorkspaceDescription, navigateWorkspaceSchema, navigateWorkspaceHandler, WRITE),
  workspaceTool("manage_navigation_bar", manageNavigationBarDescription, manageNavigationBarSchema, manageNavigationBarHandler, DESTRUCTIVE),
  workspaceTool("create_widget", createWidgetDescription, createWidgetSchema, createWidgetHandler, WRITE),
  workspaceTool("update_widget", updateWidgetDescription, updateWidgetSchema, updateWidgetHandler, WRITE),
  workspaceTool("update_widget_layout", updateWidgetLayoutDescription, updateWidgetLayoutSchema, updateWidgetLayoutHandler, WRITE),
  workspaceTool("add_generative_widget", addGenerativeWidgetDescription, addGenerativeWidgetSchema, addGenerativeWidgetHandler, WRITE),
  workspaceTool("get_widget_data", getWidgetDataDescription, getWidgetDataSchema, getWidgetDataHandler, READ),
  workspaceTool("get_params_options", getParamsOptionsDescription, getParamsOptionsSchema, getParamsOptionsHandler, READ),
  workspaceTool("get_skill_content", getSkillContentDescription, getSkillContentSchema, getSkillContentHandler, READ),
  workspaceTool("manage_backends", manageBackendsDescription, manageBackendsSchema, manageBackendsHandler, DESTRUCTIVE),
  workspaceTool("manage_apps", manageAppsDescription, manageAppsSchema, manageAppsHandler, WRITE),
  workspaceTool("list_mcp_servers", listMcpServersDescription, listMcpServersSchema, listMcpServersHandler, READ),
  workspaceTool("save_mcp_server", saveMcpServerDescription, saveMcpServerSchema, saveMcpServerHandler, WRITE),
  workspaceTool("remove_mcp_servers", removeMcpServersDescription, removeMcpServersSchema, removeMcpServersHandler, DESTRUCTIVE),
  workspaceTool("search_mcp_tools", searchMcpToolsDescription, searchMcpToolsSchema, searchMcpToolsHandler, READ),
  workspaceTool("call_mcp_tool", callMcpToolDescription, callMcpToolSchema, callMcpToolHandler, OPEN_WORLD),
  workspaceTool("list_skills", listSkillsDescription, listSkillsSchema, listSkillsHandler, READ),
  workspaceTool("save_skill", saveSkillDescription, saveSkillSchema, saveSkillHandler, WRITE),
  workspaceTool("delete_skills", deleteSkillsDescription, deleteSkillsSchema, deleteSkillsHandler, DESTRUCTIVE),
  workspaceTool("list_prompts", listPromptsDescription, listPromptsSchema, listPromptsHandler, READ),
  workspaceTool("save_prompt", savePromptDescription, savePromptSchema, savePromptHandler, WRITE),
  workspaceTool("delete_prompts", deletePromptsDescription, deletePromptsSchema, deletePromptsHandler, DESTRUCTIVE),
];

const PROMPT_NAMES = ["workspace_tool_usage", "workspace_session_context"] as const;

export function isToolEnabled(entry: Tool, features: McpFeatures): boolean {
  if (entry.group === "search") return features.webSearch;
  if (entry.name === "query_documents") return features.documents;
  if (entry.group === "workspace") return features.companion;
  return true;
}

function toolNames(features: McpFeatures): Record<"backend" | "workspace", string[]> {
  const names = (group: "backend" | "workspace") =>
    TOOLS.filter((entry) => isToolEnabled(entry, features) && (group === "workspace") === (entry.group === "workspace")).map(
      (entry) => entry.name,
    );
  return { backend: names("backend"), workspace: names("workspace") };
}

export async function buildMcpServer(features: McpFeatures): Promise<McpServer> {
  const mcp = new McpServer({
    name: "agent-tools",
    version: "1.0.0",
  });

  for (const entry of TOOLS) {
    if (isToolEnabled(entry, features)) entry.register(mcp);
  }

  if (features.companion) {
    registerWorkspacePrompts(mcp);

    await registerAppBuilderResources(mcp);
    registerWidgetsSchemaResource(mcp);
  }

  return mcp;
}

const APP_BUILDER_URI_PREFIX = "workspace://";

export const CORS_ALLOW_HEADERS = [
  "Content-Type",
  "Accept",
  "Authorization",
  "mcp-session-id",
  "mcp-protocol-version",
  "last-event-id",
];

export function createMcpApp(features: McpFeatures, manager: BridgeSessionManager = bridgeManager): Hono {
  const app = new Hono();

  app.use("*", honoLogger);

  app.use(
    "*",
    cors({
      origin: "*",
      allowMethods: ["GET", "POST", "DELETE", "OPTIONS"],
      allowHeaders: CORS_ALLOW_HEADERS,
      exposeHeaders: ["mcp-session-id"],
    }),
  );

  const mcpHandler = createMcpHandler(() => buildMcpServer(features));
  app.post("/mcp", (c) => mcpHandler.fetch(c.req.raw));
  app.on(["GET", "DELETE"], "/mcp", (c) =>
    c.json({ jsonrpc: "2.0", error: { code: -32000, message: "Method not allowed." }, id: null }, 405),
  );

  mountBridgeRoutes(app, manager);

  app.get("/", (c) =>
    c.json({
      name: "agent-mcp-tools",
      version: "1.0.0",
      endpoint: "/mcp",
      bridge_endpoints: {
        session_start: "/bridge/session/start",
        websocket: "/bridge/ws",
        health: "/bridge/health",
      },
      tools: toolNames(features),
      companion_tools_enabled: features.companion,
      prompts: features.companion ? [...PROMPT_NAMES] : [],
      resources: features.companion
        ? { app_builder: { count: listAppBuilderResourceUris().length, uri_prefix: APP_BUILDER_URI_PREFIX } }
        : {},
    }),
  );

  return app;
}
