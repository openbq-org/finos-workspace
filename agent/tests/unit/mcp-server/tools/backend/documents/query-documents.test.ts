import { describe, it, beforeEach, afterEach } from "node:test";
import { expect } from "expect";
import { makePdf } from "../../../../../helpers/make-pdf.ts";
import { logicalUrl } from "../../../../../helpers/logical-url.ts";
import { APICallError } from "ai";
import { MockEmbeddingModelV3 } from "ai/test";
import { documentSearchAvailable, queryDocumentsHandler } from "../../../../../../mcp-server/src/tools/backend/documents/query-documents.ts";
import {
  _resetEmbeddingModel,
  _setEmbeddingModelForTest,
} from "../../../../../../mcp-server/src/tools/backend/documents/retrieve.ts";
import { _resetDocStoreState } from "../../../../../../mcp-server/src/tools/backend/documents/store.ts";

const VEC_FOO = [1, 0, 0, 0];
const VEC_BAR = [0, 1, 0, 0];

function utf8B64(s: string): string {
  return Buffer.from(new TextEncoder().encode(s)).toString("base64");
}

function makeFakeEmbed(): MockEmbeddingModelV3 {
  return new MockEmbeddingModelV3({
    doEmbed: async ({ values }) => ({
      embeddings: values.map((v) =>
        v.toLowerCase().includes("foo") ? VEC_FOO : VEC_BAR,
      ),
      warnings: [],
    }),
  });
}

beforeEach(() => {
  _resetDocStoreState();
  _setEmbeddingModelForTest(makeFakeEmbed());
});

afterEach(() => {
  _resetEmbeddingModel();
});

describe("queryDocumentsHandler — guards", () => {
  it("returns MISSING_CONVERSATION_ID error when decoration absent", async () => {
    const res = await queryDocumentsHandler({ query: "hello" });
    expect(res.content).toHaveLength(1);
    const parsed = JSON.parse(res.content[0].text);
    expect(parsed.$agent_kind).toBe("error");
    expect(parsed.error.code).toBe("MISSING_CONVERSATION_ID");
  });

  it("returns NO_DOCUMENTS_LOADED when conversation has no docs", async () => {
    const res = await queryDocumentsHandler({
      query: "anything",
      "x-agent-conversation-id": "c-empty",
    });
    expect(res.content).toHaveLength(1);
    const parsed = JSON.parse(res.content[0].text);
    expect(parsed.error.code).toBe("NO_DOCUMENTS_LOADED");
  });
});

