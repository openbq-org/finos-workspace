import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { apiClient } from "~/api/api";
import { type Source, useBackendConnectorStore } from "~/lib/state/backendConnector";
import type { CopilotCommandResultT } from "~/lib/state/copilot";
import type { AddGenerativeWidgetInputArgumentsT, DataSourceT } from "~/lib/utils/ai";
import { provideWidgetContext, provideWidgetRows } from "~/lib/widgetRowsRegistry";
import { usePluginRegistryStore } from "~/plugins/registry";
import { PluginListingSchema } from "~/plugins/types";

vi.mock("react-router-dom", () => ({
  useParams: vi.fn(() => ({ id: "test-dashboard-id" })),
}));

vi.mock("uuid", () => ({
  v4: vi.fn(() => "mock-uuid-1234"),
}));

const mockAddWidget = vi.fn().mockResolvedValue("mock-widget-uuid");
const mockAddWidgets = vi.fn().mockResolvedValue(undefined);
const mockUpdateInnerTabs = vi.fn();
const mockRemoveWidget = vi.fn();
const mockGetDashboardWidgetData = vi.fn();
const mockCheckWidgetSignature = vi.fn();
const mockGetAppWidget = vi.fn();
const mockGetSharedDashWidget = vi.fn();
const mockGetWidgetById = vi.fn();
let mockItems: Record<
  string,
  {
    data?: {
      widgets?: Partial<{
        id: string;
        widgetId: string;
        storage: Record<string, unknown>;
      }>[];
      locked?: boolean;
    };
  }
> = {};

vi.mock("~/lib/state/app", () => ({
  DASHBOARD_LOCKED_MESSAGE: "Locked.",
  useAppStore: {
    getState: () => ({
      addWidget: mockAddWidget,
      addWidgets: mockAddWidgets,
      updateInnerTabs: mockUpdateInnerTabs,
      removeWidget: mockRemoveWidget,
      getWidgetById: mockGetWidgetById,
      items: mockItems,
    }),
  },
}));

vi.mock("~/lib/state/sharedApp", () => ({
  useSharedAppStore: {
    getState: () => ({
      getWidgetById: mockGetSharedDashWidget,
    }),
  },
}));

const mockAddArtifactToCurrentChat = vi.fn();
const mockGetCurrentChat = vi.fn();
const mockGetChat = vi.fn();

vi.mock("~/lib/state/copilot", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    useShallowCopilotStore: vi.fn(() => ({
      selectedCopilot: null,
      copilots: [],
    })),
    useCopilotStore: {
      getState: () => ({
        addArtifactToCurrentChat: mockAddArtifactToCurrentChat,
        getCurrentChat: mockGetCurrentChat,
        getChat: mockGetChat,
      }),
    },
  };
});

vi.mock("~/lib/state/copilotData", () => ({
  useShallowCopilotDataStore: vi.fn((selector) =>
    selector({
      getDashboardWidgetData: mockGetDashboardWidgetData,
      checkWidgetSignature: mockCheckWidgetSignature,
    }),
  ),
}));

vi.mock("~/components/AI/hooks/useGetAppWidgets", () => ({
  useShallowAppWidgetsStore: vi.fn((selector) =>
    selector({
      getAppWidget: mockGetAppWidget,
    }),
  ),
}));

vi.mock("~/components/AI/hooks/useStreaming", () => ({
  useShallowStreamingStore: vi.fn(() => ({})),
}));

const mockGetPreSignedUrl = vi.fn();

vi.mock("~/api/auth.api", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/api/auth.api")>()),
  getPreSignedUrl: (...args: unknown[]) => mockGetPreSignedUrl(...args),
}));

const mockCreateWidget = vi.fn().mockResolvedValue("mock-widget-uuid");
const mockReadWidget = vi.fn();
const mockUpdateWidget = vi.fn().mockResolvedValue(undefined);

vi.mock("~/api/workspace.api", () => ({
  createWidget: (...args: unknown[]) => mockCreateWidget(...args),
  readWidget: (...args: unknown[]) => mockReadWidget(...args),
  updateWidget: (...args: unknown[]) => mockUpdateWidget(...args),
}));

const mockGetJsonWidget = vi.fn();
const mockTriggerCustomEvent = vi.fn();

vi.mock("~/lib/utils", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    getJsonWidget: (...args: unknown[]) => mockGetJsonWidget(...args),
    triggerCustomEvent: (...args: unknown[]) => mockTriggerCustomEvent(...args),
  };
});

import {
  convertToCopilotData,
  extractUuidFromWidgetId,
  useFunctionCall,
} from "~/components/AI/hooks/useFunctionCall";
import { useManageNavigationBar } from "~/components/AI/hooks/useManageNavigationBar";
import { partial, required } from "../../../mocks";

