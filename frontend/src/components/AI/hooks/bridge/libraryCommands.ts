import { listAgentSkills } from "~/api/agentSkills.api";
import { createUserSkill, deleteUserSkills, updateUserSkill } from "~/api/auth.api";
import type {
  BridgeErrorCode,
  LibraryBridgeCommand,
  McpServerHeaderInput,
  WorkspaceBridgeCommandResult,
  WorkspaceBridgeCommandT,
} from "~/components/AI/workspaceBridgeProtocol";
import { mcpServerConfig, mcpServerSchema } from "~/lib/mcpServerConfig";
import {
  isOfServer,
  MCP_TOOL_SEARCH,
  mcpServerName,
  mcpToolEntries,
  oneLine,
  searchMcpTools,
} from "~/lib/mcpToolSearch";
import {
  type McpServer,
  mcpServersSaved,
  useMcpToolsStore,
} from "~/lib/state/mcpTools";
import { type Prompt, usePromptLibraryStore } from "~/lib/state/promptLibrary";
import {
  isValidSlug,
  type Skill,
  useSkillsLibraryStore,
} from "~/lib/state/skillsLibrary";
import { WORKSPACE_SERVER_ID } from "~/lib/state/workspaceTools";

export const LIBRARY_LIMITS = {
  serverIds: 20,
  skillSlugs: 20,
  promptIds: 50,
  skillDescriptionChars: 500,
  skillContentChars: 20_000,
  serverNameChars: 80,
  connectWaitMs: 15_000,
  connectPollMs: 250,
} as const;

type LibraryDeps = {
  signal?: AbortSignal;
};

type Change = "added" | "edited" | "unchanged";

class LibraryError extends Error {
  code: BridgeErrorCode;

  constructor(code: BridgeErrorCode, message: string) {
    super(message);
    this.code = code;
  }
}

const invalid = (message: string) => new LibraryError("invalid_request", message);
const failed = (message: string) => new LibraryError("command_failed", message);

function result(
  command: LibraryBridgeCommand,
  message: string,
  data: unknown,
): WorkspaceBridgeCommandResult {
  return {
    ok: true,
    command: command.command,
    request_id: command.request_id ?? null,
    message,
    data,
  };
}

function errorOf(
  command: LibraryBridgeCommand,
  code: BridgeErrorCode,
  message: string,
): WorkspaceBridgeCommandResult {
  return {
    ok: false,
    command: command.command,
    request_id: command.request_id ?? null,
    message,
    error: { code, message },
  };
}

export function shownUrl(url: string): string {
  try {
    const parsed = new URL(url);
    const keys = [...new Set(parsed.searchParams.keys())];
    parsed.username = "";
    parsed.password = "";
    parsed.search = "";
    parsed.hash = "";
    const query = keys.map((key) => `${encodeURIComponent(key)}=\u2026`).join("&");
    return query ? `${parsed.toString()}?${query}` : parsed.toString();
  } catch {
    return "";
  }
}

export function queryTerms(query: string | null | undefined): string[] {
  return [
    ...new Set(
      (query ?? "")
        .toLowerCase()
        .split(/[^\p{L}\p{N}]+/u)
        .filter(Boolean),
    ),
  ];
}

export function filterByQuery<T>(
  items: readonly T[],
  query: string | null | undefined,
  fields: (item: T) => (string | null | undefined)[],
): T[] {
  const terms = queryTerms(query);
  if (terms.length === 0) return [...items];
  return items
    .map((item, index) => {
      const text = fields(item)
        .filter((field): field is string => typeof field === "string")
        .join(" ")
        .toLowerCase();
      const score = terms.filter((term) => text.includes(term)).length;
      return { item, index, score };
    })
    .filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score || a.index - b.index)
    .map(({ item }) => item);
}

function uniqueStrings(values: unknown, limit: number, field: string): string[] {
  if (!Array.isArray(values) || values.length === 0) {
    throw invalid(`${field} needs 1 to ${limit} values.`);
  }
  const items = [
    ...new Set(
      values
        .filter((value): value is string => typeof value === "string")
        .map((value) => value.trim())
        .filter(Boolean),
    ),
  ];
  if (items.length === 0 || items.length > limit) {
    throw invalid(`${field} needs 1 to ${limit} values.`);
  }
  return items;
}

const listedServers = () =>
  useMcpToolsStore.getState().servers.filter((server) => !server.iframeWidgetId);

