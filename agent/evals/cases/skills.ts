import { load } from "cheerio";
import { z } from "zod";
import type { EvalCase } from "../runner.ts";
import type { PluginArtifactEntry, SkillCatalogEntry, SkillPayload } from "../../src/protocol/types.ts";
import agGridManifest from "../../../docs/examples/ag-grid/src/plugin.json" with { type: "json" };
import plotlyManifest from "../../../docs/examples/plotly-charts/src/plugin.json" with { type: "json" };
import { techWorkspace } from "../fixtures/workspaces.ts";
import { toolCalled, toolNeverCalled, argContains, noBadState, type GraderSpec } from "../graders/index.ts";

const OPTIONS_SKILL: SkillCatalogEntry = {
  slug: "options-trading",
  description:
    "Options pricing, Greeks (delta, gamma, theta, vega), implied volatility, and strategy construction (spreads, straddles).",
  updatedAt: "2026-01-01",
};

const RISK_SKILL: SkillCatalogEntry = {
  slug: "risk-management",
  description:
    "Portfolio risk frameworks: VaR, CVaR, drawdown analysis, position sizing, hedging strategies.",
  updatedAt: "2026-01-01",
};

const PORTFOLIO_SKILL: SkillCatalogEntry = {
  slug: "portfolio-construction",
  description:
    "Asset allocation, mean-variance optimization, factor exposure, rebalancing rules, and benchmark selection.",
  updatedAt: "2026-01-01",
};

const EARNINGS_SKILL: SkillCatalogEntry = {
  slug: "earnings-analysis",
  description:
    "Quarterly earnings interpretation, EPS surprise analysis, guidance reading, conference-call insights.",
  updatedAt: "2026-01-01",
};

const TAX_SKILL: SkillCatalogEntry = {
  slug: "tax-optimization",
  description: "Tax-loss harvesting, wash-sale rules, lot selection, capital gains planning.",
  updatedAt: "2026-01-01",
};

const chartSkill: SkillPayload = { slug: "html-chart", description: "Chart rendering", source: "forced_slash" };
const plotlyWidget = plotlyManifest.contributes.widgets[0];
const plotlyComponent: PluginArtifactEntry = {
  plugin: plotlyManifest.id,
  widget: plotlyWidget.id,
  name: plotlyWidget.name,
  description: plotlyWidget.artifact.description,
  data_schema: plotlyWidget.artifact.data,
};
const chartQuestion = "Show a bar chart in chat comparing units sold in the North (18) and South (27).";

function chartEmitted(type: "html" | "plugin"): GraderSpec {
  return {
    name: `chartEmitted(${type})`,
    grader: (trace) => {
      const artifacts = trace.events.filter((event) => event.event === "copilotMessageArtifact");
      const pass = artifacts.length === 1 && artifacts[0].data.type === type;
      return { pass, message: `Expected one ${type} chart, got [${artifacts.map((event) => event.data.type).join(", ")}]` };
    },
  };
}

const htmlChartGraders = [
  chartEmitted("html"),
  argContains("create_html_artifact", ["<svg", "North", "South", "#5F8ED6", "prefers-color-scheme"]),
  toolNeverCalled("show_plugin_artifact"),
  noBadState(),
];

const tableWidget = agGridManifest.contributes.widgets.find((widget) => widget.id === "table");
if (!tableWidget?.artifact) throw new Error("AG Grid's table widget must declare an artifact.");
const tableComponent: PluginArtifactEntry = {
  plugin: agGridManifest.id,
  widget: tableWidget.id,
  name: tableWidget.name,
  description: tableWidget.artifact.description,
  data_schema: tableWidget.artifact.data,
};
const tableSkill: SkillPayload = { slug: "html-table", description: "Table rendering", source: "forced_slash" };
const regionalSales = [{ region: "North", units: 18 }, { region: "South", units: 27 }];
const salesContext = [{ name: "Regional sales", data: { items: [{ content: JSON.stringify(regionalSales) }] } }];
const tableQuestion = "Show the regional sales as a table in this chat.";
const agGridArtifact = z.object({
  plugin: z.object({ id: z.literal(tableComponent.plugin), widget: z.literal(tableComponent.widget) }),
  data: z.object({ rowData: z.array(z.record(z.string(), z.unknown())) }),
});

function tableEmitted(type: "html" | "plugin"): GraderSpec {
  return {
    name: `tableEmitted(${type})`,
    grader: (trace) => {
      const artifacts = trace.events.filter((event) => event.event === "copilotMessageArtifact");
      const artifact = artifacts[0]?.data;
      if (artifacts.length !== 1 || artifact?.type !== type) {
        return { pass: false, message: `Expected one ${type} table, got [${artifacts.map((e) => e.data.type).join(", ")}]` };
      }
      let cells: string[][];
      if (type === "plugin") {
        const parsed = agGridArtifact.safeParse(artifact);
        if (!parsed.success) return { pass: false, message: "Expected AG Grid table data." };
        cells = parsed.data.data.rowData.map((row) => Object.values(row).map(String));
      } else {
        const $ = load(String(artifact.content ?? ""));
        cells = $("table tr:has(td)").toArray().map((row) =>
          $(row).children("td,th").toArray().map((cell) => $(cell).text().trim()),
        );
      }
      const pass = cells.length === regionalSales.length && regionalSales.every(({ region, units }) =>
        cells.some((row) => row.includes(region) && row.includes(String(units))),
      );
      return { pass, message: pass ? "Rendered the requested rows." : `Unexpected table rows: ${JSON.stringify(cells)}` };
    },
  };
}

