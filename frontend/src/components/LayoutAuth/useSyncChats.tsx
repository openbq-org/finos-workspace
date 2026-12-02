import cloneDeep from "lodash/cloneDeep";
import debounce from "lodash/debounce";
import isEqual from "lodash.isequal";
import { useEffect } from "react";
import {
  type ChatDiff,
  getCopilotChat,
  type PostUserChats,
  postUserChats,
} from "~/api/auth.api";
import {
  subscribeChatLoading,
  useStreamingStore,
} from "~/components/AI/hooks/useStreaming";
import { useAccessStore } from "~/lib/state/access";
import { useAuthStore, useShallowAuthStore } from "~/lib/state/auth";
import { type Chat, useCopilotStore } from "~/lib/state/copilot";
import { getUserEmail } from "~/lib/state/userEmail";
import { uuidv4 } from "~/lib/utils/utils";

type ChatEdit = {
  createdAt: number;
  label: string;
  fields: Partial<Omit<Chat, "messages">>;
  messages: NonNullable<ChatDiff["messages"]>;
};

type PendingChats = {
  currentChat: number;
  changes: Record<string, ChatEdit | "DELETE">;
};

function pendingChanges(
  remote: Chat[],
  diff: PostUserChats,
  changes: PendingChats["changes"],
) {
  for (const [id, patch] of Object.entries(diff)) {
    if (patch === "DELETE") {
      changes[id] = patch;
      continue;
    }
    const { messages, ...chat } = patch;
    const before = remote.find((c) => c.uuid === id);
    const fields = Object.fromEntries(
      Object.entries(chat).filter(
        ([key, value]) => !isEqual(value, before?.[key as keyof Chat]),
      ),
    );
    const existing = changes[id];
    const previous = existing === "DELETE" ? undefined : existing;
    changes[id] = {
      createdAt: chat.createdAt,
      label: chat.label,
      fields: { ...previous?.fields, ...fields },
      messages: { ...previous?.messages, ...messages },
    };
  }
}

function restoreChats(chats: Chat[], { changes }: PendingChats): Chat[] {
  const merged = new Map(chats.map((chat) => [chat.uuid, chat]));
  for (const [uuid, edit] of Object.entries(changes)) {
    if (edit === "DELETE") {
      merged.delete(uuid);
      continue;
    }
    const existing = merged.get(uuid) ?? {
      uuid,
      createdAt: edit.createdAt,
      label: edit.label,
      messages: [],
    };
    const chat = { ...existing, ...edit.fields };
    if (Object.keys(edit.messages).length) {
      const messages = new Map((chat.messages ?? []).map((m) => [m.uuid, m]));
      for (const [id, message] of Object.entries(edit.messages)) {
        if (message === "DELETE") messages.delete(id);
        else messages.set(id, message);
      }
      chat.messages = [...messages.values()].sort((a, b) => a.timestamp - b.timestamp);
    }
    merged.set(uuid, chat);
  }
  return [...merged.values()];
}

function readPending(key: string): PendingChats | null {
  try {
    const raw = sessionStorage.getItem(key);
    if (!raw) return null;
    const pending: PendingChats = JSON.parse(raw);
    return typeof pending?.currentChat === "number" &&
      pending.changes &&
      Object.values(pending.changes).every(
        (edit) =>
          edit === "DELETE" ||
          (edit?.fields &&
            edit?.messages &&
            typeof edit.createdAt === "number" &&
            typeof edit.label === "string"),
      )
      ? pending
      : null;
  } catch {
    return null;
  }
}

let outstanding: Promise<void> | undefined;

