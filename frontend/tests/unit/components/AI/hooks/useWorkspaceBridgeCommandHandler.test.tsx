import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mockGetSnapshot = vi.fn(() => ({ generated_at: 123 }));
const mockReadWidget = vi.fn();
const mockCreateWidget = vi.fn();
const mockUpdateWidget = vi.fn();
const mockPluginConfig = vi.fn();
const mockDeleteWidget = vi.fn();
const mockCreateDashboard = vi.fn();
const mockReadDashboard = vi.fn();
const mockUpdateDashboard = vi.fn();
const mockUpdateDashboardLayout = vi.fn();
const mockGetWidgetData = vi.fn();
const mockGetParamOptions = vi.fn();
const mockAddGenerativeWidget = vi.fn();
const mockManageNavigationBar = vi.fn();
const mockExecuteAgentTool = vi.fn();
const mockGetSkillBySlug = vi.fn();
const mockUseAppStoreGetState = vi.fn();
const mockGetAppWidget = vi.fn();
const mockGetApiSourceById = vi.fn();
const mockNavigate = vi.fn();
const mockBackendConnectorState = vi.fn();
const mockUseSharedTemplates = vi.fn();
const mockGetAllUserApps = vi.fn();
const mockGetAllSharedUserApps = vi.fn();
const mockCreateCustomTemplateTab = vi.fn();
const mockAddTab = vi.fn();
const mockHandleLibraryCommand = vi.fn();
const mockFetchAgentSkill = vi.fn();

const backendApiSource = {
  id: "backend-1",
  uuid: "backend-1",
  name: "My Custom Backend",
  url: "https://backend.example.com",
  templates: [
    {
      name: "Backend App",
      templateId: "backend-app",
      description: "Backend-defined app",
      tabs: {},
      prompts: [],
    },
  ],
};

const sharedBackendSource = {
  id: "shared-backend-1",
  uuid: "shared-backend-1",
  name: "Org Shared Backend",
  url: "https://shared.example.com",
  isSharedSource: true,
};

const sharedTemplate = {
  name: "Shared Org App",
  templateId: "shared-org-app",
  description: "Shared with the org",
  allowCustomization: false,
  tabs: {},
  prompts: [],
  source: sharedBackendSource,
  createdBy: "teammate@example.com",
};

const savedApp = {
  uuid: "saved-app-1",
  name: "My Saved App",
  description: "Saved from dashboard",
  widgets: [{ widgetId: "price_history", name: "Price History" }],
  groups: [],
  gridLayout: {},
  storedFileUUIDs: [],
  prompts: ["What moved today?"],
  isShared: false,
  creator: true,
  createdBy: "me@example.com",
};

const sharedSavedApp = {
  uuid: "shared-saved-app-1",
  name: "Teammate Saved App",
  description: "Shared with me",
  widgets: [],
  groups: [],
  gridLayout: {},
  storedFileUUIDs: [],
  prompts: [],
  isShared: true,
  creator: false,
  createdBy: "teammate@example.com",
};

const backendNameToWidget: Record<string, DeepPartial<WidgetT>[]> = {
  Workspace: [
    {
      widgetId: "price_history",
      sourceName: "Workspace",
      name: "Price History",
      description: "Historical prices",
      category: "Equity",
      subCategory: "Prices",
      params: [{ paramName: "symbol", type: "text" }],
      gridData: { w: 20, h: 10, minW: 12, minH: 4 },
    },
  ],
  "My Custom Backend": [
    {
      widgetId: "company_filings",
      sourceName: "My Custom Backend",
      name: "Company Filings",
      description: "SEC filings",
      category: "Equity",
      subCategory: "Fundamental",
      external: true,
      mcp_tool: {
        mcp_server: "Filings",
        tool_id: "search_filings",
        args: { q: "$query" },
      },
    },
    {
      widgetId: "live_prices",
      sourceName: "My Custom Backend",
      name: "Live Prices",
      params: [
        {
          paramName: "symbols",
          type: "endpoint",
          optionsEndpoint: "https://backend.example.com/udf/symbols",
          multiSelect: true,
        },
      ],
      external: true,
    },
  ],
};
const mockBackendNameToWidgetMap = new Map(
  Object.entries(backendNameToWidget).map(([backendName, widgets]) => [
    backendName,
    new Map(widgets.map((widget) => [widget.widgetId, widget])),
  ]),
);

const mockUseGetWidgetsStoreGetState = vi.fn(() => ({
  backendNameToWidgetMap: {},
  getAppWidget: mockGetAppWidget,
}));

vi.mock("react-router-dom", () => ({
  useNavigate: vi.fn(() => mockNavigate),
  useParams: vi.fn(() => ({ id: "current-dashboard-id" })),
}));

vi.mock("~/components/AI/hooks/useWorkspaceBridgeSnapshot", () => ({
  useWorkspaceBridgeSnapshot: () => mockGetSnapshot,
}));

vi.mock("~/components/AI/hooks/useActiveWorkspaceDashboardId", () => ({
  useActiveWorkspaceDashboardId: () => "current-dashboard-id",
}));

vi.mock("~/api/workspace.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/api/workspace.api")>()),
  readWidget: (...args: unknown[]) => mockReadWidget(...args),
  createWidget: (...args: unknown[]) => mockCreateWidget(...args),
  updateWidget: (...args: unknown[]) => mockUpdateWidget(...args),
  pluginConfig: (...args: unknown[]) => mockPluginConfig(...args),
  deleteWidget: (...args: unknown[]) => mockDeleteWidget(...args),
  createDashboard: (...args: unknown[]) => mockCreateDashboard(...args),
  readDashboard: (...args: unknown[]) => mockReadDashboard(...args),
  updateDashboard: (...args: unknown[]) => mockUpdateDashboard(...args),
  updateDashboardLayout: (...args: unknown[]) => mockUpdateDashboardLayout(...args),
}));

vi.mock("~/components/AI/hooks/useFunctionCall", () => ({
  useFunctionCall: () => ({
    getWidgetData: (...args: unknown[]) => mockGetWidgetData(...args),
    getParamOptions: (...args: unknown[]) => mockGetParamOptions(...args),
    addGenerativeWidget: (...args: unknown[]) => mockAddGenerativeWidget(...args),
  }),
}));

vi.mock("~/components/AI/hooks/useManageNavigationBar", () => ({
  useManageNavigationBar:
    () =>
    (...args: unknown[]) =>
      mockManageNavigationBar(...args),
}));

vi.mock("~/components/AI/hooks/useGetAppWidgets", () => ({
  useGetWidgetsStore: {
    getState: () => mockUseGetWidgetsStoreGetState(),
  },
}));

vi.mock("~/lib/state/backendConnector", () => ({
  useBackendConnectorStore: {
    getState: () => mockBackendConnectorState(),
  },
}));

