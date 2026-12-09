import { beforeEach, describe, expect, it, vi } from "vitest";

const mockDeleteApiSource = vi.fn();

vi.mock("~/api/auth.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/api/auth.api")>()),
  deleteApiSource: (...args: unknown[]) => mockDeleteApiSource(...args),
}));

vi.mock("sonner", () => ({
  toast: { warning: vi.fn(), success: vi.fn(), error: vi.fn() },
}));

import { type Source, useBackendConnectorStore } from "~/lib/state/backendConnector";
import { useMcpToolsStore } from "~/lib/state/mcpTools";

const source: Source = {
  id: "source-1",
  uuid: "source-1",
  name: "Test Backend",
  url: "https://test-backend.com",
  endpointHeaders: [],
};

describe("useBackendConnectorStore deleteApiSource", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useBackendConnectorStore.setState({ apiSources: [source] });
    useMcpToolsStore.setState({
      servers: [
        {
          id: "declared",
          name: "Declared",
          url: "https://test-backend.com/mcp",
          enabled: true,
          tools: [],
          sourceId: "source-1",
        },
      ],
      mcpConnectionRegistry: {},
    });
  });

  it("removes the backend and its MCP servers once the API deletes it", async () => {
    mockDeleteApiSource.mockResolvedValue({ status: 200 });

    const removed = await useBackendConnectorStore
      .getState()
      .deleteApiSource({ id: "source-1" });

    expect(removed).toBe(true);
    expect(mockDeleteApiSource).toHaveBeenCalledWith("source-1");
    expect(useBackendConnectorStore.getState().apiSources).toEqual([]);
    expect(useMcpToolsStore.getState().servers).toEqual([]);
  });

  it("keeps the backend and its MCP servers when the API refuses", async () => {
    mockDeleteApiSource.mockResolvedValue({ status: 403 });

    const removed = await useBackendConnectorStore
      .getState()
      .deleteApiSource({ id: "source-1" });

    expect(removed).toBe(false);
    expect(useBackendConnectorStore.getState().apiSources).toHaveLength(1);
    expect(useMcpToolsStore.getState().servers).toHaveLength(1);
  });
});
