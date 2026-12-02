import { useCallback, useEffect, useRef } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { toast } from "sonner";
import { useCopilotContext } from "~/lib/contexts/CopilotChatContext";
import { getConfig } from "~/lib/runtimeConfig";
import { fetchAgent } from "~/lib/state/agentToken";
import { useAppStore, useShallowAppStore } from "~/lib/state/app";
import {
  type BackendTemplate,
  useShallowBackendConnectorStore,
} from "~/lib/state/backendConnector";
import {
  type AIMessage,
  type AppArtifactT,
  type ArtifactT,
  type Citation as CitationT,
  type Copilot,
  type CopilotCommandResultT,
  type CopilotDataT,
  type CopilotFile,
  type CopilotFunctionCallError,
  type Message,
  type PluginArtifactT,
  type SystemSSEContent,
  type ToolMessage,
  useCopilotStore,
  useShallowCopilotStore,
} from "~/lib/state/copilot";
import { useShallowSkillsLibraryStore } from "~/lib/state/skillsLibrary";
import { useShallowThemeStore, useThemeStore } from "~/lib/state/theme";
import { WORKSPACE_SERVER_ID } from "~/lib/state/workspaceTools";
import {
  type AddGenerativeWidgetInputArgumentsT,
  type FunctionCallT,
  functionCallSchema,
  manageNavigationBarInputArguments,
} from "~/lib/utils";
import { createCustomTemplateTab } from "~/lib/utils/createTemplates";
import type { SkillPayload } from "~/types/auth.type";
import {
  buildAppArtifactSource,
  buildWidgetSourceResolver,
  shouldAutoOpenAppArtifact,
} from "../appArtifactUtils";
import { useMcpExecutor } from "./mcp/useMcpExecutor";
import { useAiFetchRequestInit, type XHeadersT } from "./useAiFetchRequestInit";
import { useCreateSkillFromConversation } from "./useCreateSkillFromConversation";
import {
  pluginArtifactWidgetParams,
  useCreateWidgetFromArtifact,
} from "./useCreateWidgetFromArtifact";
import { useFunctionCall } from "./useFunctionCall";
import { useManageNavigationBar } from "./useManageNavigationBar";
import useQueriesLeft from "./useQueriesLeft";
import {
  getChatStreamingState,
  isAnyChatLoading,
  ResetState,
  useStreamingHooks,
} from "./useStreaming";
import { useWorkspaceToolExecutor } from "./useWorkspaceToolExecutor";
import { normalizeCitations, partitionFilesOnSend, withoutCitedWidgets } from "./utils";

export type CopilotSubmitParams = {
  question?: string;
  addHumanMessage?: boolean;
  mockResponse?:
    | string
    | {
        messageContent: string;
        citations?: CitationT[];
        artifact?: ArtifactT;
      };
};

const aiCopilotAiEnhancementsFF =
  getConfig().copilot.enabled && getConfig().copilot.aiEnhancements;

type StreamAccumulator = {
  accumulatedMessageData: string;
  accumulatedCitations: CitationT[];
};

const createFunctionCallMessages = (
  dataOrResults: (CopilotDataT | CopilotFunctionCallError)[] | CopilotCommandResultT[],
  functionCallSpec: FunctionCallT,
) => {
  const aiMessage = {
    role: "ai",
    content: JSON.stringify({
      function: functionCallSpec.function,
      input_arguments: functionCallSpec?.input_arguments,
    }),
  } as AIMessage;
  const toolMessage = {
    role: "tool",
    function: functionCallSpec.function,
    input_arguments: functionCallSpec?.input_arguments,
    data: dataOrResults,
    extra_state: functionCallSpec?.extra_state,
  } as ToolMessage;
  return { aiMessage, toolMessage };
};

type StreamTurn = XHeadersT & {
  chatUuid: string;
  usedPersonalOpenAiKey?: boolean;
  selectedSkills?: SkillPayload[];
  runtime: {
    copilotId: string;
    partial: (StreamAccumulator & { copilotId: string }) | null;
    suggestions: string[] | null;
    citations: CitationT[];
    handleEvent: (props: HandleEventProps) => Promise<StreamAccumulator>;
  };
};

const runtimes = new WeakMap<AbortController, StreamTurn["runtime"]>();

function responseBilling(response: Response): boolean | undefined {
  const billing = response.headers.get("X-Copilot-Billing");
  if (billing === "personal-openai") return true;
  if (billing === "workspace") return false;
  return undefined;
}

