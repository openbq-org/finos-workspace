import { z } from "zod";
import { errorItem, sqliteTableItem, textItem, type ContentItem } from "../../lib/typed.ts";
import { viewPage, type FetchedPage } from "../../../../src/lib/html-page.ts";
import { findInText, readText, searchPassages } from "../../../../src/lib/page-text.ts";
import { rankCandidates } from "../../../../src/lib/semantic-ranking.ts";
import { getLogger } from "../../lib/logger.ts";
import { getPage, type HeldPage } from "../../lib/page-store.ts";
import { conversationIdSchema, scopeSigSchema } from "../../lib/scope-check.ts";

const logger = getLogger(["mcp", "inspect-webpage"]);

const VIEWS = ["text", "find", "search", "visual", "select", "links", "tables", "data", "raw"] as const;

const DEFAULT_CHARS = 6000;
const MAX_CHARS = 12_000;

export const inspectWebpageSchema = {
  page_id: z.string().describe("The page_id from the overview of a page held in this chat."),
  view: z
    .enum(VIEWS)
    .describe(
      "text: the page's readable text from an offset. find: exact occurrences of a phrase. search: passages relevant to a topic or question, with text offsets. " +
        "visual: inspect a fetched image or the inline figures and captions of an HTML page. select: the elements that a CSS selector names. links: the page's links. tables: its HTML tables (loaded as tables you can query with SQL). " +
        "data: JSON that the page embeds (JSON-LD, framework data), as a list, or one part by path. raw: the page's HTML source, from an offset or around a phrase.",
    ),
  selector: z
    .string()
    .optional()
    .describe("A CSS selector. For select, the elements to show; for text, find, search, links and tables, the part of the page to read."),
  query: z
    .string()
    .optional()
    .describe("search: a topic or question. visual: an optional question about the image or figures. find and raw: a literal phrase. links: only the links whose text or address contains it."),
  path: z.string().optional().describe("data: a path into one source, such as 0.props.items.2. Leave it out to list the sources."),
  offset: z
    .number()
    .int()
    .min(0)
    .optional()
    .describe("Where to start: a character for text and raw, an item (match, element, link, table) for the other views."),
  limit: z
    .number()
    .int()
    .min(1)
    .optional()
    .describe(`How much: characters for text, raw and data (default ${DEFAULT_CHARS}, at most ${MAX_CHARS}), items for the other views.`),
  "x-agent-conversation-id": conversationIdSchema,
  "x-agent-scope-sig": scopeSigSchema,
};

export const inspectWebpageDescription =
  "Read selected parts of a page held in this chat, by its page_id. Available views include " +
  "its text from an offset, exact phrase matches, passages on a topic, fetched images, inline figures, elements by CSS selector, links, tables, embedded JSON, or its HTML source. " +
  "Every view returns a bounded amount; use offset and limit to go on.";

type Args = z.infer<z.ZodObject<typeof inspectWebpageSchema>>;

const clampChars = (limit: number | undefined, fallback = DEFAULT_CHARS): number => Math.min(limit ?? fallback, MAX_CHARS);
const clampItems = (limit: number | undefined, fallback: number, max: number): number => Math.min(limit ?? fallback, max);

function asFetched(page: HeldPage): FetchedPage {
  return { html: page.source, url: page.url, contentType: page.contentType };
}

function findView(text: string, args: Args, where: string): string {
  const query = args.query?.trim();
  if (!query) return "Say what to look for (query).";
  const { total, counted, matches } = findInText(text, query, { skip: args.offset ?? 0, max: clampItems(args.limit, 8, 20) });
  if (total === 0) return `Nothing in ${where} contains that.`;
  if (matches.length === 0) return `${counted} matches in ${where}, none from ${(args.offset ?? 0) + 1}.`;
  const first = (args.offset ?? 0) + 1;
  return [
    `Matches ${first}–${first + matches.length - 1} of ${counted}, with their offsets in ${where}:`,
    ...matches.map((m) => `[at ${m.at}] ${m.snippet}`),
  ].join("\n");
}

function tableItems(result: { text: string; tables?: Array<{ name: string; rows: Record<string, string>[] }> }): ContentItem[] {
  return [textItem(result.text), ...(result.tables ?? []).map((t) => sqliteTableItem(t.name, t.rows))];
}