describe("queryDocumentsHandler — happy path", () => {
  it("ingests new docs from decoration and returns ranked chunks + citations", async () => {
    const res = await queryDocumentsHandler({
      query: "tell me about foo",
      "x-agent-conversation-id": "c-1",
      "x-agent-documents": [
        {
          id: "d-1",
          name: "FooDoc.txt",
          format: "txt",
          content_b64: utf8B64(
            "Sentence about foo. Another sentence on foo. Conclusion on foo.",
          ),
        },
      ],
    });

    expect(res.content.length).toBeGreaterThanOrEqual(2);
    expect(res.content[0].text).toContain("Hit 1");
    expect(res.content[0].text).toContain("FooDoc.txt");
    const last = JSON.parse(res.content[res.content.length - 1].text);
    expect(last.$agent_kind).toBe("citation");
    expect(last.citation.type).toBe("document");
    expect(last.citation.title).toBe("FooDoc.txt");
  });

  it("filters by doc_ids when provided", async () => {
    await queryDocumentsHandler({
      query: "warmup",
      "x-agent-conversation-id": "c-2",
      "x-agent-documents": [
        {
          id: "doc-foo",
          name: "Foo.txt",
          format: "txt",
          content_b64: utf8B64("Content about foo. Another foo line."),
        },
        {
          id: "doc-bar",
          name: "Bar.txt",
          format: "txt",
          content_b64: utf8B64("Content about bar. Another bar line."),
        },
      ],
    });
    const filtered = await queryDocumentsHandler({
      query: "any topic",
      doc_ids: ["doc-foo"],
      "x-agent-conversation-id": "c-2",
    });
    const allText = filtered.content.map((c) => c.text).join("\n");
    expect(allText).toContain("Foo.txt");
    expect(allText).not.toContain("Bar.txt");
  });

  it("does not re-ingest docs already in the store", async () => {
    const embedded: string[] = [];
    _setEmbeddingModelForTest(new MockEmbeddingModelV3({
      doEmbed: async ({ values }) => {
        embedded.push(...values);
        return { embeddings: values.map(() => VEC_FOO), warnings: [] };
      },
    }));
    const decoration = [
      {
        id: "doc-foo",
        name: "Foo.txt",
        format: "txt" as const,
        content_b64: utf8B64("Content about foo."),
      },
    ];
    const r1 = await queryDocumentsHandler({
      query: "first call",
      "x-agent-conversation-id": "c-3",
      "x-agent-documents": decoration,
    });
    expect(r1.content.length).toBeGreaterThan(0);

    const r2 = await queryDocumentsHandler({
      query: "second call",
      "x-agent-conversation-id": "c-3",
      "x-agent-documents": decoration,
    });
    expect(r2.content.length).toBeGreaterThan(0);
    expect(r2.content[0].text).not.toContain("could not be ingested");
    expect(embedded).toEqual(["Content about foo.", "first call", "second call"]);
  });

  it("searches the updated bytes when a file is replaced under the same id", async () => {
    const search = (text: string) => queryDocumentsHandler({
      query: "latest figure",
      "x-agent-conversation-id": "c-replacement",
      "x-agent-documents": [{ id: "d", name: "forecast.txt", format: "txt", content_b64: utf8B64(text) }],
    });
    await search("Previous projection 170.");
    const updated = await search("Current projection 250.");
    expect(updated.content[0].text).toContain("Current projection 250.");
    expect(updated.content[0].text).not.toContain("170");
  });

  it("drops the old chat binding when the replacement cannot be read", async () => {
    const scope = { "x-agent-conversation-id": "c-unread-replacement" };
    await queryDocumentsHandler({
      ...scope, query: "index",
      "x-agent-documents": [{ id: "d", name: "old.txt", format: "txt", content_b64: utf8B64("Obsolete result") }],
    });
    const replaced = await queryDocumentsHandler({
      ...scope, query: "latest",
      "x-agent-documents": [{ id: "d", name: "new.pdf", format: "pdf", content_b64: utf8B64("invalid PDF") }],
    });
    expect(JSON.parse(replaced.content[0].text).error).toMatchObject({ code: "DOCUMENT_INGEST_FAILED", documentId: "d" });
    const followUp = await queryDocumentsHandler({ ...scope, query: "latest again" });
    expect(JSON.parse(followUp.content[0].text).error.code).toBe("NO_DOCUMENTS_LOADED");
  });
});