describe("useFunctionCall", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockAddArtifactToCurrentChat.mockClear();
    mockGetCurrentChat.mockReturnValue({ uuid: "chat-1" });
    mockGetChat.mockImplementation((uuid) =>
      uuid === mockGetCurrentChat().uuid ? mockGetCurrentChat() : undefined,
    );
    mockCreateWidget.mockClear();
    mockReadWidget.mockReset();
    mockGetDashboardWidgetData.mockReset();
    mockCheckWidgetSignature.mockReset();
    mockGetAppWidget.mockReset();
    mockCheckWidgetSignature.mockReturnValue(false);
    mockGetSharedDashWidget.mockReset();
    mockGetWidgetById.mockReset();
    mockUpdateWidget.mockClear();
    mockItems = {};
    vi.stubGlobal("fetch", vi.fn());
    vi.mocked(apiClient.post).mockResolvedValue({
      data: { token: "agent-token", expires_in: 1800 },
    });
  });

  const renderUseFunctionCall = () => {
    return renderHook(() => useFunctionCall());
  };

  describe("getWidgetData", () => {
    it("reads a requested chat artifact by UUID from the active chat", async () => {
      mockGetCurrentChat.mockReturnValue({
        uuid: "chat-1",
        artifacts: [{ uuid: "old", type: "html", content: "<p>Report</p>" }],
      });
      const { result } = renderUseFunctionCall();
      const source = {
        origin: "Workspace",
        id: "chat-artifact:chat-1:old",
        input_args: {},
      };
      const [data] = await result.current.getWidgetData([source]);
      expect(data).toMatchObject({
        items: [
          {
            content: "<p>Report</p>",
            data_format: { data_type: "object", parse_as: "html" },
          },
        ],
      });
      mockGetCurrentChat.mockReturnValue({
        uuid: "chat-2",
        artifacts: [{ uuid: "old", type: "text", content: "Different chat" }],
      });
      const [missing] = await result.current.getWidgetData([source]);
      expect(missing).toHaveProperty("error_type");
      mockGetChat.mockReturnValueOnce({
        uuid: "chat-1",
        artifacts: [{ uuid: "old", type: "html", content: "<p>Report</p>" }],
      });
      const [background] = await result.current.getWidgetData([source], "chat-1");
      expect(background).toMatchObject({ items: [{ content: "<p>Report</p>" }] });
      expect(mockGetChat).toHaveBeenLastCalledWith("chat-1");
      expect(fetch).not.toHaveBeenCalled();
    });

    it("retains a WebP widget response as image bytes", async () => {
      mockGetAppWidget.mockReturnValue({
        widgetId: "figure",
        name: "Figure",
        type: "html",
        endpoint: "https://reference-backend.test/figure",
      });
      vi.mocked(fetch).mockResolvedValue(
        new Response(new Uint8Array([0, 127, 255]), {
          headers: { "content-type": "image/webp" },
        }),
      );
      const { result } = renderUseFunctionCall();
      const [source] = await result.current.getWidgetData([
        { origin: "Reference Backend", id: "figure", input_args: {} },
      ]);
      expect(source).toMatchObject({
        items: [{ content: "AH//", data_format: { data_type: "webp" } }],
      });
    });

    it("loads a plugin image artifact from its own chat", async () => {
      mockGetCurrentChat.mockReturnValue({
        uuid: "chat-1",
        artifacts: [
          {
            uuid: "figure",
            type: "plugin",
            data: { file: { name: "plot.gif", mime: "image/gif", base64: "R0lG" } },
          },
        ],
      });
      const { result } = renderUseFunctionCall();
      const [source] = await result.current.getWidgetData([
        { origin: "Workspace", id: "chat-artifact:chat-1:figure", input_args: {} },
      ]);
      expect(source).toMatchObject({
        items: [
          { content: "R0lG", data_format: { data_type: "gif", filename: "plot.gif" } },
        ],
      });
    });

    it("uses cached non-empty HTML string data", async () => {
      mockCheckWidgetSignature.mockReturnValue(true);
      mockReadWidget.mockReturnValue({
        data: "<section>Cached HTML</section>",
      });

      const { result } = renderUseFunctionCall();

      let response:
        | Awaited<ReturnType<typeof result.current.getWidgetData>>
        | undefined;
      await act(async () => {
        response = await result.current.getWidgetData([
          {
            origin: "Reference Backend",
            id: "html_widget",
            widget_uuid: "html-widget-uuid",
            input_args: {},
          },
        ]);
      });

      expect(required(response)[0]).toEqual({
        items: [
          {
            content: "<section>Cached HTML</section>",
            data_format: {
              data_type: "object",
              parse_as: "text",
            },
          },
        ],
        extra_citations: [],
      });
      expect(fetch).not.toHaveBeenCalled();
    });

    it("reads custom HTML widget responses as text", async () => {
      mockGetAppWidget.mockReturnValue({
        widgetId: "html_widget",
        name: "HTML Widget",
        type: "html",
        endpoint: "https://reference-backend.test/html",
      });
      vi.mocked(fetch).mockResolvedValue(
        new Response("<main>Endpoint HTML</main>", {
          headers: { "content-type": "text/html" },
        }),
      );

      const { result } = renderUseFunctionCall();

      let response:
        | Awaited<ReturnType<typeof result.current.getWidgetData>>
        | undefined;
      await act(async () => {
        response = await result.current.getWidgetData([
          {
            origin: "Reference Backend",
            id: "html_widget",
            input_args: {},
          },
        ]);
      });

      expect(required(response)[0]).toEqual({
        items: [
          {
            content: "<main>Endpoint HTML</main>",
            data_format: {
              data_type: "object",
              parse_as: "html",
            },
          },
        ],
        extra_citations: [],
      });
    });

    it("asks the API to call its own data backend, and sends others no credentials", async () => {
      useBackendConnectorStore.setState({
        apiSources: [
          partial<Source>({
            id: "src-1",
            url: "https://reference-backend.test",
            endpointHeaders: [
              { key: "X-API-KEY", value: "" },
              { key: "token", value: "", location: "query" },
            ],
          }),
        ],
      });
      vi.mocked(fetch).mockImplementation(
        async () =>
          new Response("[]", { headers: { "content-type": "application/json" } }),
      );
      const requestFor = async (endpoint: string) => {
        mockGetAppWidget.mockReturnValue({
          widgetId: "prices",
          name: "Prices",
          type: "markdown",
          endpoint,
          sourceId: "src-1",
          params: [{ paramName: "limit", type: "number" }],
        });
        const { result } = renderUseFunctionCall();
        await act(async () => {
          await result.current.getWidgetData([
            {
              origin: "Reference Backend",
              id: "prices",
              input_args: { limit: 5 },
            },
          ]);
        });
        return vi.mocked(fetch).mock.calls.at(-1) as [string, RequestInit];
      };

      const [ownRoute, ownInit] = await requestFor(
        "https://reference-backend.test/prices",
      );
      expect(ownRoute).toMatch(/\/app\/data-connectors\/api-source\/src-1\/request$/);
      const sent = JSON.parse(String(ownInit.body));
      expect(new URL(sent.url).origin).toBe("https://reference-backend.test");
      expect(new URL(sent.url).searchParams.get("limit")).toBe("5");
      expect(new URL(sent.url).searchParams.has("token")).toBe(false);
      expect(JSON.stringify(ownInit)).not.toContain("backend-key");

      const [otherUrl, otherInit] = await requestFor("https://elsewhere.test/prices");
      expect(new URL(otherUrl).origin).toBe("https://elsewhere.test");
      expect(new URL(otherUrl).searchParams.get("limit")).toBe("5");
      expect(new Headers(otherInit.headers).has("X-API-KEY")).toBe(false);

      useBackendConnectorStore.setState({ apiSources: [] });
    });

    it("asks a plugin card for all of its rows when it offers them", async () => {
      const rows = Array.from({ length: 5000 }, (_, i) => ({ id: i, value: i * 2 }));
      mockCheckWidgetSignature.mockReturnValue(true);
      const withdraw = provideWidgetRows("plugin-card-uuid", async () => rows);
      const { result } = renderUseFunctionCall();
      const source = {
        origin: "Reference Backend",
        id: "positions_file",
        widget_uuid: "plugin-card-uuid",
        input_args: {},
      };

      await act(async () => {
        await expect(result.current.getWidgetData([source])).resolves.toEqual([
          { items: [{ content: JSON.stringify(rows) }] },
        ]);
      });
      expect(mockReadWidget).not.toHaveBeenCalled();
      expect(fetch).not.toHaveBeenCalled();

      withdraw();
      const failing = provideWidgetRows("plugin-card-uuid", () =>
        Promise.reject(new Error("copilotRows did not answer in time")),
      );
      await act(async () => {
        await expect(result.current.getWidgetData([source])).resolves.toEqual([
          {
            error_type: "unexpected_error",
            content: "copilotRows did not answer in time",
          },
        ]);
      });
      failing();
    });

    it("gives a plugin card's rows with what the plugin says the card shows now", async () => {
      const rows = [{ label: "Berlin", value: 4 }];
      const context = { filtered_by: { shapes: ["Area 1"], marks_inside: 1 } };
      mockCheckWidgetSignature.mockReturnValue(true);
      const withdrawRows = provideWidgetRows("plugin-card-uuid", async () => rows);
      const withdrawContext = provideWidgetContext(
        "plugin-card-uuid",
        async () => context,
      );
      const { result } = renderUseFunctionCall();
      const source = {
        origin: "Reference Backend",
        id: "positions_file",
        widget_uuid: "plugin-card-uuid",
        input_args: {},
      };

      await act(async () => {
        await expect(result.current.getWidgetData([source])).resolves.toEqual([
          {
            items: [
              { content: JSON.stringify(rows) },
              {
                content: JSON.stringify({ widget_context: context }),
                data_format: { data_type: "object", parse_as: "text" },
              },
            ],
          },
        ]);
      });

      withdrawContext();
      const failing = provideWidgetContext("plugin-card-uuid", () =>
        Promise.reject(new Error("copilotContext did not answer in time")),
      );
      await act(async () => {
        await expect(result.current.getWidgetData([source])).resolves.toEqual([
          { items: [{ content: JSON.stringify(rows) }] },
        ]);
      });
      failing();
      withdrawRows();
    });

    it("leaves out a plugin card's context when the call asks for other arguments", async () => {
      mockCheckWidgetSignature.mockReturnValue(false);
      const context = vi.fn(async () => ({ shows: "the card as it is" }));
      const withdraw = provideWidgetContext("plugin-card-uuid", context);
      mockGetJsonWidget.mockResolvedValue([{ value: 1 }]);
      mockGetWidgetById.mockReturnValue(undefined);
      const { result } = renderUseFunctionCall();

      await act(async () => {
        await result.current.getWidgetData([
          {
            origin: "Reference Backend",
            id: "positions_file",
            widget_uuid: "plugin-card-uuid",
            input_args: { region: "Europe" },
          },
        ]);
      });
      expect(context).not.toHaveBeenCalled();
      withdraw();
    });

    it("does not re-fetch a file that only a plugin can read", async () => {
      usePluginRegistryStore.getState().setListing(
        PluginListingSchema.parse({
          enabled: true,
          etag: "1",
          plugins: [
            {
              id: "grid-kit",
              version: "1.0.0",
              name: "Grid kit",
              digest: `sha256-${"A".repeat(43)}`,
              entry: { module: "entry.js", styles: [] },
              files: { "entry.js": { size: 10, sha256: "a".repeat(64) } },
              csp: {},
              widgets: [
                {
                  id: "file",
                  name: "File",
                  handles: [{ type: "grid-file", response: { accepts: "file" } }],
                  permissions: ["core:data:read"],
                },
              ],
            },
          ],
          vizHandlers: { "grid-file": { plugin: "grid-kit", widget: "file" } },
        }),
      );
      mockGetAppWidget.mockReturnValue({
        widgetId: "positions_file",
        name: "Positions",
        type: "grid-file",
        endpoint: "https://reference-backend.test/positions.xlsx",
      });

      const { result } = renderUseFunctionCall();
      let response:
        | Awaited<ReturnType<typeof result.current.getWidgetData>>
        | undefined;
      await act(async () => {
        response = await result.current.getWidgetData([
          { origin: "Reference Backend", id: "positions_file", input_args: {} },
        ]);
      });
      expect(required(response)[0]).toMatchObject({
        error_type: "not_found",
        content: expect.stringContaining("its rows come only from its card"),
      });
      expect(fetch).not.toHaveBeenCalled();
      usePluginRegistryStore.getState().clear();
    });

    it.each([
      [
        () => mockGetPreSignedUrl.mockResolvedValueOnce({}),
        "incomplete download link or filename",
      ],
      [
        () =>
          mockGetPreSignedUrl.mockRejectedValueOnce({
            isAxiosError: true,
            response: { status: 503 },
          }),
        "HTTP 503",
      ],
    ] as const)("reports the file service failure for an unreadable attachment", async (setup, message) => {
      setup();
      const { result } = renderUseFunctionCall();
      const [source] = await result.current.getWidgetData([
        {
          origin: "the backend",
          id: "file-891acdc9-d893-47b8-82ce-4ff573db84a2",
          input_args: {},
        },
      ]);
      expect(source).toMatchObject({
        error_type: "gateway_error",
        content: expect.stringContaining(message),
      });
    });

    it("resolves dropped-file widgets from the widget id, not the composer store", async () => {
      const fileUuid = "11111111-2222-3333-4444-555555555555";
      mockGetPreSignedUrl.mockResolvedValue({
        pre_signed_url: `https://files.test/${fileUuid}.pdf?Expires=1800`,
        original_file_name: "dailyreport.pdf",
      });

      const { result } = renderUseFunctionCall();

      let response:
        | Awaited<ReturnType<typeof result.current.getWidgetData>>
        | undefined;
      await act(async () => {
        response = await result.current.getWidgetData([
          {
            origin: "the backend",
            id: `file-${fileUuid}`,
            input_args: {},
          },
        ]);
      });

      expect(mockGetPreSignedUrl).toHaveBeenCalledWith(fileUuid, 3600);
      expect(required(response)[0]).toMatchObject({
        items: [
          {
            url: `https://files.test/${fileUuid}.pdf?Expires=1800`,
            data_format: { data_type: "pdf", filename: "dailyreport.pdf" },
          },
        ],
      });
    });
  });

  describe("getCustomWidgetsData", () => {
    it("falls back to already-loaded dashboard data when the widget is not in the registry", async () => {
      const rows = [{ date: "1980-01-02", value: 1 }];
      const jsonString = JSON.stringify(rows);
      const dataSource: DataSourceT = {
        origin: "Widget Studio",
        id: "widget_studio-f90cedd9-d890-4b68-9e0d-87e120af92ac",
        widget_uuid: "dashboard-widget-uuid",
        input_args: {},
      };

      mockGetDashboardWidgetData.mockReturnValue({ data: rows });

      vi.mocked(fetch).mockResolvedValueOnce(
        new Response(jsonString, {
          headers: { "Content-Type": "application/json" },
        }),
      );
      const { result } = renderUseFunctionCall();
      const getWidgetData = result.current.getWidgetData;

      await act(async () => {
        await expect(getWidgetData([dataSource])).resolves.toContainEqual({
          items: [{ content: jsonString }],
        });
      });
    });

    it("falls back to shared dashboard widget when the widget is not in the registry", async () => {
      const rows = [{ date: "1980-01-02", value: 1 }];
      const jsonString = JSON.stringify(rows);
      const dataSource: DataSourceT = {
        origin: "Widget Studio",
        id: "widget_studio-f90cedd9-d890-4b68-9e0d-87e120af92ac",
        widget_uuid: "dashboard-widget-uuid",
        input_args: {},
      };

      mockGetSharedDashWidget.mockReturnValue({
        endpoint: "http://example.com",
        type: "table",
      });

      vi.mocked(fetch).mockResolvedValueOnce(
        new Response(jsonString, {
          headers: { "Content-Type": "application/json" },
        }),
      );

      const { result } = renderUseFunctionCall();
      const getWidgetData = result.current.getWidgetData;

      await act(async () => {
        await expect(getWidgetData([dataSource])).resolves.toContainEqual({
          items: [{ content: jsonString }],
        });
      });
      expect(mockGetSharedDashWidget).toHaveBeenCalledWith("dashboard-widget-uuid");
    });

    it("asks a widget with raw for its rows and reads them at data.rawDataKey", async () => {
      const records = [{ month: "Jan", a: 43, b: 28 }];
      const dataSource: DataSourceT = {
        origin: "Widget Studio",
        id: "widget_studio-raw-plotly",
        widget_uuid: "dashboard-widget-uuid",
        input_args: {},
      };
      mockGetSharedDashWidget.mockReturnValue({
        endpoint: "http://example.com/fig",
        type: "plotly",
        raw: true,
        data: { dataKey: "results.chart", rawDataKey: "results.records" },
      });
      vi.mocked(fetch).mockResolvedValueOnce(
        Response.json({ results: { chart: { data: [] }, records } }),
      );

      const { result } = renderUseFunctionCall();
      await act(async () => {
        await expect(
          result.current.getWidgetData([dataSource]),
        ).resolves.toContainEqual({
          items: [{ content: JSON.stringify(records) }],
        });
      });
      const [url] = vi.mocked(fetch).mock.calls.at(-1) as [string, RequestInit];
      expect(new URL(url).searchParams.get("raw")).toBe("true");
    });

    it("reads an html widget's rows as JSON, not as its page", async () => {
      const rows = [{ month: "Jan", a: 43 }];
      const dataSource: DataSourceT = {
        origin: "Widget Studio",
        id: "widget_studio-raw-html",
        widget_uuid: "dashboard-widget-uuid",
        input_args: {},
      };
      mockGetSharedDashWidget.mockReturnValue({
        endpoint: "http://example.com/page",
        type: "html",
        raw: true,
      });
      vi.mocked(fetch).mockResolvedValueOnce(Response.json({ results: rows }));

      const { result } = renderUseFunctionCall();
      await act(async () => {
        await expect(
          result.current.getWidgetData([dataSource]),
        ).resolves.toContainEqual({
          items: [{ content: JSON.stringify(rows) }],
        });
      });
    });

    it("throws NOT_FOUND when the widget is missing and no dashboard data exists", async () => {
      const dataSource: DataSourceT = {
        origin: "Widget Studio",
        id: "widget_studio-missing",
        widget_uuid: "dashboard-widget-uuid",
        input_args: {},
      };

      const { result } = renderUseFunctionCall();
      const getWidgetData = result.current.getWidgetData;

      await act(async () => {
        await expect(getWidgetData([dataSource])).resolves.toContainEqual({
          content: "Widget with id widget_studio-missing not found",
          error_type: "not_found",
        });
      });
    });

    it("throws NOT_FOUND when the widget is missing and has no widget_uuid", async () => {
      const dataSource: DataSourceT = {
        origin: "Widget Studio",
        id: "widget_studio-missing",
        input_args: {},
      };

      const { result } = renderUseFunctionCall();
      const getWidgetData = result.current.getWidgetData;
      await act(async () => {
        await expect(getWidgetData([dataSource])).resolves.toContainEqual({
          content: "Widget with id widget_studio-missing not found",
          error_type: "not_found",
        });
      });
    });
  });

  describe("getWidgetsParamOptions", () => {
    it("should throw error when widget is not found", async () => {
      const paramOptionsQuery = {
        origin: "Sandbox",
        id: "non-existent-widget",
        param: "test-param",
        options_endpoint_input_args: {},
      };

      const { result } = renderUseFunctionCall();
      const getParamOptions = result.current.getParamOptions;

      await act(async () => {
        await expect(getParamOptions([paramOptionsQuery])).resolves.toContainEqual({
          content: "Widget with id non-existent-widget not found",
          error_type: "not_found",
        });
      });
    });

    it("should throw error when param is not found on widget", async () => {
      mockGetAppWidget.mockReturnValue({
        params: [{ paramName: "other-param", type: "text" }],
      });
      const paramOptionsQuery = {
        origin: "Sandbox",
        id: "test-widget",
        param: "missing-param",
        options_endpoint_input_args: {},
      };

      const { result } = renderUseFunctionCall();
      const getParamOptions = result.current.getParamOptions;

      await act(async () => {
        await expect(getParamOptions([paramOptionsQuery])).resolves.toContainEqual({
          content: "Param missing-param not found",
          error_type: "unexpected_error",
        });
      });
    });

    it("should throw error when endpoint param has no optionsEndpoint", async () => {
      mockGetAppWidget.mockReturnValue({
        params: [{ paramName: "test-param", type: "endpoint" }],
      });

      const paramOptionsQuery = {
        origin: "Sandbox",
        id: "test-widget",
        param: "test-param",
        options_endpoint_input_args: {},
      };

      const { result } = renderUseFunctionCall();
      const getParamOptions = result.current.getParamOptions;

      await act(async () => {
        await expect(getParamOptions([paramOptionsQuery])).resolves.toContainEqual({
          content: "Endpoint not found for param test-param",
          error_type: "unexpected_error",
        });
      });
    });
  });

  describe("addGenerativeWidget", () => {
    beforeEach(() => {
      setupDashboard();
    });

    it("refuses to add a widget to a locked dashboard and says why", async () => {
      mockItems["test-dashboard-id"].data = { widgets: [], locked: true };
      const { result } = renderUseFunctionCall();

      let response: CopilotCommandResultT[] | undefined;
      await act(async () => {
        response = await result.current.addGenerativeWidget({
          widget_type: "note",
          data: "<p>Hello</p>",
          name: "Note",
        });
      });

      expect(response).toEqual([
        {
          status: "error",
          message: "Dashboard 'test-dashboard-id' is locked. Locked.",
        },
      ]);
      expect(mockAddWidget).not.toHaveBeenCalled();
    });

    describe("note widget creation", () => {
      it("should create a note widget with string data", async () => {
        const { result } = renderUseFunctionCall();
        const { addGenerativeWidget } = result.current;

        const config: AddGenerativeWidgetInputArgumentsT = {
          widget_type: "note",
          data: "<p>Hello World</p>",
          name: "Test Note",
          description: "A test note widget",
        };

        let response: Awaited<ReturnType<typeof addGenerativeWidget>> | undefined;
        await act(async () => {
          response = await addGenerativeWidget(config);
        });

        expect(required(response)[0].status).toBe("success");
        expect(required(response)[0].message).toContain("Test Note");

        expect(mockAddWidget).toHaveBeenCalledWith("test-dashboard-id", {
          id: "mock-uuid-1234",
          name: "Test Note",
          description: "A test note widget",
          type: "custom",
          widgetId: "markdown",
          gridData: { x: 0, y: 0, w: 40, h: 12, i: "mock-uuid-1234" },
          storage: { text: "<p>Hello World</p>", citations: [], artifacts: [] },
        });
      });

      it("should create a markdown widget when note citations are provided", async () => {
        const { result } = renderUseFunctionCall();
        const { addGenerativeWidget } = result.current;

        const citations = [
          {
            id: "cite-1",
            signature: "web|example",
            source_info: { type: "web", name: "https://example.com" },
          },
        ];
        const config: AddGenerativeWidgetInputArgumentsT = {
          widget_type: "note",
          data: "Market update <|start_citation_id|>cite-1<|end_citation_id|>",
          name: "Cited Note",
          citations,
        };

        await act(async () => {
          await addGenerativeWidget(config);
        });

        expect(mockAddWidget).toHaveBeenCalledWith("test-dashboard-id", {
          id: "mock-uuid-1234",
          name: "Cited Note",
          description: undefined,
          type: "custom",
          widgetId: "markdown",
          gridData: { x: 0, y: 0, w: 40, h: 12, i: "mock-uuid-1234" },
          storage: {
            text: "Market update <|start_citation_id|>cite-1<|end_citation_id|>",
            citations,
            artifacts: [],
          },
        });
      });

      it("should create a markdown widget when note artifacts are provided", async () => {
        const { result } = renderUseFunctionCall();
        const { addGenerativeWidget } = result.current;

        const artifact = {
          uuid: "html-artifact-uuid",
          name: "html_artifact_6725b",
          description: "Country exposure report",
          type: "html",
          content: "<p>United States: 67.61</p>",
        };
        const artifacts = [
          {
            content: artifact.content,
            source_info: {
              uuid: artifact.uuid,
              name: artifact.name,
              description: "Country exposure report",
            },
            data_format: { parse_as: "html" },
          },
        ];
        const config: AddGenerativeWidgetInputArgumentsT = {
          widget_type: "note",
          data: "See report <|start_artifact_id|>html_artifact_6725b<|end_artifact_id|>",
          name: "Artifact Note",
          artifacts,
        };

        await act(async () => {
          await addGenerativeWidget(config);
        });

        expect(mockAddWidget).toHaveBeenCalledWith("test-dashboard-id", {
          id: "mock-uuid-1234",
          name: "Artifact Note",
          description: undefined,
          type: "custom",
          widgetId: "markdown",
          gridData: { x: 0, y: 0, w: 40, h: 12, i: "mock-uuid-1234" },
          storage: {
            text: "See report <|start_artifact_id|>html_artifact_6725b<|end_artifact_id|>",
            citations: [],
            artifacts: [artifact],
          },
        });
      });
    });

    describe("error handling", () => {
      it("should return error result when addWidget fails", async () => {
        mockAddWidget.mockRejectedValueOnce(new Error("Failed to add widget"));

        const { result } = renderUseFunctionCall();
        const { addGenerativeWidget } = result.current;

        const config: AddGenerativeWidgetInputArgumentsT = {
          widget_type: "note",
          data: "Test content",
          name: "Error Test",
        };

        let response: Awaited<ReturnType<typeof addGenerativeWidget>> | undefined;
        await act(async () => {
          response = await addGenerativeWidget(config);
        });

        expect(required(response)[0].status).toBe("error");
        expect(required(response)[0].message).toBe("Failed to add widget");
      });

      it("should handle unknown errors gracefully", async () => {
        mockAddWidget.mockRejectedValueOnce("Unknown error string");

        const { result } = renderUseFunctionCall();
        const { addGenerativeWidget } = result.current;

        const config: AddGenerativeWidgetInputArgumentsT = {
          widget_type: "note",
          data: "Test content",
          name: "Unknown Error Test",
        };

        let response: Awaited<ReturnType<typeof addGenerativeWidget>> | undefined;
        await act(async () => {
          response = await addGenerativeWidget(config);
        });

        expect(required(response)[0].status).toBe("error");
        expect(required(response)[0].message).toBe("Unknown error creating widget");
      });
    });

    describe("widget_info fetch", () => {
      it("should use AI-generated title/description from widget_info endpoint", async () => {
        vi.mocked(fetch).mockResolvedValueOnce(
          new Response(JSON.stringify({ title: "AI Title", description: "AI Desc" }), {
            status: 200,
          }),
        );

        const { result } = renderUseFunctionCall();
        const { addGenerativeWidget } = result.current;

        const config: AddGenerativeWidgetInputArgumentsT = {
          widget_type: "note",
          data: "# Report",
          name: "Original Name",
          description: "Original Desc",
        };

        await act(async () => {
          await addGenerativeWidget(config);
        });

        expect(fetch).toHaveBeenCalledWith(
          expect.stringContaining("/v1/generate/widget_info"),
          expect.objectContaining({ method: "POST" }),
        );
        const [, init] = vi.mocked(fetch).mock.calls[0];
        expect(JSON.parse(init?.body as string)).toEqual({
          widget_generation_request: {
            name: "Original Name",
            description: "Original Desc",
            widget_data: "# Report",
          },
        });

        expect(mockAddWidget).toHaveBeenCalledWith(
          "test-dashboard-id",
          expect.objectContaining({
            name: "AI Title",
            description: "AI Desc",
          }),
        );
      });

      it("should fall back to original name/description when widget_info fails", async () => {
        vi.mocked(fetch).mockRejectedValueOnce(new Error("Network error"));

        const { result } = renderUseFunctionCall();
        const { addGenerativeWidget } = result.current;

        const config: AddGenerativeWidgetInputArgumentsT = {
          widget_type: "note",
          data: "# Report",
          name: "Fallback Name",
          description: "Fallback Desc",
        };

        await act(async () => {
          await addGenerativeWidget(config);
        });

        expect(mockAddWidget).toHaveBeenCalledWith(
          "test-dashboard-id",
          expect.objectContaining({
            name: "Fallback Name",
            description: "Fallback Desc",
          }),
        );
      });
    });
  });

  describe("addWidgetToDashboard - inner_tab", () => {
    it("should resolve inner_tab to uiArgs.innerTab and pass dataArgs through", async () => {
      setupDashboard({
        navBarTabs: [
          { id: "overview", name: "Overview" },
          { id: "charts", name: "Charts" },
        ],
      });

      const { result } = renderUseFunctionCall();
      const { addWidgetToDashboard } = result.current;

      await act(async () => {
        await addWidgetToDashboard([
          {
            origin: "Sandbox",
            id: "some_widget",
            input_args: {
              inner_tab: "Overview",
              ticker: "AAPL",
            },
          },
        ]);
      });

      const callArgs = mockCreateWidget.mock.calls[0][3];
      expect(callArgs.dataArgs).toEqual({
        inner_tab: "Overview",
        ticker: "AAPL",
      });
      expect(callArgs.uiArgs).toEqual(
        expect.objectContaining({ innerTab: "overview" }),
      );
    });

    it("should create widget without innerTab when no nav bar exists", async () => {
      setupDashboard();

      const { result } = renderUseFunctionCall();
      const { addWidgetToDashboard } = result.current;

      await act(async () => {
        await addWidgetToDashboard([
          {
            origin: "Sandbox",
            id: "some_widget",
            input_args: {
              inner_tab: "Overview",
              ticker: "AAPL",
            },
          },
        ]);
      });

      const callArgs = mockCreateWidget.mock.calls[0][3];
      expect(callArgs.dataArgs).toEqual({
        inner_tab: "Overview",
        ticker: "AAPL",
      });
      expect(callArgs.uiArgs?.innerTab).toBeUndefined();
    });
  });

  describe("updateWidgetInDashboard", () => {
    it("writes the content of a Copilot note to the text of its markdown widget", async () => {
      mockGetWidgetById.mockReturnValue({ id: "note-1", widgetId: "markdown" });
      const { result } = renderUseFunctionCall();

      let response: CopilotCommandResultT[] = [];
      await act(async () => {
        response = await result.current.updateWidgetInDashboard([
          {
            origin: "Workspace",
            id: "markdown",
            widget_uuid: "note-1",
            input_args: { content: "# New text", name: "New name", description: "Why" },
          },
        ]);
      });

      expect(response[0].status).toBe("success");
      expect(mockUpdateWidget).toHaveBeenCalledWith("test-dashboard-id", "note-1", {
        dataArgs: { content: "# New text", name: "New name", description: "Why" },
        uiArgs: { text: "# New text", name: "New name", description: "Why" },
      });
    });

    it("leaves a markdown widget fed by an endpoint to its params", async () => {
      mockGetWidgetById.mockReturnValue({
        id: "md-1",
        widgetId: "report",
        endpoint: { url: "https://example.com/report.md" },
      });
      const { result } = renderUseFunctionCall();

      await act(async () => {
        await result.current.updateWidgetInDashboard([
          {
            origin: "My backend",
            id: "report",
            widget_uuid: "md-1",
            input_args: { content: "ignored", ticker: "AAPL" },
          },
        ]);
      });

      expect(mockUpdateWidget.mock.calls[0][2].uiArgs).toBeUndefined();
    });
  });

  describe("addGenerativeWidget - inner_tab", () => {
    it("should assign innerTab when inner_tab matches a nav bar tab", async () => {
      setupDashboard({
        navBarTabs: [
          { id: "overview", name: "Overview" },
          { id: "charts", name: "Charts" },
        ],
      });

      const { result } = renderUseFunctionCall();
      const { addGenerativeWidget } = result.current;

      const config: AddGenerativeWidgetInputArgumentsT = {
        widget_type: "note",
        data: "Some content",
        name: "Test Note",
        inner_tab: "Charts",
      };

      await act(async () => {
        await addGenerativeWidget(config);
      });

      expect(mockAddWidget).toHaveBeenCalledWith(
        "test-dashboard-id",
        expect.objectContaining({ innerTab: "charts" }),
      );
    });

    it("should not set innerTab when no nav bar exists", async () => {
      setupDashboard();

      const { result } = renderUseFunctionCall();
      const { addGenerativeWidget } = result.current;

      const config: AddGenerativeWidgetInputArgumentsT = {
        widget_type: "note",
        data: "Some content",
        name: "Test Note",
        inner_tab: "Charts",
      };

      await act(async () => {
        await addGenerativeWidget(config);
      });

      const widgetArg = mockAddWidget.mock.calls[0][1];
      expect(widgetArg.innerTab).toBeUndefined();
    });

    describe("?tab= URL fallback", () => {
      const navBarTabs = [
        { id: "overview", name: "Overview" },
        { id: "charts", name: "Charts" },
      ];

      afterEach(() => {
        window.history.pushState({}, "", "/");
      });

      it("falls back to the URL tab when inner_tab is omitted on the current dashboard", async () => {
        setupDashboard({ navBarTabs });
        window.history.pushState({}, "", "/?tab=charts");

        const { result } = renderUseFunctionCall();

        await act(async () => {
          await result.current.addGenerativeWidget({
            widget_type: "note",
            data: "Some content",
            name: "Test Note",
          });
        });

        expect(mockAddWidget).toHaveBeenCalledWith(
          "test-dashboard-id",
          expect.objectContaining({ innerTab: "charts" }),
        );
      });

      it("prefers an explicit inner_tab over the URL tab", async () => {
        setupDashboard({ navBarTabs });
        window.history.pushState({}, "", "/?tab=overview");

        const { result } = renderUseFunctionCall();

        await act(async () => {
          await result.current.addGenerativeWidget({
            widget_type: "note",
            data: "Some content",
            name: "Test Note",
            inner_tab: "Charts",
          });
        });

        expect(mockAddWidget).toHaveBeenCalledWith(
          "test-dashboard-id",
          expect.objectContaining({ innerTab: "charts" }),
        );
      });

      it("ignores the URL tab when targeting a different dashboard", async () => {
        mockItems["other-dashboard-id"] = {
          data: {
            widgets: [
              {
                id: "nav-bar-widget-id",
                widgetId: "navigation_bar",
                storage: { tabs: navBarTabs },
              },
            ],
          },
        };
        window.history.pushState({}, "", "/?tab=charts");

        const { result } = renderUseFunctionCall();

        await act(async () => {
          await result.current.addGenerativeWidget(
            {
              widget_type: "note",
              data: "Some content",
              name: "Test Note",
            },
            { dashboardId: "other-dashboard-id" },
          );
        });

        const widgetArg = mockAddWidget.mock.calls[0][1];
        expect(widgetArg.innerTab).toBeUndefined();
      });
    });
  });

  function setupDashboard(
    opts: { navBarTabs?: { id: string; name: string }[]; navBarId?: string } = {},
  ) {
    const widgets: Partial<{
      id: string;
      widgetId: string;
      storage: Record<string, unknown>;
    }>[] = [];
    if (opts.navBarTabs) {
      widgets.push({
        id: opts.navBarId || "nav-bar-widget-id",
        widgetId: "navigation_bar",
        storage: { tabs: opts.navBarTabs },
      });
    }
    mockItems["test-dashboard-id"] = {
      data: { widgets },
    };
  }

  describe("manageNavigationBar", () => {
    describe("create", () => {
      it("should create a navigation bar with tabs when none exists", async () => {
        setupDashboard();
        mockGetJsonWidget.mockReturnValue({
          widgetId: "navigation_bar",
          storage: {},
        });

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "create",
            tabs: [{ name: "Overview" }, { name: "Analysis" }],
          });
        });

        expect(required(response)[0].status).toBe("success");
        expect(required(response)[0].message).toContain("Overview");
        expect(required(response)[0].message).toContain("Analysis");
        expect(mockAddWidgets).toHaveBeenCalledWith(
          "test-dashboard-id",
          expect.arrayContaining([
            expect.objectContaining({
              widgetId: "navigation_bar",
              storage: {
                tabs: [
                  { id: "overview", name: "Overview" },
                  { id: "analysis", name: "Analysis" },
                ],
              },
            }),
          ]),
        );
      });

      it("should return error when navigation bar already exists", async () => {
        setupDashboard({
          navBarTabs: [{ id: "tab-1", name: "Tab 1" }],
        });

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "create",
            tabs: [{ name: "New Tab" }],
          });
        });

        expect(required(response)[0].status).toBe("error");
        expect(required(response)[0].message).toContain("already exists");
      });

      it("should return error when no tabs provided", async () => {
        setupDashboard();

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "create",
            tabs: [],
          });
        });

        expect(required(response)[0].status).toBe("error");
        expect(required(response)[0].message).toContain("At least one tab");
      });

      it("should return error on duplicate slugified tab names", async () => {
        setupDashboard();
        mockGetJsonWidget.mockReturnValue({
          widgetId: "navigation_bar",
          storage: {},
        });

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "create",
            tabs: [{ name: "Tab A" }, { name: "tab-a" }],
          });
        });

        expect(required(response)[0].status).toBe("error");
        expect(required(response)[0].message).toContain("Duplicate tab name");
      });
    });

    describe("add_tabs", () => {
      it("should add new tabs to existing navigation bar", async () => {
        setupDashboard({
          navBarTabs: [{ id: "overview", name: "Overview" }],
        });

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "add_tabs",
            tabs: [{ name: "Charts" }],
          });
        });

        expect(required(response)[0].status).toBe("success");
        expect(required(response)[0].message).toContain("Charts");
        expect(mockUpdateInnerTabs).toHaveBeenCalled();
        expect(mockTriggerCustomEvent).toHaveBeenCalled();
      });

      it("should return error when no navigation bar exists", async () => {
        setupDashboard();

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "add_tabs",
            tabs: [{ name: "Charts" }],
          });
        });

        expect(required(response)[0].status).toBe("error");
        expect(required(response)[0].message).toContain("No navigation bar found");
      });

      it("should return error when tab already exists by slug", async () => {
        setupDashboard({
          navBarTabs: [{ id: "overview", name: "Overview" }],
        });

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "add_tabs",
            tabs: [{ name: "Overview" }],
          });
        });

        expect(required(response)[0].status).toBe("error");
        expect(required(response)[0].message).toContain("already exists");
      });
    });

    describe("remove_tabs", () => {
      it("should remove specified tabs", async () => {
        setupDashboard({
          navBarTabs: [
            { id: "overview", name: "Overview" },
            { id: "charts", name: "Charts" },
            { id: "analysis", name: "Analysis" },
          ],
        });

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "remove_tabs",
            tabs: [{ name: "Charts" }],
          });
        });

        expect(required(response)[0].status).toBe("success");
        expect(required(response)[0].message).toContain("Removed tabs: Charts");
        expect(mockUpdateInnerTabs).toHaveBeenCalled();
      });

      it("should remove entire navbar when all tabs removed", async () => {
        setupDashboard({
          navBarTabs: [{ id: "overview", name: "Overview" }],
          navBarId: "nav-widget-1",
        });

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "remove_tabs",
            tabs: [{ name: "Overview" }],
          });
        });

        expect(required(response)[0].status).toBe("success");
        expect(required(response)[0].message).toContain(
          "Navigation bar has been deleted",
        );
        expect(mockRemoveWidget).toHaveBeenCalledWith(
          "test-dashboard-id",
          "nav-widget-1",
        );
      });

      it("should report which tabs were not found", async () => {
        setupDashboard({
          navBarTabs: [
            { id: "overview", name: "Overview" },
            { id: "charts", name: "Charts" },
          ],
        });

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "remove_tabs",
            tabs: [{ name: "Overview" }, { name: "Nonexistent" }],
          });
        });

        expect(required(response)[0].status).toBe("success");
        expect(required(response)[0].message).toContain("Removed tabs: Overview");
        expect(required(response)[0].message).toContain(
          "not found (skipped): Nonexistent",
        );
      });

      it("should return error when no navigation bar exists", async () => {
        setupDashboard();

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "remove_tabs",
            tabs: [{ name: "Tab" }],
          });
        });

        expect(required(response)[0].status).toBe("error");
        expect(required(response)[0].message).toContain("No navigation bar found");
      });
    });

    describe("rename_tabs", () => {
      it("should rename tabs via rename_map", async () => {
        setupDashboard({
          navBarTabs: [
            { id: "overview", name: "Overview" },
            { id: "charts", name: "Charts" },
          ],
        });

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "rename_tabs",
            rename_map: { Overview: "Dashboard" },
          });
        });

        expect(required(response)[0].status).toBe("success");
        expect(required(response)[0].message).toContain('"Overview" → "Dashboard"');
        expect(mockUpdateInnerTabs).toHaveBeenCalled();
      });

      it("should return error when a rename would duplicate an existing tab name", async () => {
        setupDashboard({
          navBarTabs: [
            { id: "tab-a", name: "Tab A" },
            { id: "tab-b", name: "Tab B" },
          ],
        });

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "rename_tabs",
            rename_map: { "Tab B": "Tab A" },
          });
        });

        expect(required(response)[0].status).toBe("error");
        expect(required(response)[0].message).toContain("duplicate tab name");
      });

      it("should return error when no navigation bar exists", async () => {
        setupDashboard();

        const { result } = renderHook(() => useManageNavigationBar());
        const manageNavigationBar = result.current;

        let response: CopilotCommandResultT[] | undefined;
        await act(async () => {
          response = await manageNavigationBar({
            operation: "rename_tabs",
            rename_map: { Overview: "Dashboard" },
          });
        });

        expect(required(response)[0].status).toBe("error");
        expect(required(response)[0].message).toContain("No navigation bar found");
      });
    });
  });

  describe("resolveInnerTabId", () => {
    it("should match tab by slug", async () => {
      setupDashboard({
        navBarTabs: [
          { id: "my-overview", name: "My Overview" },
          { id: "charts", name: "Charts" },
        ],
      });

      const { result } = renderHook(() => useManageNavigationBar());
      const manageNavigationBar = result.current;

      let response: CopilotCommandResultT[] | undefined;
      await act(async () => {
        response = await manageNavigationBar({
          operation: "remove_tabs",
          tabs: [{ name: "my-overview" }],
        });
      });

      expect(required(response)[0].status).toBe("success");
      expect(required(response)[0].message).toContain("My Overview");
    });

    it("should match tab by case-insensitive name", async () => {
      setupDashboard({
        navBarTabs: [
          { id: "overview", name: "Overview" },
          { id: "charts", name: "Charts" },
        ],
      });

      const { result } = renderHook(() => useManageNavigationBar());
      const manageNavigationBar = result.current;

      let response: CopilotCommandResultT[] | undefined;
      await act(async () => {
        response = await manageNavigationBar({
          operation: "remove_tabs",
          tabs: [{ name: "OVERVIEW" }],
        });
      });

      expect(required(response)[0].status).toBe("success");
      expect(required(response)[0].message).toContain("Overview");
    });

    it("should not match when no match found", async () => {
      setupDashboard({
        navBarTabs: [{ id: "overview", name: "Overview" }],
      });

      const { result } = renderHook(() => useManageNavigationBar());
      const manageNavigationBar = result.current;

      let response: CopilotCommandResultT[] | undefined;
      await act(async () => {
        response = await manageNavigationBar({
          operation: "remove_tabs",
          tabs: [{ name: "Nonexistent Tab" }],
        });
      });

      expect(required(response)[0].status).toBe("success");
      expect(required(response)[0].message).toContain(
        "not found (skipped): Nonexistent Tab",
      );
      expect(mockUpdateInnerTabs).not.toHaveBeenCalled();
    });
  });
});

