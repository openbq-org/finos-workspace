import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderHook, waitFor } from "@testing-library/react";
import { createElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getWorkspaceTools, putDisabledWorkspaceTools } from "~/api/workspaceTools.api";
import { useAuthStore } from "~/lib/state/auth";
import { type CopilotAccess, useCopilotAccessStore } from "~/lib/state/copilotAccess";
import { useMcpToolsStore } from "~/lib/state/mcpTools";
import {
  getWorkspaceAgentTools,
  resetWorkspaceAgentTools,
  setWorkspaceToolsDisabled,
  useWorkspaceToolsServer,
  WORKSPACE_SERVER_ID,
  workspaceToolName,
  workspaceToolsSwitchedOff,
} from "~/lib/state/workspaceTools";

vi.mock("~/api/workspaceTools.api", () => ({
  getWorkspaceTools: vi.fn(),
  putDisabledWorkspaceTools: vi.fn(),
}));

const URL = "http://localhost:8000/app/workspace-tools";
const SCHEMA = { type: "object", properties: { origin: { type: "string" } } };
const TOOLS = {
  url: URL,
  tools: [
    { name: "get_widget_data", description: "Fetch widget data.", inputSchema: SCHEMA },
    { name: "read_widget", description: null, inputSchema: { type: "object" } },
  ],
};

const signIn = (uuid: string | undefined) =>
  useAuthStore.setState({ user: uuid ? ({ uuid } as never) : null } as never);

beforeEach(() => {
  vi.mocked(getWorkspaceTools).mockReset();
  vi.mocked(getWorkspaceTools).mockResolvedValue(TOOLS);
  vi.mocked(putDisabledWorkspaceTools).mockReset();
  vi.mocked(putDisabledWorkspaceTools).mockResolvedValue(TOOLS);
  resetWorkspaceAgentTools();
  signIn("user-1");
});

afterEach(() => {
  signIn(undefined);
  resetWorkspaceAgentTools();
  useCopilotAccessStore.getState().setAccess(null);
  useMcpToolsStore.setState({ servers: [], mcpConnectionRegistry: {} });
});

describe("the name of a tool", () => {
  it("is the one the FINOS Workspace's server gives it, without the server's name in front", () => {
    expect(workspaceToolName("Workspace_get_widget_data")).toBe("get_widget_data");
    expect(workspaceToolName("get_widget_data")).toBe("get_widget_data");
    expect(workspaceToolName("Other_get_widget_data")).toBe("Other_get_widget_data");
  });
});

describe("the tools of the FINOS Workspace for an agent request", () => {
  it("are the tools the FINOS Workspace describes, as tools of its own server", async () => {
    expect(await getWorkspaceAgentTools()).toEqual([
      {
        server_id: WORKSPACE_SERVER_ID,
        name: "Workspace_get_widget_data",
        tool_name: "get_widget_data",
        description: "Fetch widget data.",
        url: URL,
        input_schema: SCHEMA,
      },
      {
        server_id: WORKSPACE_SERVER_ID,
        name: "Workspace_read_widget",
        tool_name: "read_widget",
        description: undefined,
        url: URL,
        input_schema: { type: "object" },
      },
    ]);
  });

  it("are not asked for without a signed-in user", async () => {
    signIn(undefined);
    expect(await getWorkspaceAgentTools()).toEqual([]);
    expect(getWorkspaceTools).not.toHaveBeenCalled();
  });

  it("are asked for once for a session, however many requests the agent gets", async () => {
    await getWorkspaceAgentTools();
    await getWorkspaceAgentTools();
    await Promise.all([getWorkspaceAgentTools(), getWorkspaceAgentTools()]);
    expect(getWorkspaceTools).toHaveBeenCalledTimes(1);
  });

  it("are asked for again by the next user", async () => {
    await getWorkspaceAgentTools();
    signIn("user-2");
    await getWorkspaceAgentTools();
    expect(getWorkspaceTools).toHaveBeenCalledTimes(2);
  });

  it("leave the agent without them when the FINOS Workspace cannot say, and the next request asks again", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.mocked(getWorkspaceTools).mockRejectedValueOnce(new Error("offline"));

    expect(await getWorkspaceAgentTools()).toEqual([]);
    expect((await getWorkspaceAgentTools()).map((t) => t.tool_name)).toEqual([
      "get_widget_data",
      "read_widget",
    ]);
    expect(getWorkspaceTools).toHaveBeenCalledTimes(2);
  });
});

