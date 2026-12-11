import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, type Mock, vi } from "vitest";
import { fetchDefaultAgent } from "~/api/auth.api";
import {
  getRoleCopilotAccess,
  patchEntityRole,
  putRoleCopilotAccess,
} from "~/api/entity_roles.api";
import {
  type EntityPlugin,
  getEntityPlugins,
  getRolePluginAccess,
  putRolePluginAccess,
} from "~/api/plugins.api";
import { getWorkspaceTools } from "~/api/workspaceTools.api";
import {
  AgentModelsPanel,
  McpToolsPanel,
  PluginsPanel,
  useRoleAgentAccess,
  useRolePluginAccess,
  useRoleWebAccess,
  WebToolsPanel,
} from "~/components/AdminRoles/RoleAccessPanels";
import type { RoleT } from "~/components/AdminRoles/types";
import { useAuthStore } from "~/lib/state/auth";
import { useCopilotStore } from "~/lib/state/copilot";
import { useMcpToolsStore } from "~/lib/state/mcpTools";
import { resetWorkspaceAgentTools } from "~/lib/state/workspaceTools";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));

vi.mock("~/api/auth.api", () => ({ fetchDefaultAgent: vi.fn() }));

vi.mock("~/api/workspaceTools.api", () => ({
  getWorkspaceTools: vi.fn(),
  prepareWorkspaceToolCall: vi.fn(),
}));

vi.mock("~/api/entity_roles.api", () => ({
  getRoleCopilotAccess: vi.fn(),
  putRoleCopilotAccess: vi.fn(),
  patchEntityRole: vi.fn(),
}));

vi.mock("~/api/plugins.api", () => ({
  getEntityPlugins: vi.fn(),
  getRolePluginAccess: vi.fn(),
  putRolePluginAccess: vi.fn(),
}));

const role: RoleT = {
  uuid: "role-1",
  name: "Analysts",
  description: "",
  users: [],
  createdAt: 0,
  sharing: "none",
  copilot_calls_day: 0,
  copilot_tokens_day: 0,
  upload_size_gb: 0,
  search_web: true,
  fetch_from_web: true,
};

function AgentAccess({ onSaved }: { onSaved: () => void }) {
  const access = useRoleAgentAccess(role.uuid, true);
  return (
    <>
      <AgentModelsPanel access={access} />
      <McpToolsPanel access={access} />
      <ul data-testid="changes">
        {access.changes.map((change) => (
          <li key={change}>{change}</li>
        ))}
      </ul>
      <button type="button" onClick={() => access.save().then(onSaved)}>
        Save
      </button>
    </>
  );
}

function PluginAccess({ search }: { search?: string }) {
  const access = useRolePluginAccess(role.uuid, true);
  return (
    <>
      <PluginsPanel access={access} search={search} />
      <ul data-testid="changes">
        {access.changes.map((change) => (
          <li key={change}>{change}</li>
        ))}
      </ul>
      <button type="button" onClick={() => access.save()}>
        Save
      </button>
    </>
  );
}

function WebAccess() {
  const access = useRoleWebAccess(role, true);
  return (
    <>
      <WebToolsPanel access={access} />
      <ul data-testid="changes">
        {access.changes.map((change) => (
          <li key={change}>{change}</li>
        ))}
      </ul>
      <button type="button" onClick={() => access.save()}>
        Save
      </button>
    </>
  );
}

function renderWithClient(ui: React.ReactElement) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  render(<QueryClientProvider client={queryClient}>{ui}</QueryClientProvider>);
}

function renderDialog() {
  const onClose = vi.fn();
  renderWithClient(<AgentAccess onSaved={onClose} />);
  return { onClose };
}

