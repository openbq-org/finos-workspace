import { renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockState = vi.hoisted(() => {
  const allWidget = {
    uuid: "global-widget",
    widget_id: "global_widget",
    name: "Global Widget",
    description: "Global widget description",
    origin: "Sandbox",
    params: [],
  };
  const selectedCopilot = {
    id: "default-copilot",
    name: "Copilot",
    endpoints: { query: "https://ada.example/v1/query" },
    skills: [{ slug: "html-report", description: "HTML reports" }],
    features: {
      "widget-global-search": true,
      "mcp-tools": false,
    },
  };

  return {
    allWidget,
    selectedCopilot: selectedCopilot as typeof selectedCopilot & {
      models?: { id: string; name: string }[];
    },
    chatModels: {} as Record<string, string>,
    activeChat: "chat-1",
    temporaryWidgets: [] as CopilotWidget[],
    tools: [] as Record<string, unknown>[],
    artifacts: [] as ArtifactT[],
    builtinRetrieval: false,
    enumerate: vi.fn(),
    servers: [] as Record<string, unknown>[],
    catalog: {} as Record<string, Record<string, unknown>>,
    customFeatureStates: {} as Record<string, boolean | string>,
    workspaceToolsOff: false,
    skillsCatalog: [] as Record<string, unknown>[],
    refreshPluginSkills: vi.fn(),
  };
});

vi.mock("~/components/AI/hooks/useBuiltinAgentDescriptor", () => ({
  useBuiltinAgentDescriptor: () => ({ artifact_retrieval: mockState.builtinRetrieval }),
}));
vi.mock("react-router-dom", () => ({ useParams: () => ({ id: "dashboard-1" }) }));
vi.mock("~/components/AI/hooks/useGetCopilotRequestHeaders", () => ({
  useGetCopilotRequestHeaders: () => (trace: string) => ({
    "Content-Type": "application/json",
    "X-Trace-Id": trace,
  }),
}));
vi.mock("~/components/AI/hooks/useGetFinalMessagesAndWidgets", () => ({
  useGetFinalMessagesAndWidgets:
    () => async (_agent: unknown, chat: { uuid: string }) => ({
      finalMessages: [{ role: "human", content: chat.uuid }],
      finalDashboardWidgets: [],
      mentionWidgets: [],
    }),
}));
vi.mock("~/lib/constants", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  ALL_AI_FEATURES: new Set(["widget-global-search", "mcp-tools"]),
  getAiApiUrl: () => "https://ada.example",
  getDefaultCopilot: () => mockState.selectedCopilot,
  MAX_COPILOT_LINKS: 4,
}));
vi.mock("~/lib/state/copilot", async (importOriginal) => ({
  ...((await importOriginal()) as Record<string, unknown>),
  useShallowCopilotStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      selectedCopilot: mockState.selectedCopilot,
      getCurrentChat: () => ({
        uuid: mockState.activeChat,
        selectedModelByAgent: mockState.chatModels,
        artifacts: mockState.artifacts,
      }),
      getChat: (uuid: string) => ({ uuid, artifacts: [] }),
      selectedModelByAgent: {},
      customFeatureStates: mockState.customFeatureStates,
    }),
}));
vi.mock("~/lib/state/copilotData", () => ({
  useShallowCopilotDataStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      widgetSubsetData: [],
      copilotWidgetsLastUpdated: 0,
      copilotWidgets: { temporaryWidgets: mockState.temporaryWidgets },
      getCopilotWidgets: (
        _agent: unknown,
        snapshot?: { temporaryWidgets: CopilotWidget[] },
      ) => ({
        selectedWidgets: [],
        temporaryWidgets: snapshot?.temporaryWidgets ?? mockState.temporaryWidgets,
        allWidgets: [mockState.allWidget],
        workspaceState: {
          action_history: [],
          current_dashboard_uuid: "dashboard-1",
          current_dashboard_info: null,
          current_page_context: "dashboard",
        },
      }),
    }),
}));
vi.mock("~/lib/state/mcpTools", () => ({
  useShallowMcpToolsStore: (selector: (state: Record<string, unknown>) => unknown) =>
    selector({
      getEnabledToolsForAgent: mockState.enumerate,
      getEnabledToolCount: () => mockState.tools.length,
    }),
  useMcpToolsStore: { getState: () => ({ servers: mockState.servers }) },
}));
vi.mock("~/lib/state/workspaceTools", () => ({
  workspaceToolsSwitchedOff: async () => mockState.workspaceToolsOff,
}));
vi.mock("~/components/AI/hooks/useGetAppWidgets", () => ({
  useGetWidgetsStore: {
    getState: () => ({
      getAppWidget: (widgetId: string, origin: string) =>
        mockState.catalog[`${origin}/${widgetId}`],
    }),
  },
}));
vi.mock("~/lib/state/skillsLibrary", () => ({
  useShallowSkillsLibraryStore: (
    selector: (state: Record<string, unknown>) => unknown,
  ) =>
    selector({
      getSkillsCatalog: () => mockState.skillsCatalog,
      getSkillBySlug: () => undefined,
      skills: [],
    }),
}));
vi.mock("~/lib/utils", () => ({ extractUrlsFromText: () => [] }));
vi.mock("~/hooks/usePlugins", () => ({
  refreshPluginSkills: () => mockState.refreshPluginSkills(),
}));

