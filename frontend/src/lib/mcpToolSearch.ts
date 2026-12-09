export const MCP_TOOL_SEARCH = {
  results: 8,
  descriptionChars: 300,
} as const;

export interface McpToolSource {
  server_id: string;
  name: string;
  tool_name?: string;
  description?: string;
  input_schema?: Record<string, unknown>;
  server_name?: string;
  title?: string;
  read_only?: boolean;
}

export interface McpToolEntry<Schema = Record<string, unknown>> {
  serverId: string;
  toolName: string;
  ownName: string;
  sanitizedName: string;
  description: string;
  inputSchema?: Schema;
  serverName?: string;
  title?: string;
  readOnly?: true;
}

export function sanitizeMcpToolName(name: string): string {
  return name
    .replace(/[^a-zA-Z0-9_]/g, "_")
    .replace(/_+/g, "_")
    .replace(/^_|_$/g, "");
}

function ownNameOf(source: McpToolSource): string {
  if (source.tool_name) return source.tool_name;
  const prefix = `${source.server_name ?? ""}_`;
  return source.server_name && source.name.startsWith(prefix)
    ? source.name.slice(prefix.length)
    : source.name;
}

export function mcpToolEntries<S extends McpToolSource>(
  sources: readonly S[],
): McpToolEntry<NonNullable<S["input_schema"]>>[] {
  const entries: McpToolEntry<NonNullable<S["input_schema"]>>[] = [];
  const used = new Set<string>();
  for (const source of sources) {
    const sanitized = sanitizeMcpToolName(source.name);
    if (sanitized === "") continue;
    const key = `${source.server_id}\u0000${sanitized.toLowerCase()}`;
    if (used.has(key)) continue;
    used.add(key);
    entries.push({
      serverId: source.server_id,
      toolName: source.name,
      ownName: ownNameOf(source),
      sanitizedName: sanitized,
      description: source.description ?? source.name,
      ...(source.input_schema
        ? { inputSchema: source.input_schema as NonNullable<S["input_schema"]> }
        : {}),
      ...(source.server_name ? { serverName: source.server_name } : {}),
      ...(source.title ? { title: source.title } : {}),
      ...(source.read_only === true ? { readOnly: true as const } : {}),
    });
  }
  return entries;
}

const OPAQUE_SERVER_ID = /^\d+$/;

export function mcpServerName(
  serverId: string,
  serverName: string | undefined,
): string {
  const name = serverName?.trim() ?? "";
  if (name) return name;
  const id = serverId.trim();
  return !id || id === "unknown" || OPAQUE_SERVER_ID.test(id) ? "MCP server" : serverId;
}

const MAX_QUERY_CHARS = 500;
const MAX_TERMS = 16;
const MAX_SEARCHED_CHARS = 4_000;
const PREFIX_CHARS = 3;
const STOP_WORDS: ReadonlySet<string> = new Set([
  "a",
  "an",
  "the",
  "of",
  "for",
  "to",
  "in",
  "on",
  "at",
  "and",
  "or",
  "with",
  "by",
  "from",
  "is",
  "are",
  "me",
  "my",
  "i",
  "it",
  "this",
  "that",
]);

const WEIGHT = {
  nameWord: 30,
  name: 15,
  title: 10,
  server: 8,
  description: 3,
} as const;
const EXACT_NAME = 1_000;

export const normalize = (value: string) =>
  value
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();

const words = (value: string) => (value === "" ? [] : value.split(" "));

interface Searchable {
  names: ReadonlySet<string>;
  name: string;
  nameWords: ReadonlySet<string>;
  title: string;
  server: string;
  serverWords: ReadonlySet<string>;
  descriptionWords: readonly string[];
}

const searchableText = new WeakMap<McpToolEntry<unknown>, Searchable>();

function searchable(entry: McpToolEntry<unknown>): Searchable {
  const known = searchableText.get(entry);
  if (known) return known;
  const name = normalize(entry.ownName);
  const server = normalize(mcpServerName(entry.serverId, entry.serverName));
  const text: Searchable = {
    names: new Set([name, normalize(entry.toolName), normalize(entry.sanitizedName)]),
    name,
    nameWords: new Set(words(name)),
    title: normalize(entry.title ?? ""),
    server,
    serverWords: new Set(words(server)),
    descriptionWords: [
      ...new Set(words(normalize(entry.description.slice(0, MAX_SEARCHED_CHARS)))),
    ],
  };
  searchableText.set(entry, text);
  return text;
}

function termScore(term: string, text: Searchable): number {
  if (text.nameWords.has(term)) return WEIGHT.nameWord;
  if (text.name.includes(term)) return WEIGHT.name;
  if (text.title.includes(term)) return WEIGHT.title;
  if (text.serverWords.has(term) || text.server.includes(term)) return WEIGHT.server;
  const inDescription =
    term.length >= PREFIX_CHARS
      ? text.descriptionWords.some((word) => word.startsWith(term))
      : text.descriptionWords.includes(term);
  return inDescription ? WEIGHT.description : 0;
}

export const isOfServer = (
  entry: Pick<McpToolEntry, "serverId" | "serverName">,
  server: string,
): boolean =>
  entry.serverId === server ||
  normalize(mcpServerName(entry.serverId, entry.serverName)) === normalize(server);

export function searchMcpTools<E extends McpToolEntry<unknown>>(
  entries: readonly E[],
  query: string,
  server?: string,
): E[] {
  const pool = server ? entries.filter((entry) => isOfServer(entry, server)) : entries;
  const whole = normalize(query.slice(0, MAX_QUERY_CHARS));
  const terms = [
    ...new Set(words(whole).filter((term) => !STOP_WORDS.has(term))),
  ].slice(0, MAX_TERMS);
  if (terms.length === 0) return [...pool];
  return pool
    .map((entry, index) => {
      const text = searchable(entry);
      const score =
        (text.names.has(whole) ? EXACT_NAME : 0) +
        terms.reduce((sum, term) => sum + termScore(term, text), 0);
      return { entry, index, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ entry }) => entry);
}

export function oneLine(text: string, chars: number): string {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > chars ? `${line.slice(0, chars)}...` : line;
}
