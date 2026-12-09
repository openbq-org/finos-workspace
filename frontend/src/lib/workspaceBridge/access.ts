import { canAddConnections, type UserAccess } from "~/lib/state/access";

export type ToolAccessLevel = "any" | "connections";

export const TOOL_ACCESS: Record<string, ToolAccessLevel> = {
  get_workspace_snapshot: "any",
  list_available_widgets: "any",
  get_widget_schema: "any",
  read_widget: "any",
  get_widget_data: "any",
  get_params_options: "any",
  create_widget: "any",
  update_widget: "any",
  update_widget_layout: "any",
  delete_widget: "any",
  add_generative_widget: "any",
  manage_dashboard: "any",
  navigate_workspace: "any",
  manage_navigation_bar: "any",
  manage_apps: "any",
  get_skill_content: "any",
  list_mcp_servers: "any",
  search_mcp_tools: "any",
  call_mcp_tool: "any",
  list_skills: "any",
  list_prompts: "any",
  manage_backends: "connections",
  save_mcp_server: "connections",
  remove_mcp_servers: "connections",
  save_skill: "connections",
  delete_skills: "connections",
  save_prompt: "connections",
  delete_prompts: "connections",
};

export const COMMAND_TOOL: Record<string, string> = {
  update_dashboard_layout: "update_widget_layout",
  execute_agent_tool: "call_mcp_tool",
};

export const COMMAND_ACCESS: Record<string, ToolAccessLevel> = {
  get_widgets_schema: "any",
};

export function commandTool(command: string): string {
  return COMMAND_TOOL[command] ?? command;
}

export function commandAccess(command: string): ToolAccessLevel {
  return COMMAND_ACCESS[command] ?? TOOL_ACCESS[commandTool(command)] ?? "connections";
}

export function commandRefusal(
  command: string,
  access: UserAccess | null,
): string | null {
  if (commandAccess(command) !== "connections" || canAddConnections(access)) {
    return null;
  }
  return `${commandTool(command)} needs an Admin or Developer account. Your account type is ${access?.user_type ?? "unknown"}; add it in the FINOS Workspace UI instead.`;
}
