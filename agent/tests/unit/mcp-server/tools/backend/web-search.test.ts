import { describe, it, beforeEach, afterEach } from "node:test";
import { expect } from "expect";
import { fn } from "jest-mock";
import { webSearchHandler, webSearchSetup } from "../../../../../mcp-server/src/tools/backend/web-search.ts";
import { createMcpApp } from "../../../../../mcp-server/src/app.ts";

const realFetch = globalThis.fetch;
const SETTINGS = [
  "WEB_SEARCH_PROVIDER",
  "TINYFISH_API_KEY",
  "BRAVE_SEARCH_API_KEY",
  "TAVILY_API_KEY",
  "EXA_API_KEY",
  "SERPER_API_KEY",
  "SEARXNG_URL",
] as const;
const savedSettings = Object.fromEntries(SETTINGS.map((name) => [name, process.env[name]]));

interface Asked {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function mockFetch(impl: (url: string, init?: RequestInit) => Response | Promise<Response>): Asked[] {
  const asked: Asked[] = [];
  globalThis.fetch = fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input.toString();
    asked.push({
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return impl(url, init);
  }) as unknown as typeof fetch;
  return asked;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const errorOf = (res: { content: { text?: string }[] }) =>
  JSON.parse(res.content[0].text ?? "") as { $agent_kind: string; error: { code: string; message: string; retryable: boolean } };

const citationsOf = (res: { content: { text?: string }[] }) =>
  res.content.slice(1).map((item) => (JSON.parse(item.text ?? "") as { citation: { url: string; title: string } }).citation);

function configure(settings: Partial<Record<(typeof SETTINGS)[number], string>>) {
  for (const name of SETTINGS) delete process.env[name];
  Object.assign(process.env, settings);
}

beforeEach(() => {
  globalThis.fetch = realFetch;
  configure({});
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of SETTINGS) {
    if (savedSettings[name] === undefined) delete process.env[name];
    else process.env[name] = savedSettings[name];
  }
});

describe("webSearchSetup", () => {
  it("has no search service when none is configured", () => {
    expect(webSearchSetup({})).toEqual({ problem: "WEB_SEARCH_PROVIDER is not set (one of tinyfish, brave, tavily, exa, serper, searxng)." });
    expect("problem" in webSearchSetup({ WEB_SEARCH_PROVIDER: "  " })).toBe(true);
  });

  it("picks the configured service, whatever its case and spacing", () => {
    const setup = webSearchSetup({ WEB_SEARCH_PROVIDER: " Brave ", BRAVE_SEARCH_API_KEY: "k" });
    expect("provider" in setup && setup.provider.name).toBe("Brave Search");
  });

  it("names the setting a configured service is missing", () => {
    expect(webSearchSetup({ WEB_SEARCH_PROVIDER: "tavily" })).toEqual({ problem: "WEB_SEARCH_PROVIDER=tavily needs TAVILY_API_KEY." });
    expect(webSearchSetup({ WEB_SEARCH_PROVIDER: "searxng", SEARXNG_URL: "  " })).toEqual({
      problem: "WEB_SEARCH_PROVIDER=searxng needs SEARXNG_URL.",
    });
  });

  it("refuses a service it does not know, DuckDuckGo included, and lists the ones it does", () => {
    for (const name of ["bing", "duckduckgo"]) {
      const setup = webSearchSetup({ WEB_SEARCH_PROVIDER: name });
      expect("problem" in setup && setup.problem).toBe(`WEB_SEARCH_PROVIDER=${name} is not one of tinyfish, brave, tavily, exa, serper, searxng.`);
    }
    expect("problem" in webSearchSetup({ WEB_SEARCH_PROVIDER: "toString" })).toBe(true);
  });
});

describe("webSearchHandler — the configured service", () => {
  const RESULT = { title: "FINOS", url: "https://www.finos.org/", snippet: "Fintech open source." };

  const services: Array<{
    name: string;
    settings: Partial<Record<(typeof SETTINGS)[number], string>>;
    answer: unknown;
    check(asked: Asked): void;
  }> = [
    {
      name: "tinyfish",
      settings: { WEB_SEARCH_PROVIDER: "tinyfish", TINYFISH_API_KEY: "tf-key" },
      answer: { query: "finos", results: [{ position: 1, site_name: "www.finos.org", ...RESULT }], total_results: 1, page: 0 },
      check: (asked) => {
        const url = new URL(asked.url);
        expect(url.origin + url.pathname).toBe("https://api.search.tinyfish.ai/");
        expect(url.searchParams.get("query")).toBe("finos");
        expect(asked.method).toBe("GET");
        expect(asked.headers.get("x-api-key")).toBe("tf-key");
      },
    },
    {
      name: "brave",
      settings: { WEB_SEARCH_PROVIDER: "brave", BRAVE_SEARCH_API_KEY: "brave-key" },
      answer: { web: { results: [{ title: RESULT.title, url: RESULT.url, description: RESULT.snippet }] } },
      check: (asked) => {
        const url = new URL(asked.url);
        expect(url.origin + url.pathname).toBe("https://api.search.brave.com/res/v1/web/search");
        expect(Object.fromEntries(url.searchParams)).toEqual({ q: "finos", count: "3", text_decorations: "false" });
        expect(asked.headers.get("x-subscription-token")).toBe("brave-key");
        expect(asked.headers.get("accept")).toBe("application/json");
      },
    },
    {
      name: "tavily",
      settings: { WEB_SEARCH_PROVIDER: "tavily", TAVILY_API_KEY: "tvly-key" },
      answer: { query: "finos", results: [{ title: RESULT.title, url: RESULT.url, content: RESULT.snippet, score: 0.9 }] },
      check: (asked) => {
        expect(asked.url).toBe("https://api.tavily.com/search");
        expect(asked.method).toBe("POST");
        expect(asked.headers.get("authorization")).toBe("Bearer tvly-key");
        expect(asked.headers.get("content-type")).toBe("application/json");
        expect(asked.body).toEqual({ query: "finos", max_results: 3 });
      },
    },
    {
      name: "exa",
      settings: { WEB_SEARCH_PROVIDER: "exa", EXA_API_KEY: "exa-key" },
      answer: { results: [{ title: RESULT.title, url: RESULT.url, highlights: ["Fintech", "open source."] }] },
      check: (asked) => {
        expect(asked.url).toBe("https://api.exa.ai/search");
        expect(asked.method).toBe("POST");
        expect(asked.headers.get("x-api-key")).toBe("exa-key");
        expect(asked.body).toEqual({ query: "finos", numResults: 3, contents: { highlights: true } });
      },
    },
    {
      name: "serper",
      settings: { WEB_SEARCH_PROVIDER: "serper", SERPER_API_KEY: "serper-key" },
      answer: { organic: [{ title: RESULT.title, link: RESULT.url, snippet: RESULT.snippet, position: 1 }] },
      check: (asked) => {
        expect(asked.url).toBe("https://google.serper.dev/search");
        expect(asked.method).toBe("POST");
        expect(asked.headers.get("x-api-key")).toBe("serper-key");
        expect(asked.body).toEqual({ q: "finos", num: 3 });
      },
    },
    {
      name: "searxng",
      settings: { WEB_SEARCH_PROVIDER: "searxng", SEARXNG_URL: "http://searxng:8080/" },
      answer: { query: "finos", results: [{ title: RESULT.title, url: RESULT.url, content: RESULT.snippet }] },
      check: (asked) => {
        const url = new URL(asked.url);
        expect(url.origin + url.pathname).toBe("http://searxng:8080/search");
        expect(Object.fromEntries(url.searchParams)).toEqual({ q: "finos", format: "json" });
        expect(asked.method).toBe("GET");
      },
    },
  ];

  for (const service of services) {
    it(`${service.name}: sends its documented request and turns its answer into results`, async () => {
      configure(service.settings);
      const asked = mockFetch(() => json(service.answer));
      const res = await webSearchHandler({ query: "finos", max_results: 3 });
      expect(asked).toHaveLength(1);
      service.check(asked[0]);
      const snippet = service.name === "exa" ? "Fintech … open source." : RESULT.snippet;
      expect(res.content[0].text).toBe(`${RESULT.title}\n${RESULT.url}\n${snippet}`);
      expect(citationsOf(res)).toEqual([expect.objectContaining({ type: "web", url: RESULT.url, title: RESULT.title })]);
    });
  }

  it("asks Serper for at most 10 results, its documented maximum", async () => {
    configure({ WEB_SEARCH_PROVIDER: "serper", SERPER_API_KEY: "k" });
    const asked = mockFetch(() => json({ organic: [] }));
    await webSearchHandler({ query: "x", max_results: 20 });
    expect(asked[0].body).toEqual({ q: "x", num: 10 });
  });

  it("drops results without a web address, uses the address as a missing title, and stops at the limit", async () => {
    configure({ WEB_SEARCH_PROVIDER: "tavily", TAVILY_API_KEY: "k" });
    mockFetch(() =>
      json({
        results: [
          { title: "", url: "https://a.example/", content: "a" },
          { title: "ftp", url: "ftp://b.example/", content: "b" },
          { title: "C", url: "https://c.example/", content: "c" },
          { title: "D", url: "https://d.example/", content: "d" },
        ],
      }),
    );
    const res = await webSearchHandler({ query: "x", max_results: 2 });
    expect(citationsOf(res).map((c) => [c.title, c.url])).toEqual([
      ["https://a.example/", "https://a.example/"],
      ["C", "https://c.example/"],
    ]);
  });

  it("returns a 'no results' item when the service answers with an empty or odd body", async () => {
    configure({ WEB_SEARCH_PROVIDER: "brave", BRAVE_SEARCH_API_KEY: "k" });
    mockFetch(() => json({ web: {} }));
    expect((await webSearchHandler({ query: "x" })).content[0].text).toContain("No results found");
  });
});

describe("webSearchHandler — failures", () => {
  it("asks no one when no search service is configured", async () => {
    const asked = mockFetch(() => json({}));
    expect(errorOf(await webSearchHandler({ query: "x" })).error.code).toBe("WEB_SEARCH_UNAVAILABLE");
    expect(asked).toHaveLength(0);
  });

  it("reports a missing setting without asking anyone", async () => {
    configure({ WEB_SEARCH_PROVIDER: "exa" });
    const asked = mockFetch(() => json({}));
    expect(errorOf(await webSearchHandler({ query: "x" })).error).toEqual({
      code: "WEB_SEARCH_UNAVAILABLE",
      message: "WEB_SEARCH_PROVIDER=exa needs EXA_API_KEY.",
      retryable: false,
    });
    expect(asked).toHaveLength(0);
  });

  it("names the key to check when the service refuses it", async () => {
    configure({ WEB_SEARCH_PROVIDER: "tinyfish", TINYFISH_API_KEY: "bad" });
    mockFetch(() => json({ error: "unauthorized" }, 401));
    expect(errorOf(await webSearchHandler({ query: "x" })).error).toEqual({
      code: "WEB_SEARCH_FAILED",
      message: "TinyFish answered the search with HTTP 401. Check TINYFISH_API_KEY.",
      retryable: false,
    });
  });

  it("says when the service's rate limit or quota is used up, and that it may be retried", async () => {
    configure({ WEB_SEARCH_PROVIDER: "brave", BRAVE_SEARCH_API_KEY: "k" });
    mockFetch(() => json({}, 429));
    expect(errorOf(await webSearchHandler({ query: "x" })).error).toEqual({
      code: "WEB_SEARCH_FAILED",
      message: "Brave Search answered the search with HTTP 429. Its rate limit or quota is used up.",
      retryable: true,
    });
  });

  it("marks a server error as retryable", async () => {
    configure({ WEB_SEARCH_PROVIDER: "tavily", TAVILY_API_KEY: "k" });
    mockFetch(() => new Response("oops", { status: 503 }));
    expect(errorOf(await webSearchHandler({ query: "x" })).error).toMatchObject({ code: "WEB_SEARCH_FAILED", retryable: true });
  });

  it("reports a timeout", async () => {
    configure({ WEB_SEARCH_PROVIDER: "tinyfish", TINYFISH_API_KEY: "k" });
    mockFetch(() => {
      throw Object.assign(new Error("timed out"), { name: "TimeoutError" });
    });
    expect(errorOf(await webSearchHandler({ query: "x" })).error).toEqual({
      code: "WEB_SEARCH_TIMED_OUT",
      message: "TinyFish did not answer the search in time.",
      retryable: true,
    });
  });

  it("lets any other error through to the MCP layer", async () => {
    configure({ WEB_SEARCH_PROVIDER: "tinyfish", TINYFISH_API_KEY: "k" });
    mockFetch(() => {
      throw new Error("boom");
    });
    await expect(webSearchHandler({ query: "x" })).rejects.toThrow("boom");
  });
});

describe("the MCP server offers web_search only with a search service", () => {
  const listed = async (webSearch: boolean) =>
    ((await (await createMcpApp({ documents: false, companion: false, webSearch }).request("/")).json()) as { tools: { backend: string[] } }).tools.backend;

  it("lists it when a service is configured, and leaves it out otherwise", async () => {
    expect(await listed(true)).toContain("web_search");
    expect(await listed(false)).not.toContain("web_search");
    expect(await listed(false)).toContain("fetch_webpage");
  });
});
