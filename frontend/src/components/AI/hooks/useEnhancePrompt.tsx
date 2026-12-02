import { useCallback, useMemo, useState } from "react";
import {
  ALL_AI_FEATURES,
  getAiApiUrl,
  getDefaultCopilot,
  MAX_COPILOT_LINKS,
} from "~/lib/constants";
import { fetchAgent } from "~/lib/state/agentToken";
import { useShallowAuthStore } from "~/lib/state/auth";
import {
  type CopilotContextItem,
  copilotModels,
  MODEL_SETTING,
  useShallowCopilotStore,
} from "~/lib/state/copilot";
import { allowedModels, getCopilotAccess } from "~/lib/state/copilotAccess";
import type { WidgetSubsetData } from "~/lib/state/copilotData";
import { useShallowCopilotDataStore } from "~/lib/state/copilotData";
import { useShallowMcpToolsStore } from "~/lib/state/mcpTools";
import { showNotification } from "~/lib/utils/toast";
import {
  computeExpandedWidgets,
  extractUrls,
  getArtifactContext,
} from "./useAiFetchRequestInit";
import { useBuiltinAgentDescriptor } from "./useBuiltinAgentDescriptor";
import { useGetCopilotRequestHeaders } from "./useGetCopilotRequestHeaders";
import { useGetFinalMessagesAndWidgets } from "./useGetFinalMessagesAndWidgets";

export function useEnhancePrompt() {
  const [isEnhancing, setIsEnhancing] = useState(false);

  const signedIn = useShallowAuthStore((s) => s.user !== null);
  const builtin = useBuiltinAgentDescriptor(signedIn);
  const { getCurrentChat, pickedModel } = useShallowCopilotStore((s) => ({
    getCurrentChat: s.getCurrentChat,
    pickedModel: s.getSelectedModelForAgent("default-copilot"),
  }));

  const { getCopilotWidgets, widgetSubsetData } = useShallowCopilotDataStore((s) => ({
    widgetSubsetData: s.widgetSubsetData,
    getCopilotWidgets: s.getCopilotWidgets,
  }));

  const customFeatureStates = useShallowCopilotStore((s) => s.customFeatureStates);

  const getCopilotRequestHeaders = useGetCopilotRequestHeaders();
  const getFinalMessagesAndWidgets = useGetFinalMessagesAndWidgets();
  const getEnabledToolsForAgent = useShallowMcpToolsStore(
    (s) => s.getEnabledToolsForAgent,
  );
  const getEnabledToolCount = useShallowMcpToolsStore((s) => s.getEnabledToolCount);

  const workspaceOptions = useMemo(() => {
    const options: Record<string, boolean | string> = {};
    const features = getDefaultCopilot().features || {};

    if (features?.["widget-global-search"]) options["widget-global-search"] = true;
    if (features?.["mcp-tools"] && getEnabledToolCount() > 0)
      options["mcp-tools"] = true;

    for (const [key, val] of Object.entries(features)) {
      if (ALL_AI_FEATURES.has(key)) continue;
      if (val && typeof val === "object") {
        const featureType = val.type || "toggle";
        const stateVal = customFeatureStates[key];
        if (featureType === "text" || featureType === "select") {
          if (typeof stateVal === "string" && stateVal) {
            options[key] = stateVal;
          }
        } else if (stateVal) {
          options[key] = true;
        }
      } else if (val === true) {
        const isEnabledInUI = customFeatureStates[key];
        if (isEnabledInUI) {
          options[key] = true;
        }
      }
    }

    return options;
  }, [getEnabledToolCount, customFeatureStates]);

  const enhancePrompt = useCallback(
    async (promptText: string): Promise<string> => {
      if (!signedIn) {
        throw new Error("User not authenticated");
      }

      setIsEnhancing(true);

      try {
        const headers = getCopilotRequestHeaders();
        const { selectedWidgets, temporaryWidgets, allWidgets, workspaceState } =
          getCopilotWidgets();

        const agent = getDefaultCopilot();
        const configured = customFeatureStates[MODEL_SETTING];
        const requested =
          pickedModel ??
          (builtin?.models?.length || typeof configured !== "string"
            ? undefined
            : configured);
        const models = allowedModels(
          getCopilotAccess(),
          agent.id,
          copilotModels(builtin),
        );
        const model = models.find(({ id }) => id === requested)?.id ?? models[0]?.id;
        const { contextArtifacts, artifactWidgets } = getArtifactContext(
          getCurrentChat(),
          agent,
          builtin?.artifact_retrieval,
        );
        const features = agent.features;
        const extraWidgetsCap = Boolean(features?.["widget-global-search"]);
        const mcpToolsEnabled = Boolean(
          features?.["mcp-tools"] && getEnabledToolCount() > 0,
        );

        const { finalMessages, finalDashboardWidgets, mentionWidgets } =
          await getFinalMessagesAndWidgets();

        const { expandedPrimaryWidgets, expandedSecondaryWidgets, expandedAllWidgets } =
          computeExpandedWidgets(
            selectedWidgets,
            temporaryWidgets,
            allWidgets,
            mentionWidgets,
            [...finalDashboardWidgets, ...artifactWidgets],
          );

        const hasWidgets =
          expandedPrimaryWidgets.length > 0 || expandedSecondaryWidgets.length > 0;
        const hasMcpTools = mcpToolsEnabled;
        const hasWebSearch = Boolean(workspaceOptions["workspace-web-search"]);

        if (!(hasWidgets || hasMcpTools || hasWebSearch)) {
          showNotification({
            message: "Not enough context for prompt suggestion",
            description:
              "Enable widgets, MCP tools, or web search to get prompt suggestions",
            toastType: "error",
          });
          return promptText;
        }

        const context: (CopilotContextItem | WidgetSubsetData)[] = [
          ...contextArtifacts,
          ...(widgetSubsetData || []),
        ];

        const enabledTools = mcpToolsEnabled ? await getEnabledToolsForAgent() : [];

        const payload = {
          model,
          widgets: {
            primary: expandedPrimaryWidgets,
            secondary: expandedSecondaryWidgets,
            extra: extraWidgetsCap ? expandedAllWidgets : [],
          },
          messages: [
            ...finalMessages,
            {
              role: "human",
              content: promptText,
            },
          ],
          context: context,
          urls: extractUrls(promptText, MAX_COPILOT_LINKS),
          workspace_state: workspaceState,
          workspace_options: workspaceOptions,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          tools: enabledTools,
        };

        const response = await fetchAgent(`${getAiApiUrl()}/v1/enhance_prompt`, {
          method: "POST",
          headers,
          body: JSON.stringify(payload),
        });

        if (!response.ok) {
          throw new Error(
            `Enhancement failed: ${response.status} ${response.statusText}`,
          );
        }

        let enhancedText = await response.text();

        enhancedText = enhancedText.trim();
        if (
          (enhancedText.startsWith('"') && enhancedText.endsWith('"')) ||
          (enhancedText.startsWith("'") && enhancedText.endsWith("'"))
        ) {
          enhancedText = enhancedText.slice(1, -1);
        }

        return enhancedText;
      } finally {
        setIsEnhancing(false);
      }
    },
    [
      signedIn,
      builtin,
      pickedModel,
      customFeatureStates,
      getCopilotWidgets,
      getFinalMessagesAndWidgets,
      getCurrentChat,
      widgetSubsetData,
      getCopilotRequestHeaders,
      workspaceOptions,
      getEnabledToolsForAgent,
      getEnabledToolCount,
    ],
  );

  return { enhancePrompt, isEnhancing };
}
