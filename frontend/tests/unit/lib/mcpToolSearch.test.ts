import { describe, expect, it } from "vitest";
import {
  isOfServer,
  mcpServerName,
  mcpToolEntries,
  oneLine,
  sanitizeMcpToolName,
  searchMcpTools,
} from "~/lib/mcpToolSearch";

const entries = mcpToolEntries([
  {
    server_id: "1",
    name: "Exa_web_search",
    tool_name: "web_search",
    server_name: "Exa",
    description: "Search the web for pages",
  },
  {
    server_id: "1",
    name: "Exa_fetch_page",
    tool_name: "fetch_page",
    server_name: "Exa",
    description: "Fetch a page and return its text; useful after a search",
  },
  {
    server_id: "2",
    name: "Filings_search_filings",
    tool_name: "search_filings",
    server_name: "Filings",
    description: "Find SEC filings",
    read_only: true,
  },
  {
    server_id: "2",
    name: "Filings_search_filings",
    tool_name: "search_filings",
    server_name: "Filings",
    description: "Duplicate",
  },
]);

describe("mcpToolSearch", () => {
  it("makes names function names and keeps one entry per name of a server", () => {
    expect(sanitizeMcpToolName("Parallel AI_web-fetch!")).toBe("Parallel_AI_web_fetch");
    expect(entries).toHaveLength(3);
    expect(entries[2]).toMatchObject({
      ownName: "search_filings",
      readOnly: true,
      description: "Find SEC filings",
    });
  });

  it("ranks a word in the tool's name above the same word in a description", () => {
    expect(searchMcpTools(entries, "search").map((entry) => entry.ownName)).toEqual([
      "web_search",
      "search_filings",
      "fetch_page",
    ]);
  });

  it("finds a tool first by its whole name", () => {
    expect(searchMcpTools(entries, "fetch_page")[0].ownName).toBe("fetch_page");
    expect(searchMcpTools(entries, "Exa_fetch_page")[0].ownName).toBe("fetch_page");
  });

  it("ignores stop words and returns nothing for words no tool has", () => {
    expect(searchMcpTools(entries, "the of a")).toHaveLength(3);
    expect(searchMcpTools(entries, "weather")).toEqual([]);
  });

  it("matches a server by id or by name in any case", () => {
    expect(
      searchMcpTools(entries, "", "filings").map((entry) => entry.ownName),
    ).toEqual(["search_filings"]);
    expect(isOfServer(entries[0], "1")).toBe(true);
    expect(isOfServer(entries[0], "EXA")).toBe(true);
    expect(isOfServer(entries[0], "2")).toBe(false);
  });

  it("names a server by its name, else a readable id", () => {
    expect(mcpServerName("123", undefined)).toBe("MCP server");
    expect(mcpServerName("weather", undefined)).toBe("weather");
    expect(mcpServerName("123", " Exa ")).toBe("Exa");
  });

  it("cuts a description to one line", () => {
    expect(oneLine("a\n  b   c", 10)).toBe("a b c");
    expect(oneLine("abcdef", 3)).toBe("abc...");
  });
});
