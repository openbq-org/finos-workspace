import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { forwardRef, type ReactNode } from "react";
import { BrowserRouter } from "react-router-dom";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { MCPServersTab } from "~/components/AI/MCPServersTab";
import type { ButtonProps } from "~/components/ds/atoms/Button";
import type { InputProps } from "~/components/ds/atoms/Input";
import type { McpConnection } from "~/lib/state/mcpTools";
import { setAccess } from "../../factories";
import { required } from "../../mocks";

vi.mock("framer-motion", () => ({
  AnimatePresence: ({ children }: { children: ReactNode }) => <>{children}</>,
  motion: {
    div: ({
      children,
      className,
    }: {
      children?: ReactNode;
      className?: string;
      [key: string]: unknown;
    }) => <div className={className}>{children}</div>,
  },
}));

const {
  mockUseShallowMcpToolsStore,
  mockRemoveServer,
  mockUpdateServer,
  mockGetMCPConnection,
  mockManageMcpServerOpen,
  mockToastSuccess,
  mockToastError,
} = vi.hoisted(() => ({
  mockUseShallowMcpToolsStore: vi.fn(),
  mockRemoveServer: vi.fn(),
  mockUpdateServer: vi.fn(),
  mockGetMCPConnection: vi.fn(),
  mockManageMcpServerOpen: vi.fn(),
  mockToastSuccess: vi.fn(),
  mockToastError: vi.fn(),
}));

vi.mock("usehooks-ts", () => {
  const { useState: useStateReal } = require("react");
  return {
    useDebounceValue: (value: string, _delay: number) => [value],
  };
});

vi.mock("sonner", () => ({
  toast: {
    success: mockToastSuccess,
    error: mockToastError,
  },
}));

const workspace = vi.hoisted(() => ({
  server: {
    tools: [] as Array<{
      name: string;
      description?: string;
      inputSchema: { type: "object" };
      annotations?: { readOnlyHint?: boolean };
    }>,
    name: "FINOS Workspace MCP" as string | null,
    instructions: "Call get_workspace_snapshot first." as string | null,
    status: "success" as "pending" | "error" | "success",
  },
  skills: [] as Array<{
    id: string;
    slug: string;
    description: string;
    content: string;
    pluginName?: string;
  }>,
  agent: undefined as
    | undefined
    | { name: string; skills: Array<{ slug: string; description: string }> },
}));

vi.mock("~/lib/state/workspaceTools", () => ({
  useWorkspaceToolsServer: () => workspace.server,
}));

vi.mock("~/lib/state/skillsLibrary", () => ({
  useShallowSkillsLibraryStore: (selector: (state: unknown) => unknown) =>
    selector({ skills: workspace.skills }),
}));

vi.mock("~/components/AI/hooks/useBuiltinAgentDescriptor", () => ({
  useBuiltinAgentDescriptor: () => workspace.agent,
}));

vi.mock("~/api/agentSkills.api", () => ({
  fetchAgentSkill: vi.fn().mockResolvedValue(null),
}));

vi.mock("~/api/workspaceBridge.api", () => ({
  getWorkspaceMcpEndpoint: () => "https://workspace.example.com/mcp",
}));

vi.mock("~/lib/state/mcpTools", () => ({
  useShallowMcpToolsStore: (selector: unknown) => mockUseShallowMcpToolsStore(selector),
  PENDING_CONNECTION_STATES: ["loading", "connecting", "discovering", "authenticating"],
}));

vi.mock("~/components/AI/McpToolsDropdown", () => ({
  ToolDescriptionMarkdown: ({ content }: { content: string }) => (
    <div data-testid="tool-description-markdown">{content}</div>
  ),
}));

vi.mock("~/components/McpServerModal", () => ({
  ManageMcpServer: ({
    open,
    onClose,
    existingServerId,
  }: {
    open: boolean;
    onClose: () => void;
    existingServerId?: string | null;
  }) => {
    if (open) mockManageMcpServerOpen({ open, existingServerId });
    return open ? (
      <div data-testid="manage-mcp-server-modal">
        <span data-testid="modal-existing-server-id">{existingServerId ?? "none"}</span>
        <button type="button" onClick={onClose} data-testid="modal-close-btn">
          Close
        </button>
      </div>
    ) : null;
  },
}));

