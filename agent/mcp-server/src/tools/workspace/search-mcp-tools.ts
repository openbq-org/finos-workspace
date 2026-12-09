import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { describeTool } from "../../bridge/instructions.ts";

export const searchMcpToolsSchema = {
  query: z.string().optional().describe(
    "Words that describe the task, matched against tool names and descriptions.",
  ),
  server_id: z.string().optional().describe(
    "Optional server id from list_mcp_servers, to search the tools of one server only.",
  ),
} as const;

export const searchMcpToolsDescription = describeTool(
  "Search the tools of the MCP servers that the FINOS Workspace user has connected.",
  "Returns the 8 best matches, each with server_id, server, tool_name, description, read_only and input_schema, and the total number of matches.",
  "Call call_mcp_tool with the server_id and tool_name of a match.",
);

export async function searchMcpToolsHandler(args: {
  query?: string;
  server_id?: string;
}): Promise<{ content: ContentItem[] }> {
  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "search_mcp_tools",
    query: args.query ?? null,
    server_id: args.server_id ?? null,
  });
  return { content };
}
