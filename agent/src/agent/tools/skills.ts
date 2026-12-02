import { tool } from "ai";
import { z } from "zod";
import type { ToolMessage } from "../../protocol/types.ts";

export const getSkillContentSchema = z.object({
  slug: z.string().describe("The slug of the skill to load"),
  reason: z
    .string()
    .optional()
    .describe("Brief explanation of why this skill is relevant"),
});

export function makeGetSkillContentTool() {
  return tool({
    description:
      "Load the full content of a skill by its slug. Skills provide specialized instructions and workflows. " +
      "Use this when the user's request matches a skill's description in the available skills list.",
    inputSchema: getSkillContentSchema,
  });
}

const skillResultSchema = z.object({
  status: z.literal("success"),
  data: z.object({ skill: z.object({ contentMarkdown: z.string().min(1) }) }),
});

export function extractSkillContent(message: ToolMessage): { slug: string; content: string; loaded: boolean } {
  const raw = message.data?.[0];
  const result = skillResultSchema.safeParse(raw);
  const slug = typeof message.input_arguments?.slug === "string" ? message.input_arguments.slug : "unknown";
  if (result.success) return { slug, content: result.data.data.skill.contentMarkdown, loaded: true };
  const error = raw && typeof raw === "object" && "message" in raw && typeof raw.message === "string" ? raw.message : "Skill not found";
  return { slug, content: `Skill "${slug}" could not be loaded: ${error}`, loaded: false };
}
