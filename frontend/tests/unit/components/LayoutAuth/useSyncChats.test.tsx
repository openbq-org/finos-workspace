import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { type ChatDiff, postUserChats } from "~/api/auth.api";
import { getChatStreamingState } from "~/components/AI/hooks/useStreaming";
import useSyncChats, {
  diffChatsWithRemote,
} from "~/components/LayoutAuth/useSyncChats";
import { useAuthStore } from "~/lib/state/auth";
import { type Chat, type Message, useCopilotStore } from "~/lib/state/copilot";
import { clearUserEmail, setUserEmail } from "~/lib/state/userEmail";
import { makeAuthUser } from "../../factories";

vi.mock("~/api/auth.api", async (load) => ({
  ...(await load<typeof import("~/api/auth.api")>()),
  postUserChats: vi.fn(),
}));

vi.mock("uuid", () => ({ v4: () => "generated-uuid" }));

function makeMessage(overrides: Partial<Message> = {}): Message {
  return {
    role: "human",
    content: "hello",
    timestamp: 1,
    copilotId: "default-copilot",
    uuid: "msg-1",
    ...overrides,
  } as Message;
}

function makeChat(overrides: Partial<Chat> = {}): Chat {
  return {
    uuid: "chat-1",
    createdAt: 1000,
    label: "Test Chat",
    messages: [],
    ...overrides,
  };
}

describe("diffChatsWithRemote", () => {
  it("returns an empty diff when there are no remote chats yet", () => {
    const chat = makeChat();
    expect(diffChatsWithRemote([chat], null)).toEqual({});
  });

  it("throws when the current state is empty but remote chats exist", () => {
    const remoteChat = makeChat();
    expect(() => diffChatsWithRemote([], [remoteChat])).toThrow(
      "Current state is empty",
    );
  });

  it("returns an empty diff when current and remote chats are identical", () => {
    const chat = makeChat({ messages: [makeMessage()] });
    const remote = structuredClone(chat);

    expect(diffChatsWithRemote([chat], [remote])).toEqual({});
  });

  it("only includes messages that changed, not unchanged ones", () => {
    const unchanged = makeMessage({ uuid: "msg-1", content: "unchanged" });
    const changed = makeMessage({ uuid: "msg-2", content: "original" });
    const remote = makeChat({ messages: [unchanged, changed] });

    const editedMessage = makeMessage({ uuid: "msg-2", content: "edited" });
    const current = makeChat({ messages: [unchanged, editedMessage] });

    const diff = diffChatsWithRemote([current], [remote]);

    expect(diff["chat-1"]).toEqual({
      ...current,
      messages: { "msg-2": editedMessage },
    });
  });

  it("marks messages removed locally as DELETE in the diff", () => {
    const kept = makeMessage({ uuid: "msg-1" });
    const removed = makeMessage({ uuid: "msg-2", content: "bye" });
    const remote = makeChat({ messages: [kept, removed] });

    const current = makeChat({ messages: [kept] });

    const diff = diffChatsWithRemote([current], [remote]);

    expect(diff["chat-1"]).toEqual({
      ...current,
      messages: { "msg-2": "DELETE" },
    });
  });

  it("skips a chat entirely while its last message is an empty in-progress AI reply", () => {
    const human = makeMessage({ uuid: "msg-1", role: "human", content: "question" });
    const streamingAi = makeMessage({
      uuid: "msg-2",
      role: "ai",
      content: "",
    });
    const remote = makeChat({ messages: [human] });
    const current = makeChat({ messages: [human, streamingAi] });

    expect(diffChatsWithRemote([current], [remote])).toEqual({});
  });

  it("marks an entire chat as DELETE when it no longer exists locally", () => {
    const remoteOnly = makeChat({ uuid: "chat-2" });
    const stillPresent = makeChat({ uuid: "chat-1" });

    const diff = diffChatsWithRemote([stillPresent], [stillPresent, remoteOnly]);

    expect(diff["chat-2"]).toBe("DELETE");
    expect(diff["chat-1"]).toBeUndefined();
  });

  it("assigns a uuid to messages that don't have one yet", () => {
    const messageWithoutUuid = makeMessage({ uuid: undefined, content: "new" });
    const current = makeChat({ messages: [messageWithoutUuid] });

    const diff = diffChatsWithRemote([current], [makeChat({ messages: [] })]);

    expect((diff["chat-1"] as ChatDiff).messages).toEqual({
      "generated-uuid": messageWithoutUuid,
    });
  });
});

