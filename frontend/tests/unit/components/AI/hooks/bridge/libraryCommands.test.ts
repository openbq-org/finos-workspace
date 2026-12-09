import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mockPostMCPServers = vi.fn();
const mockCreateUserSkill = vi.fn();
const mockUpdateUserSkill = vi.fn();
const mockDeleteUserSkills = vi.fn();
const mockPostUserPrompts = vi.fn();
const mockListAgentSkills = vi.fn();

vi.mock("~/api/auth.api", () => ({
  postMCPServers: (...args: unknown[]) => mockPostMCPServers(...args),
  fetchCopilotAccess: vi.fn().mockResolvedValue(null),
  createUserSkill: (...args: unknown[]) => mockCreateUserSkill(...args),
  updateUserSkill: (...args: unknown[]) => mockUpdateUserSkill(...args),
  deleteUserSkills: (...args: unknown[]) => mockDeleteUserSkills(...args),
  postUserPrompts: (...args: unknown[]) => mockPostUserPrompts(...args),
  getUserPrompts: vi.fn().mockResolvedValue([]),
}));

vi.mock("~/api/agentSkills.api", () => ({
  listAgentSkills: (...args: unknown[]) => mockListAgentSkills(...args),
}));

vi.mock("sonner", () => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn() },
}));

import {
  filterByQuery,
  handleLibraryCommand,
  headerChanges,
  shownUrl,
} from "~/components/AI/hooks/bridge/libraryCommands";
import type { WorkspaceBridgeCommand } from "~/components/AI/workspaceBridgeProtocol";
import {
  type AgentToolConfig,
  type McpConnection,
  type McpServer,
  useMcpToolsStore,
} from "~/lib/state/mcpTools";
import { type Prompt, usePromptLibraryStore } from "~/lib/state/promptLibrary";
import { type Skill, useSkillsLibraryStore } from "~/lib/state/skillsLibrary";

type LibraryCommand = Parameters<typeof handleLibraryCommand>[0];

const run = (command: Record<string, unknown>) =>
  handleLibraryCommand({ request_id: "req-1", ...command } as LibraryCommand);

const server = (overrides: Partial<McpServer> = {}): McpServer => ({
  id: "srv-1",
  name: "Research",
  url: "https://research.example.com/mcp?token=secret&region=us",
  enabled: true,
  toolsEnabled: true,
  tools: [
    { id: "search_filings", name: "search_filings", enabled: true },
    { id: "fetch_page", name: "fetch_page", enabled: true },
  ],
  customHeaderNames: ["Authorization"],
  hasToken: true,
  ...overrides,
});

const connection = (overrides: Partial<McpConnection> = {}): McpConnection => ({
  callTool: undefined,
  error: undefined,
  state: "ready",
  tools: [],
  disconnect: vi.fn(),
  retry: vi.fn(),
  clearStorage: vi.fn(),
  ...overrides,
});

const skill = (overrides: Partial<Skill> = {}): Skill => ({
  id: "skill-1",
  slug: "table-format",
  description: "Format tables",
  content: "# Tables",
  createdDate: "2026-01-01T00:00:00Z",
  updatedDate: "2026-01-02T00:00:00Z",
  ...overrides,
});

const prompt = (overrides: Partial<Prompt> = {}): Prompt => ({
  id: "prompt-1",
  prompt: "Summarize the earnings call",
  widgets: ["earnings"],
  createdAt: "2026-01-01T00:00:00Z",
  updatedAt: "2026-01-02T00:00:00Z",
  ...overrides,
});

describe("library helpers", () => {
  it("hides the query values and the credentials of a server URL", () => {
    expect(shownUrl("https://user:pass@x.example.com/mcp?token=abc&a=1&a=2#frag")).toBe(
      "https://x.example.com/mcp?token=…&a=…",
    );
    expect(shownUrl("https://x.example.com/mcp")).toBe("https://x.example.com/mcp");
    expect(shownUrl("not a url")).toBe("");
  });

  it("splits headers into values to write and names to delete", () => {
    expect(
      headerChanges([
        { key: " X-Api-Key ", value: " abc " },
        { key: "Authorization", value: null },
      ]),
    ).toEqual({
      customHeaders: [{ key: "X-Api-Key", value: "abc" }],
      removedHeaders: ["Authorization"],
    });
    expect(() => headerChanges([{ key: "X", value: "" }])).toThrow(/needs a value/);
  });

  it("ranks items by how many query words they hold", () => {
    const items = ["alpha beta", "beta", "gamma"];
    expect(filterByQuery(items, "beta alpha", (item) => [item])).toEqual([
      "alpha beta",
      "beta",
    ]);
    expect(filterByQuery(items, "", (item) => [item])).toEqual(items);
  });
});

