import { createHash } from "node:crypto";
import { tool, zodSchema, type Tool } from "ai";
import { z } from "zod";
import { createBoundedCache } from "../lib/bounded-cache.ts";
import type { AgentTool } from "../protocol/types.ts";

export function sanitizeMcpToolName(name: string): string {
  return name.replace(/[^a-zA-Z0-9_]/g, "_").replace(/_+/g, "_").replace(/^_|_$/g, "");
}

type JsonSchemaProp = Record<string, unknown> & {
  $ref?: string;
  type?: string | string[];
  enum?: unknown[];
  anyOf?: JsonSchemaProp[];
  oneOf?: JsonSchemaProp[];
  allOf?: JsonSchemaProp[];
  const?: unknown;
  description?: string;
  nullable?: boolean;
  items?: JsonSchemaProp;
  properties?: Record<string, JsonSchemaProp>;
  required?: string[];
};

function resolveRef(ref: string, root: JsonSchemaProp): JsonSchemaProp | undefined {
  if (ref === "#") return root;
  if (!ref.startsWith("#/")) return undefined;
  let node: unknown = root;
  for (const part of ref.slice(2).split("/")) {
    const key = decodeURIComponent(part).replace(/~1/g, "/").replace(/~0/g, "~");
    if (!node || typeof node !== "object" || !Object.hasOwn(node, key)) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node && typeof node === "object" && !Array.isArray(node) ? (node as JsonSchemaProp) : undefined;
}

type RefSchemas = Map<string, z.ZodTypeAny>;

function refSchema(ref: string, root: JsonSchemaProp, refs: RefSchemas): z.ZodTypeAny | undefined {
  const known = refs.get(ref);
  if (known) return known;
  const target = resolveRef(ref, root);
  if (!target) return undefined;
  let resolved: z.ZodTypeAny = z.unknown();
  const placeholder = z.lazy(() => resolved);
  refs.set(ref, placeholder);
  const built = jsonSchemaToZod(target, root, refs);
  resolved = built === placeholder ? z.unknown() : built;
  refs.set(ref, resolved);
  return resolved;
}

export function jsonSchemaToZod(
  prop: JsonSchemaProp,
  root: JsonSchemaProp = prop,
  refs: RefSchemas = new Map(),
): z.ZodTypeAny {
  if (typeof prop.$ref === "string") {
    const { $ref, description, ...rest } = prop;
    const shared = refSchema($ref, root, refs);
    if (!shared) return description ? z.unknown().describe(description) : z.unknown();
    const schema = Object.keys(rest).length ? jsonSchemaToZod({ ...resolveRef($ref, root), ...rest }, root, refs) : shared;
    return description ? schema.describe(description) : schema;
  }

  if (prop.const !== undefined) {
    const literal = z.literal(prop.const as string | number | boolean);
    return prop.description ? literal.describe(prop.description) : literal;
  }

  if (Array.isArray(prop.enum) && prop.enum.length > 0) {
    const stringValues = prop.enum.filter((v): v is string => typeof v === "string");
    if (stringValues.length === prop.enum.length && stringValues.length > 0) {
      const enumSchema = z.enum(stringValues as [string, ...string[]]);
      return prop.description ? enumSchema.describe(prop.description) : enumSchema;
    }
    const literals: z.ZodTypeAny[] = prop.enum.map((v) =>
      z.literal(v as string | number | boolean),
    );
    if (literals.length === 1) return literals[0];
    const union = z.union(literals as unknown as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
    return prop.description ? union.describe(prop.description) : union;
  }

  if (Array.isArray(prop.anyOf) && prop.anyOf.length > 0) {
    return buildUnion(prop.anyOf, root, refs, prop.description);
  }
  if (Array.isArray(prop.oneOf) && prop.oneOf.length > 0) {
    return buildUnion(prop.oneOf, root, refs, prop.description);
  }

  const types = Array.isArray(prop.type) ? prop.type : prop.type ? [prop.type] : [];
  const nullable = prop.nullable === true || types.includes("null");
  const nonNullTypes = types.filter((t) => t !== "null");
  const onlyNull = types.length > 0 && nonNullTypes.length === 0;

  const baseSchema = onlyNull
    ? z.null()
    : nonNullTypes.length > 1
      ? buildUnion(nonNullTypes.map((t) => ({ ...prop, type: t, nullable: false } as JsonSchemaProp)), root, refs)
      : nonNullTypes.length === 1
        ? buildSingleTypeSchema(nonNullTypes[0], prop, root, refs)
        : z.unknown();

  const withNullable = nullable && !onlyNull ? baseSchema.nullable() : baseSchema;
  return prop.description && !withNullable.description
    ? withNullable.describe(prop.description)
    : withNullable;
}

function buildUnion(
  schemas: JsonSchemaProp[],
  root: JsonSchemaProp,
  refs: RefSchemas,
  description?: string,
): z.ZodTypeAny {
  const zodSchemas = schemas.map((schema) => jsonSchemaToZod(schema, root, refs));
  if (zodSchemas.length === 1) {
    return description ? zodSchemas[0].describe(description) : zodSchemas[0];
  }
  const union = z.union(zodSchemas as [z.ZodTypeAny, z.ZodTypeAny, ...z.ZodTypeAny[]]);
  return description ? union.describe(description) : union;
}

function buildSingleTypeSchema(
  type: string,
  prop: JsonSchemaProp,
  root: JsonSchemaProp,
  refs: RefSchemas,
): z.ZodTypeAny {
  switch (type) {
    case "string":
      return z.string();
    case "number":
    case "integer":
      return z.number();
    case "boolean":
      return z.boolean();
    case "null":
      return z.null();
    case "array":
      return prop.items ? z.array(jsonSchemaToZod(prop.items, root, refs)) : z.array(z.unknown());
    case "object": {
      if (!prop.properties) return z.record(z.string(), z.unknown());
      const shape: Record<string, z.ZodTypeAny> = {};
      const required = new Set(prop.required ?? []);
      for (const [key, sub] of Object.entries(prop.properties)) {
        let s = jsonSchemaToZod(sub, root, refs);
        if (!required.has(key)) s = s.optional();
        shape[key] = s;
      }
      return z.object(shape);
    }
    default:
      return z.unknown();
  }
}

const INTERNAL_PARAM_PREFIX = "x-agent-";
const DISPLAY_SUMMARY_DESCRIPTION =
  "Display-only progress summary shown to the user before the tool runs. " +
  "Use a short human-readable gerund phrase, e.g. 'Checking renewable energy trend'. " +
  "The UI shows this directly as the progress message. " +
  "This value is not forwarded to the MCP tool and does not replace required arguments.";

export function buildToolInputSchema(
  inputSchema?: AgentTool["input_schema"],
): z.ZodObject<Record<string, z.ZodTypeAny>> {
  const shape: Record<string, z.ZodTypeAny> = {
    display_summary: z.string().optional().describe(DISPLAY_SUMMARY_DESCRIPTION),
  };
  if (!inputSchema?.properties) return z.object(shape);

  const required = new Set(inputSchema.required ?? []);
  const refs: RefSchemas = new Map();

  for (const [key, prop] of Object.entries(inputSchema.properties)) {
    if (key === "display_summary") continue;
    if (key.startsWith(INTERNAL_PARAM_PREFIX)) continue;
    let zodProp = jsonSchemaToZod(prop as JsonSchemaProp, inputSchema as JsonSchemaProp, refs);
    if (!required.has(key)) zodProp = zodProp.optional();
    shape[key] = zodProp;
  }

  return z.object(shape);
}

const TOOL_CACHE_TTL_MS = 60 * 60 * 1000;
const TOOL_CACHE_ENTRIES = 2_000;
const TOOL_CACHE_BYTES = 16 * 1024 * 1024;

interface CachedTool {
  tool: Tool;
  bytes: number;
}

const toolCache = createBoundedCache<string, CachedTool>({
  ttlMs: TOOL_CACHE_TTL_MS,
  maxEntries: TOOL_CACHE_ENTRIES,
  weigh: (cached) => cached.bytes,
  maxWeight: TOOL_CACHE_BYTES,
});

export function mcpTool(description: string, inputSchema?: AgentTool["input_schema"]): Tool {
  const definition = JSON.stringify([description, inputSchema ?? null]);
  const key = createHash("sha256").update(definition).digest("base64url");
  const cached = toolCache.get(key);
  if (cached) return cached.tool;
  const built = tool({ description, inputSchema: zodSchema(buildToolInputSchema(inputSchema)) });
  toolCache.set(key, { tool: built, bytes: definition.length });
  return built;
}

export function clearMcpToolCache(): void {
  toolCache.clear();
}