describe("convertToCopilotData pattern", () => {
  it("keeps the media type of wrapped widget data items", () => {
    const data = {
      items: [{ url: "https://files.test/chart", data_format: { data_type: "webp" } }],
    };
    expect(convertToCopilotData(data)).toEqual(data);
  });

  it("should convert array data", () => {
    const data = [{ value: 1 }, { value: 2 }];
    const jsonString = JSON.stringify(data);
    const result = convertToCopilotData(data);

    expect(result.items).toContainEqual({ content: jsonString });
    expect(result.extra_citations).toBe(undefined);
  });

  it("should convert object data", () => {
    const data = { value: 1, name: "test" };
    const jsonString = JSON.stringify(data);
    const result = convertToCopilotData(data);

    expect(result.items).toEqual([{ content: jsonString }]);
    expect(result.extra_citations).toBe(undefined);
  });

  it("should extract extra_citations from object", () => {
    const data = {
      value: 1,
      extra_citations: [{ id: "cite-1", source: "test" }],
    };
    const jsonString = JSON.stringify(data);
    const result = convertToCopilotData(data);

    expect(result.items).toEqual([{ content: jsonString }]);
    expect(result.extra_citations).toBe(undefined);
  });

  it("should handle null data", () => {
    const result = convertToCopilotData(null);

    expect(result.items).toEqual([{ content: "null" }]);
    expect(result.extra_citations).toBe(undefined);
  });

  it("should handle undefined data", () => {
    const result = convertToCopilotData(undefined);

    expect(result.items).toEqual([{}]);
    expect(result.extra_citations).toBe(undefined);
  });
});

