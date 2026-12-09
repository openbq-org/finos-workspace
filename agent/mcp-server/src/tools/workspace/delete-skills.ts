import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { describeTool, WRITE_ACCESS_NOTE } from "../../bridge/instructions.ts";

export const deleteSkillsSchema = {
  slugs: z
    .array(z.string().min(1).describe("Skill slug from list_skills."))
    .min(1)
    .max(20)
    .describe("Slugs of the user skills to delete, from list_skills. 1 to 20 slugs."),
} as const;

export const deleteSkillsDescription = describeTool(
  "Delete skills from the FINOS Workspace user's skills.",
  "Pass slugs from list_skills. Only user skills are deleted; plugin and agent skills are refused.",
  "Returns {removed, refused}.",
  WRITE_ACCESS_NOTE,
);

export async function deleteSkillsHandler(args: {
  slugs: string[];
}): Promise<{ content: ContentItem[] }> {
  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "delete_skills",
    slugs: args.slugs,
  });
  return { content };
}
