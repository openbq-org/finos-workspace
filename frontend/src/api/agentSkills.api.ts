import { fetchDefaultAgent } from "~/api/auth.api";
import { getAiApiUrl } from "~/lib/constants";

export type AgentSkill = {
  slug: string;
  description: string;
  content: string;
};

export type AgentSkillEntry = {
  slug: string;
  description: string;
  agentName: string;
};

export async function fetchAgentSkill(
  slug: string,
  signal?: AbortSignal,
): Promise<AgentSkill | null> {
  const base = getAiApiUrl();
  if (!(base && slug)) return null;
  const response = await fetch(
    `${base.replace(/\/+$/, "")}/v1/skills/${encodeURIComponent(slug)}`,
    { signal },
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(
      `The agent did not return skill '${slug}' (status ${response.status}).`,
    );
  }
  const body = (await response.json()) as Partial<AgentSkill> | null;
  if (typeof body?.content !== "string") return null;
  return {
    slug: typeof body.slug === "string" ? body.slug : slug,
    description: typeof body.description === "string" ? body.description : "",
    content: body.content,
  };
}

export async function listAgentSkills(
  signal?: AbortSignal,
): Promise<AgentSkillEntry[]> {
  try {
    const agent = await fetchDefaultAgent(signal);
    return (agent?.skills ?? []).map((skill) => ({
      slug: skill.slug,
      description: skill.description,
      agentName: agent?.name ?? "",
    }));
  } catch {
    return [];
  }
}
