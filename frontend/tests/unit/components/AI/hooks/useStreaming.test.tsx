import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getChatStreamingState,
  isAnyChatLoading,
  subscribeChatLoading,
  useLocalCommand,
  useShallowStreamingStore,
  useStreamingHooks,
  useStreamingStore,
} from "~/components/AI/hooks/useStreaming";
import { clearAllChatStreaming } from "~/lib/state/chatStreaming";
import { type Chat, useCopilotStore } from "~/lib/state/copilot";
import { clearUserEmail, setUserEmail } from "~/lib/state/userEmail";

const first: Chat = { createdAt: 1, uuid: "first", label: "First", messages: [] };
const second: Chat = { createdAt: 2, uuid: "second", label: "Second", messages: [] };

beforeEach(() => {
  localStorage.clear();
  clearUserEmail();
  clearAllChatStreaming();
  useCopilotStore.setState({ chats: [first, second], currentChat: first.createdAt });
});

describe("per-chat streaming", () => {
  it("changes the selected composer while its previous dispatch stays with its chat", () => {
    const { result } = renderHook(() => {
      useStreamingHooks();
      return { draft: useLocalCommand(), state: useShallowStreamingStore((s) => s) };
    });
    const writeFirst = result.current.state.dispatch;
    act(() => writeFirst({ command: "first draft", loading: true }));
    act(() => useCopilotStore.getState().setCurrentChat(second.createdAt));
    expect(result.current.draft).toBe("");
    expect(result.current.state.loading).toBe(false);
    act(() => {
      window.dispatchEvent(
        new CustomEvent("copilotCommand", { detail: { command: "second draft" } }),
      );
      writeFirst({ command: (draft) => `${draft} updated`, loading: false });
    });
    expect(result.current.draft).toBe("second draft");
    expect(getChatStreamingState(first.uuid).command).toBe("first draft updated");
    act(() => useCopilotStore.getState().setCurrentChat(first.createdAt));
    expect(result.current.draft).toBe("first draft updated");
  });

  it("loads a saved draft, clears it with the chat, and discards late callbacks", () => {
    localStorage.setItem("copilot-command::first", "saved");
    const { result } = renderHook(() => useShallowStreamingStore((state) => state));
    expect(result.current.command).toBe("saved");
    const writeFirst = result.current.dispatch;
    const controller = new AbortController();
    act(() => writeFirst({ loading: true, abortController: controller }));
    act(() => useCopilotStore.getState().resetContent());
    expect(controller.signal.aborted).toBe(true);
    expect(result.current.command).toBe("");
    expect(localStorage.getItem("copilot-command::first")).toBeNull();
    act(() => writeFirst({ command: "late answer" }));
    expect(result.current.command).toBe("");
    act(() => result.current.dispatch({ command: "new draft" }));
    expect(result.current.command).toBe("new draft");
  });

  it("ends each user's active work and removes their stored drafts on logout", () => {
    setUserEmail("one@example.com");
    const a = getChatStreamingState(first.uuid);
    const b = getChatStreamingState(second.uuid);
    const firstTurn = new AbortController();
    const secondTurn = new AbortController();
    a.dispatch({ command: "private", loading: true, abortController: firstTurn });
    b.dispatch({ loading: true, abortController: secondTurn });
    localStorage.setItem("copilot-command:one@example.com:older", "private");
    clearAllChatStreaming();
    setUserEmail("two@example.com");
    a.dispatch({ command: "late completion" });
    expect(isAnyChatLoading()).toBe(false);
    expect(firstTurn.signal.aborted).toBe(true);
    expect(secondTurn.signal.aborted).toBe(true);
    expect(getChatStreamingState(first.uuid).command).toBe("");
    expect(
      Object.keys(localStorage).filter((key) => key.startsWith("copilot-command:")),
    ).toEqual([]);
  });

  it("continues accepting drafts when browser storage is full", () => {
    const write = vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("Full", "QuotaExceededError");
    });
    try {
      getChatStreamingState(first.uuid).dispatch({ command: "unsaved" });
      expect(getChatStreamingState(first.uuid).command).toBe("unsaved");
    } finally {
      write.mockRestore();
    }
  });

  it("notifies observers when each turn finishes and aborts only a removed chat", () => {
    const a = new AbortController();
    const b = new AbortController();
    const loading = vi.fn();
    const unsubscribe = subscribeChatLoading(loading);
    const { dispatch } = getChatStreamingState(first.uuid);
    dispatch({ loading: true, abortController: a });
    getChatStreamingState(second.uuid).dispatch({ loading: true, abortController: b });
    useCopilotStore.getState().setCurrentChat(second.createdAt);
    expect(a.signal.aborted).toBe(false);
    useCopilotStore.getState().removeChat(first.createdAt);
    expect(a.signal.aborted).toBe(true);
    expect(b.signal.aborted).toBe(false);
    expect(isAnyChatLoading()).toBe(true);
    dispatch({ command: "late update" });
    getChatStreamingState(first.uuid).dispatch({ command: "late update" });
    expect(useStreamingStore.getState().sessions.has(first.uuid)).toBe(false);
    getChatStreamingState(second.uuid).dispatch({
      loading: false,
      abortController: null,
    });
    expect(isAnyChatLoading()).toBe(false);
    expect(loading.mock.calls).toEqual([
      [first.uuid, true],
      [second.uuid, true],
      [first.uuid, false],
      [second.uuid, false],
    ]);
    unsubscribe();
  });
});