import { useAiFetchRequestInit } from "~/components/AI/hooks/useAiFetchRequestInit";
import type { ArtifactT, CopilotWidget } from "~/lib/state/copilot";
import { useCopilotAccessStore } from "~/lib/state/copilotAccess";

async function getPayloads() {
  const { result } = renderHook(() => useAiFetchRequestInit());
  const [getQueryFetchParams, getFunctionCallFetchParams] = result.current;
  const abortSignal = new AbortController().signal;

  const queryParams = await getQueryFetchParams({
    incomingMessage: "hello",
    abortSignal,
  });
  const functionCallParams = await getFunctionCallFetchParams({
    xHeaders: {},
    abortSignal,
  });

  return [
    JSON.parse(queryParams.init.body as string),
    JSON.parse(functionCallParams.init.body as string),
  ];
}

const makeAttachmentWidget = (uuid: string, name: string) => ({
  origin: "the backend",
  widget_id: `file-${uuid}`,
  name,
  description: name,
  params: [],
  metadata: { extension: name.split(".").pop() },
});

describe("useAiFetchRequestInit", () => {
  beforeEach(() => {
    mockState.selectedCopilot.features["widget-global-search"] = true;
    mockState.activeChat = "chat-1";
    mockState.chatModels = {};
    delete mockState.selectedCopilot.models;
    mockState.temporaryWidgets = [];
    mockState.tools = [];
    mockState.artifacts = [];
    mockState.builtinRetrieval = false;
    mockState.enumerate.mockClear().mockImplementation(async () => mockState.tools);
    mockState.servers = [];
    mockState.catalog = {};
    mockState.selectedCopilot.features["mcp-tools"] = false;
    mockState.customFeatureStates = {};
    mockState.workspaceToolsOff = false;
    mockState.skillsCatalog = [];
    mockState.refreshPluginSkills.mockReset().mockResolvedValue(undefined);
    delete (mockState.selectedCopilot.features as Record<string, unknown>).model;
    useCopilotAccessStore.setState({ access: null });
  });

  it("keeps the originating chat's trace, history, uploads and model on its background requests", async () => {
    mockState.selectedCopilot.models = [
      { id: "small", name: "Small" },
      { id: "large", name: "Large" },
    ];
    mockState.chatModels = { "default-copilot": "large" };
    useCopilotAccessStore.setState({
      access: {
        models: ["small", "large"].map((model_id) => ({
          agent_id: "default_agent",
          model_id,
        })),
        mcp: [],
      },
    });
    mockState.temporaryWidgets = [makeAttachmentWidget("first", "first.pdf")];
    const { result, rerender } = renderHook(() => useAiFetchRequestInit());
    const [query, continuation] = result.current;
    mockState.activeChat = "chat-2";
    mockState.chatModels = { "default-copilot": "small" };
    mockState.temporaryWidgets = [makeAttachmentWidget("second", "second.pdf")];
    rerender();

    const props = { chatUuid: "chat-1", abortSignal: new AbortController().signal };
    const requests = [
      await query({ ...props, incomingMessage: "investigate" }),
      await continuation({ ...props, xHeaders: {} }),
    ];
    for (const { init } of requests) {
      expect(init.headers).toMatchObject({ "X-Trace-Id": "chat-1" });
      const payload = JSON.parse(init.body as string);
      expect(payload.messages).toEqual([{ role: "human", content: "chat-1" }]);
      expect(
        payload.widgets.primary.map((widget: CopilotWidget) => widget.widget_id),
      ).toEqual(["file-first"]);
      expect(payload.model).toBe("large");
    }
  });

  describe("an agent that offers its models through its model setting", () => {
    const grant = (...modelIds: string[]) =>
      useCopilotAccessStore.setState({
        access: {
          models: modelIds.map((model_id) => ({
            agent_id: "default_agent",
            model_id,
          })),
          mcp: [],
        },
      });

    beforeEach(() => {
      (mockState.selectedCopilot.features as Record<string, unknown>).model = {
        label: "Model",
        type: "select",
        default: "large",
        options: [
          { label: "Large", value: "large" },
          { label: "Small", value: "small" },
        ],
      };
    });

    it("uses this chat's model preference over the legacy setting", async () => {
      grant("small", "large");
      mockState.customFeatureStates = { model: "small" };
      mockState.chatModels = { "default-copilot": "large" };
      for (const payload of await getPayloads())
        expect(payload.workspace_options.model).toBe("large");
    });

    it("sends the model the user picked when their roles grant it", async () => {
      grant("large", "small");
      mockState.customFeatureStates = { model: "small" };

      for (const payload of await getPayloads()) {
        expect(payload.workspace_options.model).toBe("small");
      }
    });

    it("sends a model their roles grant in place of one they do not", async () => {
      grant("small");
      mockState.customFeatureStates = { model: "large" };

      for (const payload of await getPayloads()) {
        expect(payload.workspace_options.model).toBe("small");
      }
    });
  });

  it("skips MCP discovery when the agent does not offer MCP tools", async () => {
    await getPayloads();
    expect(mockState.enumerate).not.toHaveBeenCalled();
  });

  it("offers chat artifacts as widget references on initial and follow-up requests for capable agents", async () => {
    mockState.artifacts = [
      { uuid: "old", type: "html", name: "Report", content: "<p>previous content</p>" },
    ];
    for (const legacyPayload of await getPayloads())
      expect(JSON.stringify(legacyPayload.context)).toContain("previous content");
    mockState.builtinRetrieval = true;
    for (const payload of await getPayloads()) {
      expect(payload.widgets.secondary).toContainEqual(
        expect.objectContaining({
          origin: "Workspace",
          widget_id: "chat-artifact:chat-1:old",
          name: "Report",
          widget_type: "html",
        }),
      );
      expect(JSON.stringify(payload)).not.toContain("previous content");
    }
  });

  it("tells the agent when the user switched every Workspace tool off", async () => {
    mockState.selectedCopilot.features["mcp-tools"] = true;
    for (const payload of await getPayloads())
      expect(payload.workspace_options["workspace-tools"]).toBeUndefined();

    mockState.workspaceToolsOff = true;
    for (const payload of await getPayloads())
      expect(payload.workspace_options["workspace-tools"]).toBe("off");

    mockState.selectedCopilot.features["mcp-tools"] = false;
    for (const payload of await getPayloads())
      expect(payload.workspace_options["workspace-tools"]).toBeUndefined();
  });

  it("tells the agent when the user switched Web Search off, and when on", async () => {
    (mockState.selectedCopilot.features as Record<string, unknown>)[
      "workspace-web-search"
    ] = {
      label: "Web Search",
      default: true,
    };
    try {
      mockState.customFeatureStates = { "workspace-web-search": false };
      for (const payload of await getPayloads())
        expect(payload.workspace_options["workspace-web-search"]).toBe(false);

      mockState.customFeatureStates = { "workspace-web-search": true };
      for (const payload of await getPayloads())
        expect(payload.workspace_options["workspace-web-search"]).toBe(true);
    } finally {
      delete (mockState.selectedCopilot.features as Record<string, unknown>)[
        "workspace-web-search"
      ];
    }
  });

  it("sends no provider keys: the agent gets them from the API", async () => {
    const payloads = await getPayloads();

    for (const payload of payloads) {
      expect(payload).not.toHaveProperty("api_keys");
    }
  });

  it("always sends the widgets of the whole library to an agent that can search them", async () => {
    const payloads = await getPayloads();

    for (const payload of payloads) {
      expect(payload.workspace_options["widget-global-search"]).toBe(true);
      expect(payload.widgets.extra).toEqual([mockState.allWidget]);
    }
  });

  it("sends no library widgets to an agent that cannot search them", async () => {
    mockState.selectedCopilot.features["widget-global-search"] = false;

    const payloads = await getPayloads();

    for (const payload of payloads) {
      expect(payload.workspace_options["widget-global-search"]).toBeUndefined();
      expect(payload.widgets.extra).toEqual([]);
    }
  });

  it("keeps every attached file widget in primary, not just the first", async () => {
    mockState.temporaryWidgets = [
      makeAttachmentWidget("2f462215-70da-40a5-a015-966f806113d4", "logs.csv"),
      makeAttachmentWidget("5a45b381-d941-48c0-b095-64328ba88c40", "photo1.jpg"),
      makeAttachmentWidget("7c11d0aa-3b2f-4d6e-9c8b-2f0e5a1b4c6d", "photo2.jpg"),
    ];

    const payloads = await getPayloads();

    for (const payload of payloads) {
      const primaryIds = payload.widgets.primary.map(
        (w: { widget_id: string }) => w.widget_id,
      );
      expect(primaryIds).toEqual([
        "file-2f462215-70da-40a5-a015-966f806113d4",
        "file-5a45b381-d941-48c0-b095-64328ba88c40",
        "file-7c11d0aa-3b2f-4d6e-9c8b-2f0e5a1b4c6d",
      ]);
    }
  });

  it("tells the agent of a widget's MCP link when its tool is in the request", async () => {
    mockState.selectedCopilot.features["mcp-tools"] = true;
    mockState.servers = [
      {
        id: "srv-1",
        name: "Renamed by the user",
        declaredName: "Team data",
        sourceId: "src-1",
      },
    ];
    mockState.tools = [
      {
        server_id: "srv-1",
        name: "srv-1_get_report",
        tool_name: "get_report",
        url: "https://mcp.example",
      },
    ];
    mockState.catalog = {
      "Sandbox/global_widget": {
        sourceId: "src-1",
        mcp_tool: {
          mcp_server: "Team data",
          tool_id: "get_report",
          args: { id: "$team" },
        },
      },
    };

    for (const payload of await getPayloads())
      expect(payload.widgets.extra).toEqual([
        {
          ...mockState.allWidget,
          mcp_tool: {
            server_id: "srv-1",
            tool_name: "get_report",
            args: { id: "$team" },
          },
        },
      ]);

    mockState.selectedCopilot.features["mcp-tools"] = false;
    for (const payload of await getPayloads())
      expect(payload.widgets.extra).toEqual([mockState.allWidget]);
  });

  it("sends the skills as the API gives them when the request is built", async () => {
    mockState.skillsCatalog = [{ slug: "old-chart", description: "Old charts" }];
    mockState.refreshPluginSkills.mockImplementation(async () => {
      mockState.skillsCatalog = [{ slug: "maps", description: "Maps" }];
    });

    const payloads = await getPayloads();

    expect(mockState.refreshPluginSkills).toHaveBeenCalledTimes(2);
    for (const payload of payloads)
      expect(payload.skills_catalog).toEqual([{ slug: "maps", description: "Maps" }]);
  });

  it("sends a picked skill of the agent's by its slug, without instructions", async () => {
    const { result } = renderHook(() => useAiFetchRequestInit());
    const [getQueryFetchParams, getFunctionCallFetchParams] = result.current;

    const { init, selectedSkills } = await getQueryFetchParams({
      incomingMessage: "/skill:html-report make a report",
      abortSignal: new AbortController().signal,
    });

    const continuation = await getFunctionCallFetchParams({
      xHeaders: {},
      selectedSkills,
      abortSignal: new AbortController().signal,
    });
    expect(JSON.parse(continuation.init.body as string).selected_skills).toEqual(
      JSON.parse(init.body as string).selected_skills,
    );
    expect(JSON.parse(init.body as string).selected_skills).toEqual([
      { slug: "html-report", description: "HTML reports", source: "forced_slash" },
    ]);
  });

  it("sends nothing for a picked slug that is neither the user's skill nor the agent's", async () => {
    const { result } = renderHook(() => useAiFetchRequestInit());
    const [getQueryFetchParams] = result.current;

    const { init } = await getQueryFetchParams({
      incomingMessage: "/skill:no-such-skill go",
      abortSignal: new AbortController().signal,
    });

    expect(JSON.parse(init.body as string).selected_skills).toBeUndefined();
  });
});