async function searchView(text: string, args: Args, signal?: AbortSignal): Promise<string> {
  const query = args.query?.trim();
  if (!query) return "Say what to look for (query).";
  const passages = searchPassages(text);
  const offset = args.offset ?? 0;
  const limit = clampItems(args.limit, 4, 12);
  if (offset >= passages.length) return "There are no more passages.";
  const ranking = await rankCandidates(query, passages.map(passage => passage.text), {
    scope: args["x-agent-conversation-id"], signal, rerankLimit: 48,
  });
  let indexes = ranking.indexes;
  if (!ranking.ranked) {
    const terms = new Set(query.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []);
    indexes = passages.map((passage, index) => {
      const words = passage.text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? [];
      return { index, hits: new Set(words.filter(word => terms.has(word))).size };
    }).filter(match => match.hits).sort((a, b) => b.hits - a.hits).map(match => match.index);
  }
  if (indexes.length === 0) return "No matching passages were found.";
  if (offset >= indexes.length) return "There are no more passages.";
  return indexes.slice(offset, offset + limit).map(index => {
    const passage = passages[index];
    return `[at ${passage.start}] ${passage.text}`;
  }).join("\n\n");
}

export async function inspectWebpageHandler(args: Args, context?: { mcpReq?: { signal?: AbortSignal } }): Promise<{ content: ContentItem[] }> {
  const signal = context?.mcpReq?.signal;
  const chat = args["x-agent-conversation-id"];
  const page = chat ? getPage(chat, args.page_id) : undefined;
  if (!chat || !page) {
    return {
      content: [
        textItem(
          "That page is not held. Use a page_id from an overview in this chat. Up to six pages are kept per chat for 30 minutes.",
        ),
      ],
    };
  }

  try {
    switch (args.view) {
      case "text": {
        if (!args.selector) return { content: [textItem(readText(page.markdown, args.offset ?? 0, clampChars(args.limit)))] };
        const region = await viewPage(asFetched(page), { view: "region", selector: args.selector }, logger);
        return { content: [textItem(region.markdown !== undefined ? readText(region.markdown, args.offset ?? 0, clampChars(args.limit)) : region.text)] };
      }

      case "find":
      case "search": {
        const read = (text: string, where: string) => args.view === "search" ? searchView(text, args, signal) : findView(text, args, where);
        if (!args.selector) return { content: [textItem(await read(page.markdown, "the text"))] };
        const region = await viewPage(asFetched(page), { view: "region", selector: args.selector }, logger);
        return { content: [textItem(region.markdown !== undefined ? await read(region.markdown, "that part of the page") : region.text)] };
      }

      case "visual": {
        const { inspectFigures } = await import("./web-figures.ts");
        return { content: await inspectFigures(page, chat, args.query, args.offset ?? 0, clampItems(args.limit, 4, 12), signal) };
      }

      case "raw": {
        if (args.query?.trim()) return { content: [textItem(findView(page.source, args, "the source"))] };
        return { content: [textItem(readText(page.source, args.offset ?? 0, clampChars(args.limit, 4000)))] };
      }

      case "select": {
        if (!args.selector) return { content: [textItem("Give a CSS selector (selector).")] };
        const result = await viewPage(
          asFetched(page),
          { view: "select", selector: args.selector, offset: args.offset ?? 0, limit: clampItems(args.limit, 20, 50) },
          logger,
        );
        return { content: [textItem(result.text)] };
      }

      case "links": {
        const result = await viewPage(
          asFetched(page),
          { view: "links", selector: args.selector, query: args.query, offset: args.offset ?? 0, limit: clampItems(args.limit, 40, 100) },
          logger,
        );
        return { content: [textItem(result.text)] };
      }

      case "tables": {
        const result = await viewPage(
          asFetched(page),
          { view: "tables", selector: args.selector, offset: args.offset ?? 0, limit: clampItems(args.limit, 3, 5), name: `web_${page.id.replace(/-/g, "")}` },
          logger,
        );
        const note = result.tables?.length ? "\nThese are loaded as tables: query them with execute_sql." : "";
        return { content: tableItems({ ...result, text: result.text + note }) };
      }

      case "data": {
        const result = await viewPage(asFetched(page), { view: "data", path: args.path, limit: clampChars(args.limit) }, logger);
        return { content: [textItem(result.text)] };
      }
    }
  } catch (e) {
    signal?.throwIfAborted();
    logger.warn("inspect_webpage failed: {error}", { error: e instanceof Error ? e.message : String(e) });
    return {
      content: [errorItem({ code: "PAGE_READ_FAILED", message: "The page could not be read that way (it may be too large or too deeply built).", retryable: false })],
    };
  }
}