describe("saving completed chats", () => {
  const user = makeAuthUser();
  const original = makeMessage({ uuid: "old", content: "older question" });
  const remote = makeChat({ messages: [original] });
  const answer = makeMessage({
    uuid: "answer",
    role: "ai",
    content: "final answer",
    timestamp: 2,
  });
  const completed = makeChat({ messages: [original, answer] });

  beforeEach(() => {
    vi.useFakeTimers();
    vi.mocked(postUserChats).mockReset().mockResolvedValue({ status: 200 });
    useAuthStore.setState({ user });
    setUserEmail(user.email);
    useCopilotStore.setState({
      chats: [remote],
      chatsStoredInCloud: [remote],
      currentChat: remote.createdAt,
    });
    getChatStreamingState(remote.uuid).dispatch({ loading: true });
    sessionStorage.clear();
  });

  afterEach(() => {
    useAuthStore.setState({ user: null });
    clearUserEmail();
    sessionStorage.clear();
    vi.useRealTimers();
  });

  async function finish() {
    await act(async () => {
      getChatStreamingState(remote.uuid).dispatch({ loading: false });
      useCopilotStore.setState({ chats: [completed] });
      await vi.advanceTimersByTimeAsync(0);
    });
  }

  it("saves as soon as the stream finishes and serializes edits during that save", async () => {
    let finishSave = () => {};
    vi.mocked(postUserChats).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSave = () => resolve({ status: 200 });
        }),
    );
    const { unmount } = renderHook(useSyncChats);
    await finish();
    expect(postUserChats).toHaveBeenCalledTimes(1);
    expect(postUserChats).toHaveBeenCalledWith({
      [remote.uuid]: { ...completed, messages: { answer } },
    });
    const changed = { ...completed, label: "New title" };
    useCopilotStore.setState({ chats: [changed] });
    await vi.advanceTimersByTimeAsync(5000);
    expect(postUserChats).toHaveBeenCalledTimes(1);
    await act(async () => finishSave());
    expect(postUserChats).toHaveBeenCalledTimes(2);
    expect(postUserChats).toHaveBeenLastCalledWith({
      [remote.uuid]: { ...changed, messages: {} },
    });
    expect(useCopilotStore.getState().chatsStoredInCloud).toEqual([changed]);
    unmount();
  });

  it("saves a completed background chat while the selected chat is still streaming", async () => {
    const other = makeChat({ uuid: "other", createdAt: 2000, messages: [] });
    const inProgress = {
      ...other,
      messages: [makeMessage({ content: "still running" })],
    };
    useCopilotStore.setState({
      chats: [remote, inProgress],
      chatsStoredInCloud: [remote, other],
      currentChat: other.createdAt,
    });
    getChatStreamingState(other.uuid).dispatch({ loading: true });
    const { unmount } = renderHook(useSyncChats);
    await act(async () => {
      useCopilotStore.setState({ chats: [completed, inProgress] });
      getChatStreamingState(remote.uuid).dispatch({ loading: false });
    });
    expect(postUserChats).toHaveBeenCalledTimes(1);
    expect(postUserChats).toHaveBeenCalledWith({
      [remote.uuid]: { ...completed, messages: { answer } },
    });
    expect(useCopilotStore.getState().chatsStoredInCloud).toEqual([completed, other]);
    getChatStreamingState(other.uuid).dispatch({ loading: false });
    unmount();
  });

  it("recovers an unacknowledged answer on reload alongside changes from another tab", async () => {
    let finishSave = () => {};
    vi.mocked(postUserChats).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSave = () => resolve({ status: 503 });
        }),
    );
    const firstPage = renderHook(useSyncChats);
    await finish();
    window.dispatchEvent(new Event("pagehide"));
    const key = `pending-copilot-chats:${user.uuid}`;
    expect(sessionStorage.getItem(key)).toContain("final answer");
    expect(sessionStorage.getItem(key)).not.toContain("older question");
    firstPage.unmount();
    await act(async () => finishSave());

    const elsewhere = makeMessage({
      uuid: "elsewhere",
      timestamp: 3,
      content: "another tab",
    });
    const latest = makeChat({
      label: "Renamed elsewhere",
      messages: [original, elsewhere],
    });
    useCopilotStore.setState({ chats: [latest], chatsStoredInCloud: [latest] });
    const restored = renderHook(useSyncChats);
    await act(async () => {});
    expect(useCopilotStore.getState().chats).toEqual([
      { ...latest, messages: [original, answer, elsewhere] },
    ]);
    expect(postUserChats).toHaveBeenLastCalledWith({
      [remote.uuid]: { ...latest, messages: { answer } },
    });
    expect(sessionStorage.getItem(key)).toBeNull();
    restored.unmount();
  });

  it("retains a reverted edit when the original change is still in flight at reload", async () => {
    let finishSave = () => {};
    vi.mocked(postUserChats).mockImplementationOnce(
      () =>
        new Promise((resolve) => {
          finishSave = () => resolve({ status: 200 });
        }),
    );
    const first = renderHook(useSyncChats);
    await finish();
    useCopilotStore.setState({ chats: [remote] });
    window.dispatchEvent(new Event("pagehide"));
    expect(sessionStorage.getItem(`pending-copilot-chats:${user.uuid}`)).toContain(
      '"answer":"DELETE"',
    );
    first.unmount();
    await act(async () => finishSave());
    useCopilotStore.setState({ chats: [completed], chatsStoredInCloud: [completed] });
    const next = renderHook(useSyncChats);
    await act(async () => {});
    expect(useCopilotStore.getState().chats).toEqual([remote]);
    expect(postUserChats).toHaveBeenLastCalledWith({
      [remote.uuid]: { ...remote, messages: { answer: "DELETE" } },
    });
    next.unmount();
  });

  it("completes the online save when checkpoint storage is unavailable or corrupt", async () => {
    const key = `pending-copilot-chats:${user.uuid}`;
    sessionStorage.setItem(key, "{");
    const { unmount } = renderHook(useSyncChats);
    const originalSet = Storage.prototype.setItem;
    const setItem = vi.spyOn(Storage.prototype, "setItem").mockImplementation(function (
      this: Storage,
      key,
      value,
    ) {
      if (this === sessionStorage)
        throw new DOMException("Quota exceeded", "QuotaExceededError");
      return originalSet.call(this, key, value);
    });
    try {
      getChatStreamingState(remote.uuid).dispatch({ loading: false });
      useCopilotStore.setState({ chats: [completed] });
      window.dispatchEvent(new Event("pagehide"));
      await act(async () => {});
      expect(postUserChats).toHaveBeenCalledWith({
        [remote.uuid]: { ...completed, messages: { answer } },
      });
    } finally {
      setItem.mockRestore();
      unmount();
    }
  });

  it("keeps a different user's pending changes out of a newly signed-in session", async () => {
    const { unmount } = renderHook(useSyncChats);
    await finish();
    useCopilotStore.setState({ chats: [{ ...completed, label: "private edit" }] });
    window.dispatchEvent(new Event("pagehide"));
    const key = `pending-copilot-chats:${user.uuid}`;
    expect(sessionStorage.getItem(key)).toContain("private edit");
    useAuthStore.setState({ user: makeAuthUser({ uuid: "other" }) });
    unmount();
    useCopilotStore.setState({ chats: [remote], chatsStoredInCloud: [remote] });
    const second = renderHook(useSyncChats);
    await act(async () => {});
    expect(useCopilotStore.getState().chats).toEqual([remote]);
    second.unmount();
  });
});
