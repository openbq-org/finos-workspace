import { afterEach, beforeEach, describe, it } from "node:test";
import { expect } from "expect";
import { documentExtractionProfile, readAndChunkIsolated } from "../../../../../../mcp-server/src/tools/backend/documents/ingest.ts";
import type { SavedVisualPage } from "../../../../../../mcp-server/src/tools/backend/documents/document-index.ts";
import { makePdf } from "../../../../../helpers/make-pdf.ts";

const VISION = "AGENT_VISION_MODEL";
const originalModel = process.env[VISION];
const originalKey = process.env.NVIDIA_API_KEY;
const originalFetch = globalThis.fetch;
const chart = { text: "Figure 2. Quarterly returns (percent).", graphics: "0.1 0.4 0.7 rg 100 120 40 100 re f 160 120 40 160 re f" };
const capture: { url: string; body: string }[] = [];
let failOnceOnPage = 0;
let text = "Figure 2. Quarterly returns (%). The second bar is higher; exact values are unlabeled.";
let finish = "stop";
let status = 200;

function ingest(pages: Parameters<typeof makePdf>[0], charge?: (count: number, chunks: number) => void) {
  return readAndChunkIsolated({ id: "plot", format: "pdf", base64: Buffer.from(makePdf(pages)).toString("base64") }, charge);
}

beforeEach(() => {
  process.env.NVIDIA_API_KEY = "test-only";
  process.env[VISION] = "nvidia:synthetic/vision";
  capture.length = 0;
  finish = "stop";
  status = 200;
  failOnceOnPage = 0;
  text = "Figure 2. Quarterly returns (%). The second bar is higher; exact values are unlabeled.";
  globalThis.fetch = async (url, init) => {
    const body = String(init?.body);
    capture.push({ url: String(url), body });
    if (failOnceOnPage && body.includes(`PDF page ${failOnceOnPage}.`)) {
      failOnceOnPage = 0;
      return Response.json({ error: { message: "overloaded" } }, { status: 503 });
    }
    return Response.json({
      id: "test", model: "synthetic/vision", created: 1, object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: text }, finish_reason: finish }],
    }, { status });
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  if (originalKey === undefined) delete process.env.NVIDIA_API_KEY;
  else process.env.NVIDIA_API_KEY = originalKey;
  if (originalModel === undefined) delete process.env[VISION];
  else process.env[VISION] = originalModel;
});

