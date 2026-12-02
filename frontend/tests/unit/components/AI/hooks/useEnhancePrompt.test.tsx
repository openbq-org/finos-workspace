import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useEnhancePrompt } from "~/components/AI/hooks/useEnhancePrompt";
import { fetchAgent } from "~/lib/state/agentToken";
import { useAuthStore } from "~/lib/state/auth";
import { useCopilotStore } from "~/lib/state/copilot";
import { useCopilotAccessStore } from "~/lib/state/copilotAccess";
import { makeAuthUser } from "../../../factories";

vi.mock("~/components/AI/hooks/useBuiltinAgentDescriptor", () => ({
  useBuiltinAgentDescriptor: () => ({
    models: [
      { id: "small", name: "Small" },
      { id: "large", name: "Large" },
    ],
  }),
}));

vi.mock("~/components/AI/hooks/useGetFinalMessagesAndWidgets", () => ({
  useGetFinalMessagesAndWidgets: () => async () => ({
    finalMessages: [],
    finalDashboardWidgets: [],
    mentionWidgets: [],
  }),
}));

vi.mock("~/lib/state/agentToken", () => ({ fetchAgent: vi.fn() }));

it("enhances a prompt with the current chat's granted built-in model", async () => {
  useAuthStore.setState({ user: makeAuthUser() });
  useCopilotAccessStore.setState({
    access: { models: [{ agent_id: "default_agent", model_id: "*" }], mcp: [] },
  });
  useCopilotStore.setState({
    currentChat: 1,
    customFeatureStates: { "workspace-web-search": true },
    chats: [
      {
        uuid: "one",
        createdAt: 1,
        label: "One",
        messages: [],
        selectedModelByAgent: { "default-copilot": "large" },
      },
      {
        uuid: "two",
        createdAt: 2,
        label: "Two",
        messages: [],
        selectedModelByAgent: { "default-copilot": "small" },
      },
    ],
  });
  vi.mocked(fetchAgent).mockImplementation(async () => new Response("Enhanced"));
  const { result } = renderHook(() => useEnhancePrompt());
  await act(() => result.current.enhancePrompt("Question"));
  act(() => useCopilotStore.getState().setCurrentChat(2));
  await act(() => result.current.enhancePrompt("Question"));
  const requests = vi.mocked(fetchAgent).mock.calls.map(([, init]) => ({
    chat: new Headers(init?.headers).get("X-Trace-Id"),
    model: JSON.parse(String(init?.body)).model,
  }));
  expect(requests).toEqual([
    { chat: "one", model: "large" },
    { chat: "two", model: "small" },
  ]);
});
