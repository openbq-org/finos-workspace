import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { describeTool, WRITE_ACCESS_NOTE } from "../../bridge/instructions.ts";

export const saveSkillSchema = {
  slug: z.string().min(1).describe(
    "Skill slug: lowercase letters, digits and hyphens. A slug from list_skills edits that user skill; a new slug adds a skill.",
  ),
  description: z.string().max(500).optional().describe(
    "One-line description of when to use the skill, at most 500 characters. Required to add a skill.",
  ),
  content: z.string().max(20000).optional().describe(
    "Skill body as Markdown, at most 20000 characters. Required to add a skill.",
  ),
} as const;

export const saveSkillDescription = describeTool(
  "Add a skill to the FINOS Workspace user's skills, or edit one of them.",
  "Call list_skills first. A slug that list_skills returns with source user edits that skill; a new slug adds one.",
  "Plugin and agent skills cannot be edited. Omitted fields are kept.",
  "Returns {skill, change} where change is added, edited or unchanged.",
  WRITE_ACCESS_NOTE,
);

export async function saveSkillHandler(args: {
  slug: string;
  description?: string;
  content?: string;
}): Promise<{ content: ContentItem[] }> {
  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "save_skill",
    slug: args.slug,
    description: args.description ?? null,
    content: args.content ?? null,
  });
  return { content };
}
