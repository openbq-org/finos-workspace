import { describe, it, beforeEach, afterEach } from "node:test";
import { expect } from "expect";
import { fn } from "jest-mock";
import { fetchWebPage, webFetchSetup } from "../../../../mcp-server/src/lib/page-fetch.ts";
import { fetchWebpageHandler } from "../../../../mcp-server/src/tools/backend/fetch-webpage.ts";
import { _resetPageStore } from "../../../../mcp-server/src/lib/page-store.ts";
import { signUrl } from "../../../../src/lib/scope.ts";
import { logicalUrl } from "../../../helpers/logical-url.ts";

const realFetch = globalThis.fetch;
const SECRET = "0123456789abcdef0123";
process.env.AGENT_SCOPE_SECRET = SECRET;
const SETTINGS = ["WEB_FETCH_PROVIDER", "TINYFISH_API_KEY", "TAVILY_API_KEY", "EXA_API_KEY", "FIRECRAWL_API_KEY"] as const;
const savedSettings = Object.fromEntries(SETTINGS.map((name) => [name, process.env[name]]));
const PAGE_URL = "https://www.finos.org/";

interface Asked {
  url: string;
  method: string;
  headers: Headers;
  body: unknown;
}

function mockFetch(impl: (url: string) => Response | Promise<Response>): Asked[] {
  const asked: Asked[] = [];
  globalThis.fetch = fn(async (input: string | URL | Request, init?: RequestInit) => {
    const url = logicalUrl(input, init);
    asked.push({
      url,
      method: init?.method ?? "GET",
      headers: new Headers(init?.headers),
      body: typeof init?.body === "string" ? JSON.parse(init.body) : undefined,
    });
    return impl(url);
  }) as unknown as typeof fetch;
  return asked;
}

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

function configure(settings: Partial<Record<(typeof SETTINGS)[number], string>>) {
  for (const name of SETTINGS) delete process.env[name];
  Object.assign(process.env, settings);
}

beforeEach(() => {
  globalThis.fetch = realFetch;
  configure({});
  _resetPageStore();
});

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const name of SETTINGS) {
    if (savedSettings[name] === undefined) delete process.env[name];
    else process.env[name] = savedSettings[name];
  }
});

describe("webFetchSetup", () => {
  it("fetches pages directly when no service is configured", () => {
    expect(webFetchSetup({})).toEqual({ service: null });
    expect(webFetchSetup({ WEB_FETCH_PROVIDER: "  " })).toEqual({ service: null });
  });

  it("picks the configured service, whatever its case and spacing", () => {
    const setup = webFetchSetup({ WEB_FETCH_PROVIDER: " Firecrawl ", FIRECRAWL_API_KEY: "fc-key" });
    expect("service" in setup && setup.service?.name).toBe("Firecrawl");
  });

  it("names the key a configured service is missing, and refuses a service it does not know", () => {
    expect(webFetchSetup({ WEB_FETCH_PROVIDER: "exa" })).toEqual({ problem: "WEB_FETCH_PROVIDER=exa needs EXA_API_KEY." });
    expect(webFetchSetup({ WEB_FETCH_PROVIDER: "jina" })).toEqual({
      problem: "WEB_FETCH_PROVIDER=jina is not one of tinyfish, tavily, exa, firecrawl.",
    });
    expect("problem" in webFetchSetup({ WEB_FETCH_PROVIDER: "constructor" })).toBe(true);
  });
});

describe("fetchWebPage — directly, when nothing is configured", () => {
  it("fetches the URL itself, as an agent", async () => {
    const asked = mockFetch(() => new Response("<html><head><title>T</title></head><body>hi</body></html>", { headers: { "content-type": "text/html" } }));
    const fetched = await fetchWebPage(PAGE_URL);
    expect(asked.map((a) => a.url)).toEqual([PAGE_URL]);
    expect(asked[0].headers.get("user-agent")).toBe("Mozilla/5.0 (compatible; Agent/1.0)");
    expect(fetched.page).toMatchObject({ url: PAGE_URL, contentType: "text/html" });
    expect(fetched.status).toBe(200);
  });
});