describe("the tools the user switched off", () => {
  it("are left out of the agent request, as the API keeps them", async () => {
    vi.mocked(getWorkspaceTools).mockResolvedValue({
      ...TOOLS,
      disabled: ["read_widget"],
    });
    expect((await getWorkspaceAgentTools()).map((t) => t.tool_name)).toEqual([
      "get_widget_data",
    ]);
  });

  it("are left out at once, and saved once after the user stops changing them", async () => {
    await getWorkspaceAgentTools();
    vi.useFakeTimers();
    try {
      setWorkspaceToolsDisabled(["read_widget", "get_widget_data"], true);
      setWorkspaceToolsDisabled(["get_widget_data"], false);
      expect((await getWorkspaceAgentTools()).map((t) => t.tool_name)).toEqual([
        "get_widget_data",
      ]);
      expect(putDisabledWorkspaceTools).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1000);
    } finally {
      vi.useRealTimers();
    }
    expect(putDisabledWorkspaceTools).toHaveBeenCalledTimes(1);
    expect(putDisabledWorkspaceTools).toHaveBeenCalledWith(["read_widget"]);
  });

  const grantAll = () =>
    useCopilotAccessStore
      .getState()
      .setAccess({ models: [], mcp: [{ server_url: URL, tool_name: "*" }] });

  it("say that the Workspace tools are switched off only when every one of them is", async () => {
    grantAll();
    expect(await workspaceToolsSwitchedOff()).toBe(false);
    setWorkspaceToolsDisabled(["read_widget"], true);
    expect(await workspaceToolsSwitchedOff()).toBe(false);
    setWorkspaceToolsDisabled(["get_widget_data"], true);
    expect(await workspaceToolsSwitchedOff()).toBe(true);
  });

  it("say that the tools are switched off for a user whose roles give none of them", async () => {
    grantAll();
    vi.mocked(getWorkspaceTools).mockResolvedValue({ ...TOOLS, tools: [] });
    expect(await workspaceToolsSwitchedOff()).toBe(true);
  });

  it("say that the tools are switched off when the user's grants allow none of them", async () => {
    useCopilotAccessStore.getState().setAccess({
      models: [],
      mcp: [{ server_url: "https://docs.example.com/mcp", tool_name: "*" }],
    });
    expect(await workspaceToolsSwitchedOff()).toBe(true);
  });

  it("do not say that the tools are switched off when they could not be loaded", async () => {
    grantAll();
    vi.mocked(getWorkspaceTools).mockRejectedValue(new Error("offline"));
    expect(await workspaceToolsSwitchedOff()).toBe(false);
  });
});