const CONNECTION_STATUS: Record<string, string> = {
  ready: "connected",
  failed: "failed",
  authenticating: "needs_sign_in",
};

function statusOf(server: McpServer): string {
  if (!server.enabled) return "off";
  const state = useMcpToolsStore.getState().getMCPConnection(server.id)?.state;
  return CONNECTION_STATUS[state ?? ""] ?? "connecting";
}

export function summarizeMcpServer(server: McpServer) {
  const connection = useMcpToolsStore.getState().getMCPConnection(server.id);
  const status = statusOf(server);
  return {
    id: server.id,
    name: server.name,
    url: shownUrl(server.url),
    enabled: server.enabled,
    connected: status === "connected",
    status,
    tool_count: connection?.tools?.length || server.tools.length,
    header_names: [...(server.customHeaderNames ?? [])],
    origin: originOf(server),
  };
}

function originOf(server: McpServer) {
  if (server.sourceId) return "backend" as const;
  if (server.isDefault) return "default" as const;
  return "user" as const;
}

function findServer(reference: string): McpServer | undefined {
  const wanted = reference.trim().toLowerCase();
  const servers = listedServers();
  return (
    servers.find((server) => server.id === reference.trim()) ??
    servers.find((server) => server.name.trim().toLowerCase() === wanted)
  );
}

const BACKEND_SERVER_REASON =
  "A data backend declares this MCP server: change or remove it with its backend.";

const DEFAULT_SERVER_REASON =
  "The deployment sets up this MCP server for every user: it can only be switched on or off, with enabled.";

const SETTLED_STATES = new Set(["ready", "failed", "authenticating"]);

async function settledStatus(serverId: string, signal?: AbortSignal) {
  for (
    let waited = 0;
    waited < LIBRARY_LIMITS.connectWaitMs;
    waited += LIBRARY_LIMITS.connectPollMs
  ) {
    const state = useMcpToolsStore.getState().getMCPConnection(serverId)?.state;
    if ((state && SETTLED_STATES.has(state)) || signal?.aborted) break;
    await new Promise((resolve) => setTimeout(resolve, LIBRARY_LIMITS.connectPollMs));
  }
}

async function persistServers() {
  useMcpToolsStore.getState().debouncedSaveServers.flush();
  await mcpServersSaved();
}

export function headerChanges(headers: McpServerHeaderInput[]) {
  const customHeaders: { key: string; value: string }[] = [];
  const removedHeaders: string[] = [];
  for (const header of headers) {
    const key = typeof header?.key === "string" ? header.key.trim() : "";
    if (!key) throw invalid("Each header needs a key.");
    if (header.value === null) {
      removedHeaders.push(key);
    } else if (typeof header.value === "string" && header.value.trim()) {
      customHeaders.push({ key, value: header.value.trim() });
    } else {
      throw invalid(`Header '${key}' needs a value, or null to delete it.`);
    }
  }
  return { customHeaders, removedHeaders };
}

const STATUS_MESSAGE: Record<string, string> = {
  connected: "Connected.",
  needs_sign_in:
    "It needs the user to sign in: the user finishes it in the window it opened, or with Connect in the AI Library MCP Servers tab.",
  failed: "It did not connect: the AI Library MCP Servers tab shows why.",
  connecting: "Still connecting.",
  off: "It is off.",
};

