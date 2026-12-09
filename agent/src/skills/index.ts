import { readFileSync } from "node:fs";
import { join } from "node:path";
import type { QueryRequest, SkillCatalogEntry } from "../protocol/types.ts";

export type CatalogSkill = Pick<SkillCatalogEntry, "slug" | "description">;

const AGENT_SKILLS: readonly CatalogSkill[] = [
  {
    slug: "html-report",
    description: "Generate an HTML report using FINOS Workspace's reporting capabilities.",
  },
  {
    slug: "html-table",
    description: "Show rows in chat using a suitable offered table component, or render a static HTML table.",
  },
  {
    slug: "html-chart",
    description: "Choose an available chart component or draw a theme-aware HTML/SVG chart in FINOS Workspace.",
  },
];

export function skillsCatalog(request: QueryRequest): CatalogSkill[] {
  const workspaceSkills = request.skills_catalog ?? [];
  const workspaceSlugs = new Set(workspaceSkills.map((skill) => skill.slug));
  return [...workspaceSkills, ...AGENT_SKILLS.filter((skill) => !workspaceSlugs.has(skill.slug))];
}

export function isAgentSkill(request: QueryRequest, slug: string): boolean {
  return (
    AGENT_SKILLS.some((skill) => skill.slug === slug) &&
    !(request.skills_catalog ?? []).some((skill) => skill.slug === slug)
  );
}

export function agentSkills(): CatalogSkill[] {
  return AGENT_SKILLS.map(({ slug, description }) => ({ slug, description }));
}

const CONTENT = new Map(AGENT_SKILLS.map(({ slug }) => [slug, readFileSync(join(import.meta.dirname, `${slug}.md`), "utf8")]));

export function agentSkillContent(slug: string): string {
  const content = CONTENT.get(slug);
  if (content === undefined) throw new Error(`The agent has no skill named ${slug}.`);
  return content;
}

export function agentSkill(slug: string): (CatalogSkill & { content: string }) | null {
  const skill = AGENT_SKILLS.find((entry) => entry.slug === slug);
  const content = CONTENT.get(slug);
  if (skill === undefined || content === undefined) return null;
  return { slug: skill.slug, description: skill.description, content };
}
