import type { QueryRequest, Widget, WidgetParam } from "../protocol/types.ts";
import { boundedJson } from "../lib/bounded-json.ts";

export type WidgetTier = "primary" | "secondary" | "extra";

export interface TieredWidget {
  widget: Widget;
  tier: WidgetTier;
}

export function describeWidgetParam(param: WidgetParam): string {
  const value = param.current_value ?? param.default_value;
  const text = value == null ? "REQUIRED" : typeof value === "object" ? boundedJson(value, 256) : String(value);
  const display = text !== undefined && text.length <= 256 ? text : "[value omitted for size]";
  return `${param.name}:${param.type}=${display}`;
}

const TIER_RANK: Record<WidgetTier, number> = {
  primary: 0,
  secondary: 1,
  extra: 2,
};

export function applyParamOverrides(
  widget: Widget,
  overrides: Record<string, unknown>,
): Widget {
  return {
    ...widget,
    params: widget.params.map((p) =>
      Object.prototype.hasOwnProperty.call(overrides, p.name)
        ? { ...p, current_value: overrides[p.name] }
        : p,
    ),
  };
}

export function getTieredWidgets(request: QueryRequest): TieredWidget[] {
  const out: TieredWidget[] = [];
  const tiers: WidgetTier[] = ["primary", "secondary", "extra"];
  for (const tier of tiers) {
    const list = request.widgets?.[tier] ?? [];
    for (const w of list) {
      out.push({ widget: w.uuid ? w : { ...w, uuid: w.widget_id }, tier });
    }
  }
  return out;
}

export function getAllWidgets(request: QueryRequest): Widget[] {
  return getTieredWidgets(request).map((t) => t.widget);
}

function normalizeSearchText(value: unknown): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[_-]+/g, " ")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

export function searchWidgets(
  tiered: TieredWidget[],
  query: string,
): TieredWidget[] {
  const terms = normalizeSearchText(query).split(/\s+/).filter(Boolean);
  if (!terms.length) {
    return [...tiered].sort((a, b) => {
      const tierDiff = TIER_RANK[a.tier] - TIER_RANK[b.tier];
      return tierDiff !== 0 ? tierDiff : a.widget.name.localeCompare(b.widget.name);
    });
  }

  const scored = tiered
    .map(({ widget, tier }) => {
      const searchable = [
        widget.name,
        widget.description,
        widget.category,
        widget.sub_category,
        widget.origin,
      ]
        .filter(Boolean)
        .join(" ")
        .toLowerCase();
      const normalizedSearchable = normalizeSearchText(searchable);
      const hits = terms.filter((t) => searchable.includes(t)).length;
      const normalizedHits = terms.filter((t) => normalizedSearchable.includes(t)).length;
      return { widget, tier, hits: Math.max(hits, normalizedHits) };
    })
    .filter((s) => s.hits > 0)
    .sort((a, b) => {
      if (b.hits !== a.hits) return b.hits - a.hits;
      return TIER_RANK[a.tier] - TIER_RANK[b.tier];
    });

  return scored.map(({ widget, tier }) => ({ widget, tier }));
}