describe("agent access of a role", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetWorkspaceAgentTools();
    useAuthStore.setState({ user: null } as never);
    (putRoleCopilotAccess as Mock).mockResolvedValue({ success: true });
    (fetchDefaultAgent as Mock).mockResolvedValue(undefined);
    useCopilotStore.setState({
      selectedCopilot: {
        id: "default-copilot",
        name: "Copilot",
        models: [
          { id: "fast", name: "Fast" },
          { id: "smart", name: "Smart" },
        ],
      } as never,
      externalCopilotHolders: [],
    });
    useMcpToolsStore.setState({
      servers: [
        {
          id: "docs",
          name: "Docs",
          url: "https://Docs.example.com/mcp/",
          enabled: true,
          tools: [
            { id: "search", name: "search", enabled: true },
            { id: "delete", name: "delete", enabled: true },
          ],
        },
      ],
    });
  });

  it("shows what the role grants and the choices the admin has", async () => {
    (getRoleCopilotAccess as Mock).mockResolvedValue({
      models: [{ agent_id: "default_agent", model_id: "fast" }],
      mcp: [{ server_url: "https://docs.example.com/mcp", tool_name: "search" }],
    });
    renderDialog();

    const fast = await screen.findByLabelText("Fast");
    await waitFor(() => expect(fast).toBeChecked());
    expect(screen.getByLabelText("Smart")).not.toBeChecked();
    expect(screen.getByLabelText("search")).toBeChecked();
    expect(screen.getByLabelText("delete")).not.toBeChecked();
    expect(screen.getByLabelText("All tools")).not.toBeChecked();
  });

  it("saves the chosen models and tools", async () => {
    (getRoleCopilotAccess as Mock).mockResolvedValue({ models: [], mcp: [] });
    const { onClose } = renderDialog();

    fireEvent.click(await screen.findByLabelText("Smart"));
    fireEvent.click(screen.getByLabelText("search"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(putRoleCopilotAccess).toHaveBeenCalledWith("role-1", {
        models: [{ agent_id: "default_agent", model_id: "smart" }],
        mcp: [{ server_url: "https://docs.example.com/mcp", tool_name: "search" }],
      }),
    );
    await waitFor(() => expect(onClose).toHaveBeenCalled());
  });

  it("grants every model of an agent with one box", async () => {
    (getRoleCopilotAccess as Mock).mockResolvedValue({ models: [], mcp: [] });
    renderDialog();

    fireEvent.click(await screen.findByLabelText("All models"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(putRoleCopilotAccess).toHaveBeenCalledWith("role-1", {
        models: [{ agent_id: "default_agent", model_id: "*" }],
        mcp: [],
      }),
    );
  });

  it("shows a role that grants every model as such, not as a model named *", async () => {
    (getRoleCopilotAccess as Mock).mockResolvedValue({
      models: [{ agent_id: "default_agent", model_id: "*" }],
      mcp: [],
    });
    renderDialog();

    const all = await screen.findByLabelText("All models");
    await waitFor(() => expect(all).toBeChecked());
    expect(screen.getByLabelText("Fast")).toBeChecked();
    expect(screen.getByLabelText("Fast")).toBeDisabled();
    expect(screen.queryByLabelText("*")).not.toBeInTheDocument();
  });

  it("grants every tool of a server with one box", async () => {
    (getRoleCopilotAccess as Mock).mockResolvedValue({ models: [], mcp: [] });
    renderDialog();

    fireEvent.click(await screen.findByLabelText("All tools"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(putRoleCopilotAccess).toHaveBeenCalledWith("role-1", {
        models: [],
        mcp: [{ server_url: "https://docs.example.com/mcp", tool_name: "*" }],
      }),
    );
  });

  it("offers the models the default agent lists in its model setting", async () => {
    useCopilotStore.setState({
      selectedCopilot: {
        id: "default-copilot",
        name: "Copilot",
        features: {},
      } as never,
    });
    (fetchDefaultAgent as Mock).mockResolvedValue({
      id: "default_agent",
      name: "Agent",
      features: {
        model: {
          label: "Model",
          type: "select",
          default: "large",
          options: [
            { label: "Large", value: "large" },
            { label: "Small", value: "small" },
          ],
        },
      },
    });
    (getRoleCopilotAccess as Mock).mockResolvedValue({ models: [], mcp: [] });
    renderDialog();

    fireEvent.click(await screen.findByLabelText("Small"));
    expect(screen.getByLabelText("Large")).not.toBeChecked();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(putRoleCopilotAccess).toHaveBeenCalledWith("role-1", {
        models: [{ agent_id: "default_agent", model_id: "small" }],
        mcp: [],
      }),
    );
  });

  it("keeps grants for models and servers the admin cannot see", async () => {
    (getRoleCopilotAccess as Mock).mockResolvedValue({
      models: [{ agent_id: "custom", model_id: "hidden" }],
      mcp: [{ server_url: "https://gone.example.com/mcp", tool_name: "*" }],
    });
    renderDialog();

    const hidden = await screen.findByLabelText("hidden");
    await waitFor(() => expect(hidden).toBeChecked());
    fireEvent.click(screen.getByLabelText("Fast"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(putRoleCopilotAccess).toHaveBeenCalledWith("role-1", {
        models: [
          { agent_id: "custom", model_id: "hidden" },
          { agent_id: "default_agent", model_id: "fast" },
        ],
        mcp: [{ server_url: "https://gone.example.com/mcp", tool_name: "*" }],
      }),
    );
  });

  it("lists what changed, and saves nothing when nothing did", async () => {
    (getRoleCopilotAccess as Mock).mockResolvedValue({
      models: [{ agent_id: "default_agent", model_id: "fast" }],
      mcp: [],
    });
    const { onClose } = renderDialog();

    const fast = await screen.findByLabelText("Fast");
    await waitFor(() => expect(fast).toBeChecked());
    expect(screen.getByTestId("changes")).toBeEmptyDOMElement();
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    await waitFor(() => expect(onClose).toHaveBeenCalled());
    expect(putRoleCopilotAccess).not.toHaveBeenCalled();

    fireEvent.click(fast);
    fireEvent.click(screen.getByLabelText("Smart"));
    fireEvent.click(screen.getByLabelText("delete"));
    expect(screen.getByTestId("changes")).toHaveTextContent(
      "Agent models: 1 added, 1 removed",
    );
    expect(screen.getByTestId("changes")).toHaveTextContent(
      "MCP tools: 1 added, 0 removed",
    );
  });

  it("lists the Workspace Tools so a role can be granted each of them", async () => {
    useAuthStore.setState({ user: { uuid: "admin-1" } } as never);
    (getWorkspaceTools as Mock).mockResolvedValue({
      url: "workspace://tools",
      tools: [
        { name: "get_workspace_snapshot", inputSchema: { type: "object" } },
        { name: "save_skill", inputSchema: { type: "object" } },
      ],
    });
    (getRoleCopilotAccess as Mock).mockResolvedValue({
      models: [],
      mcp: [{ server_url: "workspace://tools", tool_name: "get_workspace_snapshot" }],
    });
    renderDialog();

    expect(
      await screen.findByText("Workspace Tools (workspace://tools)"),
    ).toBeInTheDocument();
    const snapshot = await screen.findByLabelText("get_workspace_snapshot");
    await waitFor(() => expect(snapshot).toBeChecked());
    fireEvent.click(screen.getByLabelText("save_skill"));
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(putRoleCopilotAccess).toHaveBeenCalledWith("role-1", {
        models: [],
        mcp: [
          { server_url: "workspace://tools", tool_name: "get_workspace_snapshot" },
          { server_url: "workspace://tools", tool_name: "save_skill" },
        ],
      }),
    );
  });
});