async function saveMcpServer(
  command: WorkspaceBridgeCommandT<"save_mcp_server">,
  deps: LibraryDeps,
) {
  const existing = command.server_id ? findServer(command.server_id) : undefined;
  if (command.server_id && !existing) {
    throw invalid(
      `No MCP server '${command.server_id}'. Call list_mcp_servers for the ids.`,
    );
  }
  if (existing?.sourceId) throw invalid(BACKEND_SERVER_REASON);
  if (
    existing?.isDefault &&
    (command.name != null || command.url != null || command.headers != null)
  ) {
    throw invalid(DEFAULT_SERVER_REASON);
  }

  const name = (command.name ?? existing?.name ?? "").trim();
  const url = (command.url ?? existing?.url ?? "").trim();
  if (!existing && !(name && url)) {
    throw invalid(
      "To add an MCP server give name and url; to edit one give server_id.",
    );
  }
  if (name.length > LIBRARY_LIMITS.serverNameChars) {
    throw invalid(`name is longer than ${LIBRARY_LIMITS.serverNameChars} characters.`);
  }
  const clash = listedServers().find(
    (server) =>
      server.id !== existing?.id &&
      server.name.trim().toLowerCase() === name.toLowerCase(),
  );
  if (clash) {
    throw invalid(
      `'${clash.name}' is the name of another MCP server: choose another name.`,
    );
  }

  const headers = command.headers ? headerChanges(command.headers) : null;
  const checked = mcpServerSchema.safeParse({
    name,
    url,
    clientName: existing?.clientName ?? "",
    customHeaders: headers?.customHeaders ?? [],
    removedHeaders: headers?.removedHeaders ?? [],
  });
  if (!checked.success) {
    throw invalid(checked.error.issues.map((issue) => issue.message).join("; "));
  }
  const config = mcpServerConfig(checked.data);
  const store = useMcpToolsStore.getState();

  if (!existing) {
    const id = Date.now().toString();
    const enabled = command.enabled ?? true;
    store.addServer({ id, enabled, tools: [], ...config });
    await persistServers();
    if (enabled) await settledStatus(id, deps.signal);
    const added = useMcpToolsStore
      .getState()
      .servers.find((server) => server.id === id);
    const server = summarizeMcpServer(added ?? { id, enabled, tools: [], ...config });
    return {
      message:
        `MCP server '${config.name}' added. ${STATUS_MESSAGE[server.status] ?? ""}`.trim(),
      data: { server, change: "added" as Change },
    };
  }

  const enabled = command.enabled ?? existing.enabled;
  const savedNames = new Set(
    (existing.customHeaderNames ?? []).map((header) => header.toLowerCase()),
  );
  const headersChanged = Object.entries(config.customHeaders ?? {}).some(
    ([key, value]) => value !== null || savedNames.has(key.toLowerCase()),
  );
  const reconnects = config.url !== existing.url || headersChanged;
  if (!reconnects && config.name === existing.name && enabled === existing.enabled) {
    return {
      message: `MCP server '${existing.name}' already has these settings: nothing changed.`,
      data: { server: summarizeMcpServer(existing), change: "unchanged" as Change },
    };
  }

  store.updateServer(existing.id, { ...config, enabled }, reconnects);
  await persistServers();
  if (enabled) await settledStatus(existing.id, deps.signal);
  const edited = useMcpToolsStore
    .getState()
    .servers.find((server) => server.id === existing.id);
  const server = summarizeMcpServer(edited ?? existing);
  return {
    message:
      `MCP server '${config.name}' edited. ${STATUS_MESSAGE[server.status] ?? ""}`.trim(),
    data: { server, change: "edited" as Change },
  };
}

async function removeMcpServers(
  command: WorkspaceBridgeCommandT<"remove_mcp_servers">,
) {
  const references = uniqueStrings(
    command.server_ids,
    LIBRARY_LIMITS.serverIds,
    "server_ids",
  );
  const refused: { id: string; reason: string }[] = [];
  const found = new Map<string, McpServer>();
  for (const reference of references) {
    const server = findServer(reference);
    if (!server) refused.push({ id: reference, reason: "No MCP server has this id." });
    else if (server.sourceId)
      refused.push({ id: reference, reason: BACKEND_SERVER_REASON });
    else if (server.isDefault)
      refused.push({ id: reference, reason: DEFAULT_SERVER_REASON });
    else found.set(server.id, server);
  }
  if (found.size === 0) {
    throw invalid(refused.map((item) => `${item.id}: ${item.reason}`).join(" "));
  }
  const store = useMcpToolsStore.getState();
  for (const server of found.values()) store.removeServer(server.id);
  await persistServers();
  const removed = [...found.values()].map((server) => ({
    id: server.id,
    name: server.name,
  }));
  return {
    message: `Removed ${removed.map((server) => `'${server.name}'`).join(", ")}.`,
    data: { removed, refused },
  };
}

export async function workspaceMcpToolEntries() {
  const { servers } = useMcpToolsStore.getState();
  const tools = await useMcpToolsStore.getState().getEnabledToolsForAgent();
  const sources = tools
    .filter((tool) => tool.server_id !== WORKSPACE_SERVER_ID)
    .map((tool) => {
      const server = servers.find((item) => item.id === tool.server_id);
      const readOnly =
        server?.tools.find((item) => item.id === tool.tool_name)?.annotations
          ?.readOnlyHint === true;
      return {
        server_id: tool.server_id,
        name: tool.name,
        tool_name: tool.tool_name,
        description: tool.description,
        input_schema: tool.input_schema,
        server_name: server?.name,
        read_only: readOnly,
      };
    });
  return mcpToolEntries(sources);
}

