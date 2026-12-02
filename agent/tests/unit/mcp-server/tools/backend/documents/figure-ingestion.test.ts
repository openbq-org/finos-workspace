import { afterEach, beforeEach, describe, it } from "node:test";
import { expect } from "expect";
import { PNG } from "pngjs";
import { documentCheckpoint } from "../../../../../../mcp-server/src/tools/backend/documents/document-index.ts";
import { extractDocument } from "../../../../../../mcp-server/src/tools/backend/documents/extract.ts";
import { documentVisionProfile, readAndChunkIsolated } from "../../../../../../mcp-server/src/tools/backend/documents/ingest.ts";
import { makeZip } from "../../../../../helpers/make-zip.ts";

const png = "iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAEElEQVR4nGP8zwACTGCSAQANHQEDgslx/wAAAABJRU5ErkJggg==";
const animation = {
  gif: "R0lGODlhAgACAIEAAP8AAAAAAAAAAAAAACH/C05FVFNDQVBFMi4wAwEAAAAh+QQACgAAACwAAAAAAgACAAAIBgABCAQQEAAh+QQBCgABACwAAAAAAgACAIEAAP8AAAAAAAAAAAAIBgABCAQQEAA7",
  webp: "UklGRoQAAABXRUJQVlA4WAoAAAACAAAAAQAAAQAAQU5JTQYAAAAAAAAAAABBTk1GKAAAAAAAAAAAAAEAAAEAAGQAAAJWUDhMDwAAAC8BQAAABxD9j/4HIqL/AQBBTk1GKAAAAAAAAAAAAAEAAAEAAGQAAABWUDhMDwAAAC8BQAAABxDR//4HIqL/AQA=",
};
const imageUri = "data:image/png;base64," + png;
const originalFetch = globalThis.fetch;
const names = ["AGENT_VISION_MODEL", "AGENT_IMAGE_EMBED_MODEL", "NVIDIA_API_KEY"] as const;
const original = names.map(name => process.env[name]);
const calls: { image: string; prompt?: string }[] = [];

beforeEach(() => {
  process.env.AGENT_VISION_MODEL = "nvidia:unit/vision";
  process.env.AGENT_IMAGE_EMBED_MODEL = "nvidia:unit/images";
  process.env.NVIDIA_API_KEY = "unit";
  calls.length = 0;
  globalThis.fetch = async (url, init) => {
    const body = JSON.parse(String(init?.body));
    if (String(url).endsWith("/embeddings")) {
      calls.push({ image: body.input[0] });
      return Response.json({ data: [{ embedding: [1, 2] }] });
    }
    if (!String(url).endsWith("/chat/completions")) throw new Error("Unexpected request");
    const [text, image] = body.messages[1].content;
    calls.push({ image: image.image_url.url, prompt: text.text });
    return Response.json({
      id: "vision", model: "vision", created: 1, object: "chat.completion",
      choices: [{ index: 0, message: { role: "assistant", content: "Printed total 742 units." }, finish_reason: "stop" }],
    });
  };
});

afterEach(() => {
  globalThis.fetch = originalFetch;
  names.forEach((name, i) => {
    if (original[i] === undefined) delete process.env[name];
    else process.env[name] = original[i];
  });
});