function checkTurn(turn: StreamTurn, signal: AbortSignal) {
  signal.throwIfAborted();
  if (!useCopilotStore.getState().getChat(turn.chatUuid))
    throw new DOMException("Chat was removed", "AbortError");
}

function useStreamResponse() {
  const navigate = useNavigate();
  const { id: currentDashboard } = useParams();
  const aiEnhancements = useShallowThemeStore((state) => state.aiEnhancements);

  const queriesLeft = useQueriesLeft()?.queriesLeft;

  const addTab = useShallowAppStore((s) => s.addTab);
  const apiSources = useShallowBackendConnectorStore((s) => s.apiSources);

  const copilot = useShallowCopilotStore((s) => ({
    addArtifactToCurrentChat: s.addArtifactToCurrentChat,
    selectedCopilot: s.selectedCopilot,
    setIsTyping: s.setIsTyping,
    updateLastMessage: s.updateLastMessage,
    updateLastMessageError: s.updateLastMessageError,
    makeLastMessageFC: s.makeLastMessageFC,
    addMessage: s.addMessage,
    removeMessages: s.removeMessages,
    getCurrentChat: s.getCurrentChat,
    getChat: s.getChat,
    orchestrationModeEnabled: s.orchestrationModeEnabled,
    updateCopilotLabelAndSetTitleNeedsUpdate:
      s.updateCopilotLabelAndSetTitleNeedsUpdate,
  }));

  const [
    getQueryFetchParams,
    getFunctionCallFetchParams,
    getUpdateCopilotTitleFetchParams,
  ] = useAiFetchRequestInit();
  const {
    getWidgetData,
    getParamOptions,
    addWidgetToDashboard,
    updateWidgetInDashboard,
    assignTasksToAgents,
    addGenerativeWidget,
  } = useFunctionCall();
  const manageNavigationBar = useManageNavigationBar();

  const executeAgentTool = useMcpExecutor();
  const executeWorkspaceTool = useWorkspaceToolExecutor();

  const getSkillBySlug = useShallowSkillsLibraryStore((s) => s.getSkillBySlug);

  const createSkillFromConversation = useCreateSkillFromConversation();

  const focusInputRef = useRef<ReturnType<typeof setTimeout>>(undefined);

  const autoOpenAppArtifact = useCallback(
    async (artifact: AppArtifactT) => {
      const items = useAppStore.getState().items;
      const currentDashboardItem = currentDashboard ? items?.[currentDashboard] : null;
      if (!shouldAutoOpenAppArtifact({ currentDashboardItem })) return;

      try {
        await createCustomTemplateTab({
          addTab,
          navigate,
          items,
          template: artifact.app as unknown as BackendTemplate,
          source: buildAppArtifactSource(artifact),
          currentDashboard: currentDashboard ?? "",
          dashboardBehavior: "current",
          resolveWidgetSource: buildWidgetSourceResolver(
            artifact.widget_refs ?? [],
            apiSources,
          ),
        });
      } catch (error) {
        toast.error("Failed to open app", {
          description: error instanceof Error ? error.message : "Unexpected error",
        });
      }
    },
    [addTab, navigate, currentDashboard, apiSources],
  );

  const { createWidgetWithMetadata } = useCreateWidgetFromArtifact();

  const autoAddPluginArtifact = useCallback(
    (artifact: PluginArtifactT, chatUuid: string) => {
      void createWidgetWithMetadata(pluginArtifactWidgetParams(artifact, chatUuid), {
        name: artifact.name ?? "",
        description: artifact.description ?? "",
      });
    },
    [createWidgetWithMetadata],
  );

  const updateCopilotTitle = useCallback(
    async (xTraceId: string, chatUuid: string, signal: AbortSignal) => {
      const chat = copilot.getChat(chatUuid);
      if (!chat) return;
      const { uuid, titleManuallyUpdated, titleNeedsUpdate, messages } = chat;
      if (!(!titleManuallyUpdated && titleNeedsUpdate && messages.length > 1)) return;
      const lastQuestion = messages.findLast((message) => message.role === "human");
      if (!lastQuestion) return;
      try {
        const { url, init } = await getUpdateCopilotTitleFetchParams({
          xTraceId,
          messages,
        });
        const response = await fetchAgent(url, { ...init, signal });
        if (!response.ok) throw new Error(response.statusText);
        const data = await response.json();
        const latestQuestion = copilot
          .getChat(uuid)
          ?.messages?.findLast((message) => message.role === "human");
        if (
          !signal.aborted &&
          (latestQuestion === lastQuestion ||
            (lastQuestion.uuid && latestQuestion?.uuid === lastQuestion.uuid))
        )
          copilot.updateCopilotLabelAndSetTitleNeedsUpdate(data, false, uuid);
      } catch (e) {
        if (!signal.aborted) console.error(e);
      }
    },
    [
      copilot.getChat,
      copilot.updateCopilotLabelAndSetTitleNeedsUpdate,
      getUpdateCopilotTitleFetchParams,
    ],
  );

  const processStream = useCallback(
    async (
      xHeaders: StreamTurn,
      reader: ReadableStreamDefaultReader,
      abortSignal: AbortSignal,
      question: string,
      targetAgent?: Copilot,
    ) => {
      const decoder = new TextDecoder("utf-8");
      let accumulatedMessageData = "";
      let accumulatedCitations: CitationT[] = [];
      let streamBuffer = "";

      while (true) {
        const { done, value } = await reader.read();
        checkTurn(xHeaders, abortSignal);
        if (done) {
          await xHeaders.runtime.handleEvent({
            event: "done",
            question,
            accumulatedMessageData,
            accumulatedCitations,
            abortSignal,
            xHeaders,
            targetAgent,
          });
          break;
        }
        const chunk = decoder.decode(value, { stream: true });
        streamBuffer += chunk;
        const events = streamBuffer.split(/\r\n\r\n|\r\r|\n\n/g);

        streamBuffer = events.pop() ?? "";
        let event = "";

        for (const eventChunk of events) {
          const lines = eventChunk.split(/\n|\r|\r\n/g);
          let data = "";
          for (const line of lines) {
            try {
              const lineMatch = /(?<field>[^:]+)(?:: ?(?<value>.*))?/.exec(line);
              if (lineMatch) {
                const groups = lineMatch.groups || {};
                const value = groups.value || "";

                switch (groups.field) {
                  case "event":
                    event = value;
                    break;
                  case "data": {
                    data += value;
                    data += "\n";
                    break;
                  }
                }
              }
            } catch (e) {
              console.error(e);
            }
          }
          if (data === "") continue;

          if (data[data.length - 1] === "\n") {
            data = data.slice(0, -1);
          }

          const parsedData: unknown = JSON.parse(data);

          ({ accumulatedMessageData, accumulatedCitations } =
            await xHeaders.runtime.handleEvent({
              event,
              data: parsedData,
              question,
              accumulatedMessageData,
              accumulatedCitations,
              abortSignal,
              xHeaders,
              targetAgent,
            }));
        }
      }
    },
    [],
  );

  const submitFunctionCallResponse = useCallback(
    async (
      props: HandleFunctionCallProps,
      dataOrResults:
        | (CopilotDataT | CopilotFunctionCallError)[]
        | CopilotCommandResultT[],
    ) => {
      const { incomingMessage, abortSignal, xHeaders, functionCallSpec, targetAgent } =
        props;
      checkTurn(xHeaders, abortSignal);
      const copilotId = targetAgent?.id || copilot.selectedCopilot?.id;

      const updateChatMessages = (aiMessage: AIMessage, toolMessage: ToolMessage) => {
        if (!copilot.selectedCopilot || !copilotId) return;
        copilot.addMessage(
          {
            ...aiMessage,
            copilotId,
            timestamp: Date.now(),
            isHidden: true,
          },
          xHeaders.chatUuid,
        );
        copilot.addMessage(
          {
            ...toolMessage,
            copilotId,
            timestamp: Date.now() + 1,
            isHidden: true,
          },
          xHeaders.chatUuid,
        );
      };

      const { aiMessage, toolMessage } = createFunctionCallMessages(
        dataOrResults,
        functionCallSpec,
      );

      if (
        functionCallSpec.function === "execute_agent_tool" &&
        Array.isArray(dataOrResults)
      ) {
        const citations = dataOrResults.flatMap((item): unknown[] => {
          const extra = (item as { extra_citations?: unknown } | null)?.extra_citations;
          return Array.isArray(extra) ? extra : [];
        });
        if (citations.length > 0) {
          xHeaders.runtime.citations.push(
            ...withoutCitedWidgets(
              xHeaders.runtime.citations,
              normalizeCitations(citations),
            ),
          );
        }
      }

      updateChatMessages(aiMessage, toolMessage);

      const { queryUrl, init } = await getFunctionCallFetchParams({
        xHeaders,
        selectedSkills: xHeaders.selectedSkills,
        chatUuid: xHeaders.chatUuid,
        abortSignal,
        targetAgent,
      });
      checkTurn(xHeaders, abortSignal);
      const response = await fetchAgent(queryUrl, init);
      if (!response.ok) throw new Error(response.statusText);
      const reader = response.body?.getReader();
      if (!isReadableStream(reader))
        throw new Error("Invalid response from getWidgetDataFunction");
      return await processStream(
        { ...xHeaders, usedPersonalOpenAiKey: responseBilling(response) },
        reader,
        abortSignal,
        incomingMessage,
        targetAgent,
      );
    },
    [
      getFunctionCallFetchParams,
      processStream,
      copilot.selectedCopilot?.id,
      copilot.addMessage,
    ],
  );

  const handleFunctionCall = useCallback(
    async (props: HandleFunctionCallProps) => {
      if (!copilot.selectedCopilot) return;
      const { functionCallSpec, xHeaders, abortSignal, incomingMessage } = props;
      copilot.makeLastMessageFC(xHeaders.chatUuid);

      const forwardMessageToAi = async (
        message: string,
        fromAgentId: string,
        targetAgent?: Copilot,
      ) => {
        checkTurn(xHeaders, abortSignal);
        copilot.addMessage(
          {
            role: "ai",
            content: message,
            copilotId: fromAgentId,
            timestamp: Date.now(),
          },
          xHeaders.chatUuid,
        );

        const { queryUrl, init, selectedSkills } = await getQueryFetchParams({
          incomingMessage: message,
          chatUuid: xHeaders.chatUuid,
          abortSignal,
          targetAgent,
        });

        const response = await fetchAgent(queryUrl, init);

        if (!response.ok) throw new Error(response.statusText);

        const contentType = response.headers.get("content-type");

        if (targetAgent && !contentType?.includes("text/event-stream")) {
          try {
            const jsonResponse = await response.json();
            checkTurn(xHeaders, abortSignal);

            copilot.addMessage(
              {
                role: "ai",
                content: JSON.stringify(jsonResponse),
                copilotId: targetAgent.id,
                timestamp: Date.now() + 1,
              },
              xHeaders.chatUuid,
            );
            return;
          } catch (e) {
            throw new Error(
              `Failed to process agent response: ${e instanceof Error ? e.message : String(e)}`,
            );
          }
        }

        const reader = response.body?.getReader();
        if (!isReadableStream(reader))
          throw new Error("Invalid response from getWidgetDataFunction");
        return await processStream(
          {
            ...xHeaders,
            selectedSkills,
            usedPersonalOpenAiKey: responseBilling(response),
          },
          reader,
          abortSignal,
          incomingMessage,
          targetAgent,
        );
      };

      switch (functionCallSpec.function) {
        case "get_widget_data":
        case "get_extra_widget_data": {
          const data = await getWidgetData(
            functionCallSpec.input_arguments.data_sources || [],
            xHeaders.chatUuid,
          );
          return await submitFunctionCallResponse(props, data);
        }
        case "get_params_options": {
          const data = await getParamOptions(
            functionCallSpec.input_arguments.param_options_queries || [],
          );
          return await submitFunctionCallResponse(props, data);
        }
        case "add_widget_to_dashboard": {
          const results = await addWidgetToDashboard(
            functionCallSpec.input_arguments.data_sources || [],
          );
          return await submitFunctionCallResponse(props, results);
        }
        case "update_widget_in_dashboard": {
          const results = await updateWidgetInDashboard(
            functionCallSpec.input_arguments.data_sources || [],
          );
          return await submitFunctionCallResponse(props, results);
        }
        case "assign_tasks_to_agents": {
          const results = await assignTasksToAgents(
            functionCallSpec.input_arguments.task_requests || [],
            forwardMessageToAi,
          );
          const expectDirectResponse =
            functionCallSpec.extra_state?.expect_direct_response &&
            results.every((val) => val.status === "success");

          return await submitFunctionCallResponse(
            props,
            expectDirectResponse ? [] : results,
          );
        }
        case "execute_agent_tool": {
          const { server_id, tool_name, parameters } = functionCallSpec.input_arguments;
          if (!(server_id && tool_name))
            throw new Error("execute_agent_tool requires server_id and tool_name");
          const data =
            server_id === WORKSPACE_SERVER_ID
              ? await executeWorkspaceTool(
                  tool_name,
                  parameters,
                  abortSignal,
                  xHeaders.chatUuid,
                )
              : await executeAgentTool(server_id, tool_name, parameters, abortSignal);
          return await submitFunctionCallResponse(props, data);
        }
        case "manage_navigation_bar": {
          const parsed = manageNavigationBarInputArguments.safeParse(
            functionCallSpec.input_arguments,
          );
          if (!parsed.success) {
            return await submitFunctionCallResponse(props, [
              {
                status: "error",
                message: `Invalid manage_navigation_bar arguments: ${parsed.error.message}`,
              },
            ]);
          }
          const results = await manageNavigationBar(parsed.data);
          return await submitFunctionCallResponse(props, results);
        }
        case "add_generative_widget": {
          const args =
            functionCallSpec.input_arguments as AddGenerativeWidgetInputArgumentsT;
          const results = await addGenerativeWidget(args, {
            chatUuid: xHeaders.chatUuid,
            signal: abortSignal,
          });
          return await submitFunctionCallResponse(props, results);
        }
        case "get_skill_content": {
          const { slug, reason } = functionCallSpec.input_arguments as {
            slug: string;
            reason?: string;
          };
          const skill = getSkillBySlug(slug);

          if (!skill) {
            return await submitFunctionCallResponse(props, [
              {
                status: "error",
                message: `Skill with slug "/${slug}" not found in user's skill library.`,
              },
            ]);
          }

          const skillPayload: SkillPayload = {
            slug: skill.slug,
            description: skill.description,
            contentMarkdown: skill.content,
            source: "model_selected",
          };

          return await submitFunctionCallResponse(props, [
            {
              status: "success",
              data: { skill: skillPayload },
            },
          ]);
        }
        case "save_skill": {
          const { name, instructions } = functionCallSpec.input_arguments ?? {};
          const results = await createSkillFromConversation(
            { name, instructions },
            xHeaders.chatUuid,
            abortSignal,
          );
          return await submitFunctionCallResponse(props, results);
        }
        default:
          throw new Error(`Unknown function: ${functionCallSpec.function}`);
      }
    },
    [
      copilot,
      getWidgetData,
      getParamOptions,
      addWidgetToDashboard,
      updateWidgetInDashboard,
      executeAgentTool,
      executeWorkspaceTool,
      manageNavigationBar,
      addGenerativeWidget,
      getSkillBySlug,
      createSkillFromConversation,
      getFunctionCallFetchParams,
      getQueryFetchParams,
      processStream,
      submitFunctionCallResponse,
    ],
  );

  const handleEvent = useCallback(
    async (props: HandleEventProps) => {
      const { event, data, question, abortSignal, xHeaders, targetAgent } = props;
      checkTurn(xHeaders, abortSignal);
      let aiMessageBuffer: string = props.accumulatedMessageData;
      let citationBuffer: CitationT[] = props.accumulatedCitations;

      if (!copilot.selectedCopilot) {
        return {
          accumulatedMessageData: aiMessageBuffer,
          accumulatedCitations: citationBuffer,
        };
      }
      const copilotId = targetAgent?.id || copilot.selectedCopilot.id;

      const commitAnswer = (extra: Partial<AIMessage> = {}) => {
        if (!aiMessageBuffer) return;
        const suggestions = xHeaders.runtime.suggestions;
        xHeaders.runtime.suggestions = null;
        copilot.addMessage(
          {
            role: "ai",
            content: aiMessageBuffer,
            ...(citationBuffer.length > 0 ? { citations: citationBuffer } : {}),
            ...(suggestions ? { suggestions } : {}),
            ...(xHeaders.usedPersonalOpenAiKey !== undefined && {
              usedPersonalOpenAiKey: xHeaders.usedPersonalOpenAiKey,
            }),
            ...extra,
            copilotId,
            timestamp: Date.now() + 1,
          },
          xHeaders.chatUuid,
        );
        aiMessageBuffer = "";
        citationBuffer = [];
        xHeaders.runtime.partial = null;
      };

      switch (event.trim()) {
        case "copilotStatusUpdate": {
          commitAnswer();
          const content = data as SystemSSEContent;
          if (content.hidden) break;
          if (content.eventType === "WARNING") {
          }
          if (content.eventType === "ERROR") {
            const messages = copilot.getChat(xHeaders.chatUuid)?.messages ?? [];
            const timestamps = getLatestAiToolPairTimestamps(messages);
            if (timestamps) copilot.removeMessages(timestamps, xHeaders.chatUuid);
          }
          copilot.addMessage(
            {
              role: "system",
              content: content,
              copilotId,
              orchestrationModeEnabled: copilot.orchestrationModeEnabled,
              timestamp: Date.now() + 1,
            },
            xHeaders.chatUuid,
          );
          break;
        }
        case "copilotMessageArtifact": {
          const artifact = data as ArtifactT;
          const suffix = aiMessageBuffer.endsWith("| ") ? "\n" : "";
          const artifactMarker = `${suffix}<artifact className="${artifact.name}"/>`;
          aiMessageBuffer += artifactMarker;
          copilot.addArtifactToCurrentChat(artifact, xHeaders.chatUuid);
          if (copilot.getCurrentChat().uuid === xHeaders.chatUuid) {
            if (artifact.type === "app") void autoOpenAppArtifact(artifact);
            if (artifact.type === "plugin" && artifact.add_to_dashboard)
              autoAddPluginArtifact(artifact, xHeaders.chatUuid);
          }

          break;
        }
        case "copilotMessageChunk": {
          const delta = (data as { delta?: string }).delta;
          if (!delta) break;
          aiMessageBuffer += delta;
          break;
        }
        case "copilotCitationCollection": {
          const { citations } = data as { citations: CitationT[] };
          let citationMarkers = citations
            .map((citation) => `<citation className="${citation.id}"/>`)
            .join("");

          if (citationMarkers && aiMessageBuffer.endsWith("| "))
            citationMarkers = `\n${citationMarkers}`;

          aiMessageBuffer += citationMarkers;

          citationBuffer.push(...citations);
          break;
        }
        case "copilotFunctionCall": {
          commitAnswer();
          const functionCallSpec = functionCallSchema.parse(data) as FunctionCallT;
          await handleFunctionCall({
            functionCallSpec,
            incomingMessage: question,
            abortSignal,
            xHeaders,
            targetAgent,
          });
          break;
        }
        case "copilotPromptSuggestions": {
          const suggestions = (data as { suggestions?: unknown } | undefined)
            ?.suggestions;
          if (Array.isArray(suggestions) && suggestions.length > 0) {
            if (aiMessageBuffer) xHeaders.runtime.suggestions = suggestions;
            else copilot.updateLastMessage({ suggestions }, xHeaders.chatUuid);
          }
          break;
        }
        case "done": {
          const updateMessage = {} as Partial<AIMessage>;

          const pending = withoutCitedWidgets(
            citationBuffer,
            xHeaders.runtime.citations,
          );
          if (pending.length) {
            const idsInContent = new Set(
              Array.from(
                (aiMessageBuffer || "").matchAll(/<citation className="([^"]+)"\/>/g),
              ).map((m) => m[1]),
            );
            const newMarkers = pending
              .filter((c) => !idsInContent.has(c.id))
              .map((c) => `<citation className="${c.id}"/>`)
              .join("");

            if (newMarkers) {
              aiMessageBuffer +=
                (aiMessageBuffer?.endsWith("| ") ? "\n" : "") + newMarkers;
            }
            citationBuffer.push(...pending);
          }
          xHeaders.runtime.citations = [];

          if (copilot.selectedCopilot.id === "default-copilot") {
            for (const key of ["traceId", "completionId"] as const) {
              const value = xHeaders[key];
              if (value) updateMessage[key] = value;
            }
          }

          if (aiMessageBuffer) {
            commitAnswer(updateMessage);
            if (aiEnhancements && aiCopilotAiEnhancementsFF) {
              void updateCopilotTitle(
                xHeaders.traceId || xHeaders.chatUuid,
                xHeaders.chatUuid,
                abortSignal,
              );
            }
          } else if (Object.keys(updateMessage).length > 0) {
            copilot.updateLastMessage(updateMessage, xHeaders.chatUuid);
          }

          if (copilot.getCurrentChat().uuid === xHeaders.chatUuid) {
            clearTimeout(focusInputRef.current);
            focusInputRef.current = setTimeout(() => {
              if (
                copilot.getCurrentChat().uuid === xHeaders.chatUuid &&
                document.activeElement === document.body &&
                !document.querySelector('[data-slot="popover"][data-state="open"]')
              )
                document.getElementById("copilot-input")?.focus();
            }, 100);
          }
          break;
        }
        default:
          console.warn("Unknown event type:", event);
      }
      const buffered = {
        accumulatedMessageData: aiMessageBuffer,
        accumulatedCitations: citationBuffer,
      };
      xHeaders.runtime.partial = { ...buffered, copilotId };
      return buffered;
    },
    [
      copilot,
      handleFunctionCall,
      updateCopilotTitle,
      aiEnhancements,
      autoOpenAppArtifact,
    ],
  );

  useEffect(() => () => clearTimeout(focusInputRef.current), []);

  const handleSubmit = useCallback(
    async (params: CopilotSubmitParams = {}): Promise<void> => {
      const { question, addHumanMessage = true, mockResponse } = params;
      const selectedCopilot = copilot.selectedCopilot;
      if (!selectedCopilot) return;
      const chatUuid = copilot.getCurrentChat().uuid;
      const session = getChatStreamingState(chatUuid);
      const { dispatch } = session;
      if (session.loading) return;
      copilot.setIsTyping(false);

      const { sent, hasPending } = partitionFilesOnSend(session.files);
      if (hasPending) {
        toast.info("Wait for the file upload to finish");
        return;
      }

      const sentFiles = addHumanMessage ? sent : [];
      const clearSentFiles = sentFiles.length
        ? {
            files: (prev: CopilotFile[]) =>
              prev.filter((file) => file.status === "failed"),
          }
        : {};

      if (mockResponse) {
        if (addHumanMessage) {
          copilot.addMessage(
            {
              role: "human",
              content: question || session.command,
              copilotId: selectedCopilot.id,
              timestamp: Date.now(),
              ...(sentFiles.length ? { files: sentFiles } : {}),
            },
            chatUuid,
          );
        }

        let content =
          typeof mockResponse === "string" ? mockResponse : mockResponse.messageContent;

        if (typeof mockResponse === "object" && mockResponse.artifact) {
          copilot.addArtifactToCurrentChat(mockResponse.artifact, chatUuid);
          const artifactName = mockResponse.artifact.name || mockResponse.artifact.uuid;
          const artifactMarker = `<artifact className="${artifactName}"/>`;
          content = `${content}\n${artifactMarker}`;
        }

        copilot.addMessage(
          {
            role: "ai",
            content: content,
            copilotId: selectedCopilot.id,
            timestamp: Date.now() + 1,
            citations:
              typeof mockResponse === "object" ? mockResponse.citations : undefined,
          },
          chatUuid,
        );

        dispatch({ ...ResetState, ...clearSentFiles, command: "" });

        return;
      }

      if (queriesLeft === 0) {
        dispatch({ limitReached: true });
        return;
      }

      const incomingMessage = question || session.command;

      if (addHumanMessage)
        copilot.addMessage(
          {
            role: "human" as const,
            content: incomingMessage,
            copilotId: selectedCopilot.id,
            timestamp: Date.now(),
            ...(sentFiles.length ? { files: sentFiles } : {}),
          },
          chatUuid,
        );

      const newAbortController = new AbortController();

      const turn: StreamTurn = {
        chatUuid,
        runtime: {
          copilotId: selectedCopilot.id,
          partial: null,
          suggestions: null,
          citations: [],
          handleEvent,
        },
      };
      runtimes.set(newAbortController, turn.runtime);
      dispatch({
        ...ResetState,
        loading: true,
        abortController: newAbortController,
        command: "",
        ...clearSentFiles,
      });
      useThemeStore.getState().setPendingExport(true);
      try {
        const { queryUrl, init, selectedSkills } = await getQueryFetchParams({
          incomingMessage: incomingMessage
            .replace(/\u00A0/g, " ")
            .replace(/\u2011/g, "-"),
          abortSignal: newAbortController.signal,
          chatUuid,
        });
        checkTurn(turn, newAbortController.signal);
        const response = await fetchAgent(queryUrl, init);
        if (!response.ok) {
          const errBody = await response.text().catch(() => "");
          console.error(`[copilot] ${response.status} ${queryUrl}:`, errBody);
          throw new Error(response.statusText);
        }

        const traceId = response.headers.get("X-Trace-Id") || "";
        const completionId = response.headers.get("X-Completion-ID") || "";
        const xHeaders = {
          ...turn,
          traceId,
          completionId,
          selectedSkills,
          usedPersonalOpenAiKey: responseBilling(response),
        };
        const reader = response.body?.getReader();
        if (!isReadableStream(reader)) throw new Error("Response body is not readable");
        return await processStream(
          xHeaders,
          reader,
          newAbortController.signal,
          incomingMessage,
        );
      } catch (error) {
        if (newAbortController.signal.aborted) return;
        console.error("Error:", error);
        copilot.updateLastMessageError(true, chatUuid);
      } finally {
        runtimes.delete(newAbortController);
        if (getChatStreamingState(chatUuid).abortController === newAbortController)
          dispatch({ ...ResetState, abortController: null });
        if (!isAnyChatLoading()) useThemeStore.getState().setPendingExport(false);
      }
    },
    [processStream, handleEvent, copilot, getQueryFetchParams, queriesLeft],
  );

  return handleSubmit;
}