describe("extractUuidFromWidgetId pattern", () => {
  it("should extract UUID from widget id with prefix", () => {
    const widgetId = "file_123e4567-e89b-12d3-a456-426614174000";
    const result = extractUuidFromWidgetId(widgetId);
    expect(result).toBe("123e4567-e89b-12d3-a456-426614174000");
  });

  it("should extract UUID from widget id with suffix", () => {
    const widgetId = "123e4567-e89b-12d3-a456-426614174000_widget";
    const result = extractUuidFromWidgetId(widgetId);
    expect(result).toBe("123e4567-e89b-12d3-a456-426614174000");
  });

  it("should return null for widget id without UUID", () => {
    const widgetId = "simple_widget_id";
    const result = extractUuidFromWidgetId(widgetId);
    expect(result).toBeNull();
  });

  it("should handle standalone UUID", () => {
    const widgetId = "123e4567-e89b-12d3-a456-426614174000";
    const result = extractUuidFromWidgetId(widgetId);
    expect(result).toBe("123e4567-e89b-12d3-a456-426614174000");
  });

  it("should handle uppercase UUIDs", () => {
    const widgetId = "file_123E4567-E89B-12D3-A456-426614174000";
    const result = extractUuidFromWidgetId(widgetId);
    expect(result).toBe("123E4567-E89B-12D3-A456-426614174000");
  });
});