describe("queryDocumentsHandler — PDFs", () => {
  const pdfB64 = (pages: string[]) => Buffer.from(makePdf(pages)).toString("base64");
  const pageCitations = (res: Awaited<ReturnType<typeof queryDocumentsHandler>>) =>
    res.content
      .filter((c) => c.text.startsWith("{"))
      .map((c) => JSON.parse(c.text))
      .filter((c) => c.$agent_kind === "citation")
      .map((c) => c.citation);

  it("tags every hit with its page and cites the page the answer is on", async () => {
    const res = await queryDocumentsHandler({
      query: "foo",
      "x-agent-conversation-id": "c-pdf",
      "x-agent-documents": [
        {
          id: "w-1",
          name: "plan.pdf",
          format: "pdf",
          content_b64: pdfB64(["Intro about bar", "The budget is foo dollars", "Risks about bar"]),
        },
      ],
    });
    expect(res.content[0].text).toContain("plan.pdf p.2");
    const cites = pageCitations(res);
    expect(cites[0]).toMatchObject({ type: "document", id: "w-1", title: "plan.pdf", page: 2 });
  });

  it("reports every page it returned, with how well it matched", async () => {
    const res = await queryDocumentsHandler({
      query: "foo",
      "x-agent-conversation-id": "c-pdf-2",
      "x-agent-documents": [
        {
          id: "w-1",
          name: "plan.pdf",
          format: "pdf",
          content_b64: pdfB64(["bar one", "foo two", "bar three", "bar four"]),
        },
      ],
    });
    const cites = pageCitations(res);
    expect(cites.map((c) => c.page).sort()).toEqual([1, 2, 3, 4]);
    const best = cites.find((c) => c.page === 2);
    expect(best.score).toBeGreaterThan(cites.find((c) => c.page === 1).score);
  });

  it("reports a page once, however many passages of it matched", async () => {
    const res = await queryDocumentsHandler({
      query: "foo",
      "x-agent-conversation-id": "c-pdf-dup",
      "x-agent-documents": [
        { id: "w-1", name: "plan.pdf", format: "pdf", content_b64: pdfB64(["foo ".repeat(1500)]) },
      ],
    });
    expect(pageCitations(res).map((c) => c.page)).toEqual([1]);
  });

  it("reads a PDF that is shipped as a link, fetching it from where the link points", async () => {
    const real = globalThis.fetch;
    const asked: string[] = [];
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      asked.push(logicalUrl(url, init));
      return new Response(makePdf(["Nothing here", "The supplier delay is foo weeks"]), {
        status: 200,
        headers: { "content-type": "application/pdf" },
      });
    }) as unknown as typeof fetch;
    try {
      const res = await queryDocumentsHandler({
        query: "foo",
        "x-agent-conversation-id": "c-pdf-url",
        "x-agent-documents": [{ id: "w-2", name: "plan.pdf", format: "pdf", url: "https://files.example.com/plan.pdf?sig=1" }],
      });
      expect(asked).toEqual(["https://files.example.com/plan.pdf?sig=1"]);
      expect(res.content[0].text).toContain("plan.pdf p.2");
      expect(pageCitations(res)[0]).toMatchObject({ id: "w-2", page: 2 });
    } finally {
      globalThis.fetch = real;
    }
  });

  it("says a link that does not give the file could not be read, rather than answering from nothing", async () => {
    const real = globalThis.fetch;
    globalThis.fetch = (async () => new Response("denied", { status: 403 })) as unknown as typeof fetch;
    try {
      const res = await queryDocumentsHandler({
        query: "foo",
        "x-agent-conversation-id": "c-pdf-403",
        "x-agent-documents": [{ id: "w-3", name: "plan.pdf", format: "pdf", url: "https://files.example.com/plan.pdf" }],
      });
      const parsed = JSON.parse(res.content[0].text);
      expect(parsed.error.code).toBe("DOCUMENT_INGEST_FAILED");
      expect(parsed.error.message).toContain("plan.pdf");
      expect(parsed.error.message).toContain("403");
    } finally {
      globalThis.fetch = real;
    }
  });

  it("says a PDF that is only pictures has no text to search", async () => {
    const res = await queryDocumentsHandler({
      query: "foo",
      "x-agent-conversation-id": "c-pdf-scan",
      "x-agent-documents": [{ id: "w-4", name: "scan.pdf", format: "pdf", content_b64: pdfB64(["", ""]) }],
    });
    const parsed = JSON.parse(res.content[0].text);
    expect(parsed.error.code).toBe("DOCUMENT_INGEST_FAILED");
    expect(parsed.error.message).toContain("scan.pdf");
    expect(parsed.error.message).toContain("no text to search");
  });

  it("refuses a link to a private address", async () => {
    const res = await queryDocumentsHandler({
      query: "foo",
      "x-agent-conversation-id": "c-pdf-ssrf",
      "x-agent-documents": [{ id: "w-5", name: "plan.pdf", format: "pdf", url: "http://169.254.169.254/latest/meta-data" }],
    });
    expect(JSON.parse(res.content[0].text).error.code).toBe("DOCUMENT_INGEST_FAILED");
  });
});

