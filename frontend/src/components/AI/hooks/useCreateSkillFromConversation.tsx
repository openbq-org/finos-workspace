import { useCallback } from "react";
import { toast } from "sonner";
import { createUserSkill } from "~/api/auth.api";
import {
  MAX_SKILL_CONVERSATION_MESSAGE_CHARS,
  MAX_SKILL_CONVERSATION_TOTAL_CHARS,
  MAX_SKILL_DESCRIPTION_LENGTH,
} from "~/lib/constants";
import { getConfig } from "~/lib/runtimeConfig";
import { fetchAgent } from "~/lib/state/agentToken";
import {
  type AIMessage,
  type CopilotCommandResultT,
  type HumanMessage,
  useCopilotStore,
} from "~/lib/state/copilot";
import { toSlug, useSkillsLibraryStore } from "~/lib/state/skillsLibrary";
import { ensureUniqueSlug, type SaveSkillInputArgumentsT } from "~/lib/utils";
import type { SkillCreate } from "~/types/auth.type";

interface GeneratedSkill {
  slug: string;
  description: string;
  content: string;
}

function buildConversationPayload(chatUuid?: string) {
  const store = useCopilotStore.getState();
  const chat = chatUuid ? store.getChat(chatUuid) : store.getCurrentChat();
  if (!chat) throw new DOMException("Chat was removed", "AbortError");
  const { messages } = chat;
  const visible = messages.filter(
    (m): m is HumanMessage | AIMessage =>
      (m.role === "human" || m.role === "ai") &&
      !m.isHidden &&
      typeof m.content === "string" &&
      m.content.trim().length > 0,
  );

  const kept: { role: "human" | "ai"; content: string }[] = [];
  let used = 0;
  for (let i = visible.length - 1; i >= 0; i--) {
    const content = visible[i].content.slice(0, MAX_SKILL_CONVERSATION_MESSAGE_CHARS);
    if (used + content.length > MAX_SKILL_CONVERSATION_TOTAL_CHARS && kept.length > 0) {
      break;
    }
    kept.push({ role: visible[i].role, content });
    used += content.length;
  }
  return kept.reverse();
}

export function useCreateSkillFromConversation() {
  const fetchSkillInfo = useCallback(
    async (
      args: SaveSkillInputArgumentsT,
      existingSlugs: string[],
      signal: AbortSignal,
      chatUuid?: string,
    ): Promise<GeneratedSkill> => {
      const response = await fetchAgent(
        `${getConfig().urls.ai}/v1/generate/skill_info`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            skill_generation_request: {
              conversation: buildConversationPayload(chatUuid),
              name_hint: args.name || undefined,
              instructions: args.instructions || undefined,
              existing_slugs: existingSlugs,
            },
          }),
          signal,
        },
      );

      if (!response.ok) {
        throw new Error(`Skill generation failed with status ${response.status}`);
      }

      const data = (await response.json()) as Partial<
        Record<keyof GeneratedSkill, unknown>
      >;
      return {
        slug: typeof data.slug === "string" ? data.slug : "",
        description: typeof data.description === "string" ? data.description : "",
        content: typeof data.content === "string" ? data.content : "",
      };
    },
    [],
  );

  const createSkillFromConversation = useCallback(
    async (
      args: SaveSkillInputArgumentsT,
      chatUuid?: string,
      turnSignal?: AbortSignal,
    ): Promise<CopilotCommandResultT[]> => {
      const { enabled, saveSkillFromChat } = getConfig().copilot;
      if (!(enabled && saveSkillFromChat)) {
        return [
          {
            status: "error",
            message: "Saving skills is not available in this deployment. Do not retry.",
          },
        ];
      }

      const {
        isSlugUnique,
        updateSkills,
        setSkillDialogOpen,
        openSkillDialogWithPrefill,
      } = useSkillsLibraryStore.getState();

      const controller = new AbortController();
      const signal = turnSignal
        ? AbortSignal.any([controller.signal, turnSignal])
        : controller.signal;
      let editRequested = false;
      const toastId = toast.loading("Saving skill...", {
        style: { pointerEvents: "auto" },
        cancel: {
          label: "Edit Skill",
          onClick: () => {
            editRequested = true;
            controller.abort();
            toast.dismiss(toastId);
            openSkillDialogWithPrefill({
              slug: toSlug(args.name || ""),
              content: args.instructions || "",
            });
          },
        },
      });

      try {
        const generated = await fetchSkillInfo(
          args,
          useSkillsLibraryStore.getState().skills.map((s) => s.slug),
          signal,
          chatUuid,
        );
        signal.throwIfAborted();

        const baseSlug =
          toSlug(generated.slug) || toSlug(args.name || "") || "saved-skill";
        const slug = ensureUniqueSlug(
          baseSlug.length >= 2 ? baseSlug : "saved-skill",
          isSlugUnique,
        );
        const payload: SkillCreate = {
          slug,
          description: (
            generated.description || "Workflow saved from an agent conversation."
          ).slice(0, MAX_SKILL_DESCRIPTION_LENGTH),
          content: generated.content,
        };
        if (!payload.content) {
          throw new Error("Skill generation returned empty content");
        }

        const updatedSkills = await createUserSkill(payload);
        if (!updatedSkills) {
          throw new Error("Failed to save the skill to your library");
        }
        updateSkills(updatedSkills);
        const savedSkill = updatedSkills.find((s) => s.slug === slug);

        toast.success(`Skill saved: /${slug}`, {
          id: toastId,
          description: <div className="mb-2">{payload.description}</div>,
          style: { pointerEvents: "auto" },
          ...(savedSkill && {
            cancel: {
              label: "Edit Skill",
              onClick: () => setSkillDialogOpen(savedSkill.id),
            },
          }),
        });

        return [
          {
            status: "success",
            data: { skill: { slug, description: payload.description } },
          },
        ];
      } catch (err) {
        if (err instanceof Error && err.name === "AbortError") {
          return [
            {
              status: "success",
              message: editRequested
                ? "The user chose to review and save the skill manually; the skill editor was opened with prefilled values. Do not retry."
                : "Skill saving was cancelled by the user. Do not retry.",
            },
          ];
        }
        const errorMessage = err instanceof Error ? err.message : "An error occurred";
        toast.error("Failed to save skill", {
          id: toastId,
          description: errorMessage,
        });
        return [{ status: "error", message: errorMessage }];
      }
    },
    [fetchSkillInfo],
  );

  return createSkillFromConversation;
}
