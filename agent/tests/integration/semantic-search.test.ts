import assert from "node:assert/strict";
import { afterEach, beforeEach, it } from "node:test";
import { listDocuments } from "../../mcp-server/src/tools/backend/documents/store.ts";
import { holdPage } from "../../mcp-server/src/lib/page-store.ts";
import { logicalUrl } from "../helpers/logical-url.ts";
import { inspectWebpageHandler } from "../../mcp-server/src/tools/backend/inspect-webpage.ts";
import { webSearchHandler } from "../../mcp-server/src/tools/backend/web-search.ts";
import { makeRecallConversationTool } from "../../src/agent/tools/recall-conversation.ts";
import { makeSearchWidgetsTool } from "../../src/agent/tools/search-widgets.ts";
import { signScope, signUrl, webSearchProofInput } from "../../src/lib/scope.ts";

const scope = "test-user:semantic-search";
const secret = "semantic-search-test-secret";
const query = "how many people work here";
const answer = "Employee headcount fell to 314.";
const options = { toolCallId: "test", messages: [] };
const original = process.env;

beforeEach(() => {
  process.env = { ...original, AGENT_SCOPE_SECRET: secret, AGENT_RERANK_MODEL: "nvidia:test/rerank", NVIDIA_API_KEY: "test-only" };
  delete process.env.AGENT_IMAGE_EMBED_MODEL;
  delete process.env.AGENT_EMBED_MODEL;
});
afterEach(() => { process.env = original; });

function rank(body: RequestInit["body"]): Response {
  const { passages } = JSON.parse(String(body)) as { passages: { text: string }[] };
  return Response.json({ rankings: passages.map(({ text }, index) => ({ index, logit: text.includes("headcount") ? 1 : 0 })) });
}

it("retrieves the relevant part of a long earlier answer for a paraphrase, preserving literal and numbered reads", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => rank(init.body));
  const recall = makeRecallConversationTool([
    { number: 1, source: 0, role: "assistant", text: "Shipments reached a record." },
    { number: 2, source: 1, role: "assistant", text: "Quarterly expenses. ".repeat(200) + answer },
  ], scope);
  const found = await recall.execute!({ query }, options);
  assert.equal(typeof found, "string");
  assert.match(String(found).split("\n\n")[1], /#2 assistant: .*headcount fell to 314/);
  assert.ok(String(found).length < 1200);
  assert.ok(fetch.mock.callCount() > 0);
  const prior = fetch.mock.callCount();
  assert.match(String(await recall.execute!({ from: 1 }, options)), /#1 assistant: Shipments/);
  assert.match(String(await recall.execute!({ last: 1 }, options)), /#2 assistant:/);
  assert.equal(fetch.mock.callCount(), prior);
  assert.match(String(await recall.execute!({ query: "314" }, options)).split("\n\n")[1], /#2 assistant: .*314/);
});

it("discovers a widget by function and retains exact UUID and browse order", async t => {
  const fetch = t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => rank(init.body));
  const search = makeSearchWidgetsTool([
    { tier: "primary", widget: { uuid: "a", widget_id: "warehouse", name: "Warehouse", origin: "test", description: "Shipments", params: [] } },
    { tier: "extra", widget: { uuid: "b", widget_id: "hr", name: "Workforce", origin: "test", description: "Employment glossary. ".repeat(250) + "Employee headcount", params: [] } },
  ], undefined, scope);
  const run = async (query: string) => {
    const result = await search.execute!({ query }, options);
    assert.ok("matches" in result);
    return result.matches[0].uuid;
  };
  assert.equal(await run(query), "b");
  assert.ok(fetch.mock.callCount() > 0);
  const calls = fetch.mock.callCount();
  assert.equal(await run("a"), "a");
  assert.equal(await run(""), "a");
  assert.equal(fetch.mock.callCount(), calls);
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  assert.equal(await run("Shipments"), "a");
});

it("finds a passage on a held page with its original offset and never returns the caller's address", async t => {
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => rank(init.body));
  const markdown = "Quarterly expenses. ".repeat(3100) + answer;
  const url = "https://example.org/report";
  holdPage(scope, { id: "page", url, requestedUrl: url, contentType: "text/plain", source: markdown, markdown, title: "Report", fetchedAt: Date.now() });
  const args = { page_id: "page", "x-agent-conversation-id": scope };
  const input = query + " https://untrusted.example/never";
  const text = (await inspectWebpageHandler({ ...args, view: "search", query: input, limit: 1 })).content[0].text;
  assert.ok(text.includes(answer));
  assert.ok(!text.includes("untrusted.example"));
  assert.ok(text.length < 850);
  const offset = Number(text.match(/^\[at (\d+)\]/)?.[1]);
  assert.ok(offset > 0);
  assert.ok(markdown.slice(offset).startsWith(text.replace(/^\[at \d+\] /, "")));
  assert.match((await inspectWebpageHandler({ ...args, view: "search", query, "x-agent-conversation-id": "other" })).content[0].text, /not held/);
  t.mock.method(globalThis, "fetch", async () => new Response(null, { status: 503 }));
  assert.match((await inspectWebpageHandler({ ...args, view: "search", query: "latest headcount", limit: 1 })).content[0].text, /headcount/);
});

