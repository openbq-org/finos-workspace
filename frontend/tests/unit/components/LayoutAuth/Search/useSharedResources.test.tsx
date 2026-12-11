import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import UseSharedResources from "~/components/LayoutAuth/Search/hooks/useSharedResources";
import { useThemeStore } from "~/lib/state/theme";

const refetch = vi.fn();

vi.mock("~/hooks/useUserResourcePermissions", () => ({
  useUserResourcePermissions: () => ({
    data: {
      backends: [
        {
          uuid: "shared-backend",
          name: "Markets",
          widgets: { prices: { name: "Prices" } },
        },
      ],
      files: [],
      prompts: [],
    },
    refetch,
  }),
}));

describe("useSharedResources", () => {
  beforeEach(() => {
    refetch.mockClear();
    useThemeStore.setState({ search: false });
  });

  it("lists the widgets of role-granted backends without fetching on every search", () => {
    const { result } = renderHook(() => UseSharedResources());

    act(() => useThemeStore.setState({ search: true }));
    act(() => useThemeStore.setState({ search: false }));
    act(() => useThemeStore.setState({ search: true }));

    expect(refetch).not.toHaveBeenCalled();
    expect(result.current.map((widget) => widget.subCategory)).toEqual(["Markets"]);
  });
});
