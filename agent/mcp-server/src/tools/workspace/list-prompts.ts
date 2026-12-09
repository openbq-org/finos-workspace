import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { describeTool } from "../../bridge/instructions.ts";

export const listPromptsSchema = {
  query: z.string().optional().describe(
    "Optional text to match against the prompt text. Omit to list every prompt.",
  ),
} as const;

export const listPromptsDescription = describeTool(
  "List the prompts of the FINOS Workspace user's prompt library.",
  "Returns each prompt with id, prompt, widgets and updated_at.",
);

export async function listPromptsHandler(args: {
  query?: string;
}): Promise<{ content: ContentItem[] }> {
  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "list_prompts",
    query: args.query ?? null,
  });
  return { content };
}
