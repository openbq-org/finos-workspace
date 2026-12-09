import { useQuery } from "@tanstack/react-query";
import { memo, useMemo, useState } from "react";
import { fetchAgentSkill } from "~/api/agentSkills.api";
import { useBuiltinAgentDescriptor } from "~/components/AI/hooks/useBuiltinAgentDescriptor";
import { Tag } from "~/components/ds/atoms/Tag";
import { LibraryItem } from "~/components/ds/molecules/LibraryList";
import Tooltip from "~/components/Tooltip";
import { useShallowSkillsLibraryStore } from "~/lib/state/skillsLibrary";
import { FeatureItems, FeatureNote, SkillMarkdown, textMatches } from "./parts";

export interface WorkspaceSkill {
  key: string;
  slug: string;
  description: string;
  source: string;
  content?: string;
}

export function useWorkspaceToolsSkills(): WorkspaceSkill[] {
  const skills = useShallowSkillsLibraryStore((s) => s.skills);
  const agent = useBuiltinAgentDescriptor(true);

  return useMemo(() => {
    const pluginSkills = skills
      .filter((skill) => skill.pluginName)
      .map<WorkspaceSkill>((skill) => ({
        key: `plugin-${skill.id}`,
        slug: skill.slug,
        description: skill.description,
        source: skill.pluginName ?? "Plugin",
        content: skill.content,
      }));
    const ownSlugs = new Set(skills.map((skill) => skill.slug));
    const agentName = agent?.name || "Agent";
    const agentSkills = (agent?.skills ?? [])
      .filter((skill) => !ownSlugs.has(skill.slug))
      .map<WorkspaceSkill>((skill) => ({
        key: `agent-${skill.slug}`,
        slug: skill.slug,
        description: skill.description,
        source: agentName,
      }));
    return [...agentSkills, ...pluginSkills];
  }, [skills, agent?.name, agent?.skills]);
}

export const workspaceSkillMatches = (term: string, skill: WorkspaceSkill) =>
  textMatches(term, skill.slug, skill.description, skill.content);

const AgentSkillContent = ({ slug }: { slug: string }) => {
  const { data, isPending } = useQuery({
    queryKey: ["agent-skill", slug],
    queryFn: ({ signal }) => fetchAgentSkill(slug, signal),
    staleTime: Number.POSITIVE_INFINITY,
    retry: false,
  });
  if (isPending) return <FeatureNote className="py-0">Loading the skill…</FeatureNote>;
  if (!data?.content)
    return <FeatureNote className="py-0">Could not load this skill.</FeatureNote>;
  return <SkillMarkdown content={data.content} />;
};

const WorkspaceSkillItem = memo(({ skill }: { skill: WorkspaceSkill }) => {
  const [open, setOpen] = useState(false);
  return (
    <LibraryItem
      title={skill.slug}
      description={skill.description}
      expandable={true}
      expanded={open}
      onExpandedChange={setOpen}
      variant="card"
      rightSection={
        <Tooltip
          message={`Comes with ${skill.source}. It cannot be edited or deleted.`}
        >
          <Tag color="grey">{skill.source}</Tag>
        </Tooltip>
      }
    >
      <hr className="border-surface-divider my-2.5 ml-6" />
      <div className="ml-6">
        {skill.content !== undefined ? (
          <SkillMarkdown content={skill.content} />
        ) : (
          <AgentSkillContent slug={skill.slug} />
        )}
      </div>
    </LibraryItem>
  );
});
WorkspaceSkillItem.displayName = "WorkspaceSkillItem";

export const WorkspaceToolsSkillList = memo(
  ({ skills, emptyText }: { skills: readonly WorkspaceSkill[]; emptyText: string }) => {
    if (skills.length === 0) return <FeatureNote>{emptyText}</FeatureNote>;
    return (
      <FeatureItems>
        {skills.map((skill) => (
          <WorkspaceSkillItem key={skill.key} skill={skill} />
        ))}
      </FeatureItems>
    );
  },
);
WorkspaceToolsSkillList.displayName = "WorkspaceToolsSkillList";
