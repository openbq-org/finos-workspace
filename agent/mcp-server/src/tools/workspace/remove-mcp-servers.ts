import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { describeTool, WRITE_ACCESS_NOTE } from "../../bridge/instructions.ts";

export const removeMcpServersSchema = {
  server_ids: z
    .array(z.string().min(1).describe("Server id from list_mcp_servers."))
    .min(1)
    .max(20)
    .describe("Ids of the servers to remove, from list_mcp_servers. 1 to 20 ids."),
} as const;

export const removeMcpServersDescription = describeTool(
  "Remove MCP servers from the FINOS Workspace user's servers.",
  "Pass server_ids from list_mcp_servers. Only the user's own servers are removed; servers that a data backend declares and default servers are refused.",
  "Returns {removed, refused}.",
  WRITE_ACCESS_NOTE,
);

export async function removeMcpServersHandler(args: {
  server_ids: string[];
}): Promise<{ content: ContentItem[] }> {
  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "remove_mcp_servers",
    server_ids: args.server_ids,
  });
  return { content };
}
