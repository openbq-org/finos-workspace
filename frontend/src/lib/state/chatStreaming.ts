import { createWithEqualityFn } from "zustand/traditional";
import { type DispatchAction, reducerAction } from "~/hooks/useStateReducer";
import type { CopilotFile } from "./copilot";
import { getUserEmail } from "./userEmail";

export interface StreamingData {
  streamingStatus: "streaming-ready" | "streaming-stopped";
  isDragging: boolean;
  loading: boolean;
  files: CopilotFile[];
  abortController: AbortController | null;
  allowDirectRetrievalFF: boolean;
  limitReached: boolean;
  command: string;
  completion: string;
  editMessageCompletion: string;
}

export interface StreamingState extends StreamingData {
  dispatch: (action: DispatchAction<StreamingData>) => void;
}

const initialStreamingData: StreamingData = {
  streamingStatus: "streaming-ready",
  isDragging: false,
  loading: false,
  files: [],
  abortController: null,
  allowDirectRetrievalFF: true,
  limitReached: false,
  command: "",
  completion: "",
  editMessageCompletion: "",
};

interface ChatStreams {
  sessions: ReadonlyMap<string, StreamingData>;
  isDragging: boolean;
}

export const useStreamingStore = createWithEqualityFn<ChatStreams>(() => ({
  sessions: new Map(),
  isDragging: false,
}));

const draftsPrefix = "copilot-command:";
const draftKey = (chatUuid: string) => `${draftsPrefix}${getUserEmail()}:${chatUuid}`;

function readDraft(key: string) {
  try {
    return localStorage.getItem(key) ?? "";
  } catch {
    return "";
  }
}

function writeDraft(key: string, command: string) {
  try {
    if (command) localStorage.setItem(key, command);
    else localStorage.removeItem(key);
  } catch {}
}

const bindings = new Map<string, StreamingState>();

function bindChat(chatUuid: string, key: string): StreamingState {
  const initial = { ...initialStreamingData, command: readDraft(key) };
  const dispatch = (action: DispatchAction<StreamingData>) => {
    if (bindings.get(key)?.dispatch !== dispatch || key !== draftKey(chatUuid)) return;
    const { sessions, isDragging } = useStreamingStore.getState();
    const previous = sessions.get(chatUuid) ?? initial;
    const next = reducerAction({ ...previous, isDragging }, action);
    if (next.command !== previous.command) writeDraft(key, next.command);
    useStreamingStore.setState({
      sessions: new Map(sessions).set(chatUuid, next),
      isDragging: next.isDragging,
    });
  };
  return { ...initial, dispatch };
}

const emptyChat: StreamingState = { ...initialStreamingData, dispatch: () => {} };

export function chatStreamingState(
  chatUuid: string | undefined,
  state = useStreamingStore.getState(),
): StreamingState {
  if (chatUuid === undefined) return emptyChat;
  const key = draftKey(chatUuid);
  let binding = bindings.get(key);
  if (!binding) {
    binding = bindChat(chatUuid, key);
    bindings.set(key, binding);
  }
  return {
    ...(state.sessions.get(chatUuid) ?? binding),
    isDragging: state.isDragging,
    dispatch: binding.dispatch,
  };
}

export function clearChatStreaming(chatUuid: string) {
  const key = draftKey(chatUuid);
  writeDraft(key, "");
  bindings.delete(key);
  const { sessions } = useStreamingStore.getState();
  const remaining = new Map(sessions);
  remaining.delete(chatUuid);
  useStreamingStore.setState({ sessions: remaining });
  sessions.get(chatUuid)?.abortController?.abort();
}

export function clearAllChatStreaming() {
  const { sessions } = useStreamingStore.getState();
  bindings.clear();
  try {
    for (const key of Object.keys(localStorage)) {
      if (key.startsWith(draftsPrefix) || key === "command")
        localStorage.removeItem(key);
    }
  } catch {}
  useStreamingStore.setState({ sessions: new Map(), isDragging: false });
  for (const session of sessions.values()) session.abortController?.abort();
}

export function subscribeChatLoading(
  onChange: (chatUuid: string, loading: boolean) => void,
) {
  return useStreamingStore.subscribe(({ sessions }, previous) => {
    if (sessions === previous.sessions) return;
    for (const [uuid, session] of sessions) {
      if (session.loading !== (previous.sessions.get(uuid)?.loading ?? false))
        onChange(uuid, session.loading);
    }
    for (const [uuid, session] of previous.sessions) {
      if (session.loading && !sessions.has(uuid)) onChange(uuid, false);
    }
  });
}

export function isAnyChatLoading() {
  return Array.from(useStreamingStore.getState().sessions.values()).some(
    (session) => session.loading,
  );
}
