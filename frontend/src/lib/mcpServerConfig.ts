import z from "zod";
import type { McpServer } from "~/lib/state/mcpTools";

export const mcpServerSchema = z.object({
  name: z.string().min(1, "Server name is required"),
  url: z.url("Invalid URL format").min(1, "URL is required"),
  clientName: z.string().optional(),
  customHeaders: z
    .array(
      z.object({
        key: z.string().min(1, "Header key is required"),
        value: z.string().min(1, "Header value is required"),
      }),
    )
    .default([]),
  removedHeaders: z.array(z.string()).default([]),
});

export type McpServerSchema = z.infer<typeof mcpServerSchema>;

export function mcpServerConfig(
  server: McpServerSchema,
): Pick<McpServer, "name" | "url" | "clientName" | "customHeaders"> {
  const headers: Record<string, string | null> = {};
  for (const name of server.removedHeaders ?? []) headers[name] = null;
  for (const header of server.customHeaders ?? []) {
    if (header.key.trim() && header.value.trim()) {
      headers[header.key.trim()] = header.value.trim();
    }
  }
  return {
    name: server.name.trim(),
    clientName: (server.clientName ?? "").trim(),
    url: server.url.trim(),
    customHeaders: Object.keys(headers).length > 0 ? headers : undefined,
  };
}
