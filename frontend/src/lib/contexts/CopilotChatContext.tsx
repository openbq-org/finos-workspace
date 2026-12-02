import {
  createContext,
  type MutableRefObject,
  type ReactNode,
  useContext,
  useMemo,
  useRef,
} from "react";
import { useGetCopilotWidgets } from "~/components/AI/hooks/useGetCopilotWidgets";
import { useInitMentions } from "~/components/AI/hooks/useMentions";
import type { HandleSubmitParams } from "~/components/AI/hooks/useStreaming";

type CopilotContextType = {
  handleSubmitRef: MutableRefObject<
    ((params?: HandleSubmitParams) => void) | undefined
  >;
  stopSubmitRef: MutableRefObject<(() => void) | undefined>;
};

const CopilotContext = createContext<CopilotContextType | undefined>(undefined);

export const useCopilotContext = () => {
  const context = useContext(CopilotContext);
  if (!context) {
    throw new Error("useCopilotContext must be used within a CopilotProvider");
  }
  return context;
};

export function CopilotProvider({ children }: { children: ReactNode }) {
  const handleSubmitRef = useRef<(params?: HandleSubmitParams) => void>(undefined);
  const stopSubmitRef = useRef<() => void>(undefined);

  useGetCopilotWidgets();
  useInitMentions();

  const childrenMemo = useMemo(() => children, [children]);

  const contextValue = useMemo(
    () => ({
      handleSubmitRef,
      stopSubmitRef,
    }),
    [handleSubmitRef, stopSubmitRef],
  );

  return (
    <CopilotContext.Provider value={contextValue}>
      {childrenMemo}
    </CopilotContext.Provider>
  );
}
