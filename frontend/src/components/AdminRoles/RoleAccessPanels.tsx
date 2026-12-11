import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useCallback, useEffect, useMemo, useState } from "react";
import { fetchDefaultAgent } from "~/api/auth.api";
import {
  getRoleCopilotAccess,
  patchEntityRole,
  putRoleCopilotAccess,
} from "~/api/entity_roles.api";
import {
  getEntityPlugins,
  getRolePluginAccess,
  type PluginGrant,
  putRolePluginAccess,
} from "~/api/plugins.api";
import { pluginKeys } from "~/hooks/usePlugins";
import { copilotModels, useShallowCopilotStore } from "~/lib/state/copilot";
import {
  ALL_MCP_TOOLS,
  ALL_MODELS,
  grantAgentId,
  normalizeMcpUrl,
} from "~/lib/state/copilotAccess";
import { useShallowMcpToolsStore } from "~/lib/state/mcpTools";
import { useWorkspaceToolsServer } from "~/lib/state/workspaceTools";
import { Checkbox } from "../ds/atoms/Checkbox";
import type { RoleT } from "./types";

type AgentModels = {
  agentId: string;
  name: string;
  models: { id: string; name: string }[];
};

type McpServerTools = { url: string; name: string; tools: string[] };

const SEP = "\u0000";
const pairKey = (a: string, b: string) => `${a}${SEP}${b}`;
const splitKey = (key: string) => key.split(SEP) as [string, string];
const ALL_PLUGIN_WIDGETS = "*";

function toggled(set: Set<string>, key: string, on: boolean): Set<string> {
  const next = new Set(set);
  if (on) next.add(key);
  else next.delete(key);
  return next;
}

export function describeChange(
  label: string,
  before: Set<string>,
  after: Set<string>,
): string | null {
  const added = [...after].filter((key) => !before.has(key)).length;
  const removed = [...before].filter((key) => !after.has(key)).length;
  if (!added && !removed) return null;
  return `${label}: ${added} added, ${removed} removed`;
}

const matches = (text: string, search: string) =>
  !search || text.toLowerCase().includes(search.toLowerCase());

function Empty({ children }: { children: string }) {
  return <p className="body-xs-regular text-ds-text-caption">{children}</p>;
}