it("reranks signed web results before limiting and cites only the selected result", async t => {
  process.env.WEB_SEARCH_PROVIDER = "brave";
  process.env.BRAVE_SEARCH_API_KEY = "test-only";
  const results = ["Shipments", "Employee headcount"].map((label, i) => ({
    title: label, url: `https://example.org/${i}`, description: `${label} report`,
  }));
  const counts: string[] = [];
  let calls = 0;
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    if (url.startsWith("https://api.search.brave.com/")) {
      counts.push(new URL(url).searchParams.get("count") ?? "");
      return Response.json({ web: { results } });
    }
    calls++;
    return rank(init.body);
  });
  const args = { query, max_results: 1, "x-agent-search-scope": scope, "x-agent-search-sig": signScope(secret, webSearchProofInput(scope, query)) };
  const { content } = await webSearchHandler(args);
  assert.match(content[0].text, /Employee headcount/);
  assert.equal(content.length, 2);
  assert.equal(JSON.parse(content[1].text).citation.url, "https://example.org/1");
  assert.equal(calls, 1);
  for (const altered of [{ query: "changed" }, { "x-agent-search-scope": "other" }, { "x-agent-search-sig": signScope(secret, scope) }]) {
    assert.match((await webSearchHandler({ ...args, ...altered })).content[0].text, /Shipments/);
  }
  assert.equal(calls, 1);
  assert.deepEqual(counts, ["20", "1", "1", "1"]);
});

