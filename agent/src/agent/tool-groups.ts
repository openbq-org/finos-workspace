import { tool } from "ai";
import { z } from "zod";
import type { McpToolEntry } from "../mcp/factory.ts";
import type { PluginArtifactEntry } from "../protocol/types.ts";
import { WORKSPACE_SERVER_ID } from "../protocol/workspace-server.ts";

export const CORE_TOOLS: ReadonlySet<string> = new Set([
  "search_widgets",
  "get_widget_data",
  "get_skill_content",
  "recall_conversation",
  "suggest_followups",
  "load_tools",
]);

interface ToolGroup {
  id: string;
  summary: string;
  tools: string[];
  notes: string;
  always?: true;
}

export interface ToolCatalog {
  groups: ToolGroup[];
  groupOf: ReadonlyMap<string, string>;
}

const SQL_NOTES =
  "- Loaded widget data lives in a per-request SQLite database. A table reported as \"N rows available as table 'foo'\" gives you its SCHEMA, not its rows: any answer that needs row values (filter, aggregate, max/min, average, comparison across rows) comes from execute_sql, never from a row count or a column list.\n" +
  "- Use the exact queryable table and column names the data text and the \"Already Loaded Queryable Tables\" section show, never the widget labels; if a table named for a metric has a generic column like `value`, select it and alias it yourself (`value AS metric_value`). Only call these tools on tables that are already loaded (a widget id or name is not a table until get_widget_data has fetched it), and not in the same batch as the get_widget_data that loads the table.\n" +
  "- If the data is already loaded as a table in this conversation, query it; do not fetch the widget again. If the loaded tables lack a field, fetch a different relevant widget.\n" +
  "- execute_sql: SQLite SELECT/WITH only, up to 1000 rows. Result aliases are not saved as columns: to sort, filter, chart or build an artifact from a derived value, define it in the same SQL (a CTE or subquery). In UNION/INTERSECT/EXCEPT, ORDER BY uses output columns or positions (wrap the query in an outer SELECT for a custom sort). Window functions cover moving averages, rankings and cumulative sums.\n" +
  "- peek_table / peek_column_values: cheap previews; peek_table first when names are uncertain (never PRAGMA or SQLite internals). A query that returns 0 rows is not an answer: check the exact values with peek_column_values or SELECT DISTINCT.\n" +
  "- For tables in chat, prefer a suitable offered table component of the `components` group (show_plugin_artifact, with `sql` or `from_table_id` and `rows_key`). Honor an explicit renderer or format. Use create_artifact for static HTML or when no offered table component fits.\n" +
  "- create_artifact renders an inline HTML table of up to 500 rows. Pass exactly ONE source: `sql`, `from_table_id` (one loaded table as it is) or `data` (raw rows). Call it once per artifact. If truncated, report how many rows are shown and the result total. For a requested CSV, download or full export, use an offered export tool or a component with the requested export action. Say what was delivered or how the user can export its rows, and identify any preview as such.\n" +
  "- For charts, follow the `html-chart` skill. Prefer a suitable offered chart component of the `components` group unless the user requests HTML/SVG. For HTML/SVG or when no suitable component is offered, draw the chart with create_html_artifact in the `render` group. Check that the table has the columns first; never invent trend columns from a snapshot table.\n" +
  "- Use SQL to filter and aggregate loaded rows before rendering them.";

const DASHBOARD_NOTES =
  "You change the user's dashboard through the browser. Use these tools only when the user asks to modify the dashboard or a widget's configuration; a parameter-level imperative like 'update/set/change <param> to <value>' counts even when the word 'widget' or 'dashboard' is absent: call update_widget_in_dashboard on the visible widgets exposing that parameter, or only the named widget when the user names one. " +
  "Read each tool's description first. Identify target widgets from the lists of widgets in this prompt, use their widget_uuid, and update only widgets that actually expose the parameter. " +
  "add_widget_to_dashboard adds a connected/catalog widget to the current tab by its origin and widget_id (from the lists or search_widgets). add_generative_widget creates inline note or html content, and draws a table or chart as html (inner_tab places it on another tab); a plugin component goes on the dashboard through show_plugin_artifact with add_to_dashboard. " +
  "manage_navigation_bar creates or edits tabs: operation 'create'/'add_tabs'/'remove_tabs' with tabs:[{name}], or 'rename_tabs' with rename_map:{oldId:newName}. " +
  "For enum/dropdown/dynamic parameters call get_params_options when needed and pass exact option values, not display labels; for plain string parameters keep the user's literal value and casing unless the schema or options prove otherwise. Omit optional IDs you have no concrete value for.";

