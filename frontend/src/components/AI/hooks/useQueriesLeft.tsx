import { useEffect, useMemo } from "react";
import { Button } from "~/components/ds/atoms/Button";
import { useShallowAccessStore } from "~/lib/state/access";
import {
  copilotModels,
  MODEL_SETTING,
  useShallowCopilotStore,
} from "~/lib/state/copilot";
import {
  isAgentGranted,
  selectModelId,
  useCopilotAccessStore,
} from "~/lib/state/copilotAccess";
import { useShallowThemeStore } from "~/lib/state/theme";
import { useBuiltinAgentDescriptor } from "./useBuiltinAgentDescriptor";
import { useCopilotKeys } from "./useCopilotKeys";
import { useShallowStreamingStore } from "./useStreaming";

export default function useQueriesLeft(fromUsageInfo = false) {
  const { has_openai_key } = useCopilotKeys();
  const { selectedCopilot, configuredModel, pickedModel } = useShallowCopilotStore(
    (s) => ({
      selectedCopilot: s.selectedCopilot,
      configuredModel: s.customFeatureStates?.[MODEL_SETTING],
      pickedModel:
        s.selectedCopilot && s.getSelectedModelForAgent(s.selectedCopilot.id),
    }),
  );
  const access = useCopilotAccessStore((s) => s.access);
  const builtin = useBuiltinAgentDescriptor(selectedCopilot?.id === "default-copilot");
  const usage = useShallowAccessStore((state) => state.usage);
  const descriptor =
    selectedCopilot?.id === "default-copilot"
      ? (builtin ?? selectedCopilot)
      : selectedCopilot;
  const defaultSetting = descriptor?.features?.[MODEL_SETTING];
  const models = copilotModels(selectedCopilot);
  const requested =
    pickedModel ?? (selectedCopilot?.models?.length ? undefined : configuredModel);
  const model =
    selectedCopilot && models.length
      ? selectModelId(
          access,
          selectedCopilot.id,
          models,
          typeof requested === "string" ? requested : undefined,
        )
      : typeof defaultSetting === "object" && typeof defaultSetting.default === "string"
        ? defaultSetting.default
        : undefined;
  const supportsPersonalKey =
    !!model?.startsWith("openai:") &&
    !!descriptor?.personal_model_prefixes?.some((prefix) => model.startsWith(prefix));
  const personal = supportsPersonalKey && has_openai_key;
  const billing = { supportsPersonalKey, personal };
  if (personal) return { queriesLeft: null, usage, ...billing };

  const callsLimit = usage?.copilot_calls_limit ?? null;
  const tokensLimit = usage?.copilot_tokens_limit ?? null;
  if (
    !usage ||
    (!fromUsageInfo && selectedCopilot?.holderUuid) ||
    (callsLimit === null && tokensLimit === null)
  )
    return { queriesLeft: null, usage: null, ...billing };

  const tokensUsedUp =
    tokensLimit !== null && (usage.number_copilot_tokens_day_count ?? 0) >= tokensLimit;

  return {
    queriesLeft: tokensUsedUp
      ? 0
      : callsLimit !== null
        ? Math.max(0, callsLimit - usage.number_copilot_calls_day_count)
        : null,
    usage,
    ...billing,
  };
}

export function QueryLimitReached() {
  const { limitReached, dispatch } = useShallowStreamingStore((s) => ({
    limitReached: s.limitReached,
    dispatch: s.dispatch,
  }));

  const { queriesLeft, usage, supportsPersonalKey } = useQueriesLeft();
  const setApiKeyDialogOpen = useShallowThemeStore((s) => s.setApiKeyDialogOpen);
  const { showWelcome, selectedCopilot } = useShallowCopilotStore((s) => ({
    showWelcome: s.showWelcome,
    selectedCopilot: s.selectedCopilot,
  }));
  const granted = useCopilotAccessStore((s) =>
    isAgentGranted(s.access, selectedCopilot?.id ?? ""),
  );

  const messageMemo = useMemo(() => {
    if (!granted) {
      return (
        <div className="_message-content">
          <div className="bg-[#7F1D1D33] border border-[#EF4444] rounded px-2.5 py-1 space-y-1">
            <p className="text-[#DC2626] dark:text-[#EF4444] pt-1">
              <span className="text-medium font-bold">
                No role gives you the agent yet
              </span>
            </p>
            <p className="pt-1 pb-2 text-xs">Ask your admin.</p>
          </div>
        </div>
      );
    }
    const {
      copilot_calls_limit,
      number_copilot_calls_day_count = 0,
      copilot_tokens_limit,
      number_copilot_tokens_day_count = 0,
    } = usage ?? {};
    const tokensUsedUp =
      copilot_tokens_limit != null &&
      number_copilot_tokens_day_count >= copilot_tokens_limit;

    return (
      <div className="_message-content">
        <div className="bg-[#7F1D1D33] border border-[#EF4444] rounded px-2.5 py-1 space-y-1">
          <p className="text-[#DC2626] dark:text-[#EF4444] pt-1">
            <span className="text-medium font-bold">Daily Limit Reached </span>
            <span className="text-xs">
              {tokensUsedUp
                ? `- ${number_copilot_tokens_day_count} of ${copilot_tokens_limit} tokens used`
                : `- ${number_copilot_calls_day_count} of ${copilot_calls_limit} queries used`}
            </span>
          </p>
          <p className="pt-1 text-xs">
            You've reached your daily limit of Agent{" "}
            {tokensUsedUp ? "tokens" : "queries"}. Your limit resets tomorrow.
          </p>
          {supportsPersonalKey && (
            <div className="py-2">
              <Button
                size="xs"
                variant="primary"
                onClick={() => setApiKeyDialogOpen(true)}
              >
                Add your OpenAI key
              </Button>
            </div>
          )}
        </div>
      </div>
    );
  }, [granted, usage, supportsPersonalKey, setApiKeyDialogOpen]);

  useEffect(() => {
    if (limitReached && queriesLeft !== 0) {
      dispatch({ limitReached: false });
    }
  }, [limitReached, queriesLeft]);

  if (!(limitReached && usage && queriesLeft === 0)) return null;

  if (showWelcome) {
    return (
      <div className="flex flex-col items-center justify-center grow w-full">
        <div className="max-w-[406px]">
          <div className="flex justify-center">{messageMemo}</div>
        </div>
      </div>
    );
  }

  return messageMemo;
}