describe("source figures", () => {
  it("retains captioned HTML images and rasterizes inline chart labels in an isolated process", async () => {
    const svg = '<svg width="80" height="20"><text x="0" y="16">Sales</text></svg>';
    const source = `<img src="https://example.org/tracker"><figure><img src="${imageUri}" alt="Bars"><figcaption>Annual report</figcaption></figure><figure>${svg}<figcaption>Revenue</figcaption></figure>`;
    const input = { id: "report", format: "html" as const, base64: Buffer.from(source).toString("base64") };
    const checkpoint = documentCheckpoint("figures", Buffer.from(source), documentVisionProfile("html"), "figure-test-index");
    const result = await readAndChunkIsolated(input, undefined, checkpoint);
    expect(result.warnings).toBeUndefined();
    expect(result.chunks.filter(c => c.kind === "visual").map(c => [c.figure, c.page])).toEqual([[1, undefined], [2, undefined]]);
    expect(result.chunks.map(c => c.text).join(" ")).not.toContain(png);
    expect(result.pageEmbeddings?.map(p => p.context)).toEqual([expect.stringContaining("Annual report"), expect.stringContaining("Revenue")]);
    expect(calls).toHaveLength(4);
    expect(calls.some(c => c.image === imageUri && c.prompt?.includes("Bars"))).toBe(true);
    const chart = calls.find(c => c.prompt?.includes("Source figure 2."))!;
    const raster = PNG.sync.read(Buffer.from(chart.image.split(",")[1], "base64"));
    expect(raster.width).toBe(80);
    expect(raster.data.some((byte, i) => i % 4 === 3 && byte > 0)).toBe(true);
    expect((await readAndChunkIsolated(input, undefined, checkpoint)).pageEmbeddings).toEqual(result.pageEmbeddings);
    expect(calls).toHaveLength(4);
  });

  it("retains Markdown figure labels without indexing an encoded image as text", async () => {
    const source = `# Schedule\n\n![Milestone][chart]\n\n[chart]: ${imageUri}\n\nThis is the revised schedule.\n`;
    const result = await readAndChunkIsolated({ id: "schedule", format: "md", base64: Buffer.from(source).toString("base64") });
    expect(result.chunks.map(c => c.text).join(" ")).toContain("Milestone");
    expect(result.chunks.map(c => c.text).join(" ")).not.toContain(png);
    expect(result.chunks.at(-1)).toMatchObject({ figure: 1, kind: "visual" });
    expect(calls).toHaveLength(2);
  });

  for (const format of ["gif", "webp"] as const) {
    it(`indexes every composited ${format} frame as a PNG with an independent source location`, async () => {
      const result = await readAndChunkIsolated({ id: format, format, base64: animation[format] });
      expect(result.warnings).toBeUndefined();
      expect(result.chunks.map(c => c.figure)).toEqual([1, 2]);
      expect(result.pageEmbeddings?.map(p => p.context)).toEqual(["Animation frame 1 of 2", "Animation frame 2 of 2"]);
      const imageCalls = calls.filter(c => !c.prompt);
      expect(imageCalls.map(c => c.image.slice(0, 22))).toEqual(["data:image/png;base64,", "data:image/png;base64,"]);
      expect(imageCalls.map(c => Array.from(PNG.sync.read(Buffer.from(c.image.split(",")[1], "base64")).data.subarray(0, 4))))
        .toEqual([[255, 0, 0, 255], [0, 0, 255, 255]]);
    });
  }

  it("rasterizes a standalone SVG without resolving external resources or executing its scripts", async () => {
    const source = '<svg xmlns="http://www.w3.org/2000/svg" width="120" height="30"><image href="https://outside.example/pixel"/><script>secretMarker()</script><text x="0" y="20">Annual sales</text></svg>';
    const result = await readAndChunkIsolated({ id: "figure", format: "svg", base64: Buffer.from(source).toString("base64") });
    expect(result.warnings).toBeUndefined();
    expect(result.chunks.at(-1)).toMatchObject({ figure: 1, kind: "visual" });
    expect(calls).toHaveLength(2);
    expect(calls.every(c => c.image.startsWith("data:image/png;base64,"))).toBe(true);
    expect(calls.find(c => c.prompt)?.prompt).not.toContain("secretMarker");
  });

  it("rejects a mismatched standalone image before sending it to a provider", async () => {
    await expect(readAndChunkIsolated({ id: "wrong", format: "jpeg", base64: png })).rejects.toThrow("declared format");
    expect(calls).toHaveLength(0);
  });
});