async function searchTools(command: WorkspaceBridgeCommandT<"search_mcp_tools">) {
  const query = command.query?.trim() ?? "";
  const serverRef = command.server_id?.trim() || undefined;
  const entries = await workspaceMcpToolEntries();
  if (serverRef && !entries.some((entry) => isOfServer(entry, serverRef))) {
    const known = findServer(serverRef);
    throw invalid(
      known
        ? `MCP server '${known.name}' has no tool to call now: list_mcp_servers gives its status.`
        : `No connected MCP server has the id or name '${serverRef}'. Call list_mcp_servers for the ids.`,
    );
  }
  const found = searchMcpTools(entries, query, serverRef);
  const matches = found.slice(0, MCP_TOOL_SEARCH.results).map((entry) => ({
    server_id: entry.serverId,
    server: mcpServerName(entry.serverId, entry.serverName),
    tool_name: entry.ownName,
    description: oneLine(entry.description, MCP_TOOL_SEARCH.descriptionChars),
    read_only: entry.readOnly === true,
    input_schema: entry.inputSchema ?? { type: "object", properties: {} },
  }));
  return {
    message:
      matches.length === 0
        ? "No MCP tool matches."
        : `${found.length} MCP ${found.length === 1 ? "tool matches" : "tools match"}; ${matches.length} listed. Call one with call_mcp_tool using server_id and tool_name.`,
    data: { matches, total: found.length },
  };
}

type ListedSkill = {
  slug: string;
  description: string;
  updated_at: string | null;
  source: "user" | "plugin" | "agent";
  plugin_name?: string;
};

function storeSkillEntry(skill: Skill): ListedSkill {
  return {
    slug: skill.slug,
    description: skill.description,
    updated_at: skill.updatedDate ?? null,
    source: skill.pluginName ? "plugin" : "user",
    ...(skill.pluginName ? { plugin_name: skill.pluginName } : {}),
  };
}

async function listSkills(
  command: WorkspaceBridgeCommandT<"list_skills">,
  deps: LibraryDeps,
) {
  const stored = useSkillsLibraryStore.getState().skills;
  const storedSlugs = new Set(stored.map((skill) => skill.slug.toLowerCase()));
  const agentSkills = (await listAgentSkills(deps.signal))
    .filter((skill) => !storedSlugs.has(skill.slug.toLowerCase()))
    .map<ListedSkill>((skill) => ({
      slug: skill.slug,
      description: skill.description,
      updated_at: null,
      source: "agent",
    }));
  const skills = filterByQuery(
    [...stored.map(storeSkillEntry), ...agentSkills],
    command.query,
    (skill) => [skill.slug, skill.description, skill.plugin_name],
  );
  return {
    message: `${skills.length} ${skills.length === 1 ? "skill" : "skills"}.`,
    data: { skills },
  };
}

function normalizeSlug(slug: unknown): string {
  return typeof slug === "string" ? slug.trim().replace(/^\/+/, "") : "";
}

async function isAgentSkill(slug: string, signal?: AbortSignal) {
  const agentSkills = await listAgentSkills(signal);
  return agentSkills.some((skill) => skill.slug.toLowerCase() === slug.toLowerCase());
}

const PLUGIN_SKILL_REASON = "A widget plugin provides this skill: it is read-only.";
const AGENT_SKILL_REASON = "The agent provides this skill: it is read-only.";

