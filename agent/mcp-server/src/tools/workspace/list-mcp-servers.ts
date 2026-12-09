import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { describeTool } from "../../bridge/instructions.ts";

export const listMcpServersSchema = {
  query: z.string().optional().describe(
    "Optional text to match against server names and URLs. Omit to list every server.",
  ),
} as const;

export const listMcpServersDescription = describeTool(
  "List the MCP servers of the FINOS Workspace user.",
  "Returns each server with id, name, url (query values hidden), enabled, connected, status, tool_count, header_names and origin.",
  'origin "backend" means a data backend declares the server; such servers cannot be edited or removed.',
  'origin "default" means the deployment sets up the server for every user; it can only be switched on or off.',
  "Header values are never returned.",
);

export async function listMcpServersHandler(args: {
  query?: string;
}): Promise<{ content: ContentItem[] }> {
  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "list_mcp_servers",
    query: args.query ?? null,
  });
  return { content };
}