const chart = "<c:chartSpace><c:chart><c:title><a:t>Market share</a:t></c:title><c:barChart><c:ser><c:tx><c:v>Widgets</c:v></c:tx><c:cat><c:strRef><c:f>Sheet1!A2</c:f><c:strCache><c:pt idx='0'><c:v>Q4</c:v></c:pt></c:strCache></c:strRef></c:cat><c:val><c:numRef><c:numCache><c:pt idx='0'><c:v>42</c:v></c:pt></c:numCache></c:numRef></c:val></c:ser></c:barChart></c:chart></c:chartSpace>";
const rel = (entries: Record<string, string>) => "<Relationships>" + Object.entries(entries).map(([id, path]) => `<Relationship Id="${id}" Target="${path}"/>`).join("") + "</Relationships>";
const zipped = (files: Record<string, string | Buffer>) => makeZip(Object.entries(files).map(([name, data]) => ({ name, data: Buffer.from(data) })));

describe("Office figures and chart caches", () => {
  it("retains Word chart values, pictures, alt text, and their surrounding paragraphs", async () => {
    const word = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
    const file = zipped({
      "[Content_Types].xml": "<Types/>",
      "word/document.xml": `<w:document xmlns:w="${word}"><w:body><w:p><w:r><w:t>Quarterly review</w:t></w:r></w:p><w:p><w:r><w:drawing><wp:inline><wp:docPr descr="Units sold"/><a:blip r:embed="pic"/></wp:inline></w:drawing></w:r></w:p><w:p><w:r><w:drawing><wp:inline><c:chart r:id="chart"/></wp:inline></w:drawing></w:r></w:p></w:body></w:document>`,
      "word/_rels/document.xml.rels": rel({ pic: "media/pic.png", chart: "charts/chart.xml" }),
      "word/media/pic.png": Buffer.from(png, "base64"),
      "word/charts/chart.xml": chart,
    });
    const result = await extractDocument("docx", file);
    expect(result.failedVisualPages).toEqual([]);
    expect(result.visualCandidates?.[0].context).toContain("Units sold");
    expect(result.visualCandidates?.[0].context).toContain("Quarterly review");
    expect(result.pages.find(p => p.figure === 2)?.text).toContain("cat: Q4, val: 42");
  });

  it("indexes cell values across worksheets and ties charts and pictures to the drawing anchor", async () => {
    const file = zipped({
      "xl/workbook.xml": '<workbook><sheets><sheet name="Balances" r:id="A"/><sheet name="Sales" r:id="B"/></sheets></workbook>',
      "xl/_rels/workbook.xml.rels": rel({ A: "worksheets/one.xml", B: "worksheets/two.xml" }),
      "xl/worksheets/one.xml": '<worksheet><sheetData><row><c r="A1" t="inlineStr"><is><t>Opening balance</t></is></c></row></sheetData></worksheet>',
      "xl/worksheets/two.xml": '<worksheet><sheetData><row><c r="B2"><v>42</v></c></row></sheetData><drawing r:id="d"/></worksheet>',
      "xl/worksheets/_rels/two.xml.rels": rel({ d: "../drawings/drawing.xml" }),
      "xl/drawings/drawing.xml": '<x:wsDr><x:twoCellAnchor><x:from><x:row>1</x:row><x:col>3</x:col></x:from><a:blip r:embed="pic"/><c:chart r:id="chart"/></x:twoCellAnchor></x:wsDr>',
      "xl/drawings/_rels/drawing.xml.rels": rel({ pic: "../media/pic.png", chart: "../charts/chart.xml" }),
      "xl/media/pic.png": Buffer.from(png, "base64"),
      "xl/charts/chart.xml": chart,
    });
    const result = await extractDocument("xlsx", file);
    expect(result.pages.map(p => p.text)).toEqual([expect.stringContaining("A1 Opening balance"), expect.stringContaining("B2 42"), expect.stringContaining("Market share")]);
    expect(result.visualCandidates?.[0]).toMatchObject({ page: 1, context: "Worksheet Sales\nRow 2, column 4" });
    expect(result.pages[2]).toMatchObject({ figure: 2, text: expect.stringContaining("cat: Q4, val: 42") });
  });
});