vi.mock("~/hooks/useSharedTemplates", () => ({
  useSharedTemplates: (...args: unknown[]) => mockUseSharedTemplates(...args),
}));

vi.mock("~/lib/state/userApps", () => ({
  useUserAppsStore: {
    getState: () => ({
      getAllUserApps: mockGetAllUserApps,
      getAllSharedUserApps: mockGetAllSharedUserApps,
    }),
  },
}));

vi.mock("~/lib/utils/createTemplates", () => ({
  createCustomTemplateTab: (...args: unknown[]) => mockCreateCustomTemplateTab(...args),
}));

vi.mock("~/components/AI/hooks/mcp/useMcpExecutor", () => ({
  useMcpExecutor: () => mockExecuteAgentTool,
}));

vi.mock("~/components/AI/hooks/bridge/libraryCommands", () => ({
  handleLibraryCommand: (...args: unknown[]) => mockHandleLibraryCommand(...args),
}));

vi.mock("~/api/agentSkills.api", () => ({
  fetchAgentSkill: (...args: unknown[]) => mockFetchAgentSkill(...args),
}));

vi.mock("~/lib/state/skillsLibrary", () => ({
  useShallowSkillsLibraryStore: (selector: (state: unknown) => unknown) =>
    selector({ getSkillBySlug: mockGetSkillBySlug }),
}));

vi.mock("~/lib/state/app", () => ({
  useAppStore: {
    getState: () => mockUseAppStoreGetState(),
  },
}));

import { useWorkspaceBridgeCommandHandler } from "~/components/AI/hooks/useWorkspaceBridgeCommandHandler";
import type { WidgetT } from "~/components/types";
import { type UserAccess, useAccessStore } from "~/lib/state/access";
import { useSharedAppStore } from "~/lib/state/sharedApp";
import { provideWidgetContext } from "~/lib/widgetRowsRegistry";
import {
  installWidgetsSchemaFixture,
  widgetsSchema,
} from "../../../../mocks/widgetsSchema";
import type { DeepPartial } from "../../../mocks";

