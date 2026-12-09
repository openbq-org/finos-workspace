import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { fetchAgentSkill } from "~/api/agentSkills.api";
import type { WorkspaceToolDefinition } from "~/api/workspaceTools.api";
import {
  searchWorkspaceTools,
  WorkspaceToolsFeatures,
} from "~/components/AI/mcpFeatures/WorkspaceToolsFeatures";
import {
  useWorkspaceToolsSkills,
  type WorkspaceSkill,
} from "~/components/AI/mcpFeatures/WorkspaceToolsSkillList";
import { useSkillsLibraryStore } from "~/lib/state/skillsLibrary";
import { useWorkspaceBridgeStore } from "~/lib/state/workspaceBridge";
import type { WorkspaceToolsServer } from "~/lib/state/workspaceTools";
import type { Skill } from "~/types/auth.type";

const agent = vi.hoisted(() => ({
  descriptor: undefined as
    | undefined
    | { name: string; skills: Array<{ slug: string; description: string }> },
}));

vi.mock("~/components/AI/hooks/useBuiltinAgentDescriptor", () => ({
  useBuiltinAgentDescriptor: () => agent.descriptor,
}));

vi.mock("~/api/agentSkills.api", () => ({
  fetchAgentSkill: vi.fn(),
}));

vi.mock("~/api/workspaceBridge.api", () => ({
  getWorkspaceMcpEndpoint: () => "https://workspace.example.com/mcp",
}));

vi.mock("~/components/Tooltip", () => ({
  default: ({ children, message }: { children: ReactNode; message: string }) => (
    <div title={message}>{children}</div>
  ),
}));

const tool = (
  name: string,
  readOnly?: boolean,
  description = `About ${name}`,
): WorkspaceToolDefinition => ({
  name,
  description,
  inputSchema: { type: "object" },
  annotations: readOnly === undefined ? undefined : { readOnlyHint: readOnly },
});

const TOOLS = [
  tool("update_widget", false),
  tool("get_workspace_snapshot", true),
  tool("create_widget"),
  tool("read_widget", true),
];

const server = (
  overrides: Partial<WorkspaceToolsServer> = {},
): WorkspaceToolsServer => ({
  url: "workspace://tools",
  tools: TOOLS,
  name: "FINOS Workspace MCP",
  instructions: "Call **get_workspace_snapshot** first.",
  status: "success",
  ...overrides,
});

const userSkill = (overrides: Partial<Skill>): Skill => ({
  id: "s1",
  slug: "my-skill",
  description: "Mine",
  content: "# Mine",
  createdDate: "2026-01-01",
  updatedDate: "2026-01-01",
  ...overrides,
});

const PLUGIN_SKILL: WorkspaceSkill = {
  key: "plugin-p1",
  slug: "forecast-charts",
  description: "How to draw a forecast",
  source: "Forecast chart",
  content: "Draw the **forecast** line.",
};

const AGENT_SKILL: WorkspaceSkill = {
  key: "agent-html-report",
  slug: "html-report",
  description: "HTML reports",
  source: "FINOS Agent",
};

function renderFeatures({
  tools = TOOLS,
  skills = [] as WorkspaceSkill[],
  searchTerm = "",
  serverOverrides = {} as Partial<WorkspaceToolsServer>,
} = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const search = searchWorkspaceTools(searchTerm, tools, skills);
  return render(
    <QueryClientProvider client={client}>
      <WorkspaceToolsFeatures
        server={server({ tools, ...serverOverrides })}
        search={search}
        hasSkills={skills.length > 0}
      />
    </QueryClientProvider>,
  );
}

beforeEach(() => {
  vi.mocked(fetchAgentSkill).mockReset();
  agent.descriptor = undefined;
  useSkillsLibraryStore.setState({ skills: [] });
  useWorkspaceBridgeStore.setState({
    status: "disabled",
    lastError: null,
    isModalOpen: false,
  });
});

