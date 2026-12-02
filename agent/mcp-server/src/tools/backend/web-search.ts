import { z } from "zod";
import { verifyScope, webSearchProofInput } from "../../../../src/lib/scope.ts";
import { canRankCandidates, rankCandidates } from "../../../../src/lib/semantic-ranking.ts";
import { errorItem, textItem, webCitationItem, type ContentItem } from "../../lib/typed.ts";

const DEFAULT_RESULTS = 5;
const MAX_RESULTS = 20;
const TIMEOUT_MS = 15_000;

interface SearchResult {
  title: string;
  url: string;
  snippet: string;
}

interface Provider {
  name: string;
  keyEnv: string;
  request(query: string, limit: number, setting: string): [string, RequestInit];
  results(response: Response): Promise<SearchResult[]>;
}

const postJson = (headers: Record<string, string>, body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});

const text = (value: unknown) => (typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "");

const fromJson =
  (list: (body: any) => unknown, urlField: string, snippet: (item: any) => unknown) =>
  async (response: Response): Promise<SearchResult[]> => {
    const items = list(await response.json());
    return (Array.isArray(items) ? items : []).map((item) => ({
      title: text(item?.title),
      url: text(item?.[urlField]),
      snippet: text(snippet(item)),
    }));
  };

export const WEB_SEARCH_PROVIDERS = {
  tinyfish: {
    name: "TinyFish",
    keyEnv: "TINYFISH_API_KEY",
    request: (query, _limit, key) => [`https://api.search.tinyfish.ai/?${new URLSearchParams({ query })}`, { headers: { "X-API-Key": key } }],
    results: fromJson((body) => body?.results, "url", (r) => r?.snippet),
  },
  brave: {
    name: "Brave Search",
    keyEnv: "BRAVE_SEARCH_API_KEY",
    request: (query, limit, key) => [
      `https://api.search.brave.com/res/v1/web/search?${new URLSearchParams({ q: query, count: String(limit), text_decorations: "false" })}`,
      { headers: { Accept: "application/json", "X-Subscription-Token": key } },
    ],
    results: fromJson((body) => body?.web?.results, "url", (r) => r?.description),
  },
  tavily: {
    name: "Tavily",
    keyEnv: "TAVILY_API_KEY",
    request: (query, limit, key) => ["https://api.tavily.com/search", postJson({ Authorization: `Bearer ${key}` }, { query, max_results: limit })],
    results: fromJson((body) => body?.results, "url", (r) => r?.content),
  },
  exa: {
    name: "Exa",
    keyEnv: "EXA_API_KEY",
    request: (query, limit, key) => [
      "https://api.exa.ai/search",
      postJson({ "x-api-key": key }, { query, numResults: limit, contents: { highlights: true } }),
    ],
    results: fromJson((body) => body?.results, "url", (r) => (Array.isArray(r?.highlights) ? r.highlights.join(" … ") : r?.text)),
  },
  serper: {
    name: "Serper",
    keyEnv: "SERPER_API_KEY",
    request: (query, limit, key) => ["https://google.serper.dev/search", postJson({ "X-API-KEY": key }, { q: query, num: Math.min(limit, 10) })],
    results: fromJson((body) => body?.organic, "link", (r) => r?.snippet),
  },
  searxng: {
    name: "SearXNG",
    keyEnv: "SEARXNG_URL",
    request: (query, _limit, base) => [`${base.replace(/\/+$/, "")}/search?${new URLSearchParams({ q: query, format: "json" })}`, {}],
    results: fromJson((body) => body?.results, "url", (r) => r?.content),
  },
} satisfies Record<string, Provider>;

export type WebSearchProviderName = keyof typeof WEB_SEARCH_PROVIDERS;

const PROVIDER_NAMES = Object.keys(WEB_SEARCH_PROVIDERS).join(", ");

export function webSearchSetup(
  env: NodeJS.ProcessEnv = process.env,
): { provider: Provider; setting: string } | { problem: string } {
  const name = env.WEB_SEARCH_PROVIDER?.trim().toLowerCase();
  if (!name) return { problem: `WEB_SEARCH_PROVIDER is not set (one of ${PROVIDER_NAMES}).` };
  if (!Object.hasOwn(WEB_SEARCH_PROVIDERS, name)) {
    return { problem: `WEB_SEARCH_PROVIDER=${name} is not one of ${PROVIDER_NAMES}.` };
  }
  const provider: Provider = WEB_SEARCH_PROVIDERS[name as WebSearchProviderName];
  const setting = env[provider.keyEnv]?.trim() ?? "";
  if (!setting) return { problem: `WEB_SEARCH_PROVIDER=${name} needs ${provider.keyEnv}.` };
  return { provider, setting };
}

