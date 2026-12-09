import { tool } from "ai";
import { z } from "zod";
import { jsonSchemaToZod } from "../../mcp/schema.ts";
import { messageArtifact } from "../../protocol/events.ts";
import type { PluginArtifact, PluginArtifactEntry, SSEEvent } from "../../protocol/types.ts";
import { getLogger } from "../../lib/logger.ts";
import { displaySummarySchema } from "./progress.ts";
import { readSourceRows } from "./sql/create-artifact.ts";
import { runSqlIsolated } from "./sql/isolated.ts";

const logger = getLogger(["app", "tools", "show_plugin_artifact"]);

const MAX_DATA_BYTES = 256 * 1024;
const MAX_SCHEMA_HINT_CHARS = 4_000;

export const entryId = (entry: Pick<PluginArtifactEntry, "plugin" | "widget">): string =>
  `${entry.plugin}/${entry.widget}`;

const MAX_LISTED_DESCRIPTION_CHARS = 200;

function listedComponent(entry: PluginArtifactEntry): string {
  const text = `${entryId(entry)}: ${entry.name}. ${entry.description}`;
  return text.length > MAX_LISTED_DESCRIPTION_CHARS ? `${text.slice(0, MAX_LISTED_DESCRIPTION_CHARS - 1)}…` : text;
}

function componentEnum(catalog: readonly PluginArtifactEntry[]) {
  return z.enum(catalog.map(entryId) as [string, ...string[]]);
}

// The tool lists components by name only. Their data and config schemas are sent
// on request by get_component_schema, so they are not repeated in every step.
export function pluginArtifactSchema(catalog: readonly PluginArtifactEntry[]) {
  return z.object({
    display_summary: displaySummarySchema,
    component: componentEnum(catalog).describe(
      "The component to show. Get its data schema with get_component_schema first. " +
        catalog.map(listedComponent).join(" | "),
    ),
    name: z.string().min(1).max(200).describe("Short name shown on the card and used for the dashboard widget."),
    description: z.string().max(500).optional().describe("One line on what the component shows."),
    data: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("The component's data, an object that follows its data schema."),
    config: z
      .record(z.string(), z.unknown())
      .optional()
      .describe("Settings, only when the component lists a config schema."),
    sql: z
      .string()
      .optional()
      .describe(
        "SQLite SELECT over the loaded tables whose rows fill data[rows_key]. Use it for rows you have loaded, so they do not pass through your answer.",
      ),
    from_table_id: z
      .string()
      .optional()
      .describe("A loaded table, as it is, whose rows fill data[rows_key]. Alternative to sql."),
    rows_key: z
      .string()
      .optional()
      .describe("The property of data that receives the rows of sql or from_table_id. Required with them."),
    add_to_dashboard: z
      .boolean()
      .optional()
      .describe("true when the user asks for the component on the dashboard: it is also placed on the current dashboard as a widget."),
  });
}

export const pluginArtifactDescription =
  "Show a plugin table, chart or other component in chat, filled with data you have: " +
  "pass `data` as the component's schema says (get it with get_component_schema), or rows from the loaded tables with `sql`/`from_table_id` and `rows_key`. " +
  "The user can add the card to a dashboard as a widget, and `add_to_dashboard` places it on the current dashboard for them. Do not repeat the data in your answer.";

export interface PluginArtifactArgs {
  component: string;
  name: string;
  description?: string;
  data?: Record<string, unknown>;
  config?: Record<string, unknown>;
  sql?: string;
  from_table_id?: string;
  rows_key?: string;
  add_to_dashboard?: boolean;
}

export interface PluginArtifactContext {
  catalog: readonly PluginArtifactEntry[];
  pendingTables: Map<string, Record<string, unknown>[]>;
  artifactQueue: SSEEvent[];
}

function problems(error: z.ZodError): string {
  return error.issues
    .slice(0, 8)
    .map((issue) => `${issue.path.join(".") || "(root)"}: ${issue.message}`)
    .join("; ");
}

function schemaHint(schema: Record<string, unknown>, component: string): string {
  const text = JSON.stringify(schema);
  return text.length <= MAX_SCHEMA_HINT_CHARS
    ? text
    : `${text.slice(0, MAX_SCHEMA_HINT_CHARS)}… (cut short; call get_component_schema with "${component}" for all of it)`;
}