vi.mock("~/lib/utils", () => ({
  cn: (...args: unknown[]) => args.filter(Boolean).join(" "),
}));

vi.mock("~/components/Icon", () => ({
  default: ({ id, className }: { id: string; className?: string }) => (
    <span data-testid={`icon-${id}`} className={className} />
  ),
}));

vi.mock("~/components/Tooltip", () => ({
  default: ({ children, message }: { children: ReactNode; message: string }) => (
    <div title={message}>{children}</div>
  ),
}));

vi.mock("~/components/ds/atoms/Button", () => ({
  Button: forwardRef<HTMLButtonElement, ButtonProps>((props, _ref) => (
    <button
      type="button"
      onClick={props.onClick}
      disabled={props.disabled}
      data-variant={props.variant}
      data-size={props.size}
      className={props.className}
    >
      {props.children}
    </button>
  )),
}));

vi.mock("~/components/General/SearchResultsNotFound", () => ({
  default: () => <div>No results found</div>,
}));

vi.mock("~/components/ds/atoms/Input", () => ({
  Input: forwardRef<HTMLInputElement, InputProps>((props, _ref) => (
    <div className={props.className}>
      {props.prefix}
      <input
        type="text"
        placeholder={props.placeholder}
        defaultValue={props.defaultValue}
        onChange={(e) => props.onChange?.(e.target.value)}
      />
    </div>
  )),
}));

const makeTool = (
  overrides: Partial<{
    id: string;
    name: string;
    description: string;
    enabled: boolean;
  }> = {},
) => ({
  id: overrides.id ?? "tool-1",
  name: overrides.name ?? "get_data",
  description: overrides.description ?? "Fetches data from the API",
  enabled: overrides.enabled ?? true,
});

const makeServer = (
  overrides: Partial<{
    id: string;
    name: string;
    url: string;
    enabled: boolean;
    tools: Array<{ id: string; name: string; description?: string; enabled: boolean }>;
    isDefault: boolean;
  }> = {},
) => ({
  id: overrides.id ?? "server-1",
  name: overrides.name ?? "Test Server",
  url: overrides.url ?? "https://mcp.example.com",
  enabled: overrides.enabled ?? true,
  tools: overrides.tools ?? [makeTool()],
  isDefault: overrides.isDefault ?? false,
});

const MOCK_SERVERS = [
  makeServer({
    id: "server-1",
    name: "Alpha Server",
    url: "https://alpha.example.com",
    enabled: true,
    tools: [
      makeTool({ id: "t1", name: "get_stocks", description: "Fetches stock data" }),
      makeTool({ id: "t2", name: "get_crypto", description: "Fetches crypto data" }),
    ],
  }),
  makeServer({
    id: "server-2",
    name: "Beta Server",
    url: "https://beta.example.com",
    enabled: false,
    tools: [
      makeTool({
        id: "t3",
        name: "analyze_data",
        description: "Analyzes financial data",
      }),
    ],
  }),
];

const makeConnection = (overrides: Partial<McpConnection> = {}): McpConnection => ({
  state: "ready",
  tools: [],
  callTool: undefined,
  error: undefined,
  disconnect: vi.fn(),
  retry: vi.fn(),
  clearStorage: vi.fn(),
  ...overrides,
});

const makeConnectionReady = (tools?: Array<{ name: string; description?: string }>) =>
  makeConnection({
    tools: (tools ?? []).map((tool) => ({
      ...tool,
      inputSchema: { type: "object" as const },
    })),
    callTool: vi.fn(),
  });

const makeConnectionFailed = () =>
  makeConnection({ state: "failed", error: "Connection failed" });

const makeConnectionPending = (state: McpConnection["state"] = "connecting") =>
  makeConnection({ state });

const makeConnectionDisconnected = () => makeConnection({ state: "disconnected" });