const WORKSPACE_NOTE_PARTS: readonly { tool?: string; note: string }[] = [
  {
    note:
      "These are the FINOS Workspace's own tools; each runs in the user's browser, as the user. Use the ones that change something only when the user asks to modify the dashboard or a widget's configuration; a parameter-level imperative like 'update/set/change <param> to <value>' counts even when the word 'widget' or 'dashboard' is absent: update the visible widgets exposing that parameter, or only the named widget when the user names one.",
  },
  {
    note:
      "Read each tool's description first. Identify target widgets from the lists of widgets in this prompt (use their widget_uuid) or from the snapshot, and update only widgets that actually expose the parameter.",
  },
  {
    tool: "update_widget",
    note:
      "For a plugin widget, send only the requested settings in update_widget's ui_args.config. Omitted settings keep their saved overrides. Reset an override only when the user explicitly asks.",
  },
  {
    tool: "create_widget",
    note:
      "create_widget adds a catalog widget to a dashboard by its origin and widget_id (from the lists, search_widgets or list_available_widgets; get_widget_schema says its parameters).",
  },
  { tool: "add_generative_widget", note: "add_generative_widget creates inline note/html content." },
  { tool: "manage_navigation_bar", note: "manage_navigation_bar creates or edits tabs." },
  {
    tool: "get_params_options",
    note:
      "For enum/dropdown/dynamic parameters call get_params_options and pass exact option values, not display labels; for plain string parameters keep the user's literal value and casing unless the schema or options prove otherwise.",
  },
  { note: "Omit optional IDs you have no concrete value for." },
  {
    tool: "update_widget",
    note: "A widget tagged [iframe] is changed like any other: update_widget hands the new parameters to its page (see WIDGETS).",
  },
  {
    note:
      "A result says ok: false and why when a call did not work: read it, fix the call or say that it cannot be done, and never say that something changed unless a result says it did.",
  },
];

const WORKSPACE_SUMMARY =
  "look at and change the user's FINOS Workspace: find and add widgets, update a widget's parameters, edit tabs, navigate";

function describeWorkspaceGroup(tools: readonly string[]): { summary: string; notes: string } {
  const offered = (canonical: string) => tools.some((name) => endsWithCanonical(name, canonical));
  return {
    summary: WORKSPACE_SUMMARY,
    notes: WORKSPACE_NOTE_PARTS.filter((part) => part.tool === undefined || offered(part.tool))
      .map((part) => part.note)
      .join(" "),
  };
}

const APPS_NOTES =
  "- create_app assembles connected widgets into a multi-tab dashboard app the user can open or save. Call search_widgets first and pass each widget's (origin, widget_id) with grid x/y/w/h.";

const RENDER_NOTES =
  "- create_html_artifact renders a self-contained HTML report, layout or static chart up to 50 KB. Use it for charts when the user requests HTML/SVG or no offered chart component supports the request. Follow the `html-chart` skill. After rendering, describe the result in the answer. For flowcharts prefer a Mermaid diagram tool when one is listed, with `flowchart TD`.\n" +
  "- create_table_from_text extracts queryable rows from pasted prose. Set `render: false` when a plugin will display the extracted table, then pass its returned table name to the component. Give already structured rows directly to the chosen component.";

