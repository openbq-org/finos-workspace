import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { BRIDGE_COMMAND_NAMES } from "~/components/AI/workspaceBridgeProtocol";
import {
  COMMAND_ACCESS,
  COMMAND_TOOL,
  commandAccess,
  commandRefusal,
  commandTool,
  TOOL_ACCESS,
} from "~/lib/workspaceBridge/access";

type SurfaceTool = { name: string; meta?: Record<string, unknown> | null };

const fixture = JSON.parse(
  readFileSync(
    resolve(
      __dirname,
      "../../../../../backend-api/backend/tests/fixtures/workspace_mcp_sidecar_surface.json",
    ),
    "utf8",
  ),
) as { surface: { tools: SurfaceTool[] } };

const tools = fixture.surface.tools;

describe("the workspace bridge access table", () => {
  it("has the level each MCP tool declares in its meta", () => {
    const declared = Object.fromEntries(
      tools.map((tool) => [tool.name, tool.meta?.["workspace/access"]]),
    );
    expect(declared).toEqual(TOOL_ACCESS);
  });

  it("maps each renamed command to a tool of the table", () => {
    for (const tool of Object.values(COMMAND_TOOL)) {
      expect(TOOL_ACCESS).toHaveProperty(tool);
    }
    expect(commandAccess("execute_agent_tool")).toBe("any");
    expect(commandAccess("update_dashboard_layout")).toBe("any");
    expect(commandAccess("manage_backends")).toBe("connections");
    expect(commandAccess("get_widgets_schema")).toBe("any");
  });

  it("gives every command the tab runs a level of its own", () => {
    for (const command of BRIDGE_COMMAND_NAMES) {
      const level = COMMAND_ACCESS[command] ?? TOOL_ACCESS[commandTool(command)];
      expect(level, command).toBeDefined();
    }
  });

  it("refuses a command it does not know to a User", () => {
    expect(commandAccess("unknown_command")).toBe("connections");
    expect(
      commandRefusal("unknown_command", { user_type: "User", sharing: "none" }),
    ).toContain("needs an Admin or Developer account");
    expect(
      commandRefusal("unknown_command", { user_type: "Admin", sharing: "none" }),
    ).toBeNull();
  });

  it("refuses a connections command to a User and to an unknown account type", () => {
    expect(commandRefusal("save_skill", { user_type: "User", sharing: "none" })).toBe(
      "save_skill needs an Admin or Developer account. Your account type is User; add it in the FINOS Workspace UI instead.",
    );
    expect(commandRefusal("delete_prompts", null)).toContain(
      "Your account type is unknown;",
    );
    expect(
      commandRefusal("save_skill", { user_type: "Developer", sharing: "none" }),
    ).toBeNull();
    expect(
      commandRefusal("list_skills", { user_type: "User", sharing: "none" }),
    ).toBeNull();
  });
});