describe("useWorkspaceBridgeCommandHandler", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useAccessStore.setState({ access: { user_type: "Admin", sharing: "share" } });
    useSharedAppStore.setState({ sharedItems: null });
    mockHandleLibraryCommand.mockImplementation(
      async (command: { command: string }) => ({
        ok: true,
        command: command.command,
        request_id: null,
        message: "Library command handled.",
        data: {},
      }),
    );
    mockFetchAgentSkill.mockResolvedValue(null);
    mockGetSnapshot.mockReturnValue({ generated_at: 123 });
    mockCreateWidget.mockResolvedValue("widget-created");
    mockUpdateWidget.mockResolvedValue(undefined);
    mockDeleteWidget.mockResolvedValue(undefined);
    mockCreateDashboard.mockReturnValue("dashboard-created");
    mockReadDashboard.mockReturnValue({
      id: "current-dashboard-id",
      name: "Current dashboard",
      tabs: [],
    });
    mockUpdateDashboard.mockReturnValue(undefined);
    mockUpdateDashboardLayout.mockReturnValue(undefined);
    mockGetWidgetData.mockResolvedValue([{ items: [{ content: '{"rows": 1}' }] }]);
    mockGetParamOptions.mockResolvedValue([
      { items: [{ content: '{"param": "symbol"}' }] },
    ]);
    mockManageNavigationBar.mockResolvedValue([
      { status: "success", message: "Added tabs: Charts" },
    ]);
    mockAddGenerativeWidget.mockResolvedValue([
      {
        status: "success",
        message: "Widget 'Bridge Report' created successfully",
        widget_uuid: "generated-widget-1",
      },
    ]);
    mockExecuteAgentTool.mockResolvedValue([
      { items: [{ content: '{"answer": 42}' }] },
    ]);
    mockGetSkillBySlug.mockReturnValue({
      slug: "equity-research",
      description: "Equity research instructions",
      content: "# Equity research",
    });
    mockGetAppWidget.mockImplementation((widgetId: string) =>
      Array.from(mockBackendNameToWidgetMap.values())
        .flatMap((widgets) => Array.from(widgets.values()))
        .find((widget) => widget.widgetId === widgetId),
    );
    mockUseGetWidgetsStoreGetState.mockReturnValue({
      backendNameToWidgetMap: mockBackendNameToWidgetMap,
      getAppWidget: mockGetAppWidget,
    });
    mockGetApiSourceById.mockReturnValue({ schemas: {} });
    mockBackendConnectorState.mockReturnValue({
      getApiSourceById: mockGetApiSourceById,
      apiSources: [backendApiSource],
    });
    mockUseSharedTemplates.mockReturnValue({
      data: [sharedTemplate],
      refetch: vi.fn(),
    });
    mockGetAllUserApps.mockReturnValue([savedApp]);
    mockGetAllSharedUserApps.mockReturnValue([sharedSavedApp]);
    mockCreateCustomTemplateTab.mockResolvedValue("new-dashboard-1");
    const appStoreState = {
      items: {
        "dashboard-1": {
          data: {
            name: "Dashboard 1",
            widgets: [
              {
                id: "widget-instance-1",
                widgetId: "price_history",
                params: [{ paramName: "symbol", type: "text" }],
                storage: { params: { symbol: "AAPL" } },
              },
              {
                id: "widget-created",
                widgetId: "company_filings",
                innerTab: "",
                params: [{ paramName: "symbol", type: "text" }],
                storage: { params: { symbol: "MSFT" } },
              },
            ],
            gridLayout: {
              "": [
                { i: "widget-instance-1", x: 0, y: 0, w: 20, h: 10 },
                { i: "widget-created", x: 20, y: 0, w: 20, h: 10 },
              ],
            },
          },
        },
        "current-dashboard-id": {
          data: {
            name: "Current dashboard",
            widgets: [
              { id: "widget-instance-2", widgetId: "market_overview" },
              {
                id: "navbar-instance",
                widgetId: "navigation_bar",
                storage: { tabs: [{ id: "tab-news", name: "News" }] },
              },
            ],
          },
        },
      },
      getTabWidgetById: (dashboardId: string, widgetUuid: string) =>
        (
          appStoreState.items as Record<
            string,
            { data?: { widgets?: { id: string }[] } }
          >
        )[dashboardId]?.data?.widgets?.find((widget) => widget.id === widgetUuid),
      getWidgetGridData: (dashboardId: string, widgetUuid: string) => {
        const gridLayout =
          (
            appStoreState.items as Record<
              string,
              { data?: { gridLayout?: Record<string, { i: string }[]> } }
            >
          )[dashboardId]?.data?.gridLayout ?? {};
        for (const entries of Object.values(gridLayout)) {
          const match = entries.find((entry) => entry.i === widgetUuid);
          if (match) return match;
        }
        return undefined;
      },
      addTab: mockAddTab,
    };
    mockUseAppStoreGetState.mockReturnValue(appStoreState);
  });

  it("normalizes widget-data aliases before calling the existing hook", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "get_widget_data",
        data_sources: [
          {
            origin: "Workspace",
            widget_id: "price_history",
            inputArgs: { symbol: "AAPL" },
            widgetUuid: "widget-instance-1",
          },
        ],
      } as never);
    });

    expect(mockGetWidgetData).toHaveBeenCalledWith(
      [
        {
          origin: "Workspace",
          id: "price_history",
          input_args: { symbol: "AAPL" },
          widget_uuid: "widget-instance-1",
        },
      ],
      undefined,
    );
    expect(response).toMatchObject({
      ok: true,
      command: "get_widget_data",
    });
  });

  it("fetches widget data through the existing function-call hook", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current(
        {
          command: "get_widget_data",
          data_sources: [
            {
              origin: "Workspace",
              id: "price_history",
              input_args: { symbol: "AAPL" },
              widget_uuid: null,
            },
          ],
        },
        "chat-1",
      );
    });

    expect(mockGetWidgetData).toHaveBeenCalledWith(
      [
        {
          origin: "Workspace",
          id: "price_history",
          input_args: { symbol: "AAPL" },
          widget_uuid: null,
        },
      ],
      "chat-1",
    );
    expect(response).toMatchObject({
      ok: true,
      command: "get_widget_data",
      data: [{ items: [{ content: { rows: 1 } }] }],
    });
  });

  it("leaves non-JSON widget-data content (e.g. note markdown) as a string", async () => {
    mockGetWidgetData.mockResolvedValueOnce([{ items: [{ content: "# Heading" }] }]);
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "get_widget_data",
        data_sources: [
          {
            origin: "Workspace",
            id: "note",
            input_args: {},
            widget_uuid: null,
          },
        ],
      });
    });

    expect(response).toMatchObject({
      ok: true,
      command: "get_widget_data",
      data: [{ items: [{ content: "# Heading" }] }],
    });
  });

  it("reads a widget by widget_id when widget_uuid is omitted", async () => {
    mockReadWidget.mockReturnValue({ data: { rows: [{ symbol: "AAPL" }] } });

    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "read_widget",
        dashboard_id: "dashboard-1",
        widget_id: "price_history",
      } as never);
    });

    expect(mockReadWidget).toHaveBeenCalledWith("dashboard-1", "widget-instance-1");
    expect(response).toMatchObject({
      ok: true,
      command: "read_widget",
      data: {
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
      },
    });
  });

  it("reads a widget from the requested dashboard", async () => {
    mockReadWidget.mockReturnValue({ data: { rows: [{ symbol: "AAPL" }] } });

    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "read_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
      });
    });

    expect(mockReadWidget).toHaveBeenCalledWith("dashboard-1", "widget-instance-1");
    expect(response).toMatchObject({
      ok: true,
      command: "read_widget",
      data: {
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        widget: { data: { rows: [{ symbol: "AAPL" }] } },
      },
    });
  });

  it("gives a plugin card's live context with the card it reads", async () => {
    mockReadWidget.mockReturnValue({ data: { rows: [{ region: "Africa" }] } });
    const withdraw = provideWidgetContext("widget-instance-1", async () => ({
      filter: { Region: "Africa" },
      row_count: 2,
    }));

    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "read_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
      });
    });
    withdraw();

    expect(response).toMatchObject({
      ok: true,
      command: "read_widget",
      data: {
        widget: {
          data: { rows: [{ region: "Africa" }] },
          widget_context: { filter: { Region: "Africa" }, row_count: 2 },
        },
      },
    });
  });

  it("reads a plugin card without its context when copilotContext fails", async () => {
    mockReadWidget.mockReturnValue({ data: { rows: [] } });
    const withdraw = provideWidgetContext("widget-instance-1", () =>
      Promise.reject(new Error("copilotContext did not answer in time")),
    );

    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "read_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
      });
    });
    withdraw();

    expect(response).toMatchObject({
      ok: true,
      data: { widget: { data: { rows: [] } } },
    });
    expect(
      (response as { data: { widget: Record<string, unknown> } }).data.widget,
    ).not.toHaveProperty("widget_context");
  });

  it("rejects widget_uuid values that do not belong to the requested dashboard", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "read_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-2",
      });
    });

    expect(mockReadWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "read_widget",
      error: {
        code: "command_failed",
        message:
          "read_widget could not find widget_uuid 'widget-instance-2' on dashboard 'dashboard-1'. Call get_workspace_snapshot to list widget_uuids on each dashboard.",
      },
    });
  });

  it("normalizes param-options aliases before calling the existing hook", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "get_params_options",
        param_options_queries: [
          {
            origin: "My Custom Backend",
            widget_id: "market_overview",
            optionsEndpointInputArgs: { provider: "example" },
            paramName: "symbol",
          },
        ],
      } as never);
    });

    expect(mockGetParamOptions).toHaveBeenCalledWith([
      {
        origin: "My Custom Backend",
        id: "market_overview",
        options_endpoint_input_args: { provider: "example" },
        param: "symbol",
      },
    ]);
    expect(response).toMatchObject({
      ok: true,
      command: "get_params_options",
    });
  });

  it("fetches parameter options through the existing function-call hook", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "get_params_options",
        param_options_queries: [
          {
            origin: "My Custom Backend",
            id: "market_overview",
            options_endpoint_input_args: { provider: "example" },
            param: "symbol",
          },
        ],
      });
    });

    expect(mockGetParamOptions).toHaveBeenCalledWith([
      {
        origin: "My Custom Backend",
        id: "market_overview",
        options_endpoint_input_args: { provider: "example" },
        param: "symbol",
      },
    ]);
    expect(response).toMatchObject({
      ok: true,
      command: "get_params_options",
      data: [{ items: [{ content: '{"param": "symbol"}' }] }],
    });
  });

  it("creates dashboards through the settled manage_dashboard bridge command", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "manage_dashboard",
        operation: "create",
        dashboard_id: "dashboard-created",
        name: "Research",
      });
    });

    expect(mockCreateDashboard).toHaveBeenCalledWith("dashboard-created", {
      name: "Research",
    });
    expect(mockNavigate).toHaveBeenCalledWith("/app/dashboard-created", {
      replace: true,
    });
    expect(response).toMatchObject({
      ok: true,
      command: "manage_dashboard",
      data: {
        dashboard_id: "dashboard-created",
        name: "Research",
        active: true,
      },
    });
  });

  it("reads dashboards through the settled manage_dashboard bridge command", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "manage_dashboard",
        operation: "read",
      });
    });

    expect(mockReadDashboard).toHaveBeenCalledWith("current-dashboard-id");
    expect(response).toMatchObject({
      ok: true,
      command: "manage_dashboard",
      data: {
        dashboard_id: "current-dashboard-id",
        dashboard: {
          id: "current-dashboard-id",
          name: "Current dashboard",
        },
      },
    });
  });

  it("updates dashboards through the settled manage_dashboard bridge command", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "manage_dashboard",
        operation: "update",
        dashboard_id: "dashboard-1",
        name: "Renamed dashboard",
      });
    });

    expect(mockUpdateDashboard).toHaveBeenCalledWith("dashboard-1", {
      name: "Renamed dashboard",
    });
    expect(response).toMatchObject({
      ok: true,
      command: "manage_dashboard",
      data: {
        dashboard_id: "dashboard-1",
        name: "Renamed dashboard",
      },
    });
  });

  it("resolves the active_dashboard placeholder for manage_dashboard update", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "manage_dashboard",
        operation: "update",
        dashboard_id: "active_dashboard",
        name: "Renamed dashboard",
      });
    });

    expect(mockUpdateDashboard).toHaveBeenCalledWith("current-dashboard-id", {
      name: "Renamed dashboard",
    });
    expect(response).toMatchObject({
      ok: true,
      command: "manage_dashboard",
      data: {
        dashboard_id: "current-dashboard-id",
        name: "Renamed dashboard",
      },
    });
  });

  it("still requires a name for manage_dashboard update", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "manage_dashboard",
        operation: "update",
        dashboard_id: "dashboard-1",
      });
    });

    expect(mockUpdateDashboard).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "manage_dashboard",
      error: {
        code: "invalid_request",
        message: "manage_dashboard operation='update' requires name.",
      },
    });
  });

  it("echoes the request and reports the settled layout for update_dashboard_layout", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_dashboard_layout",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        x: 5,
        y: 3,
        w: 10,
        h: 8,
      });
    });

    expect(mockUpdateDashboardLayout).toHaveBeenCalledWith(
      "dashboard-1",
      "widget-instance-1",
      { x: 5, y: 3, w: 10, h: 8 },
    );
    expect(response).toMatchObject({
      ok: true,
      command: "update_dashboard_layout",
      data: {
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        x: 5,
        y: 3,
        w: 10,
        h: 8,
        settled_layout: {
          tab_id: "__no_tab__",
          layout: [
            { widget_uuid: "widget-instance-1", x: 0, y: 0, w: 20, h: 10 },
            { widget_uuid: "widget-created", x: 20, y: 0, w: 20, h: 10 },
          ],
        },
      },
    });
    expect(response?.warnings).toEqual([expect.stringContaining("compaction")]);
  });

  it("uses the MCP-facing update_widget_layout name in layout validation errors", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_dashboard_layout",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        x: Number.NaN,
        y: 0,
        w: 10,
        h: 8,
      });
    });

    expect(mockUpdateDashboardLayout).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "update_dashboard_layout",
      error: {
        code: "invalid_request",
        message: "update_widget_layout requires numeric x, y, w, and h.",
      },
    });
  });

  it("uses the MCP-facing update_widget_layout name in widget lookup errors", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_dashboard_layout",
        dashboard_id: "dashboard-1",
        widget_uuid: "missing-widget",
        x: 0,
        y: 0,
        w: 10,
        h: 8,
      });
    });

    expect(response).toMatchObject({
      ok: false,
      command: "update_dashboard_layout",
      error: {
        code: "command_failed",
        message:
          "update_widget_layout could not find widget_uuid 'missing-widget' on dashboard 'dashboard-1'. Call get_workspace_snapshot to list widget_uuids on each dashboard.",
      },
    });
  });

  it("rejects removed bridge-only dashboard command names", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "create_dashboard",
        name: "Legacy",
      } as never);
    });

    expect(mockCreateDashboard).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "create_dashboard",
      error: {
        code: "invalid_request",
      },
    });
  });

  it("navigates dashboards through the settled navigate_workspace bridge command", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "navigate_workspace",
        operation: "dashboard",
        dashboard_id: "dashboard-1",
        tab_id: "tab-1",
      });
    });

    expect(mockNavigate).toHaveBeenCalledWith("/app/dashboard-1?tab=tab-1", {
      replace: true,
    });
    expect(response).toMatchObject({
      ok: true,
      command: "navigate_workspace",
      data: {
        dashboard_id: "dashboard-1",
        name: "Dashboard 1",
        tab_id: "tab-1",
      },
    });
  });

  it("switches tabs through the settled navigate_workspace bridge command", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "navigate_workspace",
        operation: "tab",
        tab_id: "tab-news",
      });
    });

    expect(mockNavigate).toHaveBeenCalledWith(
      "/app/current-dashboard-id?tab=tab-news",
      {
        replace: true,
      },
    );
    expect(response).toMatchObject({
      ok: true,
      command: "navigate_workspace",
      data: {
        dashboard_id: "current-dashboard-id",
        tab_id: "tab-news",
      },
    });
  });

  it("adds a snapshot hint when navigating to a missing dashboard", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "navigate_workspace",
        operation: "dashboard",
        dashboard_id: "missing-dashboard",
      });
    });

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "navigate_workspace",
      error: {
        code: "command_failed",
        message:
          "Dashboard 'missing-dashboard' not found. Call get_workspace_snapshot to list dashboard_ids.",
      },
    });
  });

  it("navigates to the dashboard default view for the __no_tab__ tab id", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "navigate_workspace",
        operation: "tab",
        tab_id: "__no_tab__",
      });
    });

    expect(mockNavigate).toHaveBeenCalledWith("/app/current-dashboard-id", {
      replace: true,
    });
    expect(response).toMatchObject({
      ok: true,
      command: "navigate_workspace",
      data: {
        dashboard_id: "current-dashboard-id",
        tab_id: "__no_tab__",
      },
    });
  });

  it("rejects unknown tab ids and lists the valid tab_ids", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "navigate_workspace",
        operation: "tab",
        tab_id: "bogus-tab",
      });
    });

    expect(mockNavigate).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "navigate_workspace",
      error: {
        code: "invalid_request",
      },
    });
    expect(response?.error?.message).toContain("bogus-tab");
    expect(response?.error?.message).toContain("tab-news");
    expect(response?.error?.message).toContain("__no_tab__");
  });

  it("loads schemas for backend widgets using the listed origin", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "get_widget_schema",
        origin: "My Custom Backend",
        widget_id: "company_filings",
      } as never);
    });

    expect(response).toMatchObject({
      ok: true,
      command: "get_widget_schema",
      data: {
        widget: expect.objectContaining({
          origin: "My Custom Backend",
          backend_name: "My Custom Backend",
          widget_id: "company_filings",
        }),
      },
    });
  });

  it("adds a catalog hint when the widget schema is not found", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "get_widget_schema",
        origin: "Workspace",
        widget_id: "missing_widget",
      } as never);
    });

    expect(response).toMatchObject({
      ok: false,
      command: "get_widget_schema",
      error: {
        code: "command_failed",
        message:
          "Widget 'missing_widget' from origin 'Workspace' was not found. Call list_available_widgets to get valid origin/widget_id pairs.",
      },
    });
  });

  it("includes grid_data in widget schema responses", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "get_widget_schema",
        origin: "Workspace",
        widget_id: "price_history",
      } as never);
    });

    expect(response).toMatchObject({
      ok: true,
      command: "get_widget_schema",
      data: {
        widget: expect.objectContaining({
          widget_id: "price_history",
          grid_data: { w: 20, h: 10, min_w: 12, min_h: 4 },
        }),
      },
    });
  });

  it("names a widget's MCP link in the catalog and the widget schema", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());
    const link = {
      mcp_server: "Filings",
      tool_id: "search_filings",
      args: { q: "$query" },
    };

    let listed: Awaited<ReturnType<typeof result.current>> | undefined;
    let schema: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      listed = await result.current({
        command: "list_available_widgets",
        origin: "My Custom Backend",
      } as never);
      schema = await result.current({
        command: "get_widget_schema",
        origin: "My Custom Backend",
        widget_id: "company_filings",
      } as never);
    });

    const widgets = (listed?.data as { widgets: Record<string, unknown>[] }).widgets;
    expect(widgets.find((w) => w.widget_id === "company_filings")?.mcp_tool).toEqual(
      link,
    );
    expect(widgets.find((w) => w.widget_id === "live_prices")).not.toHaveProperty(
      "mcp_tool",
    );
    expect((schema?.data as { widget: { mcp_tool: unknown } }).widget.mcp_tool).toEqual(
      link,
    );
  });

  it("returns the widgets.json schema backends are validated against", async () => {
    installWidgetsSchemaFixture();
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({ command: "get_widgets_schema" } as never);
    });

    expect(response).toMatchObject({
      ok: true,
      command: "get_widgets_schema",
      data: { schema: widgetsSchema },
    });
  });

  it("returns the method, each param's place and the closed data_args and ui_args schemas", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "get_widget_schema",
        origin: "My Custom Backend",
        widget_id: "live_prices",
      } as never);
    });

    const widget = (response?.data as { widget: Record<string, unknown> }).widget;
    expect(widget.method).toBe("GET");
    expect(widget.params).toEqual([expect.objectContaining({ in: "query" })]);
    expect(widget.data_args_schema).toEqual({
      type: "object",
      additionalProperties: false,
      description: expect.any(String),
      properties: {
        symbols: {
          type: ["array", "string"],
          items: { type: ["string", "number", "boolean"] },
        },
      },
    });
    expect(widget.ui_args_schema).toMatchObject({
      type: "object",
      additionalProperties: false,
    });
    expect(
      Object.keys((widget.ui_args_schema as { properties: object }).properties),
    ).toEqual(["name", "description", "source", "innerTab", "gridData"]);
  });

  it("marks option-backed params as lookup-required in widget schema responses", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "get_widget_schema",
        origin: "My Custom Backend",
        widget_id: "live_prices",
      } as never);
    });

    expect(response).toMatchObject({
      ok: true,
      command: "get_widget_schema",
      data: {
        widget: expect.objectContaining({
          widget_id: "live_prices",
          params: [
            expect.objectContaining({
              param_name: "symbols",
              requires_options_lookup: true,
              options_lookup_endpoint: "https://backend.example.com/udf/symbols",
            }),
          ],
        }),
      },
    });
  });

  it("returns effective params, placement, and drop warnings from create_widget", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "create_widget",
        dashboard_id: "dashboard-1",
        backend_name: "Workspace",
        widget_id: "price_history",
        config: {
          data_args: { symbol: "MSFT", bogus_param: "x" },
          ui_args: { name: "Renamed" },
        },
      });
    });

    expect(response).toMatchObject({
      ok: true,
      command: "create_widget",
      data: {
        widget_uuid: "widget-created",
        dashboard_id: "dashboard-1",
        effective_params: { symbol: "MSFT" },
        grid_data: { x: 20, y: 0, w: 20, h: 10 },
        inner_tab: null,
      },
    });
    expect(response?.warnings).toEqual([expect.stringContaining("bogus_param")]);
    expect(
      response?.warnings?.find((warning) => warning.includes("bogus_param")),
    ).toContain("symbol");
  });

  it("does not warn when create_widget config matches the declared contract", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "create_widget",
        dashboard_id: "dashboard-1",
        backend_name: "Workspace",
        widget_id: "price_history",
        config: {
          data_args: { symbol: "MSFT" },
          ui_args: { name: "Renamed" },
        },
      });
    });

    expect(response).toMatchObject({ ok: true, command: "create_widget" });
    expect(response?.warnings).toBeUndefined();
  });

  it("rejects update_widget calls without data_args or ui_args", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        config: { data_args: {}, ui_args: {} },
      });
    });

    expect(mockUpdateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "update_widget",
      error: {
        code: "invalid_request",
        message:
          "update_widget requires data_args and/or ui_args; call get_widget_schema to see valid params.",
      },
    });
  });

  it("returns effective params and drop warnings from update_widget", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        config: { data_args: { symbol: "TSLA", nonsense: 1 } },
      });
    });

    expect(mockUpdateWidget).toHaveBeenCalledWith("dashboard-1", "widget-instance-1", {
      dataArgs: { symbol: "TSLA", nonsense: 1 },
      uiArgs: undefined,
    });
    expect(response).toMatchObject({
      ok: true,
      command: "update_widget",
      data: {
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        effective_params: { symbol: "AAPL" },
      },
    });
    expect(response?.warnings).toEqual([expect.stringContaining("nonsense")]);
    expect(response?.warnings?.[0]).toContain("symbol");
  });

  it("redirects layout ui_args to the MCP-facing update_widget_layout tool name", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        config: { ui_args: { x: 4 } },
      });
    });

    expect(mockUpdateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "update_widget",
      error: {
        code: "invalid_request",
        message:
          "update_widget only supports widget-instance config updates. Use update_widget_layout for x/y/w/h, gridData, or tab placement.",
      },
    });
  });

  it("updates a widget with the provided config", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        config: {
          data_args: { symbol: "AAPL" },
          ui_args: { name: "Updated widget" },
        },
      });
    });

    expect(mockUpdateWidget).toHaveBeenCalledWith("dashboard-1", "widget-instance-1", {
      dataArgs: { symbol: "AAPL" },
      uiArgs: { name: "Updated widget" },
    });
    expect(response).toMatchObject({
      ok: true,
      command: "update_widget",
      data: {
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
      },
    });
  });

  it("answers an update of a plugin widget with the settings it now holds", async () => {
    mockPluginConfig.mockReturnValueOnce({
      latitude: 51.5072,
      longitude: -0.1276,
      zoom: 12,
    });
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        config: { ui_args: { name: "Offices" } },
      });
    });

    expect(response).toMatchObject({
      ok: true,
      data: {
        effective_ui_args: {
          config: { latitude: 51.5072, longitude: -0.1276, zoom: 12 },
        },
      },
    });
  });

  it("create_widget dry_run returns effective params without mutating the store", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "create_widget",
        dashboard_id: "dashboard-1",
        backend_name: "Workspace",
        widget_id: "price_history",
        dry_run: true,
        config: { data_args: { symbol: "NVDA" } },
      });
    });

    expect(mockCreateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: true,
      command: "create_widget",
      data: {
        valid: true,
        dashboard_id: "dashboard-1",
        effective_params: { symbol: "NVDA" },
        warnings: [],
      },
    });
  });

  it("create_widget dry_run reports dropped undeclared keys as warnings", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "create_widget",
        dashboard_id: "dashboard-1",
        backend_name: "Workspace",
        widget_id: "price_history",
        dry_run: true,
        config: { data_args: { symbol: "NVDA", bogus_param: "x" } },
      });
    });

    expect(mockCreateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: true,
      command: "create_widget",
      data: {
        valid: true,
        effective_params: { symbol: "NVDA" },
      },
    });
    const data = response?.data as { warnings: string[] };
    expect(data.warnings).toEqual([expect.stringContaining("bogus_param")]);
    expect(data.warnings[0]).toContain("symbol");
  });

  it("create_widget dry_run returns a normal error for an unknown widget_id", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "create_widget",
        dashboard_id: "dashboard-1",
        backend_name: "Workspace",
        widget_id: "nonexistent_widget",
        dry_run: true,
        config: { data_args: { symbol: "NVDA" } },
      });
    });

    expect(mockCreateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "create_widget",
      error: {
        code: "command_failed",
        message:
          "Widget 'nonexistent_widget' not found in 'Workspace'. Call list_available_widgets to get valid origin/widget_id pairs.",
      },
    });
  });

  it("update_widget dry_run merges updates over existing storage params without writing", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        dry_run: true,
        config: { data_args: { symbol: "TSLA" } },
      });
    });

    expect(mockUpdateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: true,
      command: "update_widget",
      data: {
        valid: true,
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        effective_params: { symbol: "TSLA" },
        warnings: [],
      },
    });
  });

  it("update_widget dry_run keeps existing params and warns on undeclared keys", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        dry_run: true,
        config: { data_args: { nonsense: 1 } },
      });
    });

    expect(mockUpdateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: true,
      command: "update_widget",
      data: {
        valid: true,
        effective_params: { symbol: "AAPL" },
      },
    });
    const data = response?.data as { warnings: string[] };
    expect(data.warnings).toEqual([expect.stringContaining("nonsense")]);
  });

  it("update_widget dry_run still requires widget_uuid or widget_id", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_widget",
        dashboard_id: "dashboard-1",
        dry_run: true,
        config: { data_args: { symbol: "TSLA" } },
      });
    });

    expect(mockUpdateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "update_widget",
      error: {
        code: "invalid_request",
        message: "update_widget requires widget_uuid or widget_id.",
      },
    });
  });

  it("update_widget dry_run still rejects empty config", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "update_widget",
        dashboard_id: "dashboard-1",
        widget_uuid: "widget-instance-1",
        dry_run: true,
        config: { data_args: {}, ui_args: {} },
      });
    });

    expect(mockUpdateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "update_widget",
      error: {
        code: "invalid_request",
        message:
          "update_widget requires data_args and/or ui_args; call get_widget_schema to see valid params.",
      },
    });
  });

  it("refuses ui_args the widget's ui_args_schema does not define, creating nothing", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "create_widget",
        dashboard_id: "dashboard-1",
        backend_name: "Workspace",
        widget_id: "price_history",
        config: {
          ui_args: { innerTab: 42, custom_thing: 1 },
        },
      });
    });

    expect(mockCreateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "create_widget",
      error: { code: "invalid_request" },
    });
    expect(response?.message).toBe(
      "ui_args were not applied: `ui_args.custom_thing` is not a key this widget accepts; `ui_args.innerTab` must be string. Call get_widget_schema for the widget's ui_args_schema.",
    );
  });

  it("reports refused ui_args in a dry run as invalid", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "create_widget",
        dashboard_id: "dashboard-1",
        backend_name: "Workspace",
        widget_id: "price_history",
        dry_run: true,
        config: { ui_args: { custom_thing: 1 } },
      });
    });

    expect(mockCreateWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: true,
      data: {
        valid: false,
        problems: ["`ui_args.custom_thing` is not a key this widget accepts"],
      },
    });
  });

  it("deletes a widget from the current dashboard when dashboard_id is omitted", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "delete_widget",
        widget_uuid: "widget-instance-2",
      });
    });

    expect(mockDeleteWidget).toHaveBeenCalledWith(
      "current-dashboard-id",
      "widget-instance-2",
    );
    expect(response).toMatchObject({
      ok: true,
      command: "delete_widget",
      data: {
        dashboard_id: "current-dashboard-id",
        widget_uuid: "widget-instance-2",
      },
    });
  });

  it("forwards navigation-bar commands with the explicit dashboard override", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "manage_navigation_bar",
        dashboard_id: "dashboard-2",
        operation: "add_tabs",
        tabs: [{ name: "Charts" }],
      });
    });

    expect(mockManageNavigationBar).toHaveBeenCalledWith(
      {
        operation: "add_tabs",
        tabs: [{ name: "Charts" }],
      },
      { dashboardId: "dashboard-2" },
    );
    expect(response).toMatchObject({
      ok: true,
      command: "manage_navigation_bar",
      data: {
        dashboard_id: "dashboard-2",
        results: [{ status: "success", message: "Added tabs: Charts" }],
      },
    });
  });

  it("treats active_dashboard as the current dashboard route", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "add_generative_widget",
        dashboard_id: "active_dashboard",
        widget_type: "note",
        data: "# Test note",
        name: "Bridge Note",
      });
    });

    expect(mockAddGenerativeWidget).toHaveBeenCalledWith(
      {
        widget_type: "note",
        data: "# Test note",
        name: "Bridge Note",
      },
      { dashboardId: "current-dashboard-id" },
    );
    expect(response).toMatchObject({
      ok: true,
      command: "add_generative_widget",
      data: {
        dashboard_id: "current-dashboard-id",
        widget_uuid: "generated-widget-1",
      },
    });
  });

  it("treats null dashboard placeholders as the current dashboard route", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "manage_navigation_bar",
        dashboard_id: "null",
        operation: "add_tabs",
        tabs: [{ name: "Intel" }],
      });
    });

    expect(mockManageNavigationBar).toHaveBeenCalledWith(
      {
        operation: "add_tabs",
        tabs: [{ name: "Intel" }],
      },
      { dashboardId: "current-dashboard-id" },
    );
    expect(response).toMatchObject({
      ok: true,
      command: "manage_navigation_bar",
      data: {
        dashboard_id: "current-dashboard-id",
      },
    });
  });

  it("does not run assign_tasks_to_agents, which the companion no longer has", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "assign_tasks_to_agents",
        task_requests: [{ id: "task-1", description: "Review the dashboard" }],
      } as unknown as Parameters<typeof result.current>[0]);
    });

    expect(response).toMatchObject({
      ok: false,
      command: "assign_tasks_to_agents",
      error: { code: "invalid_request" },
    });
  });

  it("returns a bridge error when generative-widget creation fails", async () => {
    mockAddGenerativeWidget.mockResolvedValue([
      {
        status: "error",
        message: "Failed to add the generative widget to the target dashboard.",
      },
    ]);

    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "add_generative_widget",
        dashboard_id: "dashboard-3",
        widget_type: "html",
        data: "<p>Report</p>",
        name: "Bridge Report",
        description: null,
      });
    });

    expect(mockAddGenerativeWidget).toHaveBeenCalledWith(
      {
        widget_type: "html",
        data: "<p>Report</p>",
        name: "Bridge Report",
        description: null,
      },
      { dashboardId: "dashboard-3" },
    );
    expect(response).toMatchObject({
      ok: false,
      command: "add_generative_widget",
      error: {
        code: "command_failed",
        message: "Failed to add the generative widget to the target dashboard.",
      },
    });
  });

  it("rejects invalid add_generative_widget arguments before delegating", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "add_generative_widget",
        dashboard_id: "dashboard-3",
        widget_type: "html",
        data: [],
        name: "Bridge Report",
      } as never);
    });

    expect(mockAddGenerativeWidget).not.toHaveBeenCalled();
    expect(response).toMatchObject({
      ok: false,
      command: "add_generative_widget",
      error: {
        code: "invalid_request",
      },
    });
    expect(response?.error?.message).toContain(
      "add_generative_widget arguments are invalid",
    );
  });

  it("executes an agent tool through the existing MCP executor", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    const signal = new AbortController().signal;
    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current(
        {
          command: "execute_agent_tool",
          server_id: "context7",
          tool_name: "context7_get-library-docs",
          parameters: { library: "/docs" },
        },
        "chat-1",
        signal,
      );
    });

    expect(mockExecuteAgentTool).toHaveBeenCalledWith(
      "context7",
      "context7_get-library-docs",
      { library: "/docs" },
      signal,
    );
    expect(response).toMatchObject({
      ok: true,
      command: "execute_agent_tool",
      data: [{ items: [{ content: '{"answer": 42}' }] }],
    });
  });

  describe("manage_apps", () => {
    beforeEach(() => {
      mockGetApiSourceById.mockImplementation((id: string) =>
        id === "backend-1" ? backendApiSource : undefined,
      );
    });

    it("lists apps across backends, shared templates, and saved apps when backend_id is omitted", async () => {
      const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

      let response: Awaited<ReturnType<typeof result.current>> | undefined;
      await act(async () => {
        response = await result.current({
          command: "manage_apps",
          operation: "list",
        } as never);
      });

      expect(response).toMatchObject({ ok: true, command: "manage_apps" });
      const { apps } = response?.data as { apps: Record<string, unknown>[] };
      expect(apps).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            name: "Backend App",
            type: "backend",
            backend_id: "backend-1",
            backend_name: "My Custom Backend",
            is_shared: false,
            allow_customization: true,
          }),
          expect.objectContaining({
            name: "Shared Org App",
            type: "shared",
            backend_id: "shared-backend-1",
            backend_name: "Org Shared Backend",
            is_shared: true,
            created_by: "teammate@example.com",
            allow_customization: false,
          }),
          expect.objectContaining({
            name: "My Saved App",
            type: "saved",
            template_id: "saved-app-1",
            is_shared: false,
          }),
          expect.objectContaining({
            name: "Teammate Saved App",
            type: "saved",
            template_id: "shared-saved-app-1",
            is_shared: true,
          }),
        ]),
      );
    });

    it("scopes the app list to a shared backend when backend_id is provided", async () => {
      const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

      let response: Awaited<ReturnType<typeof result.current>> | undefined;
      await act(async () => {
        response = await result.current({
          command: "manage_apps",
          operation: "list",
          backend_id: "shared-backend-1",
        } as never);
      });

      expect(response).toMatchObject({ ok: true, command: "manage_apps" });
      const { apps } = response?.data as { apps: Record<string, unknown>[] };
      expect(apps).toHaveLength(1);
      expect(apps[0]).toMatchObject({ name: "Shared Org App", type: "shared" });
    });

    it("reads a shared app without backend_id", async () => {
      const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

      let response: Awaited<ReturnType<typeof result.current>> | undefined;
      await act(async () => {
        response = await result.current({
          command: "manage_apps",
          operation: "read",
          app_name: "Shared Org App",
        } as never);
      });

      expect(response).toMatchObject({
        ok: true,
        command: "manage_apps",
        data: {
          app: expect.objectContaining({
            name: "Shared Org App",
            type: "shared",
            is_shared: true,
            tabs: {},
          }),
        },
      });
    });

    it("instantiates a shared app using its shared backend source", async () => {
      const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

      let response: Awaited<ReturnType<typeof result.current>> | undefined;
      await act(async () => {
        response = await result.current({
          command: "manage_apps",
          operation: "instantiate",
          template_id: "shared-org-app",
        } as never);
      });

      expect(mockCreateCustomTemplateTab).toHaveBeenCalledWith(
        expect.objectContaining({
          template: expect.objectContaining({ name: "Shared Org App" }),
          source: expect.objectContaining({ id: "shared-backend-1" }),
        }),
      );
      expect(mockNavigate).toHaveBeenCalledWith("/app/new-dashboard-1", {
        replace: true,
      });
      expect(response).toMatchObject({
        ok: true,
        command: "manage_apps",
        data: {
          dashboard_id: "new-dashboard-1",
          app_name: "Shared Org App",
          active: true,
        },
      });
    });

    it("instantiates a saved app from its stored widgets", async () => {
      const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

      let response: Awaited<ReturnType<typeof result.current>> | undefined;
      await act(async () => {
        response = await result.current({
          command: "manage_apps",
          operation: "instantiate",
          template_id: "saved-app-1",
        } as never);
      });

      expect(mockAddTab).toHaveBeenCalledWith(
        expect.objectContaining({
          index: expect.any(String),
          data: expect.objectContaining({
            name: "My Saved App",
            type: "custom",
            templateId: "custom-saved-app-1",
          }),
        }),
        true,
      );
      const [createdTab] = mockAddTab.mock.calls[0];
      expect(mockNavigate).toHaveBeenCalledWith(`/app/${createdTab.index}`, {
        replace: true,
      });
      expect(response).toMatchObject({
        ok: true,
        command: "manage_apps",
        data: {
          dashboard_id: createdTab.index,
          app_name: "My Saved App",
          active: true,
        },
      });
    });

    it("errors when backend_id does not match any owned or shared backend", async () => {
      const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

      let response: Awaited<ReturnType<typeof result.current>> | undefined;
      await act(async () => {
        response = await result.current({
          command: "manage_apps",
          operation: "list",
          backend_id: "missing-backend",
        } as never);
      });

      expect(response).toMatchObject({
        ok: false,
        command: "manage_apps",
        error: {
          code: "invalid_request",
          message: "Backend 'missing-backend' not found.",
        },
      });
    });
  });

  it("loads skill content from the skills library store", async () => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());

    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current({
        command: "get_skill_content",
        slug: "equity-research",
        reason: "Need the full instructions",
      });
    });

    expect(mockGetSkillBySlug).toHaveBeenCalledWith("equity-research");
    expect(response).toMatchObject({
      ok: true,
      command: "get_skill_content",
      data: {
        skill: {
          slug: "equity-research",
          description: "Equity research instructions",
          contentMarkdown: "# Equity research",
          source: "model_selected",
        },
      },
    });
  });
  const runCommand = async (command: Record<string, unknown>) => {
    const { result } = renderHook(() => useWorkspaceBridgeCommandHandler());
    let response: Awaited<ReturnType<typeof result.current>> | undefined;
    await act(async () => {
      response = await result.current(command as never);
    });
    return response;
  };

  const setAccess = (access: UserAccess | null) => useAccessStore.setState({ access });

  it("falls back to the agent's skill when the library has no skill of that slug", async () => {
    mockGetSkillBySlug.mockReturnValue(undefined);
    mockFetchAgentSkill.mockResolvedValue({
      slug: "html-report",
      description: "Write an HTML report",
      content: "# HTML report",
    });

    const response = await runCommand({
      command: "get_skill_content",
      slug: "html-report",
    });

    expect(mockFetchAgentSkill).toHaveBeenCalledWith("html-report", undefined);
    expect(response).toMatchObject({
      ok: true,
      data: {
        skill: {
          slug: "html-report",
          description: "Write an HTML report",
          contentMarkdown: "# HTML report",
          source: "model_selected",
        },
      },
    });
  });

  it("reports a skill neither the library nor the agent has", async () => {
    mockGetSkillBySlug.mockReturnValue(undefined);
    mockFetchAgentSkill.mockRejectedValue(new Error("offline"));

    const response = await runCommand({ command: "get_skill_content", slug: "nope" });

    expect(response).toMatchObject({ ok: false, error: { code: "command_failed" } });
  });

  describe("account type", () => {
    it.each([
      ["User", { user_type: "User", sharing: "none" } as UserAccess, "User"],
      ["unknown", null, "unknown"],
    ])("refuses connections commands to a %s account", async (_label, access, shown) => {
      setAccess(access);

      for (const command of [
        "manage_backends",
        "save_mcp_server",
        "remove_mcp_servers",
        "save_skill",
        "delete_skills",
        "save_prompt",
        "delete_prompts",
      ]) {
        const response = await runCommand({
          command,
          request_id: "req-9",
          operation: "list",
        });
        expect(response).toEqual({
          ok: false,
          command,
          request_id: "req-9",
          message: `${command} needs an Admin or Developer account. Your account type is ${shown}; add it in the FINOS Workspace UI instead.`,
          error: {
            code: "unauthorized",
            message: `${command} needs an Admin or Developer account. Your account type is ${shown}; add it in the FINOS Workspace UI instead.`,
          },
        });
      }
      expect(mockHandleLibraryCommand).not.toHaveBeenCalled();
    });

    it("lets a User run the commands every account can run", async () => {
      setAccess({ user_type: "User", sharing: "none" });

      const list = await runCommand({ command: "list_skills" });
      const snapshot = await runCommand({ command: "get_workspace_snapshot" });

      expect(list).toMatchObject({ ok: true, command: "list_skills" });
      expect(snapshot).toMatchObject({ ok: true, command: "get_workspace_snapshot" });
    });

    it("hands the library commands of a Developer to the library handler", async () => {
      setAccess({ user_type: "Developer", sharing: "none" });

      const response = await runCommand({ command: "save_skill", slug: "a-skill" });

      expect(mockHandleLibraryCommand).toHaveBeenCalledWith(
        { command: "save_skill", slug: "a-skill" },
        { signal: undefined },
      );
      expect(response).toMatchObject({ ok: true, command: "save_skill" });
    });
  });

  describe("organization backends", () => {
    beforeEach(() => {
      const deleteApiSource = vi.fn();
      mockGetApiSourceById.mockReturnValue({
        id: "org-backend",
        name: "Org Backend",
        url: "https://org.example.com",
        isEntityBackend: true,
      });
      mockBackendConnectorState.mockReturnValue({
        getApiSourceById: mockGetApiSourceById,
        apiSources: [],
        deleteApiSource,
      });
    });

    it.each([
      "update",
      "remove",
    ])("refuses to %s an organization backend", async (operation) => {
      const response = await runCommand({
        command: "manage_backends",
        operation,
        backend_id: "org-backend",
        name: "Renamed",
      });

      expect(response).toMatchObject({
        ok: false,
        error: { code: "unauthorized" },
      });
      expect(response?.message).toContain("Org Backend");
      expect(
        mockBackendConnectorState().deleteApiSource as ReturnType<typeof vi.fn>,
      ).not.toHaveBeenCalled();
    });
  });

  it("refuses to create a dashboard with the id of a dashboard shared with the user", async () => {
    useSharedAppStore.setState({
      sharedItems: {
        "shared-dash": {
          index: "shared-dash",
          children: [],
          data: { name: "Shared", widgets: [], groups: [] },
        },
      },
    });

    const response = await runCommand({
      command: "manage_dashboard",
      operation: "create",
      name: "Mine",
      dashboard_id: "shared-dash",
    });

    expect(response).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    expect(mockCreateDashboard).not.toHaveBeenCalled();
  });

  it("leaves shared saved apps out of manage_apps for an account that cannot receive shares", async () => {
    setAccess({ user_type: "Developer", sharing: "none" });

    const response = await runCommand({ command: "manage_apps", operation: "list" });

    const { apps } = response?.data as { apps: { name: string }[] };
    expect(apps.map((app) => app.name)).toContain("My Saved App");
    expect(apps.map((app) => app.name)).not.toContain("Teammate Saved App");
  });
});
