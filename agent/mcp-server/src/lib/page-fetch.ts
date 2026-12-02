import { fetchPage, MAX_PAGE_BYTES, type FetchedPage } from "../../../src/lib/html-page.ts";

export interface FetchedWebPage {
  page: FetchedPage;
  status: number;
  title?: string;
}

interface Service {
  name: string;
  keyEnv: string;
  request(url: string, key: string): [string, RequestInit];
  read(body: any, url: string): FetchedWebPage;
}

const TIMEOUT_MS = 30_000;

const postJson = (headers: Record<string, string>, body: unknown): RequestInit => ({
  method: "POST",
  headers: { "Content-Type": "application/json", ...headers },
  body: JSON.stringify(body),
});

const failed = (service: string, reason: unknown) =>
  new Error(`${service} could not fetch it${typeof reason === "string" && reason ? `: ${reason}` : ""}.`);

const textOf = (value: unknown) => (typeof value === "string" ? value : undefined);

export const WEB_FETCH_PROVIDERS = {
  tinyfish: {
    name: "TinyFish",
    keyEnv: "TINYFISH_API_KEY",
    request: (url, key) => ["https://api.fetch.tinyfish.ai", postJson({ "X-API-Key": key }, { urls: [url], format: "html" })],
    read: (body, url) => {
      const result = body?.results?.[0];
      if (typeof result?.text !== "string") {
        const error = body?.errors?.[0];
        throw failed("TinyFish", error?.status ? `${error.error} (HTTP ${error.status})` : error?.error);
      }
      return { page: { html: result.text, url: textOf(result.final_url) || url, contentType: "text/html" }, status: 200, title: textOf(result.title) };
    },
  },
  tavily: {
    name: "Tavily",
    keyEnv: "TAVILY_API_KEY",
    request: (url, key) => ["https://api.tavily.com/extract", postJson({ Authorization: `Bearer ${key}` }, { urls: [url], format: "markdown" })],
    read: (body, url) => {
      const result = body?.results?.[0];
      if (typeof result?.raw_content !== "string") throw failed("Tavily", body?.failed_results?.[0]?.error);
      return { page: { html: result.raw_content, url: textOf(result.url) || url, contentType: "text/markdown" }, status: 200 };
    },
  },
  exa: {
    name: "Exa",
    keyEnv: "EXA_API_KEY",
    request: (url, key) => ["https://api.exa.ai/contents", postJson({ "x-api-key": key }, { urls: [url], text: true })],
    read: (body, url) => {
      const result = body?.results?.[0];
      if (typeof result?.text !== "string") throw failed("Exa", body?.statuses?.[0]?.error?.tag);
      return { page: { html: result.text, url: textOf(result.url) || url, contentType: "text/markdown" }, status: 200, title: textOf(result.title) };
    },
  },
  firecrawl: {
    name: "Firecrawl",
    keyEnv: "FIRECRAWL_API_KEY",
    request: (url, key) => ["https://api.firecrawl.dev/v2/scrape", postJson({ Authorization: `Bearer ${key}` }, { url, formats: ["rawHtml"] })],
    read: (body, url) => {
      const data = body?.data;
      const status = typeof data?.metadata?.statusCode === "number" ? data.metadata.statusCode : 200;
      if (typeof data?.rawHtml !== "string" || status >= 400) {
        throw failed("Firecrawl", textOf(data?.metadata?.error) ?? (status >= 400 ? `HTTP ${status}` : textOf(body?.error)));
      }
      const title = data.metadata?.title;
      return {
        page: { html: data.rawHtml, url: textOf(data.metadata?.url) || url, contentType: "text/html" },
        status,
        title: textOf(Array.isArray(title) ? title[0] : title),
      };
    },
  },
} satisfies Record<string, Service>;

export type WebFetchProviderName = keyof typeof WEB_FETCH_PROVIDERS;

const PROVIDER_NAMES = Object.keys(WEB_FETCH_PROVIDERS).join(", ");

export function webFetchSetup(
  env: NodeJS.ProcessEnv = process.env,
): { service: Service; key: string } | { service: null } | { problem: string } {
  const name = env.WEB_FETCH_PROVIDER?.trim().toLowerCase();
  if (!name) return { service: null };
  if (!Object.hasOwn(WEB_FETCH_PROVIDERS, name)) {
    return { problem: `WEB_FETCH_PROVIDER=${name} is not one of ${PROVIDER_NAMES}.` };
  }
  const service: Service = WEB_FETCH_PROVIDERS[name as WebFetchProviderName];
  const key = env[service.keyEnv]?.trim();
  if (!key) return { problem: `WEB_FETCH_PROVIDER=${name} needs ${service.keyEnv}.` };
  return { service, key };
}

function statusHint(status: number, service: Service): string {
  if (status === 401 || status === 403) return ` Check ${service.keyEnv}.`;
  if (status === 402 || status === 429) return " Its rate limit or quota is used up.";
  return "";
}

export async function fetchWebPage(url: string, acceptImages = false): Promise<FetchedWebPage> {
  const setup = webFetchSetup();
  if ("problem" in setup) throw new Error(setup.problem);
  if (!setup.service) return fetchPage(url, acceptImages);
  const { service, key } = setup;
  const [endpoint, init] = service.request(url, key);
  const response = await fetch(endpoint, { ...init, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!response.ok) {
    void response.body?.cancel();
    throw new Error(`${service.name} answered HTTP ${response.status}.${statusHint(response.status, service)}`);
  }
  const fetched = service.read(await response.json(), url);
  if (fetched.page.html.length > MAX_PAGE_BYTES) {
    throw new Error(`The page is larger than ${Math.round(MAX_PAGE_BYTES / 1024 / 1024)} MB.`);
  }
  return fetched;
}