export function useRoleAgentAccess(roleUuid: string, open: boolean) {
  const queryClient = useQueryClient();
  const { selectedCopilot, externalCopilotHolders } = useShallowCopilotStore((s) => ({
    selectedCopilot: s.selectedCopilot,
    externalCopilotHolders: s.externalCopilotHolders,
  }));
  const servers = useShallowMcpToolsStore((s) => s.servers);
  const workspaceTools = useWorkspaceToolsServer();

  const { data: granted, isLoading } = useQuery({
    queryKey: ["roleCopilotAccess", roleUuid],
    queryFn: () => getRoleCopilotAccess(roleUuid),
    enabled: open && !!roleUuid,
    staleTime: 0,
  });

  const { data: defaultAgent } = useQuery({
    queryKey: ["defaultAgent"],
    queryFn: ({ signal }) => fetchDefaultAgent(signal),
    enabled: open,
  });

  const grantedModels = useMemo(
    () => new Set((granted?.models ?? []).map((g) => pairKey(g.agent_id, g.model_id))),
    [granted],
  );
  const grantedMcp = useMemo(
    () => new Set((granted?.mcp ?? []).map((g) => pairKey(g.server_url, g.tool_name))),
    [granted],
  );

  const [models, setModels] = useState<Set<string>>(new Set());
  const [mcp, setMcp] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open || !granted) return;
    setModels(new Set(grantedModels));
    setMcp(new Set(grantedMcp));
  }, [open, granted, grantedModels, grantedMcp]);

  const agents = useMemo<AgentModels[]>(() => {
    const byId = new Map<string, AgentModels>();
    const copilots = [
      defaultAgent,
      selectedCopilot,
      ...externalCopilotHolders.flatMap((holder) => holder.copilots),
    ];
    for (const copilot of copilots) {
      const list = copilotModels(copilot);
      if (!copilot || !list.length) continue;
      const agentId = grantAgentId(copilot.id);
      if (byId.has(agentId)) continue;
      byId.set(agentId, { agentId, name: copilot.name, models: list });
    }
    for (const g of granted?.models ?? []) {
      const agent = byId.get(g.agent_id) ?? {
        agentId: g.agent_id,
        name: g.agent_id,
        models: [],
      };
      if (g.model_id !== ALL_MODELS && !agent.models.some((m) => m.id === g.model_id)) {
        agent.models = [...agent.models, { id: g.model_id, name: g.model_id }];
      }
      byId.set(g.agent_id, agent);
    }
    return [...byId.values()];
  }, [defaultAgent, selectedCopilot, externalCopilotHolders, granted]);

  const mcpServers = useMemo<McpServerTools[]>(() => {
    const byUrl = new Map<string, McpServerTools>();
    if (workspaceTools.url) {
      const url = normalizeMcpUrl(workspaceTools.url);
      byUrl.set(url, {
        url,
        name: "Workspace Tools",
        tools: workspaceTools.tools.map((t) => t.name),
      });
    }
    for (const server of servers) {
      const url = normalizeMcpUrl(server.url);
      if (byUrl.has(url)) continue;
      byUrl.set(url, { url, name: server.name, tools: server.tools.map((t) => t.id) });
    }
    for (const g of granted?.mcp ?? []) {
      const entry = byUrl.get(g.server_url) ?? {
        url: g.server_url,
        name: g.server_url,
        tools: [],
      };
      if (g.tool_name !== ALL_MCP_TOOLS && !entry.tools.includes(g.tool_name)) {
        entry.tools = [...entry.tools, g.tool_name];
      }
      byUrl.set(g.server_url, entry);
    }
    return [...byUrl.values()];
  }, [workspaceTools.url, workspaceTools.tools, servers, granted]);

  const changes = useMemo(
    () =>
      [
        describeChange("Agent models", grantedModels, models),
        describeChange("MCP tools", grantedMcp, mcp),
      ].filter((change): change is string => !!change),
    [grantedModels, models, grantedMcp, mcp],
  );

  const save = useCallback(async () => {
    if (!granted || changes.length === 0) return;
    await putRoleCopilotAccess(roleUuid, {
      models: [...models].map((key) => {
        const [agent_id, model_id] = splitKey(key);
        return { agent_id, model_id };
      }),
      mcp: [...mcp].map((key) => {
        const [server_url, tool_name] = splitKey(key);
        return { server_url, tool_name };
      }),
    });
    await queryClient.invalidateQueries({ queryKey: ["roleCopilotAccess", roleUuid] });
  }, [granted, changes.length, roleUuid, models, mcp, queryClient]);

  return {
    ready: !!granted,
    isLoading,
    agents,
    mcpServers,
    models,
    mcp,
    setModel: (key: string, on: boolean) => setModels((prev) => toggled(prev, key, on)),
    setTool: (key: string, on: boolean) => setMcp((prev) => toggled(prev, key, on)),
    changes,
    save,
  };
}

export type RoleAgentAccess = ReturnType<typeof useRoleAgentAccess>;

export function AgentModelsPanel({
  access,
  search = "",
}: {
  access: RoleAgentAccess;
  search?: string;
}) {
  if (!access.ready) {
    return (
      <Empty>
        {access.isLoading
          ? "Loading..."
          : "The access of this role could not be loaded."}
      </Empty>
    );
  }
  const agents = access.agents
    .map((agent) => ({
      ...agent,
      models: matches(agent.name, search)
        ? agent.models
        : agent.models.filter((model) => matches(model.name, search)),
    }))
    .filter((agent) => matches(agent.name, search) || agent.models.length > 0);

  return (
    <section className="flex flex-col gap-3" data-testid="copilot-access-models">
      {agents.length === 0 && (
        <Empty>
          {search
            ? `No model matches "${search}"`
            : "No agent with a choice of models is available."}
        </Empty>
      )}
      {agents.map((agent) => {
        const allKey = pairKey(agent.agentId, ALL_MODELS);
        const all = access.models.has(allKey);
        return (
          <div key={agent.agentId} className="flex flex-col gap-1">
            <span className="body-xs-medium text-ds-text-caption">{agent.name}</span>
            <Checkbox
              label="All models"
              checked={all}
              onCheckedChange={(on) => access.setModel(allKey, on === true)}
            />
            {agent.models.map((model) => {
              const key = pairKey(agent.agentId, model.id);
              return (
                <Checkbox
                  key={model.id}
                  label={model.name}
                  disabled={all}
                  checked={all || access.models.has(key)}
                  onCheckedChange={(on) => access.setModel(key, on === true)}
                />
              );
            })}
          </div>
        );
      })}
    </section>
  );
}