export default function useSyncChats() {
  const userId = useShallowAuthStore((state) => state.user?.uuid);

  useEffect(() => {
    if (!userId) return;
    const storageKey = `pending-copilot-chats:${userId}`;
    let restored = false;
    let restoring = false;
    let active = true;
    let projected: Chat[] | undefined;
    let changedDuringSave = false;
    const sameUser = () => useAuthStore.getState().user?.uuid === userId;

    const save = async () => {
      if (!active || !restored || restoring || !sameUser()) return;
      if (projected) {
        changedDuringSave = true;
        return;
      }
      if (outstanding) {
        await outstanding;
        return save();
      }
      const { chats, chatsStoredInCloud } = useCopilotStore.getState();
      if (!(chats.length && chatsStoredInCloud)) return;
      const { sessions } = useStreamingStore.getState();
      const diff = diffChatsWithRemote(
        chats,
        chatsStoredInCloud,
        (chat) => !sessions.get(chat.uuid)?.loading,
      );
      if (!Object.keys(diff).length) return;
      const acknowledged = new Map(chatsStoredInCloud.map((c) => [c.uuid, c]));
      for (const chat of chats) {
        if (diff[chat.uuid]) acknowledged.set(chat.uuid, cloneDeep(chat));
      }
      for (const [id, change] of Object.entries(diff)) {
        if (change === "DELETE") acknowledged.delete(id);
      }
      projected = [...acknowledged.values()];
      outstanding = postUserChats(cloneDeep(diff))
        .then(({ status, usage }) => {
          if (status === 200 && sameUser()) {
            const state = useCopilotStore.getState();
            if (projected && state.chatsStoredInCloud === chatsStoredInCloud) {
              state.updateChatsStoredInCloud(projected);
            }
            projected = undefined;
            if (active && readPending(storageKey)) checkpoint();
            if (usage) useAccessStore.getState().setUsage(usage);
          }
        })
        .finally(() => {
          projected = undefined;
          outstanding = undefined;
          if (changedDuringSave) {
            changedDuringSave = false;
            void save();
          }
        });
      await outstanding;
    };

    const delayed = debounce(save, 3000, { maxWait: 5000 });
    const schedule = async () => {
      const state = useCopilotStore.getState();
      if (!sameUser() || !state.chatsStoredInCloud || restoring) return;
      if (!restored) {
        const pending = readPending(storageKey);
        if (pending) {
          restoring = true;
          const summaries = state.chats.filter(
            (chat) =>
              !chat.messages &&
              pending.changes[chat.uuid] &&
              pending.changes[chat.uuid] !== "DELETE",
          );
          const full = await Promise.all(
            summaries.map((chat) => getCopilotChat(chat.uuid)),
          );
          if (!active || !sameUser()) return;
          if (full.some((chat) => !chat)) {
            restoring = false;
            return;
          }
          const latest = useCopilotStore.getState();
          const withHistory = (chats: Chat[]) =>
            chats.map((chat) =>
              chat.messages
                ? chat
                : (full.find((item) => item?.uuid === chat.uuid) ?? chat),
            );
          const chats = restoreChats(withHistory(latest.chats), pending);
          useCopilotStore.setState({
            chats,
            chatsStoredInCloud: withHistory(latest.chatsStoredInCloud ?? []),
            currentChat:
              latest.currentChat === state.currentChat &&
              chats.some((chat) => chat.createdAt === pending.currentChat)
                ? pending.currentChat
                : latest.currentChat,
          });
          restoring = false;
          restored = true;
          checkpoint();
          void save();
          return;
        }
        restored = true;
      }
      if (projected) changedDuringSave = true;
      delayed();
    };

    const checkpoint = () => {
      const { chats, chatsStoredInCloud } = useCopilotStore.getState();
      if (
        !sameUser() ||
        !getUserEmail() ||
        !(restored && chats.length && chatsStoredInCloud)
      )
        return;
      const changes: PendingChats["changes"] = {};
      for (const remote of projected
        ? [chatsStoredInCloud, projected]
        : [chatsStoredInCloud]) {
        pendingChanges(remote, diffChatsWithRemote(chats, remote), changes);
      }
      try {
        if (Object.keys(changes).length) {
          sessionStorage.setItem(
            storageKey,
            JSON.stringify({
              currentChat: useCopilotStore.getState().currentChat,
              changes,
            }),
          );
        } else {
          sessionStorage.removeItem(storageKey);
        }
      } catch {
        void save();
      }
    };
    const onHidden = () => {
      if (document.visibilityState === "hidden") checkpoint();
    };
    const unsubscribeChats = useCopilotStore.subscribe((s) => s.chats, schedule);
    const unsubscribeStream = subscribeChatLoading((_chatUuid, loading) => {
      if (!loading) queueMicrotask(() => void save());
    });
    window.addEventListener("pagehide", checkpoint);
    document.addEventListener("visibilitychange", onHidden);
    schedule();
    return () => {
      delayed.cancel();
      if (restored) {
        checkpoint();
        void save();
      }
      active = false;
      unsubscribeChats();
      unsubscribeStream();
      window.removeEventListener("pagehide", checkpoint);
      document.removeEventListener("visibilitychange", onHidden);
    };
  }, [userId]);
}

const prepareChats = (chats: Chat[]) => {
  return chats.reduce(
    (acc, chat) => {
      const messages = chat.messages?.reduce(
        (acc, msg) => {
          msg.uuid = msg.uuid || uuidv4();
          acc[msg.uuid] = msg;
          return acc;
        },
        {} as Record<string, Chat["messages"][number]>,
      );
      acc[chat.uuid] = { ...chat, messages };
      return acc;
    },
    {} as Record<
      string,
      Omit<Chat, "messages"> & {
        messages: Record<string, Chat["messages"][number]>;
      }
    >,
  );
};

export const diffChatsWithRemote = (
  currentChats: Chat[],
  remoteChats: Chat[] | null,
  include?: (chat: Chat) => boolean,
): PostUserChats => {
  if (!remoteChats) return {};
  if (!currentChats?.length) throw new Error("Current state is empty");
  const diff: PostUserChats = {};

  const current = prepareChats(include ? currentChats.filter(include) : currentChats);
  const remote = prepareChats(include ? remoteChats.filter(include) : remoteChats);

  for (const [key, value] of Object.entries(current)) {
    const msgUuids = Object.keys(value?.messages || {});
    const lastMessage = value?.messages?.[msgUuids[msgUuids.length - 1]];
    if (lastMessage?.role === "ai" && lastMessage?.content === "") continue;

    if (!(remote[key] && isEqual(value, remote[key]))) {
      const messagesDiff: NonNullable<ChatDiff["messages"]> = {};
      const remoteUuids = new Set(Object.keys(remote[key]?.messages || {}));

      for (const [uuid, msg] of Object.entries(value?.messages || {})) {
        const remoteMsg = remote[key]?.messages?.[uuid];
        if (!(remoteMsg && isEqual(msg, remoteMsg))) {
          messagesDiff[uuid] = msg;
          remoteUuids.delete(uuid);
        }
      }

      for (const uuid of remoteUuids) {
        if (!value?.messages?.[uuid]) messagesDiff[uuid] = "DELETE";
      }

      diff[key] = { ...value, messages: messagesDiff };
    }
  }

  for (const key of Object.keys(remote)) {
    if (!current[key]) {
      diff[key] = "DELETE";
    }
  }

  return diff;
};