function setupStore(
  servers = MOCK_SERVERS,
  connectionOverrides: Record<string, McpConnection> = {},
) {
  mockGetMCPConnection.mockImplementation((serverId: string) => {
    if (connectionOverrides[serverId]) return connectionOverrides[serverId];
    const server = servers.find((s) => s.id === serverId);
    if (server?.enabled) {
      return makeConnectionReady(
        server.tools.map((t) => ({ name: t.name, description: t.description })),
      );
    }
    return makeConnectionDisconnected();
  });

  mockUseShallowMcpToolsStore.mockImplementation((selector: unknown) =>
    (selector as (state: unknown) => unknown)({
      servers,
      removeServer: mockRemoveServer,
      updateServer: mockUpdateServer,
      getMCPConnection: mockGetMCPConnection,
    }),
  );
}

const WORKSPACE_TOOLS = [
  {
    name: "update_widget",
    description: "Change a widget on a dashboard",
    inputSchema: { type: "object" as const },
  },
  {
    name: "get_workspace_snapshot",
    description: "Read the open dashboard",
    inputSchema: { type: "object" as const },
    annotations: { readOnlyHint: true },
  },
  {
    name: "create_widget",
    description: "Add a widget",
    inputSchema: { type: "object" as const },
  },
];

const renderMCPServersTab = () => {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <BrowserRouter>
        <MCPServersTab />
      </BrowserRouter>
    </QueryClientProvider>,
  );
};

