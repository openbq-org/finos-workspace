import { memo, type ReactNode, useCallback, useState } from "react";
import type { WorkspaceToolDefinition } from "~/api/workspaceTools.api";
import {
  Tabs,
  TabsContent,
  TabsList,
  TabsTrigger,
} from "~/components/ds/molecules/Tabs";
import type { WorkspaceToolsServer } from "~/lib/state/workspaceTools";
import { McpToolList } from "./McpToolList";
import { textMatches } from "./parts";
import { WorkspaceToolsAbout } from "./WorkspaceToolsAbout";
import {
  type WorkspaceSkill,
  WorkspaceToolsSkillList,
  workspaceSkillMatches,
} from "./WorkspaceToolsSkillList";

export const WORKSPACE_TOOLS_NAME = "Workspace Tools";

type FeatureTab = "tools" | "skills" | "about";

export interface WorkspaceToolsSearch {
  term: string;
  matches: boolean;
  tools: readonly WorkspaceToolDefinition[];
  skills: readonly WorkspaceSkill[];
}

export function searchWorkspaceTools(
  searchTerm: string,
  tools: readonly WorkspaceToolDefinition[],
  skills: readonly WorkspaceSkill[],
): WorkspaceToolsSearch {
  const lower = searchTerm.toLowerCase();
  const term = WORKSPACE_TOOLS_NAME.toLowerCase().includes(lower) ? "" : lower;
  if (!term) return { term, matches: true, tools, skills };
  const foundTools = tools.filter((tool) =>
    textMatches(term, tool.name, tool.description),
  );
  const foundSkills = skills.filter((skill) => workspaceSkillMatches(term, skill));
  return {
    term,
    matches: foundTools.length > 0 || foundSkills.length > 0,
    tools: foundTools,
    skills: foundSkills,
  };
}

const tabLabel = (label: string, count?: number) =>
  count === undefined ? label : `${label} (${count})`;

export const WorkspaceToolsFeatures = memo(
  ({
    server,
    search,
    hasSkills,
  }: {
    server: WorkspaceToolsServer;
    search: WorkspaceToolsSearch;
    hasSkills: boolean;
  }) => {
    const [choice, setChoice] = useState<{ tab: FeatureTab; term: string }>({
      tab: "tools",
      term: "",
    });
    const { term } = search;
    const searching = term !== "";
    const changeTab = useCallback(
      (value: string) => setChoice({ tab: value as FeatureTab, term }),
      [term],
    );

    const toolsEmptyText =
      server.status === "pending"
        ? "Loading tools..."
        : server.status === "error"
          ? "Could not load the workspace's tools"
          : searching
            ? "No tools match your search"
            : "No tools available";

    const tabs: {
      id: FeatureTab;
      label: string;
      count?: number;
      hidden?: boolean;
      panel: ReactNode;
    }[] = [
      {
        id: "tools",
        label: "Tools",
        count: search.tools.length,
        panel: <McpToolList tools={search.tools} emptyText={toolsEmptyText} />,
      },
      {
        id: "skills",
        label: "Skills",
        count: search.skills.length,
        hidden: !hasSkills,
        panel: (
          <WorkspaceToolsSkillList
            skills={search.skills}
            emptyText={searching ? "No skills match your search" : "No skills"}
          />
        ),
      },
      {
        id: "about",
        label: "About",
        panel: (
          <WorkspaceToolsAbout
            name={server.name || WORKSPACE_TOOLS_NAME}
            instructions={server.instructions}
          />
        ),
      },
    ];
    const shown = tabs.filter((t) => !t.hidden);
    const tab =
      searching && choice.term !== term
        ? (shown.find((t) => t.count)?.id ?? "tools")
        : choice.tab;
    const active = shown.some((t) => t.id === tab) ? tab : "tools";

    return (
      <Tabs
        value={active}
        onValueChange={changeTab}
        className="flex flex-col gap-2.5 pb-3 mt-2.5"
      >
        <TabsList aria-label={`${WORKSPACE_TOOLS_NAME} features`} className="min-w-0">
          {shown.map((t) => (
            <TabsTrigger key={t.id} value={t.id}>
              {tabLabel(t.label, t.count)}
            </TabsTrigger>
          ))}
        </TabsList>
        {shown.map((t) => (
          <TabsContent key={t.id} value={t.id}>
            {t.panel}
          </TabsContent>
        ))}
      </Tabs>
    );
  },
);
WorkspaceToolsFeatures.displayName = "WorkspaceToolsFeatures";