async function saveSkill(
  command: WorkspaceBridgeCommandT<"save_skill">,
  deps: LibraryDeps,
) {
  const slug = normalizeSlug(command.slug);
  if (!slug) throw invalid("save_skill requires slug.");
  const description = command.description?.trim() || undefined;
  const content = command.content?.trim() || undefined;
  if (description && description.length > LIBRARY_LIMITS.skillDescriptionChars) {
    throw invalid(
      `description is longer than ${LIBRARY_LIMITS.skillDescriptionChars} characters.`,
    );
  }
  if (content && content.length > LIBRARY_LIMITS.skillContentChars) {
    throw invalid(
      `content is longer than ${LIBRARY_LIMITS.skillContentChars} characters.`,
    );
  }

  const store = useSkillsLibraryStore.getState();
  const existing = store.getSkillBySlug(slug);
  if (existing?.pluginName) throw invalid(`/${slug}: ${PLUGIN_SKILL_REASON}`);

  if (!existing) {
    if (await isAgentSkill(slug, deps.signal)) {
      throw invalid(`/${slug}: ${AGENT_SKILL_REASON} Choose another slug.`);
    }
    if (!isValidSlug(slug)) {
      throw invalid(
        `'${slug}' is not a valid slug: 2 to 50 lowercase letters, numbers and single hyphens.`,
      );
    }
    if (!(description && content)) {
      throw invalid(`A new skill /${slug} needs description and content.`);
    }
    const saved = await createUserSkill({ slug, description, content });
    if (!saved) throw failed("The skill was not saved: try again.");
    useSkillsLibraryStore.getState().updateSkills(saved);
    return {
      message: `Skill /${slug} added.`,
      data: {
        skill: { slug, description, source: "user" as const },
        change: "added" as Change,
      },
    };
  }

  const values = {
    description: description ?? existing.description,
    content: content ?? existing.content,
  };
  const skill = {
    slug: existing.slug,
    description: values.description,
    source: "user" as const,
  };
  if (
    values.description === existing.description &&
    values.content === existing.content
  ) {
    return {
      message: `Skill /${existing.slug} already says this: nothing changed.`,
      data: { skill, change: "unchanged" as Change },
    };
  }
  const saved = await updateUserSkill(existing.id, { slug: existing.slug, ...values });
  if (!saved) throw failed("The skill was not saved: try again.");
  useSkillsLibraryStore.getState().updateSkills(saved);
  return {
    message: `Skill /${existing.slug} edited.`,
    data: { skill, change: "edited" as Change },
  };
}

async function deleteSkills(
  command: WorkspaceBridgeCommandT<"delete_skills">,
  deps: LibraryDeps,
) {
  const slugs = [
    ...new Set(
      uniqueStrings(command.slugs, LIBRARY_LIMITS.skillSlugs, "slugs").map(
        normalizeSlug,
      ),
    ),
  ].filter(Boolean);
  const store = useSkillsLibraryStore.getState();
  const refused: { slug: string; reason: string }[] = [];
  const found: Skill[] = [];
  let agentSkills: Set<string> | undefined;
  for (const slug of slugs) {
    const skill = store.getSkillBySlug(slug);
    if (skill?.pluginName) {
      refused.push({ slug, reason: PLUGIN_SKILL_REASON });
      continue;
    }
    if (skill) {
      found.push(skill);
      continue;
    }
    agentSkills ??= new Set(
      (await listAgentSkills(deps.signal)).map((item) => item.slug.toLowerCase()),
    );
    refused.push({
      slug,
      reason: agentSkills.has(slug.toLowerCase())
        ? AGENT_SKILL_REASON
        : "No skill of the user has this slug.",
    });
  }
  if (found.length === 0) {
    throw invalid(refused.map((item) => `/${item.slug}: ${item.reason}`).join(" "));
  }
  const saved = await deleteUserSkills(found.map((skill) => skill.id));
  if (!saved) throw failed("The skills were not deleted: try again.");
  useSkillsLibraryStore.getState().updateSkills(saved);
  const removed = found.map((skill) => skill.slug);
  return {
    message: `Deleted ${removed.map((slug) => `/${slug}`).join(", ")}.`,
    data: { removed, refused },
  };
}

function promptEntry(prompt: Prompt) {
  return {
    id: prompt.id,
    prompt: prompt.prompt,
    widgets: [...(prompt.widgets ?? [])],
    updated_at: prompt.updatedAt ?? null,
  };
}

function listPrompts(command: WorkspaceBridgeCommandT<"list_prompts">) {
  const prompts = filterByQuery(
    usePromptLibraryStore.getState().prompts,
    command.query,
    (prompt) => [prompt.prompt, ...(prompt.widgets ?? [])],
  ).map(promptEntry);
  return {
    message: `${prompts.length} ${prompts.length === 1 ? "prompt" : "prompts"}.`,
    data: { prompts },
  };
}

async function uploadPrompts() {
  try {
    await usePromptLibraryStore.getState().uploadUserPrompts();
  } catch (error) {
    throw failed(
      `The prompt library changed in this browser but was not saved to the server: ${
        error instanceof Error ? error.message : String(error)
      }`,
    );
  }
}

