import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { describeTool } from "../../bridge/instructions.ts";

export const listSkillsSchema = {
  query: z.string().optional().describe(
    "Optional text to match against skill slugs and descriptions. Omit to list every skill.",
  ),
} as const;

export const listSkillsDescription = describeTool(
  "List the skills of the FINOS Workspace skill library.",
  "Returns each skill with slug, description, updated_at and source: user, plugin or agent (plugin skills also carry plugin_name).",
  "Load a skill body with get_skill_content. Only user skills can be saved or deleted.",
);

export async function listSkillsHandler(args: {
  query?: string;
}): Promise<{ content: ContentItem[] }> {
  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "list_skills",
    query: args.query ?? null,
  });
  return { content };
}