afterEach(() => {
  useSkillsLibraryStore.setState({ skills: [] });
});

describe("the tabs of Workspace Tools", () => {
  it("are Tools, Skills and About, with their counts", () => {
    renderFeatures({ skills: [PLUGIN_SKILL, AGENT_SKILL] });

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Tools (4)",
      "Skills (2)",
      "About",
    ]);
    expect(screen.getByRole("tab", { name: "Tools (4)" })).toHaveAttribute(
      "data-state",
      "active",
    );
  });

  it("have no Skills tab when there are no skills", () => {
    renderFeatures();

    expect(screen.getAllByRole("tab").map((tab) => tab.textContent)).toEqual([
      "Tools (4)",
      "About",
    ]);
  });

  it("count what the search finds, and open the first tab with a find", () => {
    renderFeatures({ skills: [PLUGIN_SKILL, AGENT_SKILL], searchTerm: "forecast" });

    expect(screen.getByRole("tab", { name: "Tools (0)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Skills (1)" })).toHaveAttribute(
      "data-state",
      "active",
    );
    expect(screen.getByText("forecast-charts")).toBeInTheDocument();
    expect(screen.queryByText("html-report")).not.toBeInTheDocument();
  });

  it("show everything when the search finds the server by its name", () => {
    renderFeatures({ skills: [PLUGIN_SKILL], searchTerm: "workspace" });

    expect(screen.getByRole("tab", { name: "Tools (4)" })).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: "Skills (1)" })).toBeInTheDocument();
  });
});

describe("the Tools tab", () => {
  it("lists the read-only tools first, tagged, in the server's order within each group", () => {
    renderFeatures();

    const names = screen
      .getAllByText(
        /^(update_widget|get_workspace_snapshot|create_widget|read_widget)$/,
      )
      .map((name) => name.textContent);
    expect(names).toEqual([
      "get_workspace_snapshot",
      "read_widget",
      "update_widget",
      "create_widget",
    ]);
    expect(screen.getAllByText("Read-only")).toHaveLength(2);
  });

  it("shows a tool's description when it is opened", async () => {
    const user = userEvent.setup();
    renderFeatures();

    expect(screen.queryByText("About create_widget")).not.toBeInTheDocument();
    await user.click(screen.getByText("create_widget"));
    expect(screen.getByText("About create_widget")).toBeInTheDocument();
  });

  it("says so while the tools load", () => {
    renderFeatures({ tools: [], serverOverrides: { status: "pending" } });

    expect(screen.getByText("Loading tools...")).toBeInTheDocument();
  });

  it("says so when the tools cannot load", () => {
    renderFeatures({ tools: [], serverOverrides: { status: "error" } });

    expect(
      screen.getByText("Could not load the workspace's tools"),
    ).toBeInTheDocument();
  });
});

describe("the Skills tab", () => {
  it("shows each skill with where it comes from", async () => {
    const user = userEvent.setup();
    renderFeatures({ skills: [AGENT_SKILL, PLUGIN_SKILL] });

    await user.click(screen.getByRole("tab", { name: "Skills (2)" }));

    expect(screen.getByText("html-report")).toBeInTheDocument();
    expect(screen.getByText("FINOS Agent")).toBeInTheDocument();
    expect(screen.getByText("forecast-charts")).toBeInTheDocument();
    expect(screen.getByText("Forecast chart")).toBeInTheDocument();
    expect(
      screen.getByTitle("Comes with FINOS Agent. It cannot be edited or deleted."),
    ).toBeInTheDocument();
  });

  it("shows a plugin skill's content when it is opened, without asking the agent", async () => {
    const user = userEvent.setup();
    renderFeatures({ skills: [PLUGIN_SKILL] });

    await user.click(screen.getByRole("tab", { name: "Skills (1)" }));
    await user.click(screen.getByText("forecast-charts"));

    expect(screen.getByText("forecast")).toBeInTheDocument();
    expect(fetchAgentSkill).not.toHaveBeenCalled();
  });

  it("loads an agent skill's content from the agent when it is opened", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchAgentSkill).mockResolvedValue({
      slug: "html-report",
      description: "HTML reports",
      content: "Write the report as **HTML**.",
    });
    renderFeatures({ skills: [AGENT_SKILL] });

    await user.click(screen.getByRole("tab", { name: "Skills (1)" }));
    expect(fetchAgentSkill).not.toHaveBeenCalled();
    await user.click(screen.getByText("html-report"));

    expect(await screen.findByText("HTML")).toBeInTheDocument();
    expect(fetchAgentSkill).toHaveBeenCalledWith("html-report", expect.anything());
  });

  it("says so when the agent does not have the skill", async () => {
    const user = userEvent.setup();
    vi.mocked(fetchAgentSkill).mockResolvedValue(null);
    renderFeatures({ skills: [AGENT_SKILL] });

    await user.click(screen.getByRole("tab", { name: "Skills (1)" }));
    await user.click(screen.getByText("html-report"));

    expect(await screen.findByText("Could not load this skill.")).toBeInTheDocument();
  });
});

