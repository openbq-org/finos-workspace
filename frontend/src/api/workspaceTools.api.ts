import { apiClient } from "~/api/api";
import type { McpInputSchema } from "~/lib/state/mcpTools";

export interface WorkspaceToolAnnotations {
  title?: string | null;
  readOnlyHint?: boolean | null;
  destructiveHint?: boolean | null;
  idempotentHint?: boolean | null;
  openWorldHint?: boolean | null;
}

export interface WorkspaceToolDefinition {
  name: string;
  description?: string | null;
  inputSchema: McpInputSchema;
  annotations?: WorkspaceToolAnnotations | null;
}

export interface WorkspaceToolsResponse {
  url: string;
  name?: string | null;
  instructions?: string | null;
  tools: WorkspaceToolDefinition[];
  disabled?: string[];
}

interface PreparedWorkspaceToolCall {
  command: Record<string, unknown> | null;
  result: Record<string, unknown> | null;
}

export async function getWorkspaceTools(): Promise<WorkspaceToolsResponse> {
  const resp = await apiClient.get<WorkspaceToolsResponse>("/app/workspace-tools");
  return resp.data;
}

export async function putDisabledWorkspaceTools(
  disabled: string[],
): Promise<WorkspaceToolsResponse> {
  const resp = await apiClient.put<WorkspaceToolsResponse>(
    "/app/workspace-tools/disabled",
    { disabled },
  );
  return resp.data;
}

export async function prepareWorkspaceToolCall(
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<PreparedWorkspaceToolCall> {
  const resp = await apiClient.post<PreparedWorkspaceToolCall>(
    "/app/workspace-tools/prepare",
    { name, arguments: args },
    { signal },
  );
  return resp.data;
}
