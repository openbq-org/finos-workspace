import { act, fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { CopilotContext } from "~/components/AI/CopilotContext";
import { useCopilotStore } from "~/lib/state/copilot";
import { useCopilotAccessStore } from "~/lib/state/copilotAccess";

const {
  mockBuiltinDescriptor,
  mockShowNotification,
  mockUseShallowCopilotStore,
  mockUseShallowCopilotDataStore,
} = vi.hoisted(() => ({
  mockBuiltinDescriptor: vi.fn(),
  mockShowNotification: vi.fn(),
  mockUseShallowCopilotStore: vi.fn(),
  mockUseShallowCopilotDataStore: vi.fn(),
}));

vi.mock("~/components/AI/hooks/useBuiltinAgentDescriptor", () => ({
  useBuiltinAgentDescriptor: (...args: unknown[]) => mockBuiltinDescriptor(...args),
}));

vi.mock("~/components/Tooltip", () => ({
  default: ({ children }: { children: ReactNode; message: ReactNode }) => (
    <>{children}</>
  ),
}));

vi.mock("~/components/Icon", () => ({
  default: ({ id }: { id: string }) => <span data-testid={`icon-${id}`} />,
}));

vi.mock("~/components/ds/atoms/HintLabel", () => ({
  HintLabel: ({ children }: { children: ReactNode }) => <span>{children}</span>,
}));

vi.mock("~/components/ds/atoms/Input", () => ({
  Input: () => <input type="text" />,
}));

vi.mock("~/components/ds/atoms/Popover", () => ({
  Popover: ({
    children,
    content,
    open,
  }: {
    children: ReactNode;
    content?: ReactNode;
    open?: boolean;
  }) => (
    <div>
      {children}
      {open ? content : null}
    </div>
  ),
  PopoverTrigger: ({ children }: { children: ReactNode }) => <>{children}</>,
}));

vi.mock("~/components/ds/atoms/Select", () => ({
  SelectRoot: ({
    children,
    value,
    onValueChange,
  }: {
    children: ReactNode;
    value?: string;
    onValueChange: (value: string) => void;
  }) => (
    <select value={value} onChange={(e) => onValueChange(e.target.value)}>
      {children}
    </select>
  ),
  SelectTrigger: () => null,
  SelectValue: () => null,
  SelectContent: ({ children }: { children: ReactNode }) => <>{children}</>,
  SelectItem: ({ children, value }: { children: ReactNode; value: string }) => (
    <option value={value}>{children}</option>
  ),
}));

vi.mock("~/components/AI/hooks/useCopilotAddToContext", () => ({
  useCopilotContextSuggestions: () => ({
    searchSuggestions: vi.fn(),
    getRichWidgetTooltip: vi.fn(),
    handleKeyDown: vi.fn(),
    suggestionElements: [],
    handleRemoveMentionFromText: vi.fn(),
  }),
}));

vi.mock("~/components/AI/hooks/useGetCopilotRequestHeaders", () => ({
  useGetCopilotRequestHeaders: () => () => ({}),
}));

vi.mock("~/components/AI/McpToolsButton", () => ({
  McpToolsButton: () => <div data-testid="mcp-tools-button" />,
}));

type CopilotStoreState = {
  selectedCopilot: {
    holderUuid?: string | null;
    features: Record<string, boolean | object | undefined>;
  } | null;
  setSelectedCopilot: ReturnType<typeof vi.fn>;
  initializeCustomFeatures: ReturnType<typeof vi.fn>;
  setHovered: ReturnType<typeof vi.fn>;
  setHoveredTabId: ReturnType<typeof vi.fn>;
  hoveredTabId: null | string;
};

type CopilotDataStoreState = {
  copilotWidgets: {
    selectedWidgets: Array<{
      uuid?: string;
      widget_id?: string;
      metadata?: { innerTabId?: string };
      name?: string;
    }>;
  };
  toggleSelectedWidget: ReturnType<typeof vi.fn>;
  isMentionTrackedWidget: ReturnType<typeof vi.fn>;
  getCopilotWidgets: ReturnType<typeof vi.fn>;
  removeMentionTrackedWidget: ReturnType<typeof vi.fn>;
  isWidgetSelected: ReturnType<typeof vi.fn>;
  setCopilotWidgets: ReturnType<typeof vi.fn>;
  removeDataFromDashboardWidget: ReturnType<typeof vi.fn>;
  removePreSelectedWidget: ReturnType<typeof vi.fn>;
};

let copilotStoreState: CopilotStoreState;
let copilotDataStoreState: CopilotDataStoreState;

describe("CopilotContext", () => {
  beforeEach(() => {
    mockBuiltinDescriptor.mockReturnValue(undefined);
    mockShowNotification.mockReset();

    copilotStoreState = {
      selectedCopilot: {
        holderUuid: null,
        features: {},
      },
      setSelectedCopilot: vi.fn(),
      initializeCustomFeatures: vi.fn(),
      setHovered: vi.fn(),
      setHoveredTabId: vi.fn(),
      hoveredTabId: null,
    };

    copilotDataStoreState = {
      copilotWidgets: {
        selectedWidgets: [],
      },
      toggleSelectedWidget: vi.fn(),
      isMentionTrackedWidget: vi.fn().mockReturnValue(false),
      getCopilotWidgets: vi.fn().mockReturnValue({ selectedWidgets: [] }),
      removeMentionTrackedWidget: vi.fn(),
      isWidgetSelected: vi.fn().mockReturnValue(false),
      setCopilotWidgets: vi.fn(),
      removeDataFromDashboardWidget: vi.fn(),
      removePreSelectedWidget: vi.fn(),
    };

    mockUseShallowCopilotStore.mockImplementation(
      (selector: (state: object) => unknown) => selector(copilotStoreState),
    );
    mockUseShallowCopilotDataStore.mockImplementation(
      (selector: (state: object) => unknown) => selector(copilotDataStoreState),
    );
  });

  it("renders the copilot settings button", () => {
    render(<CopilotContext />);

    expect(screen.getByRole("button", { name: "Agent settings" })).toBeInTheDocument();
  });

  describe("an agent that offers its models through its model setting", () => {
    const grant = (...modelIds: string[]) =>
      useCopilotAccessStore.setState({
        access: {
          models: modelIds.map((model_id) => ({ agent_id: "default_agent", model_id })),
          mcp: [],
        },
      });

    const openSettings = () => {
      render(<CopilotContext />);
      fireEvent.click(screen.getByRole("button", { name: "Agent settings" }));
    };

    beforeEach(() => {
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
              default: "large",
              options: [
                { label: "Large", value: "large" },
                { label: "Small", value: "small" },
              ],
            },
          },
        },
        customFeatureStates: { model: "large" },
        currentChat: 1,
        chats: [
          { uuid: "one", createdAt: 1, label: "One", messages: [] },
          { uuid: "two", createdAt: 2, label: "Two", messages: [] },
        ],
      });
    });

    it("offers only the models the user's roles grant", () => {
      grant("small");
      openSettings();

      expect(screen.queryByText("Large")).not.toBeInTheDocument();
      expect(screen.getByRole("combobox")).toHaveValue("small");
    });

    it("restores each chat's model when the user switches chats", () => {
      grant("small", "large");
      openSettings();
      const select = screen.getByRole("combobox");
      expect(select).toHaveValue("large");
      fireEvent.change(select, { target: { value: "small" } });
      expect(select).toHaveValue("small");
      act(() => useCopilotStore.getState().setCurrentChat(2));
      expect(select).toHaveValue("large");
      act(() => useCopilotStore.getState().setCurrentChat(1));
      expect(select).toHaveValue("small");
    });

    it("shows no model setting when the user's roles grant no model", () => {
      grant();
      openSettings();

      expect(screen.queryByText("Model")).not.toBeInTheDocument();
      expect(screen.queryByText("Large")).not.toBeInTheDocument();
      expect(screen.queryByText("Small")).not.toBeInTheDocument();
    });
  });
});