describe("MCPServersTab", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    setupStore();
    setAccess({ user_type: "Developer" });
    workspace.server = {
      tools: WORKSPACE_TOOLS,
      name: "FINOS Workspace MCP",
      instructions: "Call get_workspace_snapshot first.",
      status: "success",
    };
    workspace.skills = [];
    workspace.agent = undefined;
  });

  describe("Empty state", () => {
    it("shows empty state message when servers array is empty", async () => {
      setupStore([]);
      await renderMCPServersTab();

      expect(screen.getByText("No MCP Server added")).toBeInTheDocument();
      expect(
        screen.getByText("You haven't added any MCP Server yet."),
      ).toBeInTheDocument();
    });
  });

  describe("Server list rendering", () => {
    it("renders server cards with name and tool count", async () => {
      await renderMCPServersTab();

      expect(screen.getByText(/Alpha Server/)).toBeInTheDocument();
      expect(screen.getByText(/Beta Server/)).toBeInTheDocument();
    });

    it("displays tool count from connectionTools when connected", async () => {
      setupStore(MOCK_SERVERS, {
        "server-1": makeConnectionReady([
          { name: "get_stocks", description: "Fetches stock data" },
          { name: "get_crypto", description: "Fetches crypto data" },
        ]),
      });
      await renderMCPServersTab();

      expect(screen.getByText("Alpha Server")).toBeInTheDocument();
      expect(screen.getByText("(2)")).toBeInTheDocument();
    });

    it("displays tool count from server.tools when disconnected", async () => {
      setupStore(MOCK_SERVERS, {
        "server-2": makeConnectionDisconnected(),
      });
      await renderMCPServersTab();

      expect(screen.getByText("Beta Server")).toBeInTheDocument();
      expect(screen.getByText("(1)")).toBeInTheDocument();
    });
  });

  describe("Search filtering", () => {
    it("filters servers by name", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const searchInput = screen.getByPlaceholderText("Search for MCP Servers");
      await user.type(searchInput, "Alpha");

      await waitFor(() => {
        expect(screen.getByText(/Alpha Server/)).toBeInTheDocument();
        expect(screen.queryByText(/Beta Server/)).not.toBeInTheDocument();
      });
    });

    it("filters servers by URL", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const searchInput = screen.getByPlaceholderText("Search for MCP Servers");
      await user.type(searchInput, "beta.example");

      await waitFor(() => {
        expect(screen.queryByText(/Alpha Server/)).not.toBeInTheDocument();
        expect(screen.getByText(/Beta Server/)).toBeInTheDocument();
      });
    });

    it("filters servers by tool name", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const searchInput = screen.getByPlaceholderText("Search for MCP Servers");
      await user.type(searchInput, "get_crypto");

      await waitFor(() => {
        expect(screen.getByText(/Alpha Server/)).toBeInTheDocument();
        expect(screen.queryByText(/Beta Server/)).not.toBeInTheDocument();
      });
    });

    it("filters servers by tool description", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const searchInput = screen.getByPlaceholderText("Search for MCP Servers");
      await user.type(searchInput, "financial");

      await waitFor(() => {
        expect(screen.queryByText(/Alpha Server/)).not.toBeInTheDocument();
        expect(screen.getByText(/Beta Server/)).toBeInTheDocument();
      });
    });

    it("shows empty state when search matches nothing", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const searchInput = screen.getByPlaceholderText("Search for MCP Servers");
      await user.type(searchInput, "nonexistent_server_xyz");

      await waitFor(() => {
        expect(screen.getByText("No results found")).toBeInTheDocument();
      });
    });
  });

  describe("Add server button", () => {
    it("renders 'Add Server' button in the header", async () => {
      await renderMCPServersTab();

      expect(screen.getByRole("button", { name: "Add Server" })).toBeInTheDocument();
    });

    it("opens ManageMcpServer modal when clicking 'Add Server'", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const addButton = screen.getByRole("button", { name: "Add Server" });
      await user.click(addButton);

      expect(screen.getByTestId("manage-mcp-server-modal")).toBeInTheDocument();
      expect(screen.getByTestId("modal-existing-server-id")).toHaveTextContent("none");
    });

    it("offers 'Add Server' to an Admin", async () => {
      setAccess({ user_type: "Admin" });
      await renderMCPServersTab();

      expect(screen.getByRole("button", { name: "Add Server" })).toBeInTheDocument();
    });

    it("does not offer 'Add Server' to a User, who cannot add connections", async () => {
      setAccess({ user_type: "User" });
      await renderMCPServersTab();

      expect(
        screen.queryByRole("button", { name: "Add Server" }),
      ).not.toBeInTheDocument();
    });
  });

  describe("Server card expand/collapse", () => {
    it("does not show tools section by default", async () => {
      await renderMCPServersTab();

      expect(screen.queryByText("get_stocks")).not.toBeInTheDocument();
    });

    it("expands server card to show tools when clicking the card", async () => {
      const user = userEvent.setup();
      setupStore(MOCK_SERVERS, {
        "server-1": makeConnectionReady([
          { name: "get_stocks", description: "Fetches stock data" },
          { name: "get_crypto", description: "Fetches crypto data" },
        ]),
      });
      await renderMCPServersTab();

      const serverNameArea = screen.getByText("Alpha Server");
      await user.click(serverNameArea);

      expect(screen.getByText("get_stocks")).toBeInTheDocument();
      expect(screen.getByText("get_crypto")).toBeInTheDocument();
    });

    it("collapses server card when clicking again", async () => {
      const user = userEvent.setup();
      setupStore(MOCK_SERVERS, {
        "server-1": makeConnectionReady([
          { name: "get_stocks", description: "Fetches stock data" },
        ]),
      });
      await renderMCPServersTab();

      const serverNameArea = screen.getByText(/Alpha Server/);
      await user.click(serverNameArea);
      expect(screen.getByText("get_stocks")).toBeInTheDocument();

      await user.click(serverNameArea);
      expect(screen.queryByText("get_stocks")).not.toBeInTheDocument();
    });

    it("shows cached tools when disconnected server with cached tools is expanded", async () => {
      const user = userEvent.setup();
      setupStore(MOCK_SERVERS, {
        "server-2": makeConnectionDisconnected(),
      });
      await renderMCPServersTab();

      const serverNameArea = screen.getByText(/Beta Server/);
      await user.click(serverNameArea);

      expect(screen.getByText("analyze_data")).toBeInTheDocument();
    });

    it("cannot expand disconnected server without cached tools", async () => {
      const user = userEvent.setup();
      setupStore(
        [
          makeServer({
            id: "s-empty",
            name: "Empty Server",
            enabled: false,
            tools: [],
          }),
        ],
        { "s-empty": makeConnectionDisconnected() },
      );
      await renderMCPServersTab();

      const serverNameArea = screen.getByText(/Empty Server/);
      await user.click(serverNameArea);

      expect(screen.queryByText("No tools available")).not.toBeInTheDocument();
    });

    it("shows 'Discovering tools...' when connected but no tools yet", async () => {
      const user = userEvent.setup();
      setupStore(
        [
          makeServer({
            id: "s-pending",
            name: "Pending Server",
            enabled: true,
            tools: [],
          }),
        ],
        { "s-pending": makeConnectionPending("connecting") },
      );
      await renderMCPServersTab();

      const serverNameArea = screen.getByText(/Pending Server/);
      await user.click(serverNameArea);

      expect(screen.getByText("Discovering tools...")).toBeInTheDocument();
    });
  });

  describe("Connection toggle", () => {
    it("shows 'Disconnect' button for connected servers", async () => {
      setupStore(MOCK_SERVERS, {
        "server-1": makeConnectionReady(),
      });
      await renderMCPServersTab();

      const disconnectButtons = screen.getAllByRole("button", {
        name: "Disconnect",
      });
      expect(disconnectButtons.length).toBeGreaterThanOrEqual(1);
    });

    it("shows 'Connect' button for disconnected servers", async () => {
      setupStore(MOCK_SERVERS, {
        "server-2": makeConnectionDisconnected(),
      });
      await renderMCPServersTab();

      const connectButtons = screen.getAllByRole("button", {
        name: "Connect",
      });
      expect(connectButtons.length).toBeGreaterThanOrEqual(1);
    });

    it("calls updateServer with toggled enabled when clicking Connect", async () => {
      const user = userEvent.setup();
      setupStore(MOCK_SERVERS, {
        "server-2": makeConnectionDisconnected(),
      });
      await renderMCPServersTab();

      const connectButtons = screen.getAllByRole("button", {
        name: "Connect",
      });
      await user.click(connectButtons[0]);

      expect(mockUpdateServer).toHaveBeenCalledWith("server-2", {
        enabled: true,
      });
    });

    it("calls updateServer to disable when clicking Disconnect", async () => {
      const user = userEvent.setup();
      setupStore(MOCK_SERVERS, {
        "server-1": makeConnectionReady(),
      });
      await renderMCPServersTab();

      const disconnectButtons = screen.getAllByRole("button", {
        name: "Disconnect",
      });
      await user.click(disconnectButtons[0]);

      expect(mockUpdateServer).toHaveBeenCalledWith("server-1", {
        enabled: false,
      });
    });

    it("calls updateServer to enable when clicking Connect on a failed server", async () => {
      const user = userEvent.setup();
      setupStore(
        [makeServer({ id: "server-failed", name: "Failed Server", enabled: true })],
        { "server-failed": makeConnectionFailed() },
      );
      await renderMCPServersTab();

      await user.click(screen.getByRole("button", { name: "Connect" }));

      expect(mockUpdateServer).toHaveBeenCalledWith("server-failed", {
        enabled: true,
      });
    });

    it("shows 'Disconnect' for servers in pending state", async () => {
      setupStore(
        [makeServer({ id: "s-p", name: "Pending", enabled: true, tools: [] })],
        { "s-p": makeConnectionPending("loading") },
      );
      await renderMCPServersTab();

      expect(screen.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
    });
  });

  describe("Tool items", () => {
    it("shows tool name when server card is expanded", async () => {
      const user = userEvent.setup();
      setupStore(MOCK_SERVERS, {
        "server-1": makeConnectionReady([
          { name: "get_stocks", description: "Fetches stock data" },
        ]),
      });
      await renderMCPServersTab();

      await user.click(screen.getByText(/Alpha Server/));

      expect(screen.getByText("get_stocks")).toBeInTheDocument();
    });

    it("expands tool item to show description when clicked", async () => {
      const user = userEvent.setup();
      setupStore(MOCK_SERVERS, {
        "server-1": makeConnectionReady([
          { name: "get_stocks", description: "Fetches stock data" },
        ]),
      });
      await renderMCPServersTab();

      await user.click(screen.getByText(/Alpha Server/));

      await user.click(screen.getByText("get_stocks"));

      expect(screen.getByText("Fetches stock data")).toBeInTheDocument();
    });

    it("collapses tool description when clicking tool again", async () => {
      const user = userEvent.setup();
      setupStore(MOCK_SERVERS, {
        "server-1": makeConnectionReady([
          { name: "get_stocks", description: "Fetches stock data" },
        ]),
      });
      await renderMCPServersTab();

      await user.click(screen.getByText(/Alpha Server/));
      await user.click(screen.getByText("get_stocks"));
      expect(screen.getByText("Fetches stock data")).toBeInTheDocument();

      await user.click(screen.getByText("get_stocks"));
      expect(screen.queryByText("Fetches stock data")).not.toBeInTheDocument();
    });

    it("does not show description section when tool has no description", async () => {
      const user = userEvent.setup();
      setupStore(MOCK_SERVERS, {
        "server-1": makeConnectionReady([{ name: "no_desc_tool" }]),
      });
      await renderMCPServersTab();

      await user.click(screen.getByText(/Alpha Server/));
      await user.click(screen.getByText("no_desc_tool"));

      const toolItems = screen.queryByText("undefined");
      expect(toolItems).not.toBeInTheDocument();
    });
  });

  describe("Edit and Delete actions", () => {
    it("renders edit button with tooltip on server card", async () => {
      await renderMCPServersTab();

      const editButtons = screen.getAllByTitle("Edit");
      expect(editButtons.length).toBeGreaterThanOrEqual(1);
    });

    it("renders delete button with tooltip on server card", async () => {
      await renderMCPServersTab();

      const deleteButtons = screen.getAllByTitle("Delete");
      expect(deleteButtons.length).toBeGreaterThanOrEqual(1);
    });

    it("opens ManageMcpServer modal with existingServerId when edit is clicked", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const editButtons = screen.getAllByTitle("Edit");
      const editBtn = editButtons[0].querySelector("button");
      await user.click(required(editBtn));

      expect(screen.getByTestId("manage-mcp-server-modal")).toBeInTheDocument();
      expect(screen.getByTestId("modal-existing-server-id")).toHaveTextContent(
        "server-1",
      );
    });

    it("calls removeServer when delete is clicked", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const deleteButtons = screen.getAllByTitle("Delete");
      const deleteBtn = deleteButtons[0].querySelector("button");
      await user.click(required(deleteBtn));

      expect(mockRemoveServer).toHaveBeenCalledWith("server-1");
    });

    it("calls removeServer with correct server id for second server", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const deleteButtons = screen.getAllByTitle("Delete");
      const deleteBtn = deleteButtons[1].querySelector("button");
      await user.click(required(deleteBtn));

      expect(mockRemoveServer).toHaveBeenCalledWith("server-2");
    });

    it("shows success toast when deleting a server", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const deleteButtons = screen.getAllByTitle("Delete");
      const deleteBtn = deleteButtons[0].querySelector("button");
      await user.click(required(deleteBtn));

      expect(mockToastSuccess).toHaveBeenCalledWith(
        "Alpha Server deleted successfully",
      );
    });

    it("shows a default server of the deployment as Default, with no edit or delete control", async () => {
      setupStore(
        [
          makeServer({
            id: "agent-tools",
            name: "Agent Tools",
            url: "http://agent-mcp:8787/mcp",
            enabled: true,
            isDefault: true,
          }),
        ],
        { "agent-tools": makeConnectionReady() },
      );
      await renderMCPServersTab();

      const row = within(
        required(screen.getByText("Agent Tools").closest(".border-b") as HTMLElement),
      );
      expect(row.getByText("Default")).toBeInTheDocument();
      expect(row.queryByTitle("Edit")).not.toBeInTheDocument();
      expect(row.queryByTitle("Delete")).not.toBeInTheDocument();
      expect(row.getByRole("button", { name: "Disconnect" })).toBeInTheDocument();
    });
  });

  describe("Status indicators", () => {
    it("shows green status dot for ready connection", async () => {
      setupStore(
        [makeServer({ id: "s-ready", name: "Ready Server", enabled: true, tools: [] })],
        { "s-ready": makeConnectionReady() },
      );
      await renderMCPServersTab();

      const statusDots = document.querySelectorAll(".bg-alert-success");
      expect(statusDots.length).toBeGreaterThanOrEqual(1);
    });

    it("shows red status dot for failed connection", async () => {
      setupStore(
        [makeServer({ id: "s-fail", name: "Failed Server", enabled: true, tools: [] })],
        { "s-fail": makeConnectionFailed() },
      );
      await renderMCPServersTab();

      const statusDots = document.querySelectorAll(".bg-alert-error");
      expect(statusDots.length).toBeGreaterThanOrEqual(1);
    });

    it("shows spinner for pending connection state", async () => {
      setupStore(
        [
          makeServer({
            id: "s-pending",
            name: "Pending Server",
            enabled: true,
            tools: [],
          }),
        ],
        { "s-pending": makeConnectionPending("connecting") },
      );
      await renderMCPServersTab();

      const spinners = document.querySelectorAll(".animate-spin");
      expect(spinners.length).toBeGreaterThanOrEqual(1);
    });

    it("shows gray status dot for disabled server", async () => {
      setupStore(
        [
          makeServer({
            id: "s-disabled",
            name: "Disabled Server",
            enabled: false,
            tools: [],
          }),
        ],
        { "s-disabled": makeConnectionDisconnected() },
      );
      await renderMCPServersTab();

      const statusDots = document.querySelectorAll(".bg-general-border-primary");
      expect(statusDots.length).toBeGreaterThanOrEqual(1);
    });

    it("shows spinner for all pending connection states", async () => {
      const pendingStates = [
        "loading",
        "connecting",
        "discovering",
        "authenticating",
      ] as const;

      for (const state of pendingStates) {
        vi.clearAllMocks();
        setupStore(
          [makeServer({ id: "s-p", name: "Server", enabled: true, tools: [] })],
          { "s-p": makeConnectionPending(state) },
        );

        const { unmount } = await renderMCPServersTab();
        const spinners = document.querySelectorAll(".animate-spin");
        expect(spinners.length).toBeGreaterThanOrEqual(1);
        unmount();
      }
    });
  });

  describe("Modal close behavior", () => {
    it("closes add server modal when modal close button is clicked", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const addButton = screen.getByRole("button", { name: "Add Server" });
      await user.click(addButton);

      expect(screen.getByTestId("manage-mcp-server-modal")).toBeInTheDocument();

      const closeBtn = screen.getByTestId("modal-close-btn");
      await user.click(closeBtn);

      expect(screen.queryByTestId("manage-mcp-server-modal")).not.toBeInTheDocument();
    });

    it("closes edit server modal when modal close button is clicked", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      const editButtons = screen.getAllByTitle("Edit");
      const editBtn = editButtons[0].querySelector("button");
      await user.click(required(editBtn));

      expect(screen.getByTestId("manage-mcp-server-modal")).toBeInTheDocument();

      const closeBtn = screen.getByTestId("modal-close-btn");
      await user.click(closeBtn);

      expect(screen.queryByTestId("manage-mcp-server-modal")).not.toBeInTheDocument();
    });
  });

  describe("Workspace Tools, the built-in server", () => {
    const workspaceRow = () =>
      required(screen.getByText("Workspace Tools").closest(".border-b") as HTMLElement);

    it("comes first, as the default server, with no connect, edit or delete control", async () => {
      await renderMCPServersTab();

      const name = screen.getByText("Workspace Tools");
      expect(
        name.compareDocumentPosition(screen.getByText("Alpha Server")) &
          Node.DOCUMENT_POSITION_FOLLOWING,
      ).toBeTruthy();
      const row = within(workspaceRow());
      expect(row.getByText("Default")).toBeInTheDocument();
      expect(
        row.getByTitle("Built into the workspace: always connected"),
      ).toBeInTheDocument();
      expect(row.getByText("(3)")).toBeInTheDocument();
      expect(row.queryByTitle("Edit")).not.toBeInTheDocument();
      expect(row.queryByTitle("Delete")).not.toBeInTheDocument();
      expect(row.queryByRole("button", { name: "Connect" })).not.toBeInTheDocument();
      expect(row.queryByRole("button", { name: "Disconnect" })).not.toBeInTheDocument();
      expect(workspaceRow().querySelector(".bg-alert-success")).toBeInTheDocument();
    });

    it("shows a spinner while its tools load", async () => {
      workspace.server = { ...workspace.server, tools: [], status: "pending" };
      await renderMCPServersTab();

      expect(within(workspaceRow()).getByText("Loading tools…")).toBeInTheDocument();
      expect(workspaceRow().querySelector(".animate-spin")).toBeInTheDocument();
    });

    it("shows a red dot when its tools cannot load", async () => {
      workspace.server = { ...workspace.server, tools: [], status: "error" };
      await renderMCPServersTab();

      expect(workspaceRow().querySelector(".bg-alert-error")).toBeInTheDocument();
    });

    it("shows when the user has no server of their own", async () => {
      setupStore([]);
      await renderMCPServersTab();

      expect(screen.getByText("Workspace Tools")).toBeInTheDocument();
      expect(screen.getByText("No MCP Server added")).toBeInTheDocument();
    });

    it("opens on its tools, skills and about tabs", async () => {
      const user = userEvent.setup();
      workspace.skills = [
        {
          id: "p1",
          slug: "forecast-charts",
          description: "How to draw a forecast",
          content: "# Forecast",
          pluginName: "Forecast chart",
        },
      ];
      workspace.agent = {
        name: "FINOS Agent",
        skills: [{ slug: "html-report", description: "HTML reports" }],
      };
      await renderMCPServersTab();

      await user.click(screen.getByText("Workspace Tools"));

      expect(screen.getByRole("tab", { name: "Tools (3)" })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "Skills (2)" })).toBeInTheDocument();
      expect(screen.getByRole("tab", { name: "About" })).toBeInTheDocument();
      expect(screen.getByText("get_workspace_snapshot")).toBeInTheDocument();
      expect(screen.getAllByText("Read-only")).toHaveLength(1);
    });

    it("has no skills tab when there are no skills", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      await user.click(screen.getByText("Workspace Tools"));

      expect(screen.getByRole("tab", { name: "Tools (3)" })).toBeInTheDocument();
      expect(screen.queryByRole("tab", { name: /Skills/ })).not.toBeInTheDocument();
    });

    it("is found by the name of one of its tools, with only the tools found", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      await user.type(
        screen.getByPlaceholderText("Search for MCP Servers"),
        "snapshot",
      );

      await waitFor(() => {
        expect(screen.queryByText(/Alpha Server/)).not.toBeInTheDocument();
        expect(within(workspaceRow()).getByText("(1)")).toBeInTheDocument();
        expect(screen.getByText("get_workspace_snapshot")).toBeInTheDocument();
        expect(screen.queryByText("create_widget")).not.toBeInTheDocument();
      });
    });

    it("is found by its own name, with all its tools", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      await user.type(
        screen.getByPlaceholderText("Search for MCP Servers"),
        "workspace tools",
      );

      await waitFor(() => {
        expect(screen.queryByText(/Alpha Server/)).not.toBeInTheDocument();
        expect(within(workspaceRow()).getByText("(3)")).toBeInTheDocument();
      });
    });

    it("is found by one of its skills", async () => {
      const user = userEvent.setup();
      workspace.agent = {
        name: "FINOS Agent",
        skills: [{ slug: "html-report", description: "HTML reports" }],
      };
      setupStore([]);
      await renderMCPServersTab();

      await user.type(
        screen.getByPlaceholderText("Search for MCP Servers"),
        "html-rep",
      );

      await waitFor(() => {
        expect(screen.getByRole("tab", { name: "Skills (1)" })).toHaveAttribute(
          "data-state",
          "active",
        );
        expect(screen.getByText("html-report")).toBeInTheDocument();
      });
    });

    it("is hidden when the search finds nothing in it", async () => {
      const user = userEvent.setup();
      await renderMCPServersTab();

      await user.type(screen.getByPlaceholderText("Search for MCP Servers"), "Alpha");

      await waitFor(() => {
        expect(screen.queryByText("Workspace Tools")).not.toBeInTheDocument();
        expect(screen.getByText(/Alpha Server/)).toBeInTheDocument();
      });
    });
  });
});