function promptWidgets(widgets: unknown): string[] | undefined {
  if (widgets === null || widgets === undefined) return undefined;
  if (!Array.isArray(widgets)) throw invalid("widgets must be a list of strings.");
  return [
    ...new Set(
      widgets
        .filter((widget): widget is string => typeof widget === "string")
        .map((widget) => widget.trim())
        .filter(Boolean),
    ),
  ];
}

async function savePrompt(command: WorkspaceBridgeCommandT<"save_prompt">) {
  const text = command.prompt?.trim() ?? "";
  if (!text) throw invalid("save_prompt requires prompt.");
  const widgets = promptWidgets(command.widgets);
  const store = usePromptLibraryStore.getState();

  if (command.prompt_id) {
    const existing = store.getPromptById(command.prompt_id);
    if (!existing) {
      throw invalid(`No prompt '${command.prompt_id}'. Call list_prompts for the ids.`);
    }
    const nextWidgets = widgets ?? existing.widgets ?? [];
    if (
      existing.prompt === text &&
      JSON.stringify(existing.widgets ?? []) === JSON.stringify(nextWidgets)
    ) {
      return {
        message: "The prompt already says this: nothing changed.",
        data: { prompt: promptEntry(existing), change: "unchanged" as Change },
      };
    }
    store.updatePrompt(existing.id, { prompt: text, widgets: nextWidgets });
    await uploadPrompts();
    const edited =
      usePromptLibraryStore.getState().getPromptById(existing.id) ?? existing;
    return {
      message: "Prompt edited.",
      data: { prompt: promptEntry(edited), change: "edited" as Change },
    };
  }

  const before = new Set(store.prompts.map((prompt) => prompt.id));
  store.addPrompt({ prompt: text, widgets: widgets ?? [] });
  const added = usePromptLibraryStore
    .getState()
    .prompts.find((prompt) => !before.has(prompt.id));
  if (!added) throw failed("The prompt was not added.");
  await uploadPrompts();
  return {
    message: "Prompt added.",
    data: { prompt: promptEntry(added), change: "added" as Change },
  };
}

async function deletePrompts(command: WorkspaceBridgeCommandT<"delete_prompts">) {
  const ids = uniqueStrings(command.prompt_ids, LIBRARY_LIMITS.promptIds, "prompt_ids");
  const store = usePromptLibraryStore.getState();
  const removed = ids.filter((id) => store.getPromptById(id));
  const refused = ids
    .filter((id) => !store.getPromptById(id))
    .map((id) => ({ id, reason: "No prompt has this id." }));
  if (removed.length === 0) {
    throw invalid(refused.map((item) => `${item.id}: ${item.reason}`).join(" "));
  }
  store.removePrompts(removed);
  await uploadPrompts();
  return {
    message: `Deleted ${removed.length} ${removed.length === 1 ? "prompt" : "prompts"}.`,
    data: { removed, refused },
  };
}

async function runLibraryCommand(
  command: LibraryBridgeCommand,
  deps: LibraryDeps,
): Promise<{ message: string; data: unknown }> {
  switch (command.command) {
    case "list_mcp_servers": {
      const servers = filterByQuery(listedServers(), command.query, (server) => [
        server.name,
        server.url,
      ]).map(summarizeMcpServer);
      return {
        message: `${servers.length} MCP ${servers.length === 1 ? "server" : "servers"}.`,
        data: { servers },
      };
    }
    case "save_mcp_server":
      return saveMcpServer(command, deps);
    case "remove_mcp_servers":
      return removeMcpServers(command);
    case "search_mcp_tools":
      return searchTools(command);
    case "list_skills":
      return listSkills(command, deps);
    case "save_skill":
      return saveSkill(command, deps);
    case "delete_skills":
      return deleteSkills(command, deps);
    case "list_prompts":
      return listPrompts(command);
    case "save_prompt":
      return savePrompt(command);
    case "delete_prompts":
      return deletePrompts(command);
  }
}

export async function handleLibraryCommand(
  command: LibraryBridgeCommand,
  deps: LibraryDeps = {},
): Promise<WorkspaceBridgeCommandResult> {
  try {
    const { message, data } = await runLibraryCommand(command, deps);
    return result(command, message, data);
  } catch (error) {
    if (error instanceof LibraryError)
      return errorOf(command, error.code, error.message);
    const message =
      error instanceof Error ? error.message : `${command.command} failed.`;
    return errorOf(command, "command_failed", message);
  }
}
