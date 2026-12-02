import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, render, renderHook, screen } from "@testing-library/react";
import type { PropsWithChildren } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import useQueriesLeft, {
  QueryLimitReached,
} from "~/components/AI/hooks/useQueriesLeft";
import { getChatStreamingState } from "~/components/AI/hooks/useStreaming";
import { type Usage, useAccessStore } from "~/lib/state/access";
import { useCopilotStore } from "~/lib/state/copilot";
import { useCopilotAccessStore } from "~/lib/state/copilotAccess";

const { builtin } = vi.hoisted(() => ({ builtin: vi.fn() }));
vi.mock("~/components/AI/hooks/useBuiltinAgentDescriptor", () => ({
  useBuiltinAgentDescriptor: builtin,
}));

const usage = (overrides: Partial<Usage> = {}): Usage => ({
  number_copilot_calls_day_count: 10,
  number_copilot_tokens_day_count: 0,
  total_file_upload_size_gb_count: 0,
  copilot_calls_limit: 100,
  copilot_tokens_limit: null,
  file_upload_size_limit: 50,
  ...overrides,
});

function renderQueriesLeft(hasOpenaiKey = false) {
  const queryClient = new QueryClient();
  queryClient.setQueryData(["copilot-keys"], {
    has_openai_key: hasOpenaiKey,
    has_perplexity_key: false,
  });
  const wrapper = ({ children }: PropsWithChildren) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );
  return renderHook(() => useQueriesLeft(), { wrapper });
}

describe("useQueriesLeft", () => {
  beforeEach(() => {
    builtin.mockReset();
    useCopilotStore.setState({
      selectedCopilot: {
        id: "default-copilot",
        name: "Agent",
        description: "",
        endpoints: {},
      },
    });
  });

  it.each([
    ["openai:gpt", ["openai:"], true, null],
    ["nvidia:example", ["openai:"], false, 0],
    ["openai:gpt", [], false, 0],
  ] as const)("uses the saved key only for supported models (%s, %j)", (model, prefixes, personal, left) => {
    builtin.mockReturnValue({
      features: { model: { default: model } },
      personal_model_prefixes: prefixes,
    });
    useAccessStore.setState({ usage: usage({ copilot_calls_limit: 0 }) });
    const { result } = renderQueriesLeft(true);
    expect(result.current.personal).toBe(personal);
    expect(result.current.queriesLeft).toBe(left);
  });

  it("updates billing when switching between chats with different models", () => {
    builtin.mockReturnValue({
      features: { model: { default: "openai:gpt" } },
      personal_model_prefixes: ["openai:"],
    });
    useCopilotStore.setState({
      selectedCopilot: {
        id: "default-copilot",
        name: "Agent",
        description: "",
        endpoints: {},
        features: {
          model: {
            label: "Model",
            type: "select",
            default: "openai:gpt",
            options: [
              { label: "OpenAI", value: "openai:gpt" },
              { label: "NVIDIA", value: "nvidia:example" },
            ],
          },
        },
      },
      customFeatureStates: { model: "nvidia:example" },
      chats: [
        {
          uuid: "one",
          createdAt: 1,
          label: "One",
          messages: [],
          selectedModelByAgent: { "default-copilot": "openai:gpt" },
        },
        { uuid: "two", createdAt: 2, label: "Two", messages: [] },
      ],
      currentChat: 2,
    });
    useCopilotAccessStore.setState({
      access: { models: [{ agent_id: "default_agent", model_id: "*" }], mcp: [] },
    });
    useAccessStore.setState({ usage: usage({ copilot_calls_limit: 0 }) });
    const { result } = renderQueriesLeft(true);
    expect(result.current.personal).toBe(false);
    expect(result.current.queriesLeft).toBe(0);
    act(() => useCopilotStore.getState().setCurrentChat(1));
    expect(result.current.personal).toBe(true);
    expect(result.current.queriesLeft).toBeNull();
  });

  it("counts the queries left against the daily limit", () => {
    useAccessStore.setState({ usage: usage() });

    const { result } = renderQueriesLeft();

    expect(result.current.queriesLeft).toBe(90);
  });

  it("has no limit to report when the user's roles set none", () => {
    useAccessStore.setState({
      usage: usage({ copilot_calls_limit: null, copilot_tokens_limit: null }),
    });

    const { result } = renderQueriesLeft();

    expect(result.current.queriesLeft).toBeNull();
  });

  it("leaves no query when the daily calls limit is zero", () => {
    useAccessStore.setState({
      usage: usage({
        copilot_calls_limit: 0,
        number_copilot_calls_day_count: 0,
        copilot_tokens_limit: null,
      }),
    });

    const { result } = renderQueriesLeft();

    expect(result.current.queriesLeft).toBe(0);
  });

  it("leaves no query once the daily tokens are used up", () => {
    useAccessStore.setState({
      usage: usage({
        copilot_tokens_limit: 1000,
        number_copilot_tokens_day_count: 1200,
      }),
    });

    const { result } = renderQueriesLeft();

    expect(result.current.queriesLeft).toBe(0);
  });

  it("keeps counting queries while tokens remain", () => {
    useAccessStore.setState({
      usage: usage({
        copilot_tokens_limit: 1000,
        number_copilot_tokens_day_count: 400,
      }),
    });

    const { result } = renderQueriesLeft();

    expect(result.current.queriesLeft).toBe(90);
  });

  it("limits by tokens alone", () => {
    useAccessStore.setState({
      usage: usage({
        copilot_calls_limit: null,
        copilot_tokens_limit: 1000,
        number_copilot_tokens_day_count: 1000,
      }),
    });

    const { result } = renderQueriesLeft();

    expect(result.current.queriesLeft).toBe(0);
  });

  it("blocks every query when the token limit is zero", () => {
    useAccessStore.setState({
      usage: usage({ copilot_tokens_limit: 0, number_copilot_tokens_day_count: 0 }),
    });

    const { result } = renderQueriesLeft();

    expect(result.current.queriesLeft).toBe(0);
  });
});