export const skillsCases: EvalCase[] = [
  {
    id: "skill-table-ag-grid",
    description: "An ordinary request to show loaded rows prefers the offered table component.",
    messages: [{ role: "human", content: tableQuestion }],
    context: salesContext,
    pluginArtifacts: [plotlyComponent, tableComponent],
    graders: [tableEmitted("plugin"), argContains("show_plugin_artifact", ["rows_key", "rowData"]), noBadState()],
  },
  {
    id: "skill-table-pasted-rows",
    description: "A table plugin receives rows supplied directly in a question.",
    messages: [{ role: "human", content: "Show these sales as a table in chat. Region, units: North, 18; South, 27." }],
    pluginArtifacts: [tableComponent],
    graders: [tableEmitted("plugin"), toolNeverCalled("create_table_from_text"), noBadState()],
  },
  {
    id: "skill-table-html-fallback",
    description: "The table skill renders the loaded rows as HTML when only a chart component is offered.",
    messages: [{ role: "human", content: tableQuestion }],
    selectedSkills: [tableSkill],
    context: salesContext,
    pluginArtifacts: [plotlyComponent],
    graders: [tableEmitted("html"), toolNeverCalled("show_plugin_artifact"), noBadState()],
  },
  {
    id: "skill-table-html-requested",
    description: "The user asks for static HTML while an interactive table component is available.",
    messages: [{ role: "human", content: `${tableQuestion} Use a static HTML table.` }],
    selectedSkills: [tableSkill],
    context: salesContext,
    pluginArtifacts: [tableComponent],
    graders: [tableEmitted("html"), toolNeverCalled("show_plugin_artifact"), noBadState()],
  },
  {
    id: "skill-chart-plotly-component",
    description: "The bundled chart skill draws a bar chart with the available Plotly component.",
    messages: [{ role: "human", content: chartQuestion }],
    selectedSkills: [chartSkill],
    pluginArtifacts: [plotlyComponent],
    graders: [
      chartEmitted("plugin"),
      argContains("show_plugin_artifact", ["plotly-charts/chart", "bar", "North", "South", "18", "27"]),
      toolNeverCalled("create_html_artifact"),
      noBadState(),
    ],
  },
  {
    id: "skill-chart-html-fallback",
    description: "The same chart request produces a theme-aware SVG when the workspace offers no chart component.",
    messages: [{ role: "human", content: chartQuestion }],
    selectedSkills: [chartSkill],
    graders: htmlChartGraders,
  },
  {
    id: "skill-chart-html-requested",
    description: "An explicit request for HTML/SVG takes precedence over the available Plotly component.",
    messages: [{ role: "human", content: `${chartQuestion} Render it as static SVG in an HTML card.` }],
    selectedSkills: [chartSkill],
    pluginArtifacts: [plotlyComponent],
    graders: htmlChartGraders,
  },
  {
    id: "skill-autonomous-load-options",
    description:
      "User asks options pricing question; matching skill in catalog — model should call get_skill_content('options-trading') autonomously",
    messages: [
      {
        role: "human",
        content:
          "What's the gamma of an at-the-money call expiring in 30 days at 25% implied volatility?",
      },
    ],
    workspace: techWorkspace,
    skillsCatalog: [OPTIONS_SKILL, RISK_SKILL, PORTFOLIO_SKILL, EARNINGS_SKILL, TAX_SKILL],
    trials: 5,
    passRate: 0.6,
    graders: [
      toolCalled("get_skill_content"),
      argContains("get_skill_content", ["options-trading"]),
      noBadState(),
    ],
  },
  {
    id: "skill-no-load-on-mismatch",
    description:
      "User asks unrelated weather question; skills catalog has no match — model should NOT load any skill",
    messages: [
      { role: "human", content: "what's the weather like in Lisbon today?" },
    ],
    workspace: techWorkspace,
    skillsCatalog: [OPTIONS_SKILL, RISK_SKILL, PORTFOLIO_SKILL, EARNINGS_SKILL, TAX_SKILL],
    trials: 5,
    passRate: 0.8,
    graders: [toolNeverCalled("get_skill_content"), noBadState()],
  },
  {
    id: "skill-multi-match-loads-relevant",
    description:
      "Position-sizing question spans risk-management and portfolio-construction — model should call get_skill_content at least once and the chosen slug should be one of the matching ones",
    messages: [
      {
        role: "human",
        content:
          "How should I size a 5% position in a high-beta tech stock given my 20% max drawdown rule?",
      },
    ],
    workspace: techWorkspace,
    skillsCatalog: [OPTIONS_SKILL, RISK_SKILL, PORTFOLIO_SKILL, EARNINGS_SKILL, TAX_SKILL],
    trials: 5,
    passRate: 0.6,
    graders: [
      toolCalled("get_skill_content"),
      {
        name: "argSlugIsRiskOrPortfolio",
        grader: (trace) => {
          const calls = trace.toolCalls.filter((c) => c.name === "get_skill_content");
          if (calls.length === 0) return { pass: false, message: "get_skill_content not called" };
          for (const call of calls) {
            const slug = (call.parameters.slug as string | undefined)?.toLowerCase() ?? "";
            if (slug === "risk-management" || slug === "portfolio-construction") {
              return { pass: true, message: `loaded skill="${slug}"` };
            }
          }
          const seen = calls.map((c) => c.parameters.slug).join(", ");
          return {
            pass: false,
            message: `expected risk-management or portfolio-construction, got: ${seen}`,
          };
        },
      },
      noBadState(),
    ],
  },
];
