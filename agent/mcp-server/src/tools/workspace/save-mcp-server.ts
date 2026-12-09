import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { invalidRequestItem } from "../../bridge/validators.ts";
import { parseJsonList, JsonArgumentError } from "../../bridge/json-args.ts";
import { McpServerHeaderSchema } from "../../bridge/wire.ts";
import { describeTool, WRITE_ACCESS_NOTE } from "../../bridge/instructions.ts";

export const saveMcpServerSchema = {
  server_id: z.string().optional().describe(
    "Id of the server to edit, from list_mcp_servers. Omit to add a new server.",
  ),
  name: z.string().optional().describe(
    "Server name, unique among the user's servers. Required to add a server.",
  ),
  url: z.string().optional().describe("Server URL. Required to add a server."),
  headers_json: z.string().optional().describe(
    'JSON array of {"key", "value"} objects for the HTTP headers the server needs. ' +
      "A null value deletes that header. Headers not named are kept.",
  ),
  enabled: z.boolean().optional().describe("Whether the workspace connects to the server."),
} as const;

export const saveMcpServerDescription = describeTool(
  "Add an MCP server to the FINOS Workspace user's servers, or edit one of them.",
  "Omit server_id and pass name and url to add a server. Pass server_id from list_mcp_servers to edit it.",
  "headers_json is a JSON array of {\"key\", \"value\"}; a null value deletes the header and omitted headers are kept.",
  "Servers that a data backend declares cannot be edited. A default server can only be switched on or off with enabled.",
  "Returns {server, change} where change is added, edited or unchanged.",
  WRITE_ACCESS_NOTE,
);

type McpServerHeader = z.infer<typeof McpServerHeaderSchema>;

export async function saveMcpServerHandler(args: {
  server_id?: string;
  name?: string;
  url?: string;
  headers_json?: string;
  enabled?: boolean;
}): Promise<{ content: ContentItem[] }> {
  let headers: McpServerHeader[] | null = null;
  if (args.headers_json !== undefined) {
    let rawHeaders: Array<Record<string, unknown>>;
    try {
      rawHeaders = parseJsonList("save_mcp_server", "headers_json", args.headers_json);
    } catch (err) {
      if (err instanceof JsonArgumentError) return { content: [err.toContentItem()] };
      throw err;
    }
    const validated: McpServerHeader[] = [];
    for (const item of rawHeaders) {
      const parsed = McpServerHeaderSchema.safeParse(item);
      if (!parsed.success) {
        return {
          content: [
            invalidRequestItem(
              "save_mcp_server headers_json items must be objects with a non-empty string 'key' " +
                "and a 'value' that is a string or null.",
            ),
          ],
        };
      }
      validated.push(parsed.data);
    }
    headers = validated;
  }

  if (!args.server_id && (!args.name || !args.url)) {
    return {
      content: [invalidRequestItem("save_mcp_server requires name and url to add a server, or server_id to edit one.")],
    };
  }

  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "save_mcp_server",
    server_id: args.server_id ?? null,
    name: args.name ?? null,
    url: args.url ?? null,
    headers,
    enabled: args.enabled ?? null,
  });
  return { content };
}
