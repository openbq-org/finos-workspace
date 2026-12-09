import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { parseJsonObject, JsonArgumentError } from "../../bridge/json-args.ts";
import { describeTool } from "../../bridge/instructions.ts";

export const callMcpToolSchema = {
  server_id: z.string().min(1).describe("server_id of a match from search_mcp_tools."),
  tool_name: z.string().min(1).describe("tool_name of a match from search_mcp_tools."),
  parameters_json: z.string().optional().describe(
    "JSON object string with the tool's arguments, shaped by the input_schema from search_mcp_tools.",
  ),
} as const;

export const callMcpToolDescription = describeTool(
  "Call one tool of an MCP server that the FINOS Workspace user has connected.",
  "Take server_id and tool_name from search_mcp_tools; never invent them.",
  "parameters_json is a JSON object string that fits the tool's input_schema.",
  "The workspace applies the user's tool allowlist.",
);

export async function callMcpToolHandler(args: {
  server_id: string;
  tool_name: string;
  parameters_json?: string;
}): Promise<{ content: ContentItem[] }> {
  let parameters: Record<string, unknown>;
  try {
    parameters = parseJsonObject("call_mcp_tool", "parameters_json", args.parameters_json);
  } catch (err) {
    if (err instanceof JsonArgumentError) return { content: [err.toContentItem()] };
    throw err;
  }
  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "execute_agent_tool",
    server_id: args.server_id,
    tool_name: args.tool_name,
    parameters,
  });
  return { content };
}
