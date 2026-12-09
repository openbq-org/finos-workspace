import type { ToolSet } from "ai";
import type { SingleShotModel } from "../../lib/llm.ts";
import type { PluginArtifactEntry, SSEEvent } from "../../protocol/types.ts";
import type { TableInfo } from "../../sql/loader.ts";
import { makeEnhancePromptTool } from "./enhance-prompt.ts";
import { makeLlmThinkTool } from "./think.ts";
import { makeTableFromTextTool } from "./table-from-text.ts";
import { makeHtmlArtifactTool } from "./html-artifact.ts";
import { makeGetComponentSchemaTool, makePluginArtifactTool } from "./plugin-artifact.ts";

const NATIVE_TOOL_NAMES = [
  "enhance_prompt",
  "_llm_think",
  "create_table_from_text",
  "create_html_artifact",
  "create_app",
  "show_plugin_artifact",
  "get_component_schema",
  "suggest_followups",
  "recall_conversation",
  "load_tools",
] as const;

export const NATIVE_TOOL_NAME_SET: ReadonlySet<string> = new Set(NATIVE_TOOL_NAMES);

interface NativeToolsContext {
  pendingTables: Map<string, Record<string, unknown>[]>;
  artifactQueue: SSEEvent[];
  tables: TableInfo[];
  conversationId: string;
  pluginArtifacts: readonly PluginArtifactEntry[];
  helperModel: SingleShotModel;
}

export function makeNativeTools(ctx: NativeToolsContext): ToolSet {
  return {
    enhance_prompt: makeEnhancePromptTool(ctx.helperModel),
    _llm_think: makeLlmThinkTool({ artifactQueue: ctx.artifactQueue }),
    create_table_from_text: makeTableFromTextTool({
      pendingTables: ctx.pendingTables,
      artifactQueue: ctx.artifactQueue,
      tables: ctx.tables,
      conversationId: ctx.conversationId,
      helperModel: ctx.helperModel,
    }),
    create_html_artifact: makeHtmlArtifactTool({
      artifactQueue: ctx.artifactQueue,
    }),
    ...(ctx.pluginArtifacts.length > 0 && {
      show_plugin_artifact: makePluginArtifactTool({
        catalog: ctx.pluginArtifacts,
        pendingTables: ctx.pendingTables,
        artifactQueue: ctx.artifactQueue,
      }),
      get_component_schema: makeGetComponentSchemaTool(ctx.pluginArtifacts),
    }),
  };
}
