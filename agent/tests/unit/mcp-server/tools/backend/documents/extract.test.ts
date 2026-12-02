import { describe, it } from "node:test";
import { expect } from "expect";
import { extractDocument } from "../../../../../../mcp-server/src/tools/backend/documents/extract.ts";
import { renderPdfPages } from "../../../../../../mcp-server/src/tools/backend/documents/pdf-visuals.ts";
import { makePdf } from "../../../../../helpers/make-pdf.ts";
import { decode } from "jpeg-js";

function utf8(s: string): Uint8Array {
  return new TextEncoder().encode(s);
}

describe("extractDocument — text + markdown", () => {
  it("decodes utf-8 txt to a single page", async () => {
    const result = await extractDocument("txt", utf8("hello world\nhow are you"));
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0].text).toContain("hello world");
    expect(result.pages[0].page).toBeUndefined();
    expect(result.totalChars).toBe("hello world\nhow are you".length);
  });

  it("decodes md identically (we don't parse markdown — it stays as text)", async () => {
    const md = "# Header\n\n* item 1\n* item 2";
    const result = await extractDocument("md", utf8(md));
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0].text).toBe(md);
  });

  it("rejects unknown formats with a clear error", async () => {
    // @ts-expect-error
    await expect(extractDocument("xls", new Uint8Array())).rejects.toThrow(
      /Unsupported document format/,
    );
  });
});

describe("extractDocument — html", () => {
  it("strips tags and returns body text", async () => {
    const html =
      "<html><head><title>Hi</title></head><body><p>Hello <b>world</b></p></body></html>";
    const result = await extractDocument("html", utf8(html));
    expect(result.pages).toHaveLength(1);
    expect(result.pages[0].text).toContain("Hello world");
    expect(result.pages[0].text).not.toContain("<p>");
  });

  it("removes script and style nodes from extracted text", async () => {
    const html =
      "<html><body><script>alert(1)</script><style>.x{}</style><p>Visible</p></body></html>";
    const result = await extractDocument("html", utf8(html));
    expect(result.pages[0].text).toContain("Visible");
    expect(result.pages[0].text).not.toContain("alert(1)");
    expect(result.pages[0].text).not.toContain(".x{}");
  });
});

describe("PDF visual extraction", () => {
  const bars = "1 0 0 rg 80 200 80 100 re f 0 0 1 rg 200 200 80 250 re f";
  const pixels = Array.from({ length: 400 }, (_, i) => {
    const x = i % 20;
    const y = Math.floor(i / 20);
    if (x >= 3 && x < 8 && y >= 10) return "ff0000";
    if (x >= 11 && x < 16 && y >= 3) return "0000ff";
    return "ffffff";
  }).join("");
  const image = `q 300 0 0 300 100 200 cm BI /W 20 /H 20 /CS /RGB /BPC 8 /F /AHx ID ${pixels}> EI Q`;
  const report = () => makePdf([
    "Net sales in USD millions.",
    { text: "Figure 2. Quarterly sales", graphics: bars },
    { text: "", graphics: image },
    "Source: audited quarterly statements.",
    "",
  ]);

  it("finds both kinds of chart while keeping native passages searchable with vision disabled", async () => {
    const result = await extractDocument("pdf", report());
    expect(result.visualCandidates?.map(candidate => candidate.page)).toEqual([2, 3]);
    expect(result.failedVisualPages).toEqual([]);
    expect(result.pages.map(p => [p.page, p.text])).toEqual([
      [1, "Net sales in USD millions."], [2, "Figure 2. Quarterly sales"],
      [3, ""], [4, "Source: audited quarterly statements."], [5, ""],
    ]);
  });

  it("rasterizes vector bars and a scanned chart on their original pages and labels neighboring context", async () => {
    const pdf = report();
    const { visualCandidates = [] } = await extractDocument("pdf", pdf);
    const { visualPages, failedVisualPages } = await renderPdfPages(pdf, visualCandidates);
    expect(failedVisualPages).toEqual([]);
    expect(visualPages.map(p => p.page)).toEqual([2, 3]);
    expect(visualPages[0].context).toContain("Previous page 1: Net sales in USD millions.");
    expect(visualPages[0].context).toContain("Page 2: Figure 2. Quarterly sales");
    expect(visualPages[1].context).toContain("Next page 4: Source: audited quarterly statements.");
    for (const item of visualPages) {
      const bytes = Buffer.from(item.imageBase64, "base64");
      expect(item.mediaType).toBe("image/jpeg");
      const { width, height, data } = decode(bytes);
      expect(Math.max(width, height)).toBeLessThanOrEqual(1_800);
      const rgb = (x: number, y: number) => {
        const offset = (Math.floor((1 - y / 792) * height) * width + Math.floor(x / 612 * width)) * 4;
        return Array.from(data.subarray(offset, offset + 3));
      };
      const red = rgb(item.page === 2 ? 120 : 180, 240);
      const blue = rgb(item.page === 2 ? 240 : 300, 390);
      expect(red[0]).toBeGreaterThan(230);
      expect(red[2]).toBeLessThan(20);
      expect(blue[2]).toBeGreaterThan(230);
      expect(blue[0]).toBeLessThan(20);
    }
  });

  it("discovers every visual page and renders the final chart independently of earlier batches", async () => {
    const decoration = { text: "Financial review", graphics: "1 0 0 rg 20 750 12 6 re f" };
    const pdf = makePdf([...Array.from({ length: 15 }, () => decoration), { text: "Chart B", graphics: bars }]);
    const { visualCandidates = [] } = await extractDocument("pdf", pdf);
    expect(visualCandidates.map(p => p.page)).toEqual(Array.from({ length: 16 }, (_, i) => i + 1));
    const last = await renderPdfPages(pdf, visualCandidates.slice(14));
    expect(last.visualPages.map(p => p.page)).toEqual([15, 16]);
    expect(last.visualPages[1].context).toContain("Page 16: Chart B");
  });

  it("keeps a detailed scanned page when its JPEG exceeds 175000 bytes", async () => {
    const edge = 400;
    const raster = Buffer.alloc(edge * edge * 3);
    let seed = 42;
    for (let i = 0; i < raster.length; i++) {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      raster[i] = seed >>> 24;
    }
    const graphics = `q 612 0 0 792 0 0 cm BI /W ${edge} /H ${edge} /CS /RGB /BPC 8 /F /AHx ID ${raster.toString("hex")}> EI Q`;
    const pdf = makePdf([{ text: "", graphics }]);
    const { visualCandidates = [] } = await extractDocument("pdf", pdf);
    const { visualPages, failedVisualPages } = await renderPdfPages(pdf, visualCandidates);
    expect(failedVisualPages).toEqual([]);
    expect(visualPages.map(page => page.page)).toEqual([1]);
    expect(Buffer.byteLength(visualPages[0].imageBase64, "base64")).toBeGreaterThan(175_000);
  });
});
