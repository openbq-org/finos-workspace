import isEqual from "lodash.isequal";
import { useEffect } from "react";
import type { Selector } from "~/lib/state/app";
import {
  chatStreamingState,
  type StreamingState,
  useStreamingStore,
} from "~/lib/state/chatStreaming";
import { useCopilotStore } from "~/lib/state/copilot";

export {
  isAnyChatLoading,
  type StreamingData,
  type StreamingState,
  subscribeChatLoading,
  useStreamingStore,
} from "~/lib/state/chatStreaming";

export type HandleSubmitParams = {
  question?: string;
  addHumanMessage?: boolean;
};

export function getChatStreamingState(chatUuid?: string): StreamingState {
  const state = useCopilotStore.getState();
  const chat =
    chatUuid === undefined ? state.getCurrentChat() : state.getChat(chatUuid);
  return chatStreamingState(chat?.uuid);
}

export function useShallowStreamingStore<T>(
  selector: Selector<StreamingState, T>,
  chatUuid?: string,
): T {
  const uuid = useCopilotStore((state) => chatUuid ?? state.getCurrentChat().uuid);
  return useStreamingStore(
    (state) => selector(chatStreamingState(uuid, state)),
    isEqual,
  );
}

export const StreamingStatus = {
  READY: { streamingStatus: "streaming-ready" },
  STOPPED: { streamingStatus: "streaming-stopped" },
} as { [key: string]: { streamingStatus: StreamingState["streamingStatus"] } };

export const ResetState = {
  loading: false,
  streamingStatus: "streaming-ready" as StreamingState["streamingStatus"],
};

export function useLocalCommand() {
  return useShallowStreamingStore((state) => state.command);
}

export function useStreamingHooks() {
  useEffect(() => {
    function handleCopilotCommand(event: WindowEventMap["copilotCommand"]) {
      const command = event.detail?.command;
      if (command !== undefined) getChatStreamingState().dispatch({ command });
    }
    window.addEventListener("copilotCommand", handleCopilotCommand);
    return () => window.removeEventListener("copilotCommand", handleCopilotCommand);
  }, []);
}
