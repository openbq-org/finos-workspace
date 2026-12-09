import { useQuery } from "@tanstack/react-query";
import { debounce } from "lodash";
import { useMemo } from "react";
import { create } from "zustand";
import {
  getWorkspaceTools,
  putDisabledWorkspaceTools,
  type WorkspaceToolDefinition,
  type WorkspaceToolsResponse,
} from "~/api/workspaceTools.api";
import { useAuthStore } from "./auth";
import {
  getCopilotAccess,
  isMcpToolAllowed,
  useCopilotAccessStore,
} from "./copilotAccess";
import type { AgentToolConfig } from "./mcpTools";

export const WORKSPACE_SERVER_ID = "workspace";
const WORKSPACE_SERVER_NAME = "Workspace";

const NAME_PREFIX = `${WORKSPACE_SERVER_NAME}_`;

export function workspaceToolName(agentToolName: string): string {
  return agentToolName.startsWith(NAME_PREFIX)
    ? agentToolName.slice(NAME_PREFIX.length)
    : agentToolName;
}

interface DisabledWorkspaceTools {
  userUuid: string | null;
  disabled: string[];
}

const useDisabledWorkspaceToolsStore = create<DisabledWorkspaceTools>(() => ({
  userUuid: null,
  disabled: [],
}));

let cached: { userUuid: string; response: Promise<WorkspaceToolsResponse> } | null =
  null;

function loadWorkspaceTools(userUuid: string): Promise<WorkspaceToolsResponse> {
  if (cached?.userUuid === userUuid) return cached.response;
  const response: Promise<WorkspaceToolsResponse> = getWorkspaceTools()
    .then((loaded) => {
      if (useDisabledWorkspaceToolsStore.getState().userUuid !== userUuid)
        useDisabledWorkspaceToolsStore.setState({
          userUuid,
          disabled: loaded.disabled ?? [],
        });
      return loaded;
    })
    .catch((error: unknown) => {
      if (cached?.response === response) cached = null;
      throw error;
    });
  cached = { userUuid, response };
  return response;
}

function disabledNames(
  userUuid: string,
  response: WorkspaceToolsResponse,
): Set<string> {
  const state = useDisabledWorkspaceToolsStore.getState();
  return new Set(
    state.userUuid === userUuid ? state.disabled : (response.disabled ?? []),
  );
}

export function getWorkspaceAgentTools(): Promise<AgentToolConfig[]> {
  const userUuid = useAuthStore.getState().user?.uuid;
  if (!userUuid) return Promise.resolve([]);

  return loadWorkspaceTools(userUuid)
    .then((response) => {
      const off = disabledNames(userUuid, response);
      return response.tools
        .filter((tool) => !off.has(tool.name))
        .map<AgentToolConfig>((tool) => ({
          server_id: WORKSPACE_SERVER_ID,
          name: `${NAME_PREFIX}${tool.name}`,
          tool_name: tool.name,
          description: tool.description ?? undefined,
          url: response.url,
          input_schema: tool.inputSchema,
        }));
    })
    .catch((error: unknown) => {
      console.warn(
        "[FINOS Workspace tools] Could not load the FINOS Workspace's tools",
        error,
      );
      return [];
    });
}

export async function workspaceToolsSwitchedOff(): Promise<boolean> {
  const userUuid = useAuthStore.getState().user?.uuid;
  if (!userUuid) return false;
  try {
    const response = await loadWorkspaceTools(userUuid);
    const off = disabledNames(userUuid, response);
    const access = getCopilotAccess();
    return !response.tools.some(
      (tool) =>
        !off.has(tool.name) && isMcpToolAllowed(access, response.url, tool.name),
    );
  } catch {
    return false;
  }
}

const saveDisabled = debounce((userUuid: string, disabled: string[]) => {
  putDisabledWorkspaceTools(disabled)
    .then((response) => {
      if (cached?.userUuid === userUuid)
        cached = { userUuid, response: Promise.resolve(response) };
    })
    .catch((error: unknown) =>
      console.error("Failed to save the Workspace tools switched off:", error),
    );
}, 1000);

export function setWorkspaceToolsDisabled(names: string[], disabled: boolean): void {
  const userUuid = useAuthStore.getState().user?.uuid;
  if (!userUuid) return;
  const state = useDisabledWorkspaceToolsStore.getState();
  const next = new Set(state.userUuid === userUuid ? state.disabled : []);
  for (const name of names) {
    if (disabled) next.add(name);
    else next.delete(name);
  }
  const sorted = [...next].sort();
  useDisabledWorkspaceToolsStore.setState({ userUuid, disabled: sorted });
  saveDisabled(userUuid, sorted);
}

export function resetWorkspaceAgentTools(): void {
  cached = null;
  saveDisabled.cancel();
  useDisabledWorkspaceToolsStore.setState({ userUuid: null, disabled: [] });
}

const NO_TOOLS: WorkspaceToolDefinition[] = [];
const NO_NAMES: string[] = [];

export interface WorkspaceToolsServer {
  url: string | null;
  tools: WorkspaceToolDefinition[];
  name: string | null;
  instructions: string | null;
  status: "pending" | "error" | "success";
}

export function useWorkspaceToolsServer(): WorkspaceToolsServer {
  const userUuid = useAuthStore((state) => state.user?.uuid);
  const { data, status } = useQuery({
    queryKey: ["workspace-tools", userUuid],
    queryFn: () => loadWorkspaceTools(userUuid ?? ""),
    enabled: !!userUuid,
    retry: false,
  });
  return {
    url: data?.url ?? null,
    tools: data?.tools ?? NO_TOOLS,
    name: data?.name ?? null,
    instructions: data?.instructions ?? null,
    status,
  };
}

export interface WorkspaceToolsChoice {
  url: string | null;
  tools: WorkspaceToolDefinition[];
  disabled: string[];
  ready: boolean;
}

export function useWorkspaceToolsChoice(): WorkspaceToolsChoice {
  const { url, tools, status } = useWorkspaceToolsServer();
  const userUuid = useAuthStore((state) => state.user?.uuid);
  const disabled = useDisabledWorkspaceToolsStore((state) =>
    state.userUuid === userUuid ? state.disabled : NO_NAMES,
  );
  const access = useCopilotAccessStore((state) => state.access);
  const allowed = useMemo(
    () =>
      url ? tools.filter((tool) => isMcpToolAllowed(access, url, tool.name)) : NO_TOOLS,
    [url, tools, access],
  );
  return { url, tools: allowed, disabled, ready: status === "success" };
}
