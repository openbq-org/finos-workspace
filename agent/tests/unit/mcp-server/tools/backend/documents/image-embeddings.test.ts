import { afterEach, beforeEach, describe, it } from "node:test";
import { expect } from "expect";
import { embedImageQuery } from "../../../../../../mcp-server/src/tools/backend/documents/image-embeddings.ts";
import { readAndChunkIsolated, documentExtractionProfile, documentVisionProfile } from "../../../../../../mcp-server/src/tools/backend/documents/ingest.ts";
import { documentCheckpoint } from "../../../../../../mcp-server/src/tools/backend/documents/document-index.ts";
import { makePdf } from "../../../../../helpers/make-pdf.ts";

const keys = ["NVIDIA_API_KEY", "AGENT_VISION_MODEL", "AGENT_IMAGE_EMBED_MODEL"] as const;
const originalEnv = new Map(keys.map(key => [key, process.env[key]]));
const originalFetch = globalThis.fetch;
const model = "nvidia/nemotron-3.5-embed-1b";
const graphic = { text: "", graphics: "0 0.3 1 rg 100 200 100 180 re f" };

beforeEach(() => {
  process.env.NVIDIA_API_KEY = "test-only";
  delete process.env.AGENT_VISION_MODEL;
  process.env.AGENT_IMAGE_EMBED_MODEL = "nvidia:" + model;
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  for (const [key, value] of originalEnv) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("direct PDF image vectors", () => {
  it("embeds page pixels through the last page without OCR and reuses completed page vectors", async () => {
    const calls: { input_type: string; modality: string; model: string; truncate: string; input: string[] }[] = [];
    globalThis.fetch = async (url, init) => {
      expect(String(url)).toBe("https://integrate.api.nvidia.com/v1/embeddings");
      const body = JSON.parse(String(init?.body));
      calls.push(body);
      return Response.json({ data: [{ index: 0, embedding: [0, 0.5, 0.5] }] });
    };
    const pages = Array.from({ length: 13 }, () => graphic);
    const source = { format: "pdf" as const, id: "images", base64: Buffer.from(makePdf(pages)).toString("base64") };
    const images = new Map<number, number[]>();
    const checkpoint = {
      getPages: async () => new Map(),
      setPage: async () => {},
      getPageEmbeddings: async () => new Map(images),
      embedPage: async (page: number, _profile: string, build: () => Promise<number[]>) => {
        const vector = await build();
        images.set(page, vector);
        return vector;
      },
    };
    const first = await readAndChunkIsolated(source, undefined, checkpoint);
    expect(first.chunks).toEqual([]);
    expect(first.pageEmbeddings?.map(p => p.page)).toEqual(pages.map((_, index) => index + 1));
    expect(first.pageEmbeddings?.at(-1)).toEqual({ page: 13, context: "", embedding: [0, 0.5, 0.5] });
    expect(JSON.stringify(first)).not.toContain("base64");
    expect(first.warnings).toBeUndefined();
    expect(calls).toHaveLength(13);
    expect(calls.every(c => c.modality === "image" && c.input_type === "passage" && c.model === model && c.truncate === "NONE")).toBe(true);
    expect(calls.every(c => c.input.length === 1 && c.input[0].startsWith("data:image/jpeg;base64,/9j/"))).toBe(true);

    const reused = await readAndChunkIsolated(source, undefined, checkpoint);
    expect(reused.pageEmbeddings).toEqual(first.pageEmbeddings);
    expect(calls).toHaveLength(13);
    await embedImageQuery("Which page shows a bar?");
    expect(calls.at(-1)).toMatchObject({ input_type: "query", modality: "text", truncate: "NONE", model, input: ["Which page shows a bar?"] });
  });

  it("reports a provider failure on the affected image and retains available native text", async () => {
    globalThis.fetch = async () => new Response(null, { status: 503 });
    const result = await readAndChunkIsolated({
      format: "pdf", id: "image", base64: Buffer.from(makePdf([{ ...graphic, text: "Chart caption" }])).toString("base64"),
    });
    expect(result.warnings).toContain("The image embedding provider could not index PDF pages 1.");
    expect(result.retryable).toBe(true);
    expect(result.chunks[0].text).toBe("Chart caption");
    expect(result.pageEmbeddings).toBeUndefined();
  });

  it("finishes a missing image vector without repeating a successful visual transcription", async () => {
    process.env.AGENT_VISION_MODEL = "nvidia:synthetic/vision";
    let transcriptionCalls = 0;
    let imageCalls = 0;
    globalThis.fetch = async (url) => {
      if (String(url).endsWith("/embeddings")) {
        imageCalls++;
        return imageCalls === 1 ? new Response(null, { status: 503 }) : Response.json({ data: [{ embedding: [1, 0] }] });
      }
      transcriptionCalls++;
      return Response.json({
        id: "test", model: "synthetic/vision", created: 1, object: "chat.completion",
        choices: [{ index: 0, message: { role: "assistant", content: "A blue bar marks the total." }, finish_reason: "stop" }],
      });
    };
    const bytes = Buffer.from(makePdf([graphic]));
    const input = { format: "pdf" as const, id: "retry", base64: bytes.toString("base64") };
    const checkpoint = documentCheckpoint("test:image-and-ocr", bytes, documentVisionProfile(), documentExtractionProfile("pdf"));
    const first = await readAndChunkIsolated(input, undefined, checkpoint);
    expect(first.chunks[0]).toMatchObject({ kind: "visual", page: 1 });
    expect(first.retryable).toBe(true);
    const second = await readAndChunkIsolated(input, undefined, checkpoint);
    expect(second.chunks).toEqual(first.chunks);
    expect(second.pageEmbeddings?.[0].embedding).toEqual([1, 0]);
    expect(second.warnings).toBeUndefined();
    expect(imageCalls).toBe(2);
    expect(transcriptionCalls).toBe(1);
  });

  it("invalidates PDF indexes when their image vector space changes", () => {
    const pdf = documentExtractionProfile("pdf");
    const txt = documentExtractionProfile("txt");
    process.env.AGENT_IMAGE_EMBED_MODEL = "nvidia:other-multimodal";
    expect(documentExtractionProfile("pdf")).not.toBe(pdf);
    expect(documentExtractionProfile("txt")).toBe(txt);
  });

  it("rejects missing, malformed, and zero vectors before they can affect search", async () => {
    for (const values of [[], [0, 0], [1, null], ["0.5", 1]]) {
      globalThis.fetch = async () => Response.json({ data: [{ embedding: values }] });
      await expect(embedImageQuery("chart")).rejects.toThrow("invalid vector");
    }
  });
});