function isWebAddress(url: string): boolean {
  try {
    const { protocol } = new URL(url);
    return protocol === "https:" || protocol === "http:";
  } catch {
    return false;
  }
}

function statusHint(status: number, provider: Provider): string {
  if (status === 401 || status === 403 || status === 422) return ` Check ${provider.keyEnv}.`;
  if (status === 402 || status === 429) return " Its rate limit or quota is used up.";
  return "";
}

function failure(code: string, message: string, retryable: boolean): { content: ContentItem[] } {
  return { content: [errorItem({ code, message, retryable })] };
}

export const webSearchSchema = {
  query: z.string().describe("The search query to find information on the web"),
  "x-agent-search-scope": z.string().optional().describe("Opaque chat scope for caching search-result embeddings. The agent sets it."),
  "x-agent-search-sig": z.string().optional().describe("Agent signature binding this query to the chat for model-assisted ranking."),
  max_results: z
    .number()
    .optional()
    .default(DEFAULT_RESULTS)
    .describe(`Maximum number of results to return (default: ${DEFAULT_RESULTS}, max: ${MAX_RESULTS})`),
};

type Args = z.input<z.ZodObject<typeof webSearchSchema>>;

function canRankSearch(args: Args): boolean {
  if (!canRankCandidates()) return false;
  const secret = process.env.AGENT_SCOPE_SECRET;
  if (!secret) return process.env.AGENT_AUTH?.trim() === "none";
  const scope = args["x-agent-search-scope"];
  const signature = args["x-agent-search-sig"];
  return !!(scope && signature && verifyScope(secret, webSearchProofInput(scope, args.query), signature));
}

export async function webSearchHandler(
  args: Args,
  context?: { mcpReq?: { signal?: AbortSignal } },
): Promise<{ content: ContentItem[] }> {
  const { query, max_results } = args;
  const signal = context?.mcpReq?.signal;
  const limit = Math.min(Math.max(Math.trunc(max_results ?? DEFAULT_RESULTS), 1), MAX_RESULTS);
  const setup = webSearchSetup();
  if ("problem" in setup) return failure("WEB_SEARCH_UNAVAILABLE", setup.problem, false);
  const { provider, setting } = setup;
  const rank = canRankSearch(args);
  const [url, init] = provider.request(query, rank ? MAX_RESULTS : limit, setting);

  let response: Response;
  try {
    const timeout = AbortSignal.timeout(TIMEOUT_MS);
    response = await fetch(url, { ...init, signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
  } catch (err) {
    signal?.throwIfAborted();
    if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError")) {
      return failure("WEB_SEARCH_TIMED_OUT", `${provider.name} did not answer the search in time.`, true);
    }
    throw err;
  }

  if (!response.ok) {
    void response.body?.cancel();
    return failure(
      "WEB_SEARCH_FAILED",
      `${provider.name} answered the search with HTTP ${response.status}.${statusHint(response.status, provider)}`,
      response.status === 429 || response.status >= 500,
    );
  }

  const candidates = (await provider.results(response))
    .filter((r) => isWebAddress(r.url))
    .map((r) => ({ ...r, title: r.title || r.url }))
    .slice(0, rank ? MAX_RESULTS : limit);
  if (candidates.length === 0) {
    return { content: [textItem("No results found. Try a different query.")] };
  }

  let results = candidates.slice(0, limit);
  if (rank && candidates.length > 1) {
    const ranking = await rankCandidates(query, candidates.map((r) => `${r.title}\n${r.snippet}`), {
      limit, scope: args["x-agent-search-scope"], signal,
    });
    if (ranking.ranked) results = ranking.indexes.map((index) => candidates[index]);
  }

  const summaries = results.map((r) => `${r.title}\n${r.url}\n${r.snippet}`);
  return {
    content: [
      textItem(summaries.join("\n\n---\n\n")),
      ...results.map((r) => webCitationItem({ url: r.url, title: r.title })),
    ],
  };
}

export const webSearchDescription =
  "Search the web for current information. Use for recent events, news, live data not available in widgets, or factual lookups beyond your knowledge cutoff.";
