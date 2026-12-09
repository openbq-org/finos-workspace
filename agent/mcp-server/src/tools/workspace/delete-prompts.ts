import { z } from "zod";
import type { ContentItem } from "../../lib/typed.ts";
import { bridgeManager } from "../../bridge/singleton.ts";
import { executeBridgeCommand } from "../../bridge/execute.ts";
import { describeTool, WRITE_ACCESS_NOTE } from "../../bridge/instructions.ts";

export const deletePromptsSchema = {
  prompt_ids: z
    .array(z.string().min(1).describe("Prompt id from list_prompts."))
    .min(1)
    .max(50)
    .describe("Ids of the prompts to delete, from list_prompts. 1 to 50 ids."),
} as const;

export const deletePromptsDescription = describeTool(
  "Delete prompts from the FINOS Workspace user's prompt library.",
  "Pass prompt_ids from list_prompts. Returns {removed, refused}.",
  WRITE_ACCESS_NOTE,
);

export async function deletePromptsHandler(args: {
  prompt_ids: string[];
}): Promise<{ content: ContentItem[] }> {
  const { content } = await executeBridgeCommand(bridgeManager, {
    command: "delete_prompts",
    prompt_ids: args.prompt_ids,
  });
  return { content };
}