describe("file search without a text encoder", () => {
  it("retrieves native text with vision alone and reuses it for a follow-up", async () => {
    _resetEmbeddingModel();
    const previous = process.env.AGENT_VISION_MODEL;
    process.env.AGENT_VISION_MODEL = "ollama:test-vision";
    try {
      expect(documentSearchAvailable()).toBe(true);
      const scope = { "x-agent-conversation-id": "vision-scope", query: "margin", top_k: 1 };
      const initial = await queryDocumentsHandler({ ...scope, "x-agent-documents": [
        { id: "first", name: "tax.txt", format: "txt", content_b64: utf8B64("The tax rate rose.") },
        { id: "second", name: "margin.txt", format: "txt", content_b64: utf8B64("Margin is 32%.") },
      ] });
      expect(initial.content[0].text).toContain("Margin is 32%");
      const followUp = await queryDocumentsHandler({ ...scope, query: "tax" });
      expect(followUp.content[0].text).toContain("tax rate");
    } finally {
      if (previous === undefined) delete process.env.AGENT_VISION_MODEL;
      else process.env.AGENT_VISION_MODEL = previous;
    }
  });

  it("reranks a late passage without word overlap when configured with a reranker alone", async () => {
    _resetEmbeddingModel();
    const before = { model: process.env.AGENT_RERANK_MODEL, key: process.env.NVIDIA_API_KEY, fetch: globalThis.fetch };
    process.env.AGENT_RERANK_MODEL = "nvidia:test/model";
    process.env.NVIDIA_API_KEY = "test";
    globalThis.fetch = async (_url, init) => {
      const { passages } = JSON.parse(String(init?.body)) as { passages: { text: string }[] };
      return Response.json({ rankings: passages.map(({ text }, index) => ({ index, logit: text.includes("Income") ? 1 : 0 })) });
    };
    try {
      expect(documentSearchAvailable()).toBe(true);
      const answer = await queryDocumentsHandler({ query: "earnings", top_k: 1, "x-agent-conversation-id": "rerank-scope",
        "x-agent-documents": [{ id: "r", name: "report.pdf", format: "pdf",
          content_b64: Buffer.from(makePdf(["Ops", "Supply", "Inventory", "Costs", "Sales", "Income is up."])).toString("base64") }],
      });
      expect(answer.content[0].text).toContain("report.pdf p.6");
    } finally {
      globalThis.fetch = before.fetch;
      if (before.model === undefined) delete process.env.AGENT_RERANK_MODEL;
      else process.env.AGENT_RERANK_MODEL = before.model;
      if (before.key === undefined) delete process.env.NVIDIA_API_KEY;
      else process.env.NVIDIA_API_KEY = before.key;
    }
  });
});

it("retains extracted evidence after a permanent text-encoder rejection and reuses it on follow-up", async () => {
  let calls = 0;
  _setEmbeddingModelForTest(new MockEmbeddingModelV3({
    doEmbed: async () => {
      calls++;
      throw new APICallError({ message: "Input rejected", url: "https://example.org/embeddings", statusCode: 422, requestBodyValues: {} });
    },
  }));
  const args = { "x-agent-conversation-id": "encoder-error", query: "water" };
  const res = await queryDocumentsHandler({ ...args, "x-agent-documents": [
    { id: "bill", name: "bill.txt", format: "txt", content_b64: utf8B64("Water costs 72 USD.") },
  ] });
  expect(res.content.map(item => item.text).join(" ")).toContain("Water costs 72 USD.");
  expect(res.content[0].text).toContain("word match");
  const follow = await queryDocumentsHandler(args);
  expect(follow.content.map(item => item.text).join(" ")).toContain("Water costs 72 USD.");
  expect(calls).toBe(1);
});