describe("the tools of the agent request", () => {
  const grants = (mcp: CopilotAccess["mcp"]): CopilotAccess => ({
    models: [],
    mcp,
  });

  it("have the FINOS Workspace's tools after those of the servers the user connected", async () => {
    useMcpToolsStore.setState({
      servers: [
        {
          id: "docs",
          name: "docs",
          url: "https://docs.example.com/mcp",
          enabled: true,
          toolsEnabled: true,
          tools: [{ id: "search", name: "search", enabled: true }],
        },
      ],
      mcpConnectionRegistry: { docs: { state: "ready", retry: () => {} } as never },
    });
    useCopilotAccessStore.getState().setAccess(
      grants([
        { server_url: "https://docs.example.com/mcp", tool_name: "*" },
        { server_url: URL, tool_name: "*" },
      ]),
    );

    const tools = await useMcpToolsStore.getState().getEnabledToolsForAgent();

    expect(tools.map((t) => `${t.server_id}:${t.tool_name}`)).toEqual([
      "docs:search",
      "workspace:get_widget_data",
      "workspace:read_widget",
    ]);
  });

  it("have the FINOS Workspace's tools for a user who connected no server", async () => {
    useCopilotAccessStore
      .getState()
      .setAccess(grants([{ server_url: URL, tool_name: "*" }]));
    const tools = await useMcpToolsStore.getState().getEnabledToolsForAgent();
    expect(tools.map((t) => t.name)).toEqual([
      "Workspace_get_widget_data",
      "Workspace_read_widget",
    ]);
  });

  it("have none of them for a user whose roles grant nothing", async () => {
    useCopilotAccessStore.getState().setAccess(grants([]));
    expect(await useMcpToolsStore.getState().getEnabledToolsForAgent()).toEqual([]);
  });

  it("have only the FINOS Workspace's tools that the user's roles grant", async () => {
    useCopilotAccessStore
      .getState()
      .setAccess(grants([{ server_url: URL, tool_name: "read_widget" }]));

    const tools = await useMcpToolsStore.getState().getEnabledToolsForAgent();

    expect(tools.map((t) => t.tool_name)).toEqual(["read_widget"]);
  });

  it("have none of them when the roles grant only the tools of another server", async () => {
    useCopilotAccessStore
      .getState()
      .setAccess(
        grants([{ server_url: "https://docs.example.com/mcp", tool_name: "*" }]),
      );

    expect(await useMcpToolsStore.getState().getEnabledToolsForAgent()).toEqual([]);
  });
});

describe("the Workspace Tools server of the AI Library", () => {
  const renderServer = () => {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const wrapper = ({ children }: { children: ReactNode }) =>
      createElement(QueryClientProvider, { client }, children);
    return renderHook(() => useWorkspaceToolsServer(), { wrapper });
  };

  it("has the tools, name and instructions the FINOS Workspace describes", async () => {
    const annotated = {
      ...TOOLS,
      name: "FINOS Workspace MCP",
      instructions: "Call get_workspace_snapshot first.",
      tools: [
        { ...TOOLS.tools[0], annotations: { readOnlyHint: true } },
        TOOLS.tools[1],
      ],
    };
    vi.mocked(getWorkspaceTools).mockResolvedValue(annotated);

    const { result } = renderServer();

    expect(result.current.status).toBe("pending");
    await waitFor(() => expect(result.current.status).toBe("success"));
    expect(result.current.name).toBe("FINOS Workspace MCP");
    expect(result.current.instructions).toBe("Call get_workspace_snapshot first.");
    expect(result.current.tools.map((tool) => tool.name)).toEqual([
      "get_widget_data",
      "read_widget",
    ]);
    expect(result.current.tools[0].annotations?.readOnlyHint).toBe(true);
  });

  it("shares the request with the agent's tools", async () => {
    const { result } = renderServer();
    await waitFor(() => expect(result.current.status).toBe("success"));

    await getWorkspaceAgentTools();

    expect(getWorkspaceTools).toHaveBeenCalledTimes(1);
  });

  it("is not asked for without a signed-in user", () => {
    signIn(undefined);
    const { result } = renderServer();

    expect(result.current.status).toBe("pending");
    expect(result.current.tools).toEqual([]);
    expect(getWorkspaceTools).not.toHaveBeenCalled();
  });

  it("reports an error when the FINOS Workspace cannot say", async () => {
    vi.mocked(getWorkspaceTools).mockRejectedValueOnce(new Error("offline"));

    const { result } = renderServer();

    await waitFor(() => expect(result.current.status).toBe("error"));
    expect(result.current.tools).toEqual([]);
    expect(result.current.name).toBeNull();
  });
});