const COMPONENT_NOTES =
  "- show_plugin_artifact shows a plugin's component (the `component` list in the tool says which and what each is for) in the chat, filled with data you have. First call get_component_schema for the one component you will use, then give `data` as its schema says. For rows you loaded, use `sql` or `from_table_id` with `rows_key` instead of copying them. The user can add the card to a dashboard as a widget; set `add_to_dashboard` when the user asks for it on the dashboard, and it is placed on the current dashboard too. Prefer a component over an HTML drawing whenever one fits. Call it once per component shown, then go to the final answer and do not repeat the data.";

const PLANNING_NOTES =
  "- _llm_think: show a short plan before a multi-step workflow: `summary` is one concise sentence, the step-by-step plan goes only in `plan`. One workflow-level plan, not repeated planning between routine tool calls. Do not name tools, ids or tables in it.\n" +
  "- enhance_prompt: rewrite a vague user query into a sharper one; only when the wording is genuinely ambiguous.";

function describeDocumentGroup(tools: readonly string[]): { summary: string; notes: string } {
  const search = tools.find((name) => endsWithCanonical(name, "query_documents"));
  const list = tools.find((name) => endsWithCanonical(name, "list_documents"));
  const actions: string[] = [];
  const notes: string[] = [];
  if (list) {
    actions.push("list attachments");
    notes.push(`- Answer filename questions from visible attachment metadata. For the complete inventory, ${list} returns names, IDs and formats before any file contents are fetched.`);
  }
  if (search) {
    actions.push("search loaded files, artifacts and indexed images by question");
    notes.push(`- ${search} searches by question. On follow-ups, call it immediately with the existing source ID in doc_ids. Use get_widget_data for a new source or when the index reports a missing or stale ID, then retry the search once with the returned source ID. Every passage it returns is tagged with its page when the source is a PDF. Cite that page. For charts and figures, include the caption, units and relevant context. A page-image match locates a figure. Report values only from its retrieved text or visual transcription. Distinguish printed values from visual estimates and disclose extraction gaps that affect the answer.`);
  }
  return {
    summary: actions.join(", or "),
    notes: notes.join("\n"),
  };
}

function describeWebGroup(tools: readonly string[]): { summary: string; notes: string } {
  const search = tools.find((name) => endsWithCanonical(name, "web_search"));
  const fetch = tools.find((name) => endsWithCanonical(name, "fetch_webpage"));
  const inspect = tools.find((name) => endsWithCanonical(name, "inspect_webpage"));
  const actions: string[] = [];
  const notes: string[] = [];
  if (search) {
    actions.push("search the web");
    notes.push(`${search} finds current information. Use the year of CURRENT DATE for recent events.`);
  }
  if (fetch) {
    actions.push(inspect ? "read a web page" : "fetch a page overview");
    notes.push(`${fetch} returns a page overview and, when the page is kept, its page_id.`);
  }
  if (inspect) {
    if (!fetch) actions.push("inspect a page already held in this chat");
    notes.push(`${inspect} uses an existing page_id. Use search for passages about a question, find for a literal phrase, visual for image content or inline figures and captions, or read specific text, links, tables, embedded JSON or source.`);
  }
  return { summary: actions.join(", or "), notes: `- ${notes.join(" ")} Cite what you use.` };
}

const MAX_LISTED_COMPONENTS = 12;
const MAX_COMPONENT_NAME_CHARS = 60;

// The group is loaded whenever the request has components, so show_plugin_artifact
// is in the tool list and its `component` field says what each one is for. The
// summary names them only, so each description is sent once per step, not twice.
function describeComponentsGroup(
  _tools: readonly string[],
  components: readonly PluginArtifactEntry[],
): { summary: string; notes: string } {
  const listed = components
    .slice(0, MAX_LISTED_COMPONENTS)
    .map((c) => (c.name.length > MAX_COMPONENT_NAME_CHARS ? `${c.name.slice(0, MAX_COMPONENT_NAME_CHARS - 1)}…` : c.name))
    .join(", ");
  const remaining = components.length - MAX_LISTED_COMPONENTS;
  const more = remaining > 0 ? `, and ${remaining} more` : "";
  return {
    summary: `show one of the user's plugin components in the chat, filled with your data (the user can add it to a dashboard): ${listed}${more}`,
    notes: COMPONENT_NOTES,
  };
}