export function McpToolsPanel({
  access,
  search = "",
}: {
  access: RoleAgentAccess;
  search?: string;
}) {
  if (!access.ready) {
    return (
      <Empty>
        {access.isLoading
          ? "Loading..."
          : "The access of this role could not be loaded."}
      </Empty>
    );
  }
  const servers = access.mcpServers
    .map((server) => ({
      ...server,
      tools:
        matches(server.name, search) || matches(server.url, search)
          ? server.tools
          : server.tools.filter((tool) => matches(tool, search)),
    }))
    .filter(
      (server) =>
        matches(server.name, search) ||
        matches(server.url, search) ||
        server.tools.length > 0,
    );

  return (
    <section className="flex flex-col gap-3" data-testid="copilot-access-mcp">
      {servers.length === 0 && (
        <Empty>
          {search
            ? `No server or tool matches "${search}"`
            : "Add an MCP server to your own workspace to choose its tools here."}
        </Empty>
      )}
      {servers.map((server) => {
        const allKey = pairKey(server.url, ALL_MCP_TOOLS);
        const all = access.mcp.has(allKey);
        return (
          <div key={server.url} className="flex flex-col gap-1">
            <span className="body-xs-medium text-ds-text-caption">
              {server.name} ({server.url})
            </span>
            <Checkbox
              label="All tools"
              checked={all}
              onCheckedChange={(on) => access.setTool(allKey, on === true)}
            />
            {server.tools.map((tool) => {
              const key = pairKey(server.url, tool);
              return (
                <Checkbox
                  key={tool}
                  label={tool}
                  disabled={all}
                  checked={all || access.mcp.has(key)}
                  onCheckedChange={(on) => access.setTool(key, on === true)}
                />
              );
            })}
          </div>
        );
      })}
    </section>
  );
}

const WEB_TOOLS = [
  { name: "search_web", label: "Agent may search the web (SEARCH_WEB)" },
  {
    name: "fetch_from_web",
    label: "Agent may read pages from the web (FETCH_FROM_WEB)",
  },
] as const;

type WebTools = Pick<RoleT, "search_web" | "fetch_from_web">;

export function useRoleWebAccess(role: RoleT | null, open: boolean) {
  const queryClient = useQueryClient();
  const searchWeb = role?.search_web ?? true;
  const fetchFromWeb = role?.fetch_from_web ?? true;
  const [web, setWeb] = useState<WebTools>({
    search_web: searchWeb,
    fetch_from_web: fetchFromWeb,
  });

  useEffect(() => {
    if (!open) return;
    setWeb({ search_web: searchWeb, fetch_from_web: fetchFromWeb });
  }, [open, searchWeb, fetchFromWeb]);

  const changes = useMemo(() => {
    const changed = WEB_TOOLS.filter(
      ({ name }) => web[name] !== (name === "search_web" ? searchWeb : fetchFromWeb),
    );
    return changed.length
      ? [
          `Web tools: ${changed
            .map(({ name }) => `${name.toUpperCase()} ${web[name] ? "on" : "off"}`)
            .join(", ")}`,
        ]
      : [];
  }, [web, searchWeb, fetchFromWeb]);

  const save = useCallback(async () => {
    if (!role || changes.length === 0) return;
    await patchEntityRole({ ...role, ...web });
    await queryClient.refetchQueries({ queryKey: ["roles"] });
  }, [role, changes.length, web, queryClient]);

  return {
    web,
    setWeb: (name: keyof WebTools, on: boolean) =>
      setWeb((prev) => ({ ...prev, [name]: on })),
    changes,
    save,
  };
}

export type RoleWebAccess = ReturnType<typeof useRoleWebAccess>;

export function WebToolsPanel({ access }: { access: RoleWebAccess }) {
  return (
    <section className="flex flex-col gap-1" data-testid="role-web-tools">
      {WEB_TOOLS.map(({ name, label }) => (
        <Checkbox
          key={name}
          label={label}
          labelClassName="max-w-none whitespace-nowrap ml-1"
          checked={access.web[name]}
          onCheckedChange={(on) => access.setWeb(name, on === true)}
        />
      ))}
    </section>
  );
}