describe("the skills of Workspace Tools", () => {
  const Probe = () => (
    <ul>
      {useWorkspaceToolsSkills().map((skill) => (
        <li key={skill.key}>{`${skill.slug}:${skill.source}`}</li>
      ))}
    </ul>
  );

  it("are the agent's skills and the plugins' skills, not the user's own", () => {
    agent.descriptor = {
      name: "FINOS Agent",
      skills: [
        { slug: "html-report", description: "HTML reports" },
        { slug: "my-skill", description: "The agent's version" },
      ],
    };
    useSkillsLibraryStore.setState({
      skills: [
        userSkill({ id: "s1", slug: "my-skill" }),
        userSkill({ id: "p1", slug: "forecast-charts", pluginName: "Forecast chart" }),
      ],
    });

    render(<Probe />);

    expect(screen.getAllByRole("listitem").map((item) => item.textContent)).toEqual([
      "html-report:FINOS Agent",
      "forecast-charts:Forecast chart",
    ]);
  });

  it("name the agent Agent when it has no name", () => {
    agent.descriptor = {
      name: "",
      skills: [{ slug: "html-report", description: "HTML reports" }],
    };

    render(<Probe />);

    expect(screen.getByText("html-report:Agent")).toBeInTheDocument();
  });
});

describe("the About tab", () => {
  const openAbout = async () => {
    const user = userEvent.setup();
    renderFeatures();
    await user.click(screen.getByRole("tab", { name: "About" }));
    return user;
  };

  it("shows the server's name and instructions", async () => {
    await openAbout();

    expect(screen.getByText("FINOS Workspace MCP")).toBeInTheDocument();
    expect(screen.getByText("get_workspace_snapshot")).toBeInTheDocument();
  });

  it("says when the server gives no instructions", async () => {
    const user = userEvent.setup();
    renderFeatures({ serverOverrides: { instructions: null } });
    await user.click(screen.getByRole("tab", { name: "About" }));

    expect(screen.getByText("The server gives no instructions.")).toBeInTheDocument();
  });

  it("shows the companion endpoint and the bridge's state", async () => {
    useWorkspaceBridgeStore.setState({ status: "connected" });
    await openAbout();

    expect(
      screen.getByDisplayValue("https://workspace.example.com/mcp"),
    ).toHaveAttribute("readonly");
    expect(screen.getByText("Connected")).toBeInTheDocument();
  });

  it("shows a bridge that is not connected", async () => {
    await openAbout();

    expect(screen.getByText("Not connected")).toBeInTheDocument();
  });

  it("opens the MCP Companion setup", async () => {
    const user = await openAbout();

    await user.click(screen.getByRole("button", { name: "Set up MCP Companion" }));

    await waitFor(() =>
      expect(useWorkspaceBridgeStore.getState().isModalOpen).toBe(true),
    );
  });
});