interface StaticGroup {
  id: string;
  summary: string;
  notes: string;
  names: readonly string[];
  mcp?: true;
  describe?: (
    tools: readonly string[],
    components: readonly PluginArtifactEntry[],
  ) => { summary: string; notes: string };
  server?: string;
  always?: true;
}

export const STATIC_GROUPS: readonly StaticGroup[] = [
  {
    id: "sql",
    summary: "query loaded tables and render static HTML tables",
    notes: SQL_NOTES,
    names: ["execute_sql", "peek_table", "peek_column_values", "create_artifact"],
  },
  {
    id: "dashboard",
    summary: "change the user's dashboard: add, update or remove widgets, edit tabs and widget parameters",
    notes: DASHBOARD_NOTES,
    names: [
      "update_widget_in_dashboard",
      "add_widget_to_dashboard",
      "add_generative_widget",
      "manage_navigation_bar",
      "get_params_options",
    ],
  },
  {
    id: "workspace",
    summary: WORKSPACE_SUMMARY,
    notes: "",
    names: [],
    describe: describeWorkspaceGroup,
    mcp: true,
    server: WORKSPACE_SERVER_ID,
    always: true,
  },
  {
    id: "apps",
    summary: "assemble connected widgets into a multi-tab dashboard app the user can open or save",
    notes: APPS_NOTES,
    names: ["create_app"],
  },
  {
    id: "render",
    summary: "draw one-off HTML/SVG (also charts) or turn pasted text into a table",
    notes: RENDER_NOTES,
    names: ["create_html_artifact", "create_table_from_text"],
  },
  {
    id: "components",
    summary: "show a plugin component in the chat, filled with your data",
    notes: COMPONENT_NOTES,
    names: ["show_plugin_artifact", "get_component_schema"],
    describe: describeComponentsGroup,
  },
  {
    id: "planning",
    summary: "show a short plan before a multi-step task, or sharpen a vague question",
    notes: PLANNING_NOTES,
    names: ["_llm_think", "enhance_prompt"],
  },
  {
    id: "documents",
    summary: "search loaded files, artifacts and indexed images by question",
    notes: "",
    describe: describeDocumentGroup,
    names: ["query_documents", "list_documents"],
    mcp: true,
  },
  {
    id: "web",
    summary: "search the web, or read a web page",
    notes: "",
    names: ["web_search", "fetch_webpage", "inspect_webpage"],
    mcp: true,
    describe: describeWebGroup,
  },
];

export function endsWithCanonical(name: string, canonical: string): boolean {
  return name === canonical || name.endsWith(`_${canonical}`);
}

export function buildToolCatalog(
  toolNames: readonly string[],
  mcpEntries: readonly McpToolEntry[],
  components: readonly PluginArtifactEntry[] = [],
): ToolCatalog {
  const mcpByName = new Map(mcpEntries.map((entry) => [entry.sanitizedName, entry]));
  const groups: ToolGroup[] = [];
  const groupOf = new Map<string, string>();

  for (const spec of STATIC_GROUPS) {
    const tools = toolNames.filter((name) => {
      if (CORE_TOOLS.has(name)) return false;
      const isMcp = mcpByName.has(name);
      if (isMcp !== (spec.mcp === true)) return false;
      if (spec.server !== undefined) return mcpByName.get(name)?.serverId === spec.server;
      return spec.names.some((canonical) => (isMcp ? endsWithCanonical(name, canonical) : name === canonical));
    });
    if (tools.length === 0) continue;
    groups.push({
      id: spec.id,
      tools,
      ...(spec.describe?.(tools, components) ?? { summary: spec.summary, notes: spec.notes }),
      ...(spec.always ? { always: true as const } : {}),
    });
    for (const name of tools) groupOf.set(name, spec.id);
  }
  return { groups, groupOf };
}


