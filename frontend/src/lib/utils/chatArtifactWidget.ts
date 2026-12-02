import type { ArtifactType, Chat } from "~/lib/state/copilot";

export const CHAT_ARTIFACT_WIDGET_PREFIX = "chat-artifact:";

export function chatArtifactWidgetId(chatUuid: string, artifactUuid: string) {
  return `${CHAT_ARTIFACT_WIDGET_PREFIX}${encodeURIComponent(chatUuid)}:${encodeURIComponent(artifactUuid)}`;
}

export function findChatArtifactWidget(
  chat: Pick<Chat, "uuid" | "artifacts">,
  widgetId: string,
) {
  return chat.artifacts?.find(
    (artifact): artifact is ArtifactType<"text" | "html" | "plugin"> =>
      artifact.type !== "app" &&
      chatArtifactWidgetId(chat.uuid, artifact.uuid) === widgetId,
  );
}
