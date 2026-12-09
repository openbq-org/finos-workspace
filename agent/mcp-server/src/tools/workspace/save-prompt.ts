import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { describeTool, WRITE_ACCESS_NOTE } from "../../bridge/instructions.ts";

export const savePromptSchema = {
  prompt_id: z.string().optional().describe(
    "Id of the prompt to edit, from list_prompts. Omit to add a new prompt.",
  ),
  prompt: z.string().min(1).describe("Prompt text."),
  widgets: z
    .array(z.string().describe("Widget id."))
    .optional()
    .describe("Optional ids of the widgets that the prompt is about."),
} as const;

export const savePromptDescription = describeTool(
  "Add a prompt to the FINOS Workspace user's prompt library, or edit one of them.",
  "Call list_prompts first. Pass prompt_id from list_prompts to edit that prompt; omit it to add one.",
  "Returns {prompt, change} where change is added, edited or unchanged.",
  WRITE_ACCESS_NOTE,
);

export async function savePromptHandler(args: {
  prompt_id?: string;
  prompt: string;
  widgets?: string[];
}): Promise<{ content: ContentItem[] }> {
  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "save_prompt",
    prompt_id: args.prompt_id ?? null,
    prompt: args.prompt,
    widgets: args.widgets ?? null,
  });
  return { content };
}