const plugin = (over: Partial<EntityPlugin>): EntityPlugin =>
  ({
    plugin_id: "charts",
    name: "Charts",
    enabled: true,
    widgets: [
      { id: "bar", name: "Bar chart", handles: [] },
      { id: "line", name: "Line chart", handles: ["timeseries"] },
    ],
    ...over,
  }) as EntityPlugin;

describe("widget plugin access of a role", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (putRolePluginAccess as Mock).mockResolvedValue({ success: true });
    (getEntityPlugins as Mock).mockResolvedValue({
      enabled: true,
      plugins: [plugin({}), plugin({ plugin_id: "maps", name: "Maps", widgets: [] })],
      backends: [],
    });
  });

  it("shows the role's grants and saves the widgets chosen", async () => {
    (getRolePluginAccess as Mock).mockResolvedValue([
      { plugin_id: "charts", widget_id: "bar" },
    ]);
    renderWithClient(<PluginAccess />);

    const bar = await screen.findByLabelText("Bar chart");
    await waitFor(() => expect(bar).toBeChecked());
    fireEvent.click(screen.getByLabelText("Line chart (renders timeseries)"));
    expect(screen.getByTestId("changes")).toHaveTextContent(
      "Widget plugins: 1 added, 0 removed",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(putRolePluginAccess).toHaveBeenCalledWith("role-1", [
        { plugin_id: "charts", widget_id: "bar" },
        { plugin_id: "charts", widget_id: "line" },
      ]),
    );
  });

  it("filters plugins and widgets by the search", async () => {
    (getRolePluginAccess as Mock).mockResolvedValue([]);
    renderWithClient(<PluginAccess search="line" />);

    expect(
      await screen.findByLabelText("Line chart (renders timeseries)"),
    ).toBeVisible();
    expect(screen.queryByLabelText("Bar chart")).not.toBeInTheDocument();
    expect(screen.queryByText("Maps")).not.toBeInTheDocument();
  });
});

describe("web tools of a role", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (patchEntityRole as Mock).mockResolvedValue({ success: true });
  });

  it("saves a switched web tool on the role, with the rest of the role", async () => {
    renderWithClient(<WebAccess />);

    const search = screen.getByLabelText("Agent may search the web (SEARCH_WEB)");
    expect(search).toBeChecked();
    fireEvent.click(search);
    expect(screen.getByTestId("changes")).toHaveTextContent(
      "Web tools: SEARCH_WEB off",
    );
    fireEvent.click(screen.getByRole("button", { name: "Save" }));

    await waitFor(() =>
      expect(patchEntityRole).toHaveBeenCalledWith({
        ...role,
        search_web: false,
        fetch_from_web: true,
      }),
    );
  });
});