describe("QueryLimitReached", () => {
  function renderMessage() {
    const queryClient = new QueryClient();
    queryClient.setQueryData(["copilot-keys"], {
      has_openai_key: false,
      has_perplexity_key: false,
    });
    render(
      <QueryClientProvider client={queryClient}>
        <QueryLimitReached />
      </QueryClientProvider>,
    );
  }

  beforeEach(() => {
    getChatStreamingState().dispatch({ limitReached: true });
    useCopilotStore.setState({
      selectedCopilot: { id: "default-copilot", name: "Agent" } as never,
      showWelcome: false,
    });
  });

  it("says that no role gives the agent when nothing grants it", () => {
    useAccessStore.setState({
      usage: usage({
        copilot_calls_limit: 0,
        copilot_tokens_limit: 0,
        number_copilot_calls_day_count: 0,
      }),
    });
    useCopilotAccessStore.setState({ access: { models: [], mcp: [] } });

    renderMessage();

    expect(screen.getByText("No role gives you the agent yet")).toBeInTheDocument();
    expect(screen.getByText("Ask your admin.")).toBeInTheDocument();
    expect(screen.queryByText(/Daily Limit Reached/)).not.toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add your OpenAI key" }),
    ).not.toBeInTheDocument();
  });

  it("says the daily limit is reached when a role grants the agent", () => {
    useAccessStore.setState({
      usage: usage({ copilot_calls_limit: 5, number_copilot_calls_day_count: 5 }),
    });
    useCopilotAccessStore.setState({
      access: { models: [{ agent_id: "default_agent", model_id: "*" }], mcp: [] },
    });

    renderMessage();

    expect(screen.getByText(/Daily Limit Reached/)).toBeInTheDocument();
    expect(
      screen.queryByText("No role gives you the agent yet"),
    ).not.toBeInTheDocument();
  });
});
