import { z } from "zod";
import { textItem, webCitationItem, type ContentItem } from "../../lib/typed.ts";
import { describePage } from "../../../../src/lib/html-page.ts";
import { renderOverview } from "../../../../src/lib/page-text.ts";
import { getLogger } from "../../lib/logger.ts";
import { fetchWebPage } from "../../lib/page-fetch.ts";
import { holdPage, pageIdFor } from "../../lib/page-store.ts";
import { conversationIdSchema, scopeProblem, scopeSigSchema } from "../../lib/scope-check.ts";
import { urlProblem, urlSigSchema } from "../../lib/url-check.ts";

import { visualSearchAvailable } from "./documents/query-documents.ts";

const logger = getLogger(["mcp", "fetch-webpage"]);

export const fetchWebpageSchema = {
  url: z.string().url().describe("The URL to fetch"),
  "x-agent-url-sig": urlSigSchema,
  "x-agent-conversation-id": conversationIdSchema,
  "x-agent-scope-sig": scopeSigSchema,
};

function hostOf(url: string): string {
  try {
    return new URL(url).hostname;
  } catch {
    return url;
  }
}

function chatToHold(args: { "x-agent-conversation-id"?: string; "x-agent-scope-sig"?: string }): string | null {
  if (scopeProblem(args) !== null) return null;
  return args["x-agent-conversation-id"] || null;
}

export async function fetchWebpageHandler(args: {
  url: string;
  "x-agent-url-sig"?: string;
  "x-agent-conversation-id"?: string;
  "x-agent-scope-sig"?: string;
}): Promise<{ content: ContentItem[] }> {
  const { url, "x-agent-url-sig": signature } = args;
  const problem = urlProblem(url, signature);
  if (problem) return { content: [textItem(problem)] };
  try {
    const chat = chatToHold(args);
    const { page, status, title: servedTitle } = await fetchWebPage(url, !!chat && visualSearchAvailable());
    const id = await pageIdFor(url);
    if (page.image && chat) {
      const title = new URL(page.url).pathname.split("/").filter(Boolean).at(-1) || hostOf(page.url);
      const held = holdPage(chat, {
        id, requestedUrl: url, url: page.url, title, contentType: page.contentType ?? "", image: page.image,
        source: "", markdown: "", fetchedAt: Date.now(),
      });
      return { content: [
        textItem(held ? `Image: ${title}. page_id: ${id}. Use inspect_webpage with view=visual and a question about the image.` : "The image exceeds this chat's page store capacity."),
        webCitationItem({ url, title }),
      ] };
    }
    const overview = await describePage(page, logger);
    const title = overview.title || servedTitle || hostOf(url);

    const held =
      chat !== null &&
      holdPage(chat, {
        id,
        requestedUrl: url,
        url: page.url,
        title,
        contentType: page.contentType ?? "",
        source: page.html,
        markdown: overview.markdown,
        fetchedAt: Date.now(),
      });

    const text = renderOverview({
      url,
      title,
      status,
      contentType: page.contentType ?? "",
      bytes: page.html.length,
      overview,
      pageId: held ? id : null,
      more: held
        ? (shown) =>
            `The overview ends at character ${shown}. If page inspection is available, use this page_id and offset to continue.`
        : () => "This is the start of the page; it is not held, so the rest cannot be read from here.",
    });
    return { content: [textItem(text), webCitationItem({ url, title })] };
  } catch (e) {
    const msg = e instanceof Error ? e.message : String(e);
    return { content: [textItem(`Failed to fetch ${url}: ${msg}`)] };
  }
}

export const fetchWebpageDescription =
  "Fetch a web page or a supported image URL. Returns an overview with the title, outline, contents and opening text, plus a page_id when the page is kept for this chat.";
