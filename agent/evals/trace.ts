import { getTieredWidgets } from "../src/widgets/tiers.ts";
import { runAgentLoop } from "../src/agent/loop.ts";
import type {
  AgentTool,
  PluginArtifactEntry,
  QueryRequest,
  SkillCatalogEntry,
  SkillPayload,
  SSEEvent,
  ToolMessage,
  UploadedDocument,
  Widget,
  WorkspaceState,
} from "../src/protocol/types.ts";
import type { LanguageModel } from "ai";
import type { ContentItem } from "../mcp-server/src/lib/typed.ts";

interface CapturedToolCall {
  name: string;
  args: Record<string, unknown>;
  parameters: Record<string, unknown>;
  serverToolName?: string;
}

export interface Trace {
  caseId: string;
  trial: number;
  events: SSEEvent[];
  toolCalls: CapturedToolCall[];
  finalText: string;
  textChunks: string[];
  citations: Array<Record<string, unknown>>;
  durationMs: number;
  errored: boolean;
  errorMessage?: string;
}

export interface EvalMcpFixture {
  server_id: string;
  name: string;
  execute(parameters: unknown): Promise<{ content: ContentItem[] }>;
}

interface RunCaseInput {
  caseId: string;
  trial: number;
  model: LanguageModel;
  messages: QueryRequest["messages"];
  widgets?: { primary?: Widget[]; secondary?: Widget[]; extra?: Widget[] };
  workspaceState?: WorkspaceState | null;
  tools?: AgentTool[];
  mcpFixture?: EvalMcpFixture;
  conversationId?: string;
  rawModelId?: string;
  promptSuggestionsEnabled?: boolean;
  suggestionsVia?: "inline" | "tool";
  skillsCatalog?: SkillCatalogEntry[];
  selectedSkills?: SkillPayload[];
  pluginArtifacts?: PluginArtifactEntry[];
  urls?: string[];
  context?: unknown[];
  documents?: UploadedDocument[];
  timezone?: string;
}

function extractToolCalls(events: SSEEvent[]): CapturedToolCall[] {
  const calls: CapturedToolCall[] = [];
  const seenInProc = new Set<string>();
  for (const e of events) {
    if (e.event === "copilotFunctionCall") {
      const data = e.data as { function: string; input_arguments?: Record<string, unknown> };
      const args = data.input_arguments ?? {};
      if (data.function === "execute_agent_tool") {
        const params = (args.parameters ?? {}) as Record<string, unknown>;
        const serverToolName = args.tool_name as string | undefined;
        calls.push({ name: data.function, args, parameters: params, serverToolName });
      } else {
        calls.push({ name: data.function, args, parameters: args });
      }
      continue;
    }
    if (e.event === "copilotStatusUpdate") {
      const data = e.data as {
        tool_call?: Record<string, unknown>;
        details?: Array<Record<string, unknown>> | Record<string, unknown>;
      };
      const directToolCall = data.tool_call;
      if (directToolCall) {
        const toolName = directToolCall.tool_name as string | undefined;
        if (toolName) {
          const input = (directToolCall.input ?? {}) as Record<string, unknown>;
          const dedupeKey = `${toolName}|${JSON.stringify(input)}`;
          if (!seenInProc.has(dedupeKey)) {
            seenInProc.add(dedupeKey);
            calls.push({ name: toolName, args: input, parameters: input });
          }
        }
        continue;
      }
      const detailList = Array.isArray(data.details)
        ? data.details
        : data.details
          ? [data.details]
          : [];
      for (const detail of detailList) {
        const toolName = detail.tool_name as string | undefined;
        if (!toolName) continue;
        const input = (detail.input ?? {}) as Record<string, unknown>;
        const dedupeKey = `${toolName}|${JSON.stringify(input)}`;
        if (seenInProc.has(dedupeKey)) continue;
        seenInProc.add(dedupeKey);
        calls.push({ name: toolName, args: input, parameters: input });
      }
    }
  }
  return calls;
}

function extractTextChunks(events: SSEEvent[]): string[] {
  const out: string[] = [];
  for (const e of events) {
    if (e.event === "copilotMessageChunk") {
      out.push((e.data as { delta: string }).delta);
    }
  }
  return out;
}

function extractCitations(events: SSEEvent[]): Array<Record<string, unknown>> {
  const cit = events.find((e) => e.event === "copilotCitationCollection");
  if (!cit) return [];
  return (cit.data as { citations: Array<Record<string, unknown>> }).citations ?? [];
}

async function replyToMcpCall(call: SSEEvent, fixture: EvalMcpFixture): Promise<ToolMessage> {
  const args = call.data.input_arguments as Record<string, unknown> | undefined;
  if (call.data.function !== "execute_agent_tool" || args?.server_id !== fixture.server_id || args.tool_name !== fixture.name) {
    throw new Error(`Expected a call to ${fixture.server_id}/${fixture.name}, received ${args?.tool_name ?? call.data.function}.`);
  }
  const result = await fixture.execute(args.parameters);
  const content = JSON.stringify(result.content.map((item) => item.text), null, 2);
  const data = [{ items: [{ content }], extra_citations: [] }];
  return {
    role: "tool",
    function: "execute_agent_tool",
    input_arguments: args,
    data,
    extra_state: call.data.extra_state as ToolMessage["extra_state"],
  };
}

export async function runEvalCase(input: RunCaseInput): Promise<Trace> {
  const startedAt = Date.now();
  const events: SSEEvent[] = [];
  let finalPostStart = 0;
  let errored = false;
  let errorMessage: string | undefined;

  try {
    const request: QueryRequest = {
      messages: input.messages,
      widgets: input.widgets,
      tools: input.tools,
      skills_catalog: input.skillsCatalog,
      selected_skills: input.selectedSkills,
      plugin_artifacts: input.pluginArtifacts,
      urls: input.urls,
      context: input.context,
      documents: input.documents,
      timezone: input.timezone,
    };
    const tieredWidgets = getTieredWidgets(request);
    const options = {
      request,
      rawModelId: input.rawModelId ?? process.env.EVAL_MODEL ?? process.env.DEFAULT_MODEL ?? "",
      model: input.model,
      tieredWidgets,
      allWidgets: tieredWidgets.map(({ widget }) => widget),
      workspaceState: input.workspaceState ?? null,
      promptSuggestionsEnabled: input.promptSuggestionsEnabled ?? false,
      suggestionsVia: input.suggestionsVia ?? "inline",
      conversationId: input.conversationId ?? `eval-${input.caseId}-${input.trial}`,
    };
    for (let post = 0; post < 2; post++) {
      finalPostStart = events.length;
      let call: SSEEvent | undefined;
      for await (const event of runAgentLoop(options)) {
        events.push(event);
        if (event.event === "copilotFunctionCall") call = event;
      }
      if (!input.mcpFixture || !call) break;
      if (post === 1) throw new Error("Expected a final answer after the fixture replied to the MCP call.");
      const reply = await replyToMcpCall(call, input.mcpFixture);
      request.messages = [...request.messages, reply];
    }
  } catch (err) {
    errored = true;
    errorMessage = err instanceof Error ? err.message : String(err);
  }

  const finalEvents = finalPostStart ? events.slice(finalPostStart) : events;
  const textChunks = extractTextChunks(finalEvents);
  return {
    caseId: input.caseId,
    trial: input.trial,
    events,
    toolCalls: extractToolCalls(events),
    finalText: textChunks.join(""),
    textChunks,
    citations: extractCitations(finalEvents),
    durationMs: Date.now() - startedAt,
    errored,
    errorMessage,
  };
}