export function runPluginArtifact(args: PluginArtifactArgs, ctx: PluginArtifactContext): string {
  const entry = ctx.catalog.find((e) => entryId(e) === args.component);
  if (!entry) {
    return `Error: unknown component "${args.component}". Available: ${ctx.catalog.map(entryId).join(", ")}.`;
  }

  const fromTable = args.from_table_id?.trim() || undefined;
  const sql = args.sql?.trim() || undefined;
  if (fromTable && sql) return "Error: pass `sql` or `from_table_id`, not both.";
  const data: Record<string, unknown> = { ...(args.data ?? {}) };
  if (fromTable || sql) {
    if (!args.rows_key) return "Error: `rows_key` says which property of data receives the rows.";
    const schema: Parameters<typeof jsonSchemaToZod>[0] = entry.data_schema;
    const items = schema.properties?.[args.rows_key]?.items;
    const columns = items?.type === "object" && items.properties && !items.anyOf && !items.oneOf
      ? Object.keys(items.properties)
      : undefined;
    const read = readSourceRows({ sql, fromTableId: fromTable }, ctx.pendingTables, { maxBytes: MAX_DATA_BYTES, columns });
    if ("error" in read) return read.error;
    data[args.rows_key] = read.rows;
  } else if (args.rows_key) {
    return "Error: `rows_key` goes with `sql` or `from_table_id`.";
  }

  const checked = jsonSchemaToZod(entry.data_schema).safeParse(data);
  if (!checked.success) {
    return (
      `Error: data does not match the schema of ${args.component}: ${problems(checked.error)}. ` +
      `Schema: ${schemaHint(entry.data_schema, args.component)}`
    );
  }
  const accepted = checked.data as Record<string, unknown>;
  const bytes = Buffer.byteLength(JSON.stringify(accepted), "utf-8");
  if (bytes > MAX_DATA_BYTES) {
    return `Error: the data is ${bytes} bytes, more than the ${MAX_DATA_BYTES} byte limit. Send fewer rows or columns.`;
  }

  let config: Record<string, unknown> | undefined;
  if (args.config !== undefined) {
    if (!entry.config_schema) return `Error: ${args.component} takes no config.`;
    const configChecked = jsonSchemaToZod(entry.config_schema).safeParse(args.config);
    if (!configChecked.success) {
      return (
        `Error: config does not match the schema of ${args.component}: ${problems(configChecked.error)}. ` +
        `Config schema: ${schemaHint(entry.config_schema, args.component)}`
      );
    }
    config = configChecked.data as Record<string, unknown>;
  }

  const artifact: PluginArtifact = {
    type: "plugin",
    uuid: crypto.randomUUID(),
    name: args.name,
    description: args.description?.trim() || entry.name,
    plugin: { id: entry.plugin, widget: entry.widget },
    data: accepted,
    ...(config ? { config } : {}),
    ...(args.add_to_dashboard ? { add_to_dashboard: true } : {}),
  };
  ctx.artifactQueue.push(messageArtifact(artifact));
  logger.info("show_plugin_artifact emitted", {
    component: args.component,
    bytes,
    addToDashboard: artifact.add_to_dashboard === true,
  });
  const placed = artifact.add_to_dashboard
    ? " and placed it on the user's current dashboard as a widget. "
    : ". The user can add it to a dashboard from its card. ";
  return (
    `Showed ${entry.name} "${args.name}" in the chat${placed}` +
    "Do not repeat the data in your text response."
  );
}

export function makePluginArtifactTool(ctx: PluginArtifactContext) {
  return tool({
    description: pluginArtifactDescription,
    inputSchema: pluginArtifactSchema(ctx.catalog),
    execute: async (args) => {
      const a = args as PluginArtifactArgs;
      if (!(a.sql?.trim() || a.from_table_id?.trim())) return runPluginArtifact(a, ctx);
      const entry = ctx.catalog.find((e) => entryId(e) === a.component);
      return runSqlIsolated("show_plugin_artifact", { ...a, catalog: entry ? [entry] : [] }, ctx);
    },
  });
}

export const componentSchemaArgs = (catalog: readonly PluginArtifactEntry[]) =>
  z.object({
    component: componentEnum(catalog).describe("The component whose data and config schemas you need."),
  });

export function runGetComponentSchema(
  args: { component: string },
  catalog: readonly PluginArtifactEntry[],
): string {
  const entry = catalog.find((e) => entryId(e) === args.component);
  if (!entry) {
    return `Error: unknown component "${args.component}". Available: ${catalog.map(entryId).join(", ")}.`;
  }
  return JSON.stringify({
    component: entryId(entry),
    data_schema: entry.data_schema,
    ...(entry.config_schema ? { config_schema: entry.config_schema } : {}),
  });
}

export function makeGetComponentSchemaTool(catalog: readonly PluginArtifactEntry[]) {
  return tool({
    description:
      "Get the data schema (and config schema, if any) of one plugin component before you show it with show_plugin_artifact. " +
      "Ask only for the component you will use.",
    inputSchema: componentSchemaArgs(catalog),
    execute: async (args) => runGetComponentSchema(args as { component: string }, catalog),
  });
}
