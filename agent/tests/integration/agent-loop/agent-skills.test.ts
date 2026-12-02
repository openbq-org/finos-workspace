import { describe, it, beforeEach } from "node:test";
import { expect } from "expect";
import { runAgentLoop } from "../../../src/agent/loop.ts";
import type { QueryRequest, SSEEvent, ToolMessage } from "../../../src/protocol/types.ts";
import { llmCallsTool, llmEmitsText, makeSequencedSpyMockLlm } from "../../helpers/mock-llm.ts";
import { collectGenerator } from "../../helpers/sse-reader.ts";
import { clearAllModuleState } from "../../helpers/clear-state.ts";

beforeEach(() => clearAllModuleState());

function findFunctionCall(events: SSEEvent[], fn: string): SSEEvent | undefined {
  return events.find(
    (e) => e.event === "copilotFunctionCall" && (e.data as { function?: string }).function === fn,
  );
}

const statusMessages = (events: SSEEvent[]): string[] =>
  events
    .filter((e) => e.event === "copilotStatusUpdate")
    .map((e) => String((e.data as { message?: unknown }).message ?? ""));

describe("the agent's own skills", () => {
  it("are listed to the model and read without a round trip", async () => {
    const spy = makeSequencedSpyMockLlm([
      llmCallsTool("get_skill_content", { slug: "html-chart" }),
      llmEmitsText("Here is the chart."),
    ]);
    const events = await collectGenerator(
      runAgentLoop({
        request: { messages: [{ role: "human", content: "chart revenue" }] } as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: spy.model,
        allWidgets: [],
        workspaceState: null,
        conversationId: "agent-skill",
      }),
    );

    expect(findFunctionCall(events, "get_skill_content")).toBeUndefined();
    expect(statusMessages(events)).toContain('Skill "html-chart" loaded');
    expect(JSON.stringify(spy.calls[0].messages)).toContain('slug=\\"html-chart\\"');
    expect(JSON.stringify(spy.calls.at(-1)?.messages)).toContain("FINOS Workspace chart colors skill");
  });

  it("keeps workspace and local skill instructions after an unrelated round-trip", async () => {
    const human = { role: "human" as const, content: "Draw this with my format." };
    const skill: ToolMessage = {
      role: "tool", function: "get_skill_content", input_arguments: { slug: "format" },
      data: [{ status: "success", data: { skill: { contentMarkdown: "Use the acme palette." } } }] as unknown as ToolMessage["data"],
    };
    const tools = [{ name: "lookup", server_id: "data", url: "https://data.test/mcp" }];
    const first = makeSequencedSpyMockLlm([{
      toolCalls: [
        { toolName: "get_skill_content", input: { slug: "html-chart" } },
        { toolName: "lookup", input: {} },
      ], finishReason: "tool-calls",
    }]);
    const run = { rawModelId: "openai:gpt-4o-mini", allWidgets: [], workspaceState: null, conversationId: "mixed-skills" };
    const events = await collectGenerator(runAgentLoop({ ...run, request: { messages: [human, skill], tools }, model: first.model }));
    const call = findFunctionCall(events, "execute_agent_tool")!;
    const extra = (call.data as { extra_state: Record<string, unknown> }).extra_state;
    const second = makeSequencedSpyMockLlm([llmEmitsText("Here is your chart.")]);
    await collectGenerator(runAgentLoop({
      ...run, model: second.model,
      request: { tools, messages: [human, skill, { role: "tool", function: "execute_agent_tool",
        input_arguments: { server_id: "data", tool_name: "lookup" }, data: [{ items: [{ text: "ok" }] }], extra_state: extra }] },
    }));
    const prompt = JSON.stringify(second.calls[0].messages);
    expect(prompt).toContain("Use the acme palette.");
    expect(prompt).toContain("FINOS Workspace chart colors skill");
  });

  it("give way to a user's skill of the same slug, which the FINOS Workspace loads", async () => {
    const spy = makeSequencedSpyMockLlm([llmCallsTool("get_skill_content", { slug: "html-chart" })]);
    const events = await collectGenerator(
      runAgentLoop({
        request: {
          messages: [{ role: "human", content: "chart revenue" }],
          skills_catalog: [{ slug: "html-chart", description: "my charts", updatedAt: "" }],
        } as QueryRequest,
        rawModelId: "openai:gpt-4o-mini",
        model: spy.model,
        allWidgets: [],
        workspaceState: null,
        conversationId: "user-skill",
      }),
    );

    const call = findFunctionCall(events, "get_skill_content");
    expect(call).toBeDefined();
    expect((call!.data as { input_arguments?: { slug?: string } }).input_arguments?.slug).toBe("html-chart");
  });
});