export function activeToolNames(catalog: ToolCatalog, toolNames: readonly string[], loaded: ReadonlySet<string>): string[] {
  const always = new Set(catalog.groups.filter((g) => g.always).map((g) => g.id));
  return toolNames.filter((name) => {
    const group = catalog.groupOf.get(name);
    return group === undefined || always.has(group) || loaded.has(group);
  });
}

export function groupsOfCalledTools(catalog: ToolCatalog, calledTools: Iterable<string>): string[] {
  const groups = new Set<string>();
  for (const name of calledTools) {
    const group = catalog.groupOf.get(name);
    if (group) groups.add(group);
  }
  return [...groups];
}

export interface GroupLoadingState {
  tables: boolean;
  documents: boolean;
  components: boolean;
}

export function groupsLoadedByState(state: GroupLoadingState): string[] {
  return [
    ...(state.tables ? ["sql"] : []),
    ...(state.documents ? ["documents"] : []),
    ...(state.components ? ["components"] : []),
  ];
}

export function renderToolCatalog(catalog: ToolCatalog, loaded: ReadonlySet<string>): string {
  const deferred = catalog.groups.filter((g) => !g.always);
  if (deferred.length === 0) return "";
  const lines = deferred.map((g) => {
    const state = loaded.has(g.id) ? " [loaded]" : "";
    return `- ${g.id}${state} — ${g.summary}. Tools: ${g.tools.join(", ")}`;
  });
  return (
    "\nMORE TOOLS (not in your tool list until loaded):\n" +
    "Your tool list holds the tools every question can need. The groups below hold the rest. To inspect a group, call load_tools with its name (several at once is fine). Its tool descriptions and schemas are available on your next step. " +
    "Load the groups a task needs before you start it; do not tell the user a capability is unavailable if a group here provides it.\n" +
    lines.join("\n")
  );
}

export function renderToolNotes(catalog: ToolCatalog, loaded: ReadonlySet<string>): string {
  const parts = catalog.groups
    .filter((g) => (g.always || loaded.has(g.id)) && g.notes)
    .map((g) => `${g.id.toUpperCase()} TOOLS:\n${g.notes}`);
  return parts.length > 0 ? `\n${parts.join("\n\n")}` : "";
}

interface LoadToolsOptions {
  catalog: ToolCatalog;
  loaded: Set<string>;
}

export function makeLoadToolsTool({ catalog, loaded }: LoadToolsOptions) {
  const ids = catalog.groups.filter((g) => !g.always).map((g) => g.id);
  return tool({
    description:
      "Load tool groups from the MORE TOOLS list in the system prompt. Their tools and instructions are available from your next step.",
    inputSchema: z.object({
      groups: z
        .array(z.string())
        .min(1)
        .describe(`Group names, e.g. ["${ids[0] ?? "sql"}"]. One of: ${ids.join(", ")}.`),
    }),
    execute: async ({ groups }) => {
      const byId = new Map(catalog.groups.map((g) => [g.id, g]));
      const nowLoaded: string[] = [];
      const alreadyLoaded: string[] = [];
      const unknown: string[] = [];
      for (const raw of groups) {
        const id = raw.trim();
        const group = byId.get(id) ?? byId.get(id.toLowerCase());
        if (!group) {
          unknown.push(raw);
          continue;
        }
        if (group.always || loaded.has(group.id)) {
          alreadyLoaded.push(group.id);
          continue;
        }
        loaded.add(group.id);
        nowLoaded.push(group.id);
      }
      const toolsOf = (list: string[]) => list.flatMap((id) => byId.get(id)?.tools ?? []);
      return {
        loaded: nowLoaded,
        tools: toolsOf(nowLoaded),
        ...(alreadyLoaded.length > 0 ? { already_loaded: alreadyLoaded } : {}),
        ...(unknown.length > 0 ? { unknown, available: ids } : {}),
        next: nowLoaded.length > 0 ? "The tools are available. Choose a tool only if its description and schema fit the request." : undefined,
      };
    },
  });
}
