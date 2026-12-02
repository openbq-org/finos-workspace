import type { ModelMessage, ToolResultPart, UserContent } from "ai";

export const MODEL_DATA_CHARS = 32_000;
const MAX_MEDIA_PARTS = 4;
const OMITTED = "[Omitted for size]";

export function budgetModelData(messages: ModelMessage[], firstResultIndex: number): ModelMessage[] {
  let remaining = MODEL_DATA_CHARS;
  let mediaRemaining = MAX_MEDIA_PARTS;
  let omitted = false;
  const retained: ModelMessage[] = [];

  function take(text: string): string {
    if (text.length <= remaining) {
      remaining -= text.length;
      return text;
    }
    omitted = true;
    const preview = text.slice(0, remaining);
    remaining = 0;
    return preview ? preview + "…" : "";
  }

  function result(part: ToolResultPart): ToolResultPart {
    const { output } = part;
    if (output.type === "execution-denied") return part;
    const value = typeof output.value === "string" ? output.value : JSON.stringify(output.value);
    const preview = take(value);
    if (preview === value) return part;
    return {
      ...part,
      output: {
        type: output.type.startsWith("error-") ? "error-text" : "text",
        value: (output.type !== "content" && preview) || OMITTED,
      },
    };
  }

  for (let index = messages.length - 1; index >= firstResultIndex; index--) {
    const message = messages[index];
    if (message.role === "tool") {
      retained.push({
        ...message,
        content: message.content.map((part) => part.type === "tool-result" ? result(part) : part),
      });
    } else if (typeof message.content === "string") {
      const content = take(message.content);
      if (content) retained.push({ ...message, content });
    } else if (message.role === "user") {
      const content: UserContent = [];
      for (const part of message.content) {
        if (part.type === "text") {
          const text = take(part.text);
          if (text) content.push({ ...part, text });
        } else if (mediaRemaining > 0) {
          mediaRemaining--;
          content.push(part);
        } else {
          omitted = true;
        }
      }
      if (content.length) retained.push({ ...message, content });
    } else {
      retained.push(message);
    }
  }

  const prefix = messages.slice(0, firstResultIndex);
  if (omitted) prefix.push({
    role: "user",
    content: "Some tool or widget data was omitted for size. Use a narrower lookup or SQL over the loaded rows for missing facts. A preview is insufficient for totals.",
  });
  return prefix.concat(retained.reverse());
}