describe("fetchWebPage — the configured service", () => {
  const services: Array<{
    name: string;
    settings: Partial<Record<(typeof SETTINGS)[number], string>>;
    answer: unknown;
    check(asked: Asked): void;
    expected: { html: string; url: string; contentType: string; title?: string; status?: number };
  }> = [
    {
      name: "tinyfish",
      settings: { WEB_FETCH_PROVIDER: "tinyfish", TINYFISH_API_KEY: "tf-key" },
      answer: { results: [{ url: PAGE_URL, final_url: "https://www.finos.org/home", title: "FINOS", text: "<body><p>Hi</p></body>", format: "html" }], errors: [] },
      check: (asked) => {
        expect(asked.url).toBe("https://api.fetch.tinyfish.ai");
        expect(asked.method).toBe("POST");
        expect(asked.headers.get("x-api-key")).toBe("tf-key");
        expect(asked.headers.get("content-type")).toBe("application/json");
        expect(asked.body).toEqual({ urls: [PAGE_URL], format: "html" });
      },
      expected: { html: "<body><p>Hi</p></body>", url: "https://www.finos.org/home", contentType: "text/html", title: "FINOS" },
    },
    {
      name: "tavily",
      settings: { WEB_FETCH_PROVIDER: "tavily", TAVILY_API_KEY: "tvly-key" },
      answer: { results: [{ url: PAGE_URL, raw_content: "# FINOS\n\nHi" }], failed_results: [] },
      check: (asked) => {
        expect(asked.url).toBe("https://api.tavily.com/extract");
        expect(asked.headers.get("authorization")).toBe("Bearer tvly-key");
        expect(asked.body).toEqual({ urls: [PAGE_URL], format: "markdown" });
      },
      expected: { html: "# FINOS\n\nHi", url: PAGE_URL, contentType: "text/markdown" },
    },
    {
      name: "exa",
      settings: { WEB_FETCH_PROVIDER: "exa", EXA_API_KEY: "exa-key" },
      answer: { results: [{ id: PAGE_URL, url: PAGE_URL, title: "FINOS", text: "FINOS\n\nHi" }], statuses: [{ id: PAGE_URL, status: "success" }] },
      check: (asked) => {
        expect(asked.url).toBe("https://api.exa.ai/contents");
        expect(asked.headers.get("x-api-key")).toBe("exa-key");
        expect(asked.body).toEqual({ urls: [PAGE_URL], text: true });
      },
      expected: { html: "FINOS\n\nHi", url: PAGE_URL, contentType: "text/markdown", title: "FINOS" },
    },
    {
      name: "firecrawl",
      settings: { WEB_FETCH_PROVIDER: "firecrawl", FIRECRAWL_API_KEY: "fc-key" },
      answer: {
        success: true,
        data: { rawHtml: "<html><body>Hi</body></html>", metadata: { title: ["FINOS", "other"], url: "https://www.finos.org/home", sourceURL: PAGE_URL, statusCode: 200 } },
      },
      check: (asked) => {
        expect(asked.url).toBe("https://api.firecrawl.dev/v2/scrape");
        expect(asked.headers.get("authorization")).toBe("Bearer fc-key");
        expect(asked.body).toEqual({ url: PAGE_URL, formats: ["rawHtml"] });
      },
      expected: { html: "<html><body>Hi</body></html>", url: "https://www.finos.org/home", contentType: "text/html", title: "FINOS" },
    },
  ];

  for (const service of services) {
    it(`${service.name}: sends the URL to the service and never fetches the page itself`, async () => {
      configure(service.settings);
      const asked = mockFetch(() => json(service.answer));
      const fetched = await fetchWebPage(PAGE_URL);
      expect(asked).toHaveLength(1);
      service.check(asked[0]);
      const { title, status = 200, ...page } = service.expected;
      expect(fetched).toEqual({ page, status, title });
    });
  }

  it("reports a page the service could not fetch, with the service's reason", async () => {
    const cases: Array<[Partial<Record<(typeof SETTINGS)[number], string>>, unknown, string]> = [
      [{ WEB_FETCH_PROVIDER: "tinyfish", TINYFISH_API_KEY: "k" }, { results: [], errors: [{ url: PAGE_URL, error: "target_http_error", status: 404 }] }, "TinyFish could not fetch it: target_http_error (HTTP 404)."],
      [{ WEB_FETCH_PROVIDER: "tavily", TAVILY_API_KEY: "k" }, { results: [], failed_results: [{ url: PAGE_URL, error: "Failed to retrieve content" }] }, "Tavily could not fetch it: Failed to retrieve content."],
      [{ WEB_FETCH_PROVIDER: "exa", EXA_API_KEY: "k" }, { results: [], statuses: [{ id: PAGE_URL, status: "error", error: { tag: "CRAWL_NOT_FOUND" } }] }, "Exa could not fetch it: CRAWL_NOT_FOUND."],
      [{ WEB_FETCH_PROVIDER: "firecrawl", FIRECRAWL_API_KEY: "k" }, { success: true, data: { rawHtml: "<html></html>", metadata: { statusCode: 404 } } }, "Firecrawl could not fetch it: HTTP 404."],
      [{ WEB_FETCH_PROVIDER: "firecrawl", FIRECRAWL_API_KEY: "k" }, { success: false }, "Firecrawl could not fetch it."],
    ];
    for (const [settings, answer, message] of cases) {
      configure(settings);
      mockFetch(() => json(answer));
      await expect(fetchWebPage(PAGE_URL)).rejects.toThrow(message);
    }
  });

  it("names the key to check when the service refuses it, and says when its quota is used up", async () => {
    configure({ WEB_FETCH_PROVIDER: "tinyfish", TINYFISH_API_KEY: "bad" });
    mockFetch(() => json({}, 401));
    await expect(fetchWebPage(PAGE_URL)).rejects.toThrow("TinyFish answered HTTP 401. Check TINYFISH_API_KEY.");
    mockFetch(() => json({}, 429));
    await expect(fetchWebPage(PAGE_URL)).rejects.toThrow("TinyFish answered HTTP 429. Its rate limit or quota is used up.");
  });

  it("reports a missing key without asking anyone", async () => {
    configure({ WEB_FETCH_PROVIDER: "tavily" });
    const asked = mockFetch(() => json({}));
    await expect(fetchWebPage(PAGE_URL)).rejects.toThrow("WEB_FETCH_PROVIDER=tavily needs TAVILY_API_KEY.");
    expect(asked).toHaveLength(0);
  });

  it("refuses a page larger than the direct fetch allows", async () => {
    configure({ WEB_FETCH_PROVIDER: "tavily", TAVILY_API_KEY: "k" });
    mockFetch(() => json({ results: [{ url: PAGE_URL, raw_content: "x".repeat(5 * 1024 * 1024 + 1) }] }));
    await expect(fetchWebPage(PAGE_URL)).rejects.toThrow("The page is larger than 5 MB.");
  });
});

describe("fetch_webpage through a service", () => {
  it("uses the service's title when the page it returns has none, and still checks the URL signature first", async () => {
    configure({ WEB_FETCH_PROVIDER: "tinyfish", TINYFISH_API_KEY: "k" });
    const asked = mockFetch(() => json({ results: [{ url: PAGE_URL, final_url: PAGE_URL, title: "FINOS, Fintech Open Source Foundation", text: "<body><p>Hello</p></body>" }], errors: [] }));
    const res = await fetchWebpageHandler({ url: PAGE_URL, "x-agent-url-sig": signUrl(SECRET, PAGE_URL) });
    expect(JSON.parse(res.content[1].text ?? "").citation.title).toBe("FINOS, Fintech Open Source Foundation");
    expect(res.content[0].text).toContain("Hello");

    const refused = await fetchWebpageHandler({ url: PAGE_URL, "x-agent-url-sig": "forged" });
    expect(refused.content).toHaveLength(1);
    expect(asked).toHaveLength(1);
  });
});