describe("visual PDF evidence", () => {
  it("sends only the selected page and its context, then indexes text with its page and unique passage ID", async () => {
    const result = await ingest(["Returns for the previous quarter.", chart], (count, native) => {
      expect(capture).toHaveLength(0);
      expect([count, native]).toEqual([1, 2]);
    });
    expect(capture).toHaveLength(1);
    expect(capture[0].url).toBe("https://integrate.api.nvidia.com/v1/chat/completions");
    const { model, messages } = JSON.parse(capture[0].body);
    expect(model).toBe("synthetic/vision");
    expect(messages[1].content).toEqual([
      { type: "text", text: expect.stringContaining("Returns for the previous quarter.") },
      { type: "image_url", image_url: { url: expect.stringMatching(/^data:image\/jpeg;base64,/) } },
    ]);
    expect(messages[1].content[0].text).toContain(chart.text);
    expect(messages[0].content).toContain("Give exact values only when printed");
    expect(result.chunks.at(-1)).toMatchObject({ id: "plot:2", index: 2, page: 2, text: expect.stringContaining("second bar is higher") });
    expect(result.warnings).toBeUndefined();
    expect(result).not.toHaveProperty("visualPages");
  });

  it("keeps complete native text and reports missing coverage when vision is disabled", async () => {
    const nativeProfile = documentExtractionProfile("docx");
    const visualProfile = documentExtractionProfile("pdf");
    delete process.env[VISION];
    expect(documentExtractionProfile("docx")).not.toBe(nativeProfile);
    expect(documentExtractionProfile("pdf")).not.toBe(visualProfile);
    const result = await ingest([chart]);
    expect(result.warnings?.join(" ")).toContain("Visual extraction is disabled");
    expect(result.chunks[0].text).toContain("Quarterly returns");
    expect(capture).toHaveLength(0);
    await expect(ingest([{ ...chart, text: "" }])).rejects.toThrow("AGENT_VISION_MODEL");
    expect(capture).toHaveLength(0);
  });

  it("can search a graphic without any native text and identifies partial output", async () => {
    finish = "length";
    const result = await ingest([{ ...chart, text: "" }]);
    expect(result.chunks).toHaveLength(1);
    expect(result.chunks[0]).toMatchObject({ page: 1, text: expect.stringContaining("second bar is higher") });
    expect(result.warnings?.join(" ")).toContain("output limit on PDF pages 1");
    expect(result.retryable).toBe(true);
    expect(capture).toHaveLength(2);
  });

  it("continues an incomplete provider response and indexes the end of a dense visual page", async () => {
    const baseFetch = globalThis.fetch;
    finish = "length";
    text = "Row with a printed reading. ".repeat(700);
    globalThis.fetch = async (url, init) => {
      if (capture.length) {
        finish = "stop";
        text = "Final row: 384 units.";
      }
      return baseFetch(url, init);
    };
    const result = await ingest([{ ...chart, text: "" }]);
    expect(capture).toHaveLength(2);
    expect(result.chunks.at(-1)?.text).toContain("Final row: 384 units.");
    expect(result.totalChars).toBeGreaterThan(16_000);
    expect(result.warnings).toBeUndefined();
  });

  it("resumes after cancellation using the saved outcome for each completed page", async () => {
    const controller = new AbortController();
    const pages = new Map<number, SavedVisualPage>();
    const checkpoint = {
      getPages: async () => new Map(pages),
      setPage: async (page: number, outcome: SavedVisualPage) => {
        pages.set(page, outcome);
        if (pages.size === 2) controller.abort();
      },
    };
    const input = { id: "resume", format: "pdf" as const, base64: Buffer.from(makePdf([chart, chart, chart])).toString("base64") };
    await expect(readAndChunkIsolated(input, undefined, checkpoint, controller.signal)).rejects.toThrow();
    expect(capture).toHaveLength(2);
    const result = await readAndChunkIsolated(input, undefined, checkpoint);
    expect(capture).toHaveLength(3);
    expect(capture[2].body).toContain("PDF page 3.");
    expect(result.chunks.map(chunk => chunk.page)).toEqual([1, 2, 3, 1, 2, 3]);
  });

  it("honors the user's allowance before the first request to the provider", async () => {
    await expect(ingest([chart], () => { throw new Error("quota exceeded"); })).rejects.toThrow("quota exceeded");
    expect(capture).toHaveLength(0);
  });

  it("keeps native passages on provider failure and marks them for a later retry", async () => {
    status = 503;
    const result = await ingest([chart]);
    expect(result.retryable).toBe(true);
    expect(result.warnings?.join(" ")).toContain("could not read PDF pages 1");
    expect(result.chunks).toHaveLength(1);
    expect(capture).toHaveLength(2);
  });

  it("charges and retries only the page with a transient failure", async () => {
    process.env[VISION] = "nvidia:nvidia/nemotron-3.5-super-vl-120b-a12b";
    failOnceOnPage = 1;
    const charges: number[] = [];
    const result = await ingest([chart, chart], (count) => { charges.push(count); });
    expect(charges).toEqual([2, 1]);
    expect(capture.filter(({ body }) => body.includes("PDF page 1."))).toHaveLength(2);
    expect(capture.filter(({ body }) => body.includes("PDF page 2."))).toHaveLength(1);
    expect(capture.every(({ body }) => JSON.parse(body).reasoning_effort === "none")).toBe(true);
    expect(result.warnings).toBeUndefined();
    expect(result.chunks.map(chunk => chunk.page)).toEqual([1, 2, 1, 2]);
  });

  it("preserves the other page when the hourly allowance prevents a retry", async () => {
    failOnceOnPage = 2;
    let charges = 0;
    const result = await ingest([chart, chart], (count) => {
      charges += count;
      if (charges > 2) throw new Error("quota exceeded");
    });
    expect(capture).toHaveLength(2);
    expect(result.retryable).toBe(true);
    expect(result.warnings?.join(" ")).toContain("allowance prevented a retry on PDF pages 2");
    expect(result.chunks.map(chunk => chunk.page)).toEqual([1, 2, 1]);
  });

  it("does not index an illegibility marker as extracted text", async () => {
    text = "UNREADABLE";
    await expect(ingest([{ ...chart, text: "" }])).rejects.toThrow("illegible content on PDF pages 1");
  });
});
