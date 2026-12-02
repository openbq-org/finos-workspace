import { tool } from "ai";
import { z } from "zod";
import type { Widget } from "../../protocol/types.ts";
import { describeWidgetParam, searchWidgets, type TieredWidget, type WidgetTier } from "../../widgets/tiers.ts";
import { clipForModel } from "../clip.ts";
import { getLogger } from "../../lib/logger.ts";
import { searchPassages } from "../../lib/page-text.ts";
import { canRankCandidates, rankCandidates } from "../../lib/semantic-ranking.ts";
import { displaySummarySchema } from "./progress.ts";

const logger = getLogger(["app", "tools", "search_widgets"]);

export const SEARCH_RESULT_CAP = 100;

export const searchWidgetsSchema = z.object({
  display_summary: displaySummarySchema,
  query: z.string().describe("The data or capability needed, a widget name or ID, or \"\" to list every widget."),
});

const DISPLAY_ONLY_PREFIXES = ["rich_note", "copilot_table", "iframe", "youtube"];

type WidgetLocation = "added_to_context" | "on_dashboard" | "connected";

const TIER_TO_LOCATION: Record<WidgetTier, WidgetLocation> = {
  primary: "added_to_context",
  secondary: "on_dashboard",
  extra: "connected",
};

function widgetKind(w: Widget): "data" | "note" | "display" {
  if (w.widget_id.startsWith("rich_note")) return "note";
  if (DISPLAY_ONLY_PREFIXES.some((p) => w.widget_id.startsWith(p))) return "display";
  return "data";
}

async function findWidgets(tiered: TieredWidget[], query: string, scope?: string, signal?: AbortSignal): Promise<TieredWidget[]> {
  const lexical = searchWidgets(tiered, query);
  const term = query.trim().toLowerCase();
  if (!term) return lexical;
  const exact = tiered.filter(({ widget }) => [widget.uuid, widget.widget_id, widget.name].some(value => value?.toLowerCase() === term));
  if (exact.length) {
    const matched = new Set(exact.map(({ widget }) => widget));
    return [...exact, ...lexical.filter(({ widget }) => !matched.has(widget))];
  }
  if (!canRankCandidates()) return lexical;
  const literalWidgets = new Set(lexical.map(({ widget }) => widget));
  const candidates = [...lexical, ...tiered.filter(({ widget }) => !literalWidgets.has(widget))];
  const passages = candidates.flatMap(({ widget }, index) => {
    const metadata = [widget.name, widget.category, widget.sub_category, widget.origin, widget.widget_id, widget.description];
    return searchPassages(metadata.filter(Boolean).join("\n")).map(passage => ({ text: passage.text, index }));
  });
  const limit = Math.min(SEARCH_RESULT_CAP, Math.max(lexical.length, 10));
  const ranking = await rankCandidates(query, passages.map(passage => passage.text), { scope, signal, rerankLimit: limit * 4 });
  if (!ranking.ranked) return lexical;
  const selected = new Map<Widget, TieredWidget>();
  for (const index of ranking.indexes) {
    const candidate = candidates[passages[index].index];
    selected.set(candidate.widget, candidate);
    if (selected.size === limit) break;
  }
  return [...selected.values(), ...lexical.filter(({ widget }) => !selected.has(widget))];
}

export function makeSearchWidgetsTool(
  tiered: TieredWidget[],
  linkedTool: (widget: Widget) => string | undefined = () => undefined,
  scope?: string,
) {
  return tool({
    description:
      `Find the user's widgets by name, description, category or origin: up to ${SEARCH_RESULT_CAP} matches, best first ` +
      "(added to context, then on the dashboard, then connected), each with `uuid`, `widget_id`, `origin`, `kind`, `location` and params. " +
      "Pass the `uuid` to get_widget_data. If data and note widgets both match, prefer 'data' for numbers. " +
      "`mcp_tool`, when present, names the tool of the widget's own backend that queries it beyond the widget's params (`tool`), " +
      "and how the widget's params fill that tool's arguments (`args`: `$param` or a fixed value).",
    inputSchema: searchWidgetsSchema,
    execute: async ({ query }, { abortSignal }) => {
      const matches = await findWidgets(tiered, query, scope, abortSignal);
      const results = matches.slice(0, SEARCH_RESULT_CAP).map(({ widget: w, tier }) => {
        const linked = linkedTool(w);
        return {
          uuid: w.uuid,
          widget_id: w.widget_id,
          name: w.name,
          description: clipForModel(w.description ?? "", 500),
          category: w.category ?? "",
          origin: w.origin,
          widget_type: w.widget_type,
          kind: widgetKind(w),
          location: TIER_TO_LOCATION[tier],
          params: w.params.length
            ? w.params.map(describeWidgetParam)
            : undefined,
          ...(linked
            ? { mcp_tool: { tool: linked, ...(w.mcp_tool?.args ? { args: w.mcp_tool.args } : {}) } }
            : {}),
        };
      });
      logger.info("Widget search", { results: results.length, total: matches.length });
      return { matches: results, total: matches.length };
    },
  });
}