describe("handleLibraryCommand", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPostMCPServers.mockResolvedValue({ status: 200 });
    mockPostUserPrompts.mockResolvedValue({ success: true });
    mockListAgentSkills.mockResolvedValue([
      { slug: "html-report", description: "Write an HTML report", agentName: "Agent" },
    ]);
    useMcpToolsStore.setState({ servers: [], mcpConnectionRegistry: {} });
    useSkillsLibraryStore.setState({ skills: [] });
    usePromptLibraryStore.setState({ prompts: [] });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  describe("MCP servers", () => {
    it("lists servers without header values or query values", async () => {
      useMcpToolsStore.setState({
        servers: [
          server({ customHeaders: { Authorization: "Bearer secret" } }),
          server({
            id: "srv-2",
            name: "Backend Declared",
            url: "https://b.example.com/mcp",
            sourceId: "backend-1",
            enabled: false,
            customHeaderNames: [],
          }),
          server({ id: "iframe", name: "Widget", iframeWidgetId: "w-1" }),
        ],
        mcpConnectionRegistry: { "srv-1": connection() },
      });

      const response = await run({ command: "list_mcp_servers" });

      expect(response).toMatchObject({ ok: true, request_id: "req-1" });
      const data = response.data as { servers: Record<string, unknown>[] };
      expect(data.servers).toEqual([
        {
          id: "srv-1",
          name: "Research",
          url: "https://research.example.com/mcp?token=…&region=…",
          enabled: true,
          connected: true,
          status: "connected",
          tool_count: 2,
          header_names: ["Authorization"],
          origin: "user",
        },
        expect.objectContaining({
          id: "srv-2",
          status: "off",
          connected: false,
          origin: "backend",
        }),
      ]);
      expect(JSON.stringify(response)).not.toContain("secret");
    });

    it("filters the list by query", async () => {
      useMcpToolsStore.setState({
        servers: [
          server(),
          server({ id: "srv-2", name: "Weather", url: "https://w.io" }),
        ],
      });
      const response = await run({ command: "list_mcp_servers", query: "weather" });
      expect((response.data as { servers: { id: string }[] }).servers).toEqual([
        expect.objectContaining({ id: "srv-2" }),
      ]);
    });

    it("adds a server, saves it and reports its connection once it settles", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      vi.setSystemTime(1_700_000_000_000);
      useMcpToolsStore.setState({
        mcpConnectionRegistry: {
          "1700000000000": connection({ state: "ready" }),
        },
      });

      const response = await run({
        command: "save_mcp_server",
        name: "Filings",
        url: "https://filings.example.com/mcp",
        headers: [{ key: "Authorization", value: "Bearer abc" }],
      });

      expect(response).toMatchObject({
        ok: true,
        data: {
          change: "added",
          server: {
            id: "1700000000000",
            name: "Filings",
            status: "connected",
            header_names: ["Authorization"],
            origin: "user",
          },
        },
      });
      expect(mockPostMCPServers).toHaveBeenCalled();
      const sent = mockPostMCPServers.mock.calls[0][0] as McpServer[];
      expect(sent[0].customHeaders).toEqual({ Authorization: "Bearer abc" });
      expect(useMcpToolsStore.getState().servers[0].customHeaders).toBeUndefined();
    });

    it("waits at most 15 seconds for a connection that does not settle", async () => {
      vi.useFakeTimers({ toFake: ["Date", "setTimeout", "clearTimeout"] });
      const pending = run({
        command: "save_mcp_server",
        name: "Slow",
        url: "https://slow.example.com/mcp",
      });
      await vi.advanceTimersByTimeAsync(15_000);
      const response = await pending;
      expect(response).toMatchObject({
        ok: true,
        data: { change: "added", server: { status: "connecting", connected: false } },
      });
    });

    it("refuses a name another server has", async () => {
      useMcpToolsStore.setState({ servers: [server()] });
      const response = await run({
        command: "save_mcp_server",
        name: " research ",
        url: "https://other.example.com/mcp",
      });
      expect(response).toMatchObject({
        ok: false,
        error: { code: "invalid_request" },
      });
      expect(response.message).toContain("name of another MCP server");
      expect(useMcpToolsStore.getState().servers).toHaveLength(1);
    });

    it("refuses an invalid URL", async () => {
      const response = await run({
        command: "save_mcp_server",
        name: "Bad",
        url: "not a url",
      });
      expect(response).toMatchObject({ ok: false, error: { code: "invalid_request" } });
      expect(response.message).toContain("Invalid URL format");
    });

    it("requires name and url to add a server", async () => {
      const response = await run({ command: "save_mcp_server", name: "Only name" });
      expect(response).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    });

    it("refuses to edit a server a data backend declares", async () => {
      useMcpToolsStore.setState({ servers: [server({ sourceId: "backend-1" })] });
      const response = await run({
        command: "save_mcp_server",
        server_id: "srv-1",
        name: "Renamed",
      });
      expect(response).toMatchObject({ ok: false, error: { code: "invalid_request" } });
      expect(response.message).toContain("data backend");
      expect(useMcpToolsStore.getState().servers[0].name).toBe("Research");
    });

    it("keeps omitted headers and deletes a header given as null", async () => {
      useMcpToolsStore.setState({
        servers: [server()],
        mcpConnectionRegistry: { "srv-1": connection() },
      });

      const renamed = await run({
        command: "save_mcp_server",
        server_id: "srv-1",
        name: "Research 2",
      });
      expect(renamed).toMatchObject({
        ok: true,
        data: { change: "edited", server: { header_names: ["Authorization"] } },
      });
      const afterRename = mockPostMCPServers.mock.calls.at(-1)?.[0] as McpServer[];
      expect(afterRename[0].customHeaders).toBeUndefined();

      const removed = await run({
        command: "save_mcp_server",
        server_id: "srv-1",
        headers: [{ key: "Authorization", value: null }],
      });
      expect(removed).toMatchObject({
        ok: true,
        data: { change: "edited", server: { header_names: [] } },
      });
      const afterDelete = mockPostMCPServers.mock.calls.at(-1)?.[0] as McpServer[];
      expect(afterDelete[0].customHeaders).toEqual({ Authorization: null });
    });

    it("reports unchanged when nothing differs", async () => {
      useMcpToolsStore.setState({ servers: [server()] });
      const response = await run({
        command: "save_mcp_server",
        server_id: "srv-1",
        name: "Research",
        headers: [{ key: "X-Unknown", value: null }],
      });
      expect(response).toMatchObject({ ok: true, data: { change: "unchanged" } });
      expect(mockPostMCPServers).not.toHaveBeenCalled();
    });

    it("turns a server off without waiting for a connection", async () => {
      useMcpToolsStore.setState({
        servers: [server()],
        mcpConnectionRegistry: { "srv-1": connection() },
      });
      const response = await run({
        command: "save_mcp_server",
        server_id: "srv-1",
        enabled: false,
      });
      expect(response).toMatchObject({
        ok: true,
        data: { change: "edited", server: { enabled: false, status: "off" } },
      });
    });

    it("removes user servers and refuses backend and unknown ones", async () => {
      useMcpToolsStore.setState({
        servers: [
          server(),
          server({ id: "srv-2", name: "Declared", sourceId: "backend-1" }),
        ],
      });
      const response = await run({
        command: "remove_mcp_servers",
        server_ids: ["srv-1", "srv-2", "missing"],
      });
      expect(response).toMatchObject({
        ok: true,
        data: {
          removed: [{ id: "srv-1", name: "Research" }],
          refused: [
            { id: "srv-2", reason: expect.stringContaining("data backend") },
            { id: "missing", reason: expect.any(String) },
          ],
        },
      });
      expect(useMcpToolsStore.getState().servers.map((item) => item.id)).toEqual([
        "srv-2",
      ]);
      expect(mockPostMCPServers).toHaveBeenCalled();
    });

    it("lists a default server with the origin default", async () => {
      useMcpToolsStore.setState({ servers: [server({ isDefault: true })] });
      const response = await run({ command: "list_mcp_servers" });
      expect(response.data).toMatchObject({
        servers: [{ id: "srv-1", origin: "default" }],
      });
    });

    it("only switches a default server on or off", async () => {
      useMcpToolsStore.setState({
        servers: [server({ isDefault: true })],
        mcpConnectionRegistry: { "srv-1": connection() },
      });
      for (const change of [
        { name: "Renamed" },
        { url: "https://other.example.com/mcp" },
        { headers: [{ key: "X-Key", value: "v" }] },
      ]) {
        const refused = await run({
          command: "save_mcp_server",
          server_id: "srv-1",
          ...change,
        });
        expect(refused).toMatchObject({
          ok: false,
          error: { code: "invalid_request" },
        });
        expect(refused.message).toContain("switched on or off");
      }
      expect(mockPostMCPServers).not.toHaveBeenCalled();

      const off = await run({
        command: "save_mcp_server",
        server_id: "srv-1",
        enabled: false,
      });
      expect(off).toMatchObject({
        ok: true,
        data: { change: "edited", server: { enabled: false, origin: "default" } },
      });
    });

    it("refuses to remove a default server", async () => {
      useMcpToolsStore.setState({
        servers: [
          server(),
          server({ id: "srv-2", name: "Agent Tools", isDefault: true }),
        ],
      });
      const response = await run({
        command: "remove_mcp_servers",
        server_ids: ["srv-1", "srv-2"],
      });
      expect(response).toMatchObject({
        ok: true,
        data: {
          removed: [{ id: "srv-1", name: "Research" }],
          refused: [
            { id: "srv-2", reason: expect.stringContaining("switched on or off") },
          ],
        },
      });
      expect(useMcpToolsStore.getState().servers.map((item) => item.id)).toEqual([
        "srv-2",
      ]);
    });

    it("errors when no server can be removed", async () => {
      const response = await run({ command: "remove_mcp_servers", server_ids: ["x"] });
      expect(response).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    });

    it("refuses more than 20 server ids", async () => {
      const response = await run({
        command: "remove_mcp_servers",
        server_ids: Array.from({ length: 21 }, (_, index) => `s-${index}`),
      });
      expect(response).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    });
  });

  describe("search_mcp_tools", () => {
    const tools: AgentToolConfig[] = [
      {
        server_id: "srv-1",
        name: "Research_search_filings",
        tool_name: "search_filings",
        description: "Search SEC filings by company",
        url: "https://research.example.com/mcp",
        input_schema: { type: "object", properties: { q: { type: "string" } } },
      },
      {
        server_id: "srv-1",
        name: "Research_fetch_page",
        tool_name: "fetch_page",
        description: "Fetch a web page",
        url: "https://research.example.com/mcp",
      },
      {
        server_id: "workspace",
        name: "Workspace_get_workspace_snapshot",
        tool_name: "get_workspace_snapshot",
        description: "Search the workspace filings snapshot",
        url: "workspace://tools",
      },
    ];

    beforeEach(() => {
      useMcpToolsStore.setState({
        servers: [
          server({
            tools: [
              {
                id: "search_filings",
                name: "search_filings",
                enabled: true,
                annotations: { readOnlyHint: true },
              },
              { id: "fetch_page", name: "fetch_page", enabled: true },
            ],
          }),
        ],
        getEnabledToolsForAgent: vi.fn().mockResolvedValue(tools),
      });
    });

    it("ranks the tools of the user's servers, leaving out the workspace's own", async () => {
      const response = await run({ command: "search_mcp_tools", query: "filings" });
      expect(response).toMatchObject({
        ok: true,
        data: {
          total: 1,
          matches: [
            {
              server_id: "srv-1",
              server: "Research",
              tool_name: "search_filings",
              description: "Search SEC filings by company",
              read_only: true,
              input_schema: { type: "object", properties: { q: { type: "string" } } },
            },
          ],
        },
      });
    });

    it("lists the tools of one server when no query is given", async () => {
      const response = await run({ command: "search_mcp_tools", server_id: "srv-1" });
      const data = response.data as {
        matches: { tool_name: string; read_only: boolean; input_schema: unknown }[];
        total: number;
      };
      expect(data.total).toBe(2);
      expect(data.matches.map((match) => match.tool_name)).toEqual([
        "search_filings",
        "fetch_page",
      ]);
      expect(data.matches[1]).toMatchObject({
        read_only: false,
        input_schema: { type: "object", properties: {} },
      });
    });

    it("refuses an unknown server", async () => {
      const response = await run({ command: "search_mcp_tools", server_id: "nope" });
      expect(response).toMatchObject({ ok: false, error: { code: "invalid_request" } });
    });
  });

  describe("skills", () => {
    it("lists user, plugin and agent skills with their source", async () => {
      useSkillsLibraryStore.setState({
        skills: [
          skill(),
          skill({
            id: "skill-2",
            slug: "chart-style",
            description: "Chart style",
            pluginName: "charts",
          }),
        ],
      });
      const response = await run({ command: "list_skills" });
      expect(response).toMatchObject({
        ok: true,
        data: {
          skills: [
            {
              slug: "table-format",
              description: "Format tables",
              updated_at: "2026-01-02T00:00:00Z",
              source: "user",
            },
            { slug: "chart-style", source: "plugin", plugin_name: "charts" },
            { slug: "html-report", source: "agent", updated_at: null },
          ],
        },
      });
    });

    it("filters skills by query", async () => {
      useSkillsLibraryStore.setState({ skills: [skill()] });
      const response = await run({ command: "list_skills", query: "html" });
      expect((response.data as { skills: { slug: string }[] }).skills).toEqual([
        expect.objectContaining({ slug: "html-report" }),
      ]);
    });

    it("adds a user skill and stores the returned list", async () => {
      const saved = [skill({ slug: "new-skill", description: "New", content: "Body" })];
      mockCreateUserSkill.mockResolvedValue(saved);
      const response = await run({
        command: "save_skill",
        slug: "/new-skill",
        description: "New",
        content: "Body",
      });
      expect(mockCreateUserSkill).toHaveBeenCalledWith({
        slug: "new-skill",
        description: "New",
        content: "Body",
      });
      expect(response).toMatchObject({
        ok: true,
        data: {
          skill: { slug: "new-skill", description: "New", source: "user" },
          change: "added",
        },
      });
      expect(useSkillsLibraryStore.getState().skills).toEqual(saved);
    });

    it("edits a user skill, keeping fields it is not given", async () => {
      useSkillsLibraryStore.setState({ skills: [skill()] });
      mockUpdateUserSkill.mockResolvedValue([skill({ content: "# New" })]);
      const response = await run({
        command: "save_skill",
        slug: "table-format",
        content: "# New",
      });
      expect(mockUpdateUserSkill).toHaveBeenCalledWith("skill-1", {
        slug: "table-format",
        description: "Format tables",
        content: "# New",
      });
      expect(response).toMatchObject({ ok: true, data: { change: "edited" } });
    });

    it("reports unchanged when the skill already says this", async () => {
      useSkillsLibraryStore.setState({ skills: [skill()] });
      const response = await run({
        command: "save_skill",
        slug: "table-format",
        description: "Format tables",
      });
      expect(response).toMatchObject({ ok: true, data: { change: "unchanged" } });
      expect(mockUpdateUserSkill).not.toHaveBeenCalled();
    });

    it("refuses plugin and agent skills", async () => {
      useSkillsLibraryStore.setState({
        skills: [skill({ slug: "chart-style", pluginName: "charts" })],
      });
      const plugin = await run({
        command: "save_skill",
        slug: "chart-style",
        content: "x",
      });
      const agent = await run({
        command: "save_skill",
        slug: "html-report",
        description: "x",
        content: "x",
      });
      expect(plugin).toMatchObject({ ok: false, error: { code: "invalid_request" } });
      expect(plugin.message).toContain("plugin");
      expect(agent).toMatchObject({ ok: false, error: { code: "invalid_request" } });
      expect(agent.message).toContain("agent");
      expect(mockCreateUserSkill).not.toHaveBeenCalled();
      expect(mockUpdateUserSkill).not.toHaveBeenCalled();
    });

    it("refuses an invalid slug, a missing body and content over the limit", async () => {
      const badSlug = await run({
        command: "save_skill",
        slug: "Bad Slug",
        description: "d",
        content: "c",
      });
      const missing = await run({ command: "save_skill", slug: "new-skill" });
      const long = await run({
        command: "save_skill",
        slug: "new-skill",
        description: "d",
        content: "x".repeat(20_001),
      });
      for (const response of [badSlug, missing, long]) {
        expect(response).toMatchObject({
          ok: false,
          error: { code: "invalid_request" },
        });
      }
    });

    it("reports a failed save", async () => {
      mockCreateUserSkill.mockResolvedValue(null);
      const response = await run({
        command: "save_skill",
        slug: "new-skill",
        description: "d",
        content: "c",
      });
      expect(response).toMatchObject({ ok: false, error: { code: "command_failed" } });
    });

    it("deletes user skills and refuses plugin, agent and unknown slugs", async () => {
      useSkillsLibraryStore.setState({
        skills: [
          skill(),
          skill({ id: "p", slug: "chart-style", pluginName: "charts" }),
        ],
      });
      mockDeleteUserSkills.mockResolvedValue([
        skill({ id: "p", slug: "chart-style", pluginName: "charts" }),
      ]);
      const response = await run({
        command: "delete_skills",
        slugs: ["table-format", "chart-style", "html-report", "missing"],
      });
      expect(mockDeleteUserSkills).toHaveBeenCalledWith(["skill-1"]);
      expect(response).toMatchObject({
        ok: true,
        data: {
          removed: ["table-format"],
          refused: [
            { slug: "chart-style", reason: expect.stringContaining("plugin") },
            { slug: "html-report", reason: expect.stringContaining("agent") },
            { slug: "missing", reason: expect.any(String) },
          ],
        },
      });
      expect(useSkillsLibraryStore.getState().skills.map((item) => item.slug)).toEqual([
        "chart-style",
      ]);
    });

    it("errors when no skill can be deleted", async () => {
      const response = await run({ command: "delete_skills", slugs: ["html-report"] });
      expect(response).toMatchObject({ ok: false, error: { code: "invalid_request" } });
      expect(mockDeleteUserSkills).not.toHaveBeenCalled();
    });
  });

  describe("prompts", () => {
    it("lists prompts", async () => {
      usePromptLibraryStore.setState({ prompts: [prompt()] });
      const response = await run({ command: "list_prompts" });
      expect(response).toMatchObject({
        ok: true,
        data: {
          prompts: [
            {
              id: "prompt-1",
              prompt: "Summarize the earnings call",
              widgets: ["earnings"],
              updated_at: "2026-01-02T00:00:00Z",
            },
          ],
        },
      });
    });

    it("adds a prompt and uploads the library at once", async () => {
      const response = await run({
        command: "save_prompt",
        prompt: " Compare margins ",
        widgets: ["margins", "margins"],
      });
      expect(response).toMatchObject({
        ok: true,
        data: {
          change: "added",
          prompt: { prompt: "Compare margins", widgets: ["margins"] },
        },
      });
      expect(mockPostUserPrompts).toHaveBeenCalledWith([
        expect.objectContaining({ prompt: "Compare margins" }),
      ]);
    });

    it("edits a prompt and keeps its widgets when none are given", async () => {
      usePromptLibraryStore.setState({ prompts: [prompt()] });
      const response = await run({
        command: "save_prompt",
        prompt_id: "prompt-1",
        prompt: "Summarize the call",
      });
      expect(response).toMatchObject({
        ok: true,
        data: {
          change: "edited",
          prompt: {
            id: "prompt-1",
            prompt: "Summarize the call",
            widgets: ["earnings"],
          },
        },
      });
      expect(mockPostUserPrompts).toHaveBeenCalled();
    });

    it("reports unchanged and refuses an unknown prompt id", async () => {
      usePromptLibraryStore.setState({ prompts: [prompt()] });
      const same = await run({
        command: "save_prompt",
        prompt_id: "prompt-1",
        prompt: "Summarize the earnings call",
      });
      const unknown = await run({
        command: "save_prompt",
        prompt_id: "missing",
        prompt: "x",
      });
      expect(same).toMatchObject({ ok: true, data: { change: "unchanged" } });
      expect(unknown).toMatchObject({ ok: false, error: { code: "invalid_request" } });
      expect(mockPostUserPrompts).not.toHaveBeenCalled();
    });

    it("reports an upload that fails", async () => {
      mockPostUserPrompts.mockRejectedValue(new Error("Request failed"));
      const response = await run({ command: "save_prompt", prompt: "x" });
      expect(response).toMatchObject({ ok: false, error: { code: "command_failed" } });
    });

    it("deletes prompts and refuses unknown ids", async () => {
      usePromptLibraryStore.setState({
        prompts: [prompt(), prompt({ id: "prompt-2" })],
      });
      const response = await run({
        command: "delete_prompts",
        prompt_ids: ["prompt-1", "missing"],
      });
      expect(response).toMatchObject({
        ok: true,
        data: {
          removed: ["prompt-1"],
          refused: [{ id: "missing", reason: expect.any(String) }],
        },
      });
      expect(usePromptLibraryStore.getState().prompts.map((item) => item.id)).toEqual([
        "prompt-2",
      ]);
      expect(mockPostUserPrompts).toHaveBeenCalledWith([
        expect.objectContaining({ id: "prompt-2" }),
      ]);
    });
  });

  it("answers every library command name of the protocol", async () => {
    const commands: WorkspaceBridgeCommand["command"][] = [
      "list_mcp_servers",
      "list_skills",
      "list_prompts",
    ];
    for (const command of commands) {
      const response = await run({ command });
      expect(response).toMatchObject({ ok: true, command });
    }
  });
});
