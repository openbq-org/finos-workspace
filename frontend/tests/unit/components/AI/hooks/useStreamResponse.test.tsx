import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getChatStreamingState,
  useStreamingStore,
} from "~/components/AI/hooks/useStreaming";
import { useHandleStreaming } from "~/components/AI/hooks/useStreamResponse";
import {
  type AIMessage,
  type Chat,
  type Copilot,
  type Message,
  useCopilotStore,
} from "~/lib/state/copilot";

const tools = vi.hoisted(() => ({
  executeAgentTool: vi.fn(),
  executeWorkspaceTool: vi.fn(),
  continuation: vi.fn(),
  delegate: vi.fn(),
  query: vi.fn(),
  title: vi.fn(),
  aiEnhancements: false,
  createWidgetWithMetadata: vi.fn(),
}));

const context = vi.hoisted(() => ({
  commandRef: { current: "" },
  handleSubmitRef: { current: null as null | ((params?: unknown) => Promise<void>) },
  stopSubmitRef: { current: null as null | (() => void) },
}));

vi.mock("react-router-dom", () => ({
  useNavigate: () => vi.fn(),
  useParams: () => ({}),
}));
vi.mock("sonner", () => ({
  toast: { info: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
vi.mock("~/lib/contexts/CopilotChatContext", () => ({
  useCopilotContext: () => context,
}));
vi.mock("~/components/AI/hooks/useQueriesLeft", () => ({
  default: () => ({ queriesLeft: 10 }),
}));
vi.mock("~/lib/state/auth", () => ({
  useShallowAuthStore: (selector: (s: { user: { token: string } }) => unknown) =>
    selector({ user: { token: "token" } }),
}));
vi.mock("~/lib/state/app", () => ({
  useAppStore: { getState: () => ({ items: {} }) },
  useShallowAppStore: (selector: (s: { addTab: () => void }) => unknown) =>
    selector({ addTab: vi.fn() }),
}));
vi.mock("~/lib/state/backendConnector", () => ({
  useShallowBackendConnectorStore: (
    selector: (s: { apiSources: never[] }) => unknown,
  ) => selector({ apiSources: [] }),
}));
vi.mock("~/lib/state/skillsLibrary", () => ({
  useShallowSkillsLibraryStore: (
    selector: (s: { getSkillBySlug: () => void }) => unknown,
  ) => selector({ getSkillBySlug: vi.fn() }),
}));
vi.mock("~/lib/runtimeConfig", async (importOriginal) => {
  const actual = await importOriginal<typeof import("~/lib/runtimeConfig")>();
  return {
    ...actual,
    getConfig: () => {
      const config = actual.getConfig();
      return {
        ...config,
        copilot: { ...config.copilot, enabled: true, aiEnhancements: true },
      };
    },
  };
});
vi.mock("~/lib/state/theme", () => ({
  useShallowThemeStore: (selector: (s: { aiEnhancements: boolean }) => unknown) =>
    selector({ aiEnhancements: tools.aiEnhancements }),
  useThemeStore: { getState: () => ({ setPendingExport: vi.fn() }) },
}));
vi.mock("~/lib/utils/createTemplates", () => ({ createCustomTemplateTab: vi.fn() }));
vi.mock("~/components/AI/hooks/useFunctionCall", () => ({
  useFunctionCall: () => ({
    getWidgetData: vi.fn(),
    getParamOptions: vi.fn(),
    addWidgetToDashboard: vi.fn(),
    updateWidgetInDashboard: vi.fn(),
    assignTasksToAgents: tools.delegate,
    addGenerativeWidget: vi.fn(),
  }),
}));
vi.mock("~/components/AI/hooks/useManageNavigationBar", () => ({
  useManageNavigationBar: () => vi.fn(),
}));
vi.mock("~/components/AI/hooks/mcp/useMcpExecutor", () => ({
  useMcpExecutor: () => tools.executeAgentTool,
}));
vi.mock("~/components/AI/hooks/useWorkspaceToolExecutor", () => ({
  useWorkspaceToolExecutor: () => tools.executeWorkspaceTool,
}));
vi.mock(
  "~/components/AI/hooks/useCreateWidgetFromArtifact",
  async (importOriginal) => ({
    ...(await importOriginal<
      typeof import("~/components/AI/hooks/useCreateWidgetFromArtifact")
    >()),
    useCreateWidgetFromArtifact: () => ({
      createWidgetWithMetadata: tools.createWidgetWithMetadata,
    }),
  }),
);
vi.mock("~/components/AI/hooks/useCreateSkillFromConversation", () => ({
  useCreateSkillFromConversation: () => vi.fn(),
}));
vi.mock("~/components/AI/hooks/useAiFetchRequestInit", () => ({
  useAiFetchRequestInit: () => [tools.query, tools.continuation, tools.title],
}));

const COPILOT = { id: "default-copilot", name: "Copilot" } as unknown as Copilot;
const CHAT_CREATED_AT = 1710000000000;

const encoder = new TextEncoder();
const sse = (event: string, data: unknown) =>
  encoder.encode(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`);

function openStream(billing?: string) {
  let controller!: ReadableStreamDefaultController<Uint8Array>;
  const body = new ReadableStream<Uint8Array>({
    start(c) {
      controller = c;
    },
  });
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      headers: new Headers({
        "X-Trace-Id": "trace-1",
        "X-Completion-ID": "completion-1",
        ...(billing && { "X-Copilot-Billing": billing }),
      }),
      body,
    }),
  );
  return {
    send: async (event: string, data: unknown = {}) => {
      controller.enqueue(sse(event, data));
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
    end: async () => {
      controller.close();
      await act(async () => {
        await new Promise((resolve) => setTimeout(resolve, 0));
      });
    },
  };
}

const chatMessages = (): Message[] =>
  useCopilotStore.getState().chats.find((c) => c.createdAt === CHAT_CREATED_AT)
    ?.messages ?? [];

const aiMessages = (): AIMessage[] =>
  chatMessages().filter((m): m is AIMessage => m.role === "ai");

const statusMessages = (): string[] =>
  chatMessages().flatMap((m) => (m.role === "system" ? [m.content.message] : []));

function wrapper({ children }: { children: ReactNode }) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return <QueryClientProvider client={client}>{children}</QueryClientProvider>;
}

async function startAsking(billing?: string) {
  renderHook(() => useHandleStreaming(), { wrapper });
  const stream = openStream(billing);
  let finished: Promise<void> | undefined;
  await act(async () => {
    finished = context.handleSubmitRef.current?.({ question: "summarize prices" });
    await new Promise((resolve) => setTimeout(resolve, 0));
  });
  void finished?.catch(() => {});
  return stream;
}

beforeEach(() => {
  vi.clearAllMocks();
  tools.aiEnhancements = false;
  tools.query.mockResolvedValue({ queryUrl: "http://agent.test/query", init: {} });
  tools.title.mockResolvedValue({ url: "http://agent.test/title", init: {} });
  tools.continuation.mockResolvedValue({
    queryUrl: "http://agent.test/query",
    init: {},
  });
  window.localStorage.clear();
  context.commandRef.current = "";
  context.handleSubmitRef.current = null;
  context.stopSubmitRef.current = null;
  useStreamingStore.setState({ sessions: new Map() });
  const chat: Chat = {
    uuid: "chat-1",
    createdAt: CHAT_CREATED_AT,
    label: "Test chat",
    lastInteraction: CHAT_CREATED_AT,
    messages: [],
    agentIds: [],
  };
  useCopilotStore.setState({
    chats: [chat],
    currentChat: CHAT_CREATED_AT,
    selectedCopilot: COPILOT,
  });
});

describe("the answer", () => {
  it("is not in the chat while its chunks arrive, and is one message when the stream is done", async () => {
    const stream = await startAsking();
    await waitFor(() => expect(chatMessages()).toHaveLength(1));

    await stream.send("copilotMessageChunk", { delta: "Top close " });
    await stream.send("copilotMessageChunk", { delta: "is 200." });

    expect(aiMessages()).toHaveLength(0);
    expect(getChatStreamingState().loading).toBe(true);
    expect(getChatStreamingState().streamingStatus).toBe("streaming-ready");

    await stream.send("done");
    await stream.end();

    expect(aiMessages().map((m) => m.content)).toEqual(["Top close is 200."]);
    expect(getChatStreamingState().loading).toBe(false);
  });

  it.each([
    ["personal-openai", true],
    ["workspace", false],
  ] as const)("records the payer reported by the response (%s)", async (billing, personal) => {
    const stream = await startAsking(billing);
    await stream.send("copilotMessageChunk", { delta: "Here is the answer." });
    await stream.send("done");
    await stream.end();
    expect(aiMessages()[0].usedPersonalOpenAiKey).toBe(personal);
  });

  it("is put in the chat once, however many times the stream says it is done", async () => {
    const stream = await startAsking();
    await stream.send("copilotMessageChunk", { delta: "Top close is 200." });
    await stream.send("done");
    await stream.send("done");
    await stream.end();

    expect(aiMessages()).toHaveLength(1);
  });

  it("is the same when it comes as one chunk", async () => {
    const stream = await startAsking();
    await stream.send("copilotMessageChunk", { delta: "Top close is 200." });
    expect(aiMessages()).toHaveLength(0);
    await stream.send("done");
    await stream.end();

    expect(aiMessages().map((m) => m.content)).toEqual(["Top close is 200."]);
  });

  it("keeps the artifacts and citations that come with it, in order, in the one message", async () => {
    const stream = await startAsking();
    await stream.send("copilotMessageArtifact", {
      name: "Prices",
      type: "table",
      uuid: "a1",
    });
    await stream.send("copilotMessageChunk", { delta: "Top close is 200." });
    await stream.send("copilotCitationCollection", {
      citations: [
        { id: "c1", source_info: { type: "widget", name: "W" }, signature: "s" },
      ],
    });
    expect(aiMessages()).toHaveLength(0);
    await stream.send("done");
    await stream.end();

    const [message] = aiMessages();
    expect(aiMessages()).toHaveLength(1);
    expect(message.content).toBe(
      '<artifact className="Prices"/>Top close is 200.<citation className="c1"/>',
    );
    expect(message.citations?.map((c) => c.id)).toEqual(["c1"]);
  });

  it("places a plugin component on the dashboard when the agent asks for it", async () => {
    tools.createWidgetWithMetadata.mockClear();
    const stream = await startAsking();
    await stream.send("copilotMessageArtifact", {
      type: "plugin",
      uuid: "p1",
      name: "Sales",
      description: "Sales by month",
      plugin: { id: "plotly-charts", widget: "chart" },
      data: { data: [{ type: "bar", x: ["Jan"], y: [100] }] },
      add_to_dashboard: true,
    });
    await stream.send("done");
    await stream.end();

    expect(tools.createWidgetWithMetadata).toHaveBeenCalledTimes(1);
    expect(tools.createWidgetWithMetadata).toHaveBeenCalledWith(
      expect.objectContaining({
        widgetType: "plugin",
        pluginArtifact: expect.objectContaining({
          plugin: { id: "plotly-charts", widget: "chart" },
        }),
        artifact: { uuid: "p1", name: "Sales", chatUuid: "chat-1" },
      }),
      { name: "Sales", description: "Sales by month" },
    );
  });

  it("leaves a plugin component in the chat when the agent does not ask for the dashboard", async () => {
    tools.createWidgetWithMetadata.mockClear();
    const stream = await startAsking();
    await stream.send("copilotMessageArtifact", {
      type: "plugin",
      uuid: "p2",
      name: "Sales",
      plugin: { id: "plotly-charts", widget: "chart" },
      data: {},
    });
    await stream.send("done");
    await stream.end();

    expect(tools.createWidgetWithMetadata).not.toHaveBeenCalled();
  });

  it("carries the follow-up suggestions that arrive before the stream is done", async () => {
    const stream = await startAsking();
    await stream.send("copilotMessageChunk", { delta: "Top close is 200." });
    await stream.send("copilotPromptSuggestions", {
      suggestions: ["Show AAPL", "Show NVDA"],
    });
    expect(aiMessages()).toHaveLength(0);
    await stream.send("done");
    await stream.end();

    expect(aiMessages()).toHaveLength(1);
    expect(aiMessages()[0].suggestions).toEqual(["Show AAPL", "Show NVDA"]);
  });

  it("carries the ids that the FINOS Workspace gave the completion", async () => {
    const stream = await startAsking();
    await stream.send("copilotMessageChunk", { delta: "Top close is 200." });
    await stream.send("done");
    await stream.end();

    expect(aiMessages()[0].traceId).toBe("trace-1");
    expect(aiMessages()[0].completionId).toBe("completion-1");
  });
});

describe("the reasoning", () => {
  it("is shown as it arrives, before the answer", async () => {
    const stream = await startAsking();
    await stream.send("copilotStatusUpdate", {
      eventType: "INFO",
      message: "Looking at the top close.",
      group: "reasoning",
    });

    expect(statusMessages()).toEqual(["Looking at the top close."]);
    expect(aiMessages()).toHaveLength(0);

    await stream.send("copilotMessageChunk", { delta: "Top close is 200." });
    await stream.send("done");
    await stream.end();

    const roles = chatMessages().map((m) => m.role);
    expect(roles).toEqual(["human", "system", "ai"]);
  });

  it("puts the text held so far in the chat before the status that follows it", async () => {
    const stream = await startAsking();
    await stream.send("copilotMessageChunk", { delta: "First part." });
    expect(aiMessages()).toHaveLength(0);
    await stream.send("copilotStatusUpdate", {
      eventType: "INFO",
      message: "Running a query.",
      group: "reasoning",
    });
    expect(chatMessages().map((m) => m.role)).toEqual(["human", "ai", "system"]);
    expect(aiMessages()[0].content).toBe("First part.");
    expect(window.localStorage.getItem("streamedData")).toBeNull();

    await stream.send("copilotMessageChunk", { delta: "Second part." });
    await stream.send("done");
    await stream.end();

    expect(aiMessages().map((m) => m.content)).toEqual(["First part.", "Second part."]);
  });
});

describe("stopping", () => {
  it("keeps the text that was held, as a cancelled message", async () => {
    const stream = await startAsking();
    await stream.send("copilotMessageChunk", { delta: "Top close is" });
    expect(aiMessages()).toHaveLength(0);

    await act(async () => {
      context.stopSubmitRef.current?.();
    });

    expect(aiMessages()).toHaveLength(1);
    expect(aiMessages()[0]).toMatchObject({
      content: "Top close is",
      isCancelled: true,
    });
    expect(getChatStreamingState().loading).toBe(false);
    await stream.end().catch(() => {});
  });

  it("marks the message that is in the chat as cancelled when nothing is held", async () => {
    const stream = await startAsking();
    await stream.send("copilotMessageChunk", { delta: "First part." });
    await stream.send("copilotStatusUpdate", {
      eventType: "INFO",
      message: "Running a query.",
      group: "reasoning",
    });
    await act(async () => {
      context.stopSubmitRef.current?.();
    });

    expect(aiMessages().map((m) => m.content)).toEqual(["First part.", ""]);
    expect(aiMessages()[1].isCancelled).toBe(true);
    await stream.end().catch(() => {});
  });
});

describe("a call of a tool", () => {
  async function callTool(serverId: string) {
    const stream = await startAsking();
    await waitFor(() => expect(chatMessages()).toHaveLength(1));
    vi.mocked(fetch).mockResolvedValue({
      ok: true,
      headers: new Headers(),
      body: new ReadableStream<Uint8Array>({ start: (c) => c.close() }),
    } as Response);
    await stream.send("copilotFunctionCall", {
      function: "execute_agent_tool",
      input_arguments: {
        server_id: serverId,
        tool_name: "Workspace_get_widget_data",
        parameters: { origin: "Options", widget_id: "chain" },
      },
      extra_state: {},
    });
    await stream.end();
  }

  it("of the FINOS Workspace is run by this tab, not by an MCP server", async () => {
    tools.executeWorkspaceTool.mockResolvedValue([{ items: [{ content: "{}" }] }]);

    await callTool("workspace");

    await waitFor(() => expect(tools.executeWorkspaceTool).toHaveBeenCalledTimes(1));
    expect(tools.executeWorkspaceTool).toHaveBeenCalledWith(
      "Workspace_get_widget_data",
      { origin: "Options", widget_id: "chain" },
      expect.any(AbortSignal),
      "chat-1",
    );
    expect(tools.executeAgentTool).not.toHaveBeenCalled();
  });

  it("discards a late tool result after Stop and a chat change", async () => {
    let finish!: (data: unknown[]) => void;
    tools.executeAgentTool.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve;
        }),
    );
    const stream = await startAsking();
    await stream.send("copilotFunctionCall", {
      function: "execute_agent_tool",
      input_arguments: {
        server_id: "tools",
        tool_name: "Risk_get_quote",
        parameters: {},
      },
      extra_state: {},
    });
    await waitFor(() => expect(tools.executeAgentTool).toHaveBeenCalledTimes(1));
    await act(async () => {
      context.stopSubmitRef.current?.();
      const original = useCopilotStore.getState().getCurrentChat();
      const second = {
        ...original,
        uuid: "chat-2",
        createdAt: original.createdAt + 1,
        messages: [],
      };
      useCopilotStore.setState({
        chats: [original, second],
        currentChat: second.createdAt,
      });
      finish([{ items: [{ content: "old chat data" }] }]);
    });
    await stream.end();
    expect(useCopilotStore.getState().getCurrentChat().messages).toEqual([]);
    expect(chatMessages().filter((message) => message.role === "tool")).toEqual([]);
    expect(fetch).toHaveBeenCalledTimes(1);
  });

  it("of any other server goes to that server", async () => {
    tools.executeAgentTool.mockResolvedValue([{ items: [{ content: "{}" }] }]);

    await callTool("tools");

    await waitFor(() => expect(tools.executeAgentTool).toHaveBeenCalledTimes(1));
    expect(tools.executeAgentTool).toHaveBeenCalledWith(
      "tools",
      "Workspace_get_widget_data",
      { origin: "Options", widget_id: "chain" },
      expect.any(AbortSignal),
    );
    expect(tools.executeWorkspaceTool).not.toHaveBeenCalled();
  });
});

describe("concurrent chats", () => {
  async function switchToSecondChat() {
    await act(async () => {
      const first = useCopilotStore.getState().getCurrentChat();
      const second: Chat = {
        ...first,
        uuid: "chat-2",
        createdAt: first.createdAt + 1,
        messages: [],
        artifacts: [],
      };
      useCopilotStore.setState({
        chats: [first, second],
        currentChat: second.createdAt,
      });
    });
  }

  it("stops the selected chat and delivers the other chat's answer, suggestions and artifact", async () => {
    const first = await startAsking();
    await first.send("copilotMessageChunk", { delta: "First answer." });
    await switchToSecondChat();
    const second = openStream();
    await act(async () => {
      void context.handleSubmitRef.current?.({ question: "Second question." });
    });
    await second.send("copilotMessageChunk", { delta: "Second partial." });
    expect(getChatStreamingState("chat-1").loading).toBe(true);
    expect(getChatStreamingState("chat-2").loading).toBe(true);
    await act(async () => {
      context.stopSubmitRef.current?.();
    });
    expect(getChatStreamingState("chat-2").loading).toBe(false);
    expect(getChatStreamingState("chat-1").loading).toBe(true);
    await second.end();

    getChatStreamingState("chat-2").dispatch({ command: "A draft" });
    await first.send("copilotMessageArtifact", {
      uuid: "a1",
      type: "text",
      name: "Note",
      content: "data",
    });
    await first.send("copilotPromptSuggestions", { suggestions: ["Next question?"] });
    await first.end();

    expect(aiMessages()).toEqual([
      expect.objectContaining({
        content: 'First answer.<artifact className="Note"/>',
        suggestions: ["Next question?"],
      }),
    ]);
    expect(useCopilotStore.getState().getChat("chat-1")?.artifacts).toHaveLength(1);
    expect(useCopilotStore.getState().getCurrentChat()).toMatchObject({
      uuid: "chat-2",
      messages: [
        { role: "human", content: "Second question." },
        { role: "ai", content: "Second partial.", isCancelled: true },
      ],
      artifacts: [],
    });
    expect(getChatStreamingState("chat-1").loading).toBe(false);
    expect(getChatStreamingState("chat-2").command).toBe("A draft");
  });

  it("keeps a background chat's dashboard component in that chat instead of placing it", async () => {
    tools.createWidgetWithMetadata.mockClear();
    const first = await startAsking();
    await switchToSecondChat();
    await first.send("copilotMessageArtifact", {
      type: "plugin",
      uuid: "p3",
      name: "Sales",
      plugin: { id: "plotly-charts", widget: "chart" },
      data: {},
      add_to_dashboard: true,
    });
    await first.send("done");
    await first.end();

    expect(tools.createWidgetWithMetadata).not.toHaveBeenCalled();
    expect(useCopilotStore.getState().getChat("chat-1")?.artifacts).toEqual([
      expect.objectContaining({ uuid: "p3" }),
    ]);
    expect(useCopilotStore.getState().getChat("chat-2")?.artifacts).toEqual([]);
  });

  it("titles the originating conversation when its response finishes in the background", async () => {
    tools.aiEnhancements = true;
    const chat = useCopilotStore.getState().getCurrentChat();
    useCopilotStore.setState({ chats: [{ ...chat, titleNeedsUpdate: true }] });
    const first = await startAsking();
    await switchToSecondChat();
    vi.mocked(fetch).mockResolvedValue(Response.json("First title"));
    await first.send("copilotMessageChunk", { delta: "An answer" });
    await first.end();

    await waitFor(() =>
      expect(useCopilotStore.getState().getChat("chat-1")?.label).toBe("First title"),
    );
    expect(useCopilotStore.getState().getChat("chat-2")?.label).toBe("Test chat");
    expect(tools.title).toHaveBeenCalledWith({
      xTraceId: "trace-1",
      messages: [
        expect.objectContaining({ role: "human", content: "summarize prices" }),
        expect.objectContaining({ role: "ai", content: "An answer" }),
      ],
    });
  });

  it("routes delegated JSON answers and recursive streamed tool calls to the originating chat", async () => {
    const first = await startAsking();
    const json = Promise.withResolvers<Response>();
    const streamReply = (event: string, data: unknown) =>
      new Response(sse(event, data), {
        headers: { "Content-Type": "text/event-stream" },
      });
    vi.mocked(fetch)
      .mockReturnValueOnce(json.promise)
      .mockResolvedValueOnce(
        streamReply("copilotFunctionCall", {
          extra_state: {},
          function: "execute_agent_tool",
          input_arguments: {
            server_id: "tools",
            tool_name: "Risk_get_quote",
            parameters: {},
          },
        }),
      )
      .mockResolvedValueOnce(
        streamReply("copilotMessageChunk", { delta: "Child answer" }),
      )
      .mockResolvedValueOnce(
        streamReply("copilotMessageChunk", { delta: "Parent answer" }),
      );
    tools.executeAgentTool.mockResolvedValue([
      { items: [{ content: "request result" }] },
    ]);
    tools.delegate.mockImplementation(async (_tasks, forward) => {
      for (const id of ["json-child", "stream-child"])
        await forward("Task", COPILOT.id, { ...COPILOT, id });
      return [{ status: "success" }];
    });
    await first.send("copilotFunctionCall", {
      function: "assign_tasks_to_agents",
      extra_state: {},
      input_arguments: { task_requests: [] },
    });
    await switchToSecondChat();
    json.resolve(Response.json({ price: 12 }));
    await first.end();

    expect(
      aiMessages()
        .filter((m) => !m.isHidden)
        .map((m) => [m.copilotId, m.content]),
    ).toEqual([
      [COPILOT.id, "Task"],
      ["json-child", '{"price":12}'],
      [COPILOT.id, "Task"],
      ["stream-child", "Child answer"],
      [COPILOT.id, "Parent answer"],
    ]);
    for (const [params] of [
      ...tools.query.mock.calls,
      ...tools.continuation.mock.calls,
    ])
      expect(params.chatUuid).toBe("chat-1");
    expect(useCopilotStore.getState().getCurrentChat().messages).toEqual([]);
  });

  it("continues a pending tool call with the originating chat after a switch", async () => {
    let resolveTool!: (data: unknown[]) => void;
    tools.executeAgentTool.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveTool = resolve;
        }),
    );
    const first = await startAsking();
    await first.send("copilotFunctionCall", {
      function: "execute_agent_tool",
      input_arguments: {
        server_id: "tools",
        tool_name: "Risk_get_quote",
        parameters: {},
      },
      extra_state: { turn: 1 },
    });
    await switchToSecondChat();
    await act(async () => {
      useCopilotStore.setState({ selectedCopilot: { ...COPILOT, id: "second-agent" } });
    });
    vi.mocked(fetch).mockResolvedValue(
      new Response(
        new ReadableStream({
          start(c) {
            c.enqueue(sse("copilotMessageChunk", { delta: "The result." }));
            c.close();
          },
        }),
      ),
    );
    await act(async () => {
      resolveTool([{ items: [{ content: "first chat data" }] }]);
    });
    await first.end();

    expect(tools.continuation).toHaveBeenCalledWith(
      expect.objectContaining({ chatUuid: "chat-1" }),
    );
    expect(chatMessages().map((m) => m.role)).toEqual(["human", "ai", "tool", "ai"]);
    expect(chatMessages()[2]).toMatchObject({
      data: [{ items: [{ content: "first chat data" }] }],
    });
    expect(aiMessages().at(-1)).toMatchObject({
      copilotId: COPILOT.id,
      content: "The result.",
    });
    expect(useCopilotStore.getState().getCurrentChat().messages).toEqual([]);
  });
});

describe("the cursor going back to the question box", () => {
  it("leaves focus on a chat picker opened as the answer arrives", async () => {
    const stream = await startAsking();
    const input = document.createElement("textarea");
    input.id = "copilot-input";
    const picker = document.createElement("button");
    document.body.append(input, picker);
    try {
      await stream.send("copilotMessageChunk", { delta: "An answer" });
      await stream.end();
      picker.focus();
      await new Promise((resolve) => setTimeout(resolve, 150));
      expect(document.activeElement).toBe(picker);
    } finally {
      input.remove();
      picker.remove();
    }
  });

  it("is not attempted once the chat is gone", async () => {
    const { unmount } = renderHook(() => useHandleStreaming(), { wrapper });
    const stream = openStream();
    let finished: Promise<void> | undefined;
    await act(async () => {
      finished = context.handleSubmitRef.current?.({ question: "summarize prices" });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    void finished?.catch(() => {});

    await stream.send("copilotMessageChunk", { delta: "an answer" });
    await stream.send("done", {});
    await stream.end();

    const lookup = vi.spyOn(document, "getElementById");
    unmount();

    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 250));
    });

    expect(lookup).not.toHaveBeenCalledWith("copilot-input");
    lookup.mockRestore();
  });
});