export function useHandleStreaming() {
  useStreamingHooks();
  const { handleSubmitRef, stopSubmitRef } = useCopilotContext();

  const stopSubmit = useCallback(() => {
    const { addMessage, updateLastMessage, getCurrentChat } =
      useCopilotStore.getState();
    const { uuid: chatUuid, messages } = getCurrentChat();
    const { abortController, dispatch } = getChatStreamingState(chatUuid);
    if (!abortController) return;
    const runtime = runtimes.get(abortController);
    if (!runtime) return;
    abortController.abort();
    const streamedData = runtime.partial?.accumulatedMessageData;
    const streamedCitations = runtime.partial?.accumulatedCitations;
    const lastMessage = messages[messages.length - 1];

    const cancelled = {
      isCancelled: true,
      ...(streamedCitations?.length ? { citations: streamedCitations } : {}),
    };
    if (!streamedData && lastMessage?.role === "ai") {
      updateLastMessage(cancelled, chatUuid);
    } else {
      addMessage(
        {
          role: "ai",
          content: streamedData ?? "",
          copilotId: runtime.partial?.copilotId ?? runtime.copilotId,
          timestamp: Date.now() + 1,
          ...cancelled,
        },
        chatUuid,
      );
    }

    dispatch({ ...ResetState, abortController: null });
  }, []);

  const handleSubmit = useStreamResponse();

  useEffect(() => {
    handleSubmitRef.current = handleSubmit;
    stopSubmitRef.current = stopSubmit;
    const ctrl = new AbortController();

    function dispatchedSubmit(e: CustomEvent<CopilotSubmitParams | undefined>) {
      handleSubmit(e.detail);
    }
    window.addEventListener("copilotSubmit", dispatchedSubmit, { signal: ctrl.signal });
    window.addEventListener("copilotStopSubmit", stopSubmit, { signal: ctrl.signal });
    return () => ctrl.abort();
  }, [handleSubmitRef, stopSubmitRef, handleSubmit, stopSubmit]);
}

type HandleEventProps = {
  event: string;
  data?: unknown;
  question: string;
  accumulatedMessageData: string;
  accumulatedCitations: CitationT[];
  abortSignal: AbortSignal;
  xHeaders: StreamTurn;
  targetAgent?: Copilot;
};

type HandleFunctionCallProps = {
  functionCallSpec: FunctionCallT;
  incomingMessage: string;
  abortSignal: AbortSignal;
  xHeaders: StreamTurn;
  targetAgent?: Copilot;
};

function isReadableStream<T>(obj: unknown): obj is ReadableStreamDefaultReader<T> {
  return !!obj && typeof (obj as { read?: unknown }).read === "function";
}

function getLatestAiToolPairTimestamps(messages: Message[]): number[] | null {
  const lastToolIndex = messages.findLastIndex((message) => message.role === "tool");
  const toolMessage = messages[lastToolIndex];
  const previousMessage = messages[lastToolIndex - 1];
  if (previousMessage?.role === "ai") {
    try {
      const content = JSON.parse(previousMessage.content);
      if (content.function) return [previousMessage.timestamp, toolMessage.timestamp];
    } catch (_) {
      return null;
    }
  }
  return null;
}