export function useRolePluginAccess(roleUuid: string, open: boolean) {
  const queryClient = useQueryClient();

  const { data: plugins } = useQuery({
    queryKey: pluginKeys.entity,
    queryFn: getEntityPlugins,
    enabled: open,
  });
  const { data: granted, isLoading } = useQuery({
    queryKey: pluginKeys.role(roleUuid),
    queryFn: () => getRolePluginAccess(roleUuid),
    enabled: open && !!roleUuid,
    staleTime: 0,
  });

  const grantedKeys = useMemo(
    () => new Set((granted ?? []).map((g) => pairKey(g.plugin_id, g.widget_id))),
    [granted],
  );
  const [grants, setGrants] = useState<Set<string>>(new Set());

  useEffect(() => {
    if (!open || !granted) return;
    setGrants(new Set(grantedKeys));
  }, [open, granted, grantedKeys]);

  const changes = useMemo(() => {
    const change = describeChange("Widget plugins", grantedKeys, grants);
    return change ? [change] : [];
  }, [grantedKeys, grants]);

  const save = useCallback(async () => {
    if (!granted || changes.length === 0) return;
    await putRolePluginAccess(
      roleUuid,
      [...grants].map((key) => {
        const [plugin_id, widget_id] = splitKey(key);
        return { plugin_id, widget_id } satisfies PluginGrant;
      }),
    );
    await Promise.all([
      queryClient.invalidateQueries({ queryKey: pluginKeys.role(roleUuid) }),
      queryClient.invalidateQueries({ queryKey: pluginKeys.entity }),
    ]);
  }, [granted, changes.length, roleUuid, grants, queryClient]);

  return {
    ready: !!granted,
    isLoading,
    plugins: plugins?.plugins ?? [],
    grants,
    setGrant: (pluginId: string, widgetId: string, on: boolean) =>
      setGrants((prev) => toggled(prev, pairKey(pluginId, widgetId), on)),
    changes,
    save,
  };
}

export type RolePluginAccess = ReturnType<typeof useRolePluginAccess>;

export function PluginsPanel({
  access,
  search = "",
}: {
  access: RolePluginAccess;
  search?: string;
}) {
  if (!access.ready) {
    return (
      <Empty>
        {access.isLoading
          ? "Loading..."
          : "The access of this role could not be loaded."}
      </Empty>
    );
  }
  if (access.plugins.length === 0) {
    return <Empty>No widget plugin is approved on this FINOS Workspace.</Empty>;
  }
  const plugins = access.plugins
    .map((plugin) => ({
      ...plugin,
      widgets: matches(plugin.name, search)
        ? plugin.widgets
        : plugin.widgets.filter((widget) => matches(widget.name, search)),
    }))
    .filter((plugin) => matches(plugin.name, search) || plugin.widgets.length > 0);

  return (
    <section className="flex flex-col gap-3" data-testid="role-plugin-access">
      {plugins.length === 0 && (
        <Empty>{`No plugin or widget matches "${search}"`}</Empty>
      )}
      {plugins.map((plugin) => {
        const all = access.grants.has(pairKey(plugin.plugin_id, ALL_PLUGIN_WIDGETS));
        return (
          <div key={plugin.plugin_id} className="flex flex-col gap-1">
            <span className="body-xs-medium">
              {plugin.name}{" "}
              <span className="text-ds-text-caption">
                ({plugin.enabled ? "enabled" : "not enabled for your organization"})
              </span>
            </span>
            <Checkbox
              label="All widgets of this plugin"
              checked={all}
              onCheckedChange={(on) =>
                access.setGrant(plugin.plugin_id, ALL_PLUGIN_WIDGETS, on === true)
              }
            />
            {plugin.widgets.map((widget) => (
              <Checkbox
                key={widget.id}
                label={`${widget.name}${widget.handles.length ? ` (renders ${widget.handles.join(", ")})` : ""}`}
                disabled={all}
                checked={all || access.grants.has(pairKey(plugin.plugin_id, widget.id))}
                onCheckedChange={(on) =>
                  access.setGrant(plugin.plugin_id, widget.id, on === true)
                }
              />
            ))}
          </div>
        );
      })}
    </section>
  );
}