it("uses text embeddings for recall across questions and reuses only the current chat's passage vectors", async t => {
  delete process.env.AGENT_RERANK_MODEL;
  process.env.AGENT_EMBED_MODEL = "nvidia:test/embeddings";
  const requests: { input_type: string; input: string[] }[] = [];
  t.mock.method(globalThis, "fetch", async (_url: unknown, init: RequestInit) => {
    const body = JSON.parse(String(init.body)) as { input_type: string; input: string[] };
    requests.push(body);
    return Response.json({
      data: body.input.map((text, index) => ({ index, embedding: body.input_type === "query" || text.includes("headcount") ? [1, 0] : [0, 1] })),
    });
  });
  const entries = [
    { number: 1, source: 0, role: "assistant" as const, text: answer },
    { number: 2, source: 1, role: "assistant" as const, text: "Shipments peaked." },
  ];
  const recall = makeRecallConversationTool(entries, scope);
  for (const question of [query, "size of staff"]) {
    const found = await recall.execute!({ query: question }, options);
    assert.match(String(found).split("\n\n")[1], /#1 assistant: Employee headcount/);
  }
  assert.equal(requests.filter(request => request.input_type === "passage").length, 1);
  assert.equal(requests.filter(request => request.input_type === "query").length, 2);
  await makeRecallConversationTool(entries, "other-user:semantic-search").execute!({ query }, options);
  assert.equal(requests.filter(request => request.input_type === "passage").length, 2);
});

it("indexes a held page's inline figures and reuses the visual evidence across questions", async t => {
  Object.assign(process.env, {
    AGENT_VISION_MODEL: "nvidia:test/visual", AGENT_IMAGE_EMBED_MODEL: "nvidia:test/image", AGENT_EMBED_MODEL: "nvidia:test/text",
  });
  const source = `<html><body><figure><svg width="120" height="65"><rect width="32" height="50" fill="green"/></svg>
    <figcaption>Workforce report</figcaption></figure><figure><img alt="Payment invoice"
    src="data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+jRdwAAAAASUVORK5CYII="/></figure>
    <img src="https://assets.example/remote.png"/></body></html>`;
  const url = "https://example.org/figures";
  holdPage(scope, { id: "figures", url, requestedUrl: url, title: "Annual review", source, markdown: "", contentType: "text/html", fetchedAt: Date.now() });
  const { fetchWebpageHandler } = await import("../../mcp-server/src/tools/backend/fetch-webpage.ts");
  const imageUrl = "https://example.org/direct.png";
  const png = source.match(/src="data:image\/png;base64,([^"]+)"/)![1];
  let visions = 0;
  let images = 0;
  let passageBatches = 0;
  const requested = new Set<string>();
  t.mock.method(globalThis, "fetch", async (url: string, init: RequestInit) => {
    const target = logicalUrl(url, init);
    requested.add(target);
    if (target === imageUrl) return new Response(Buffer.from(png, "base64"), { headers: { "Content-Type": "image/png" } });
    const body = JSON.parse(String(init.body));
    if (String(url).endsWith("/chat/completions")) {
      visions++;
      const parts = body.messages[1].content;
      assert.match(parts[1].image_url.url, /^data:image\/png;base64,/);
      assert.ok(!parts[0].text.includes(query));
      return Response.json({
        id: "test", model: "test/visual", created: 1, object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: parts[0].text.includes("Source figure 1.") ? answer : "Payment released." }, finish_reason: "stop" }],
      });
    }
    if (String(url).endsWith("/embeddings")) {
      if (body.modality === "image") images++;
      if (body.model === "test/text" && body.input_type === "passage") passageBatches++;
      return Response.json({ data: body.input.map((text: string, index: number) =>
        ({ index, embedding: body.input_type === "query" || text.includes("headcount") ? [1, 0] : [0, 1] })) });
    }
    if (String(url).endsWith("/reranking")) return rank(init.body);
    throw new Error("Unexpected network request");
  });
  const args = { page_id: "figures", view: "visual" as const, "x-agent-conversation-id": scope };
  const browse = await inspectWebpageHandler(args);
  assert.ok(browse.content.some(item => item.text.includes(answer) && item.text.includes("Payment released.")), JSON.stringify(browse.content));
  assert.ok(browse.content.some(item => item.text.includes("Workforce report")));
  assert.equal(visions, 2);
  assert.equal(images, 2);
  assert.ok(passageBatches > 0);
  const uploads = listDocuments(scope);
  assert.deepEqual(uploads, []);
  const initialPassages = passageBatches;
  for (const question of [query, "number of staff"]) {
    const found = await inspectWebpageHandler({ ...args, query: question, limit: 1 });
    assert.match(found.content[0].text, /\[Figure 1\].*headcount fell to 314/);
    assert.equal(JSON.parse(found.content[1].text).citation.url, url);
    assert.ok(!JSON.stringify(found).includes("base64"));
  }
  assert.equal(visions, 2);
  assert.equal(images, 2);
  assert.equal(passageBatches, initialPassages);
  const signed = { "x-agent-conversation-id": scope, "x-agent-scope-sig": signScope(secret, scope) };
  const denied = await fetchWebpageHandler({ url: imageUrl, ...signed });
  assert.match(denied.content[0].text, /was not fetched/);
  const overview = await fetchWebpageHandler({ url: imageUrl, ...signed, "x-agent-url-sig": signUrl(secret, imageUrl) });
  const page_id = overview.content[0].text.match(/page_id: (p-\w+)/)?.[1];
  assert.ok(page_id);
  const direct = await inspectWebpageHandler({ ...args, page_id, query, limit: 1 });
  assert.match(direct.content[0].text, /headcount fell to 314/);
  assert.equal(JSON.parse(direct.content[1].text).citation.url, imageUrl);
  const raw = await inspectWebpageHandler({ ...args, page_id, view: "raw" });
  assert.ok(!JSON.stringify(raw).includes(png));
  assert.equal(visions, 3);
  assert.equal(images, 3);
  assert.deepEqual([...requested].filter(url => !url.startsWith("https://integrate.api.nvidia.com/") && !url.startsWith("https://ai.api.nvidia.com/")), [imageUrl]);
});
