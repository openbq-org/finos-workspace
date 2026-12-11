import { focusManager, QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ getUserSkills: vi.fn() }));

vi.mock("~/api/auth.api", () => ({ getUserSkills: api.getUserSkills }));
vi.mock("~/queryClient", async () => {
  const { QueryClient } = await import("@tanstack/react-query");
  return { default: new QueryClient() };
});
vi.mock("~/api/plugins.api", () => ({
  getAvailablePlugins: () => new Promise(() => {}),
  getWidgetsSchema: () => new Promise(() => {}),
}));

import {
  PLUGIN_SKILLS_FRESH_MS,
  pluginKeys,
  refreshPluginSkills,
  usePluginRegistrySync,
} from "~/hooks/usePlugins";
import { useAuthStore } from "~/lib/state/auth";
import { type Skill, useSkillsLibraryStore } from "~/lib/state/skillsLibrary";
import appQueryClient from "~/queryClient";

const skill = (slug: string, pluginName?: string): Skill => ({
  id: `id-${slug}`,
  slug,
  description: `${slug} description`,
  content: `# ${slug}`,
  createdDate: "2026-12-01T00:00:00Z",
  updatedDate: "2026-12-01T00:00:00Z",
  pluginName,
});

const slugs = () => useSkillsLibraryStore.getState().skills.map((s) => s.slug);

describe("usePluginRegistrySync skills", () => {
  let queryClient: QueryClient;
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={queryClient}>{children}</QueryClientProvider>
  );

  beforeEach(() => {
    queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, gcTime: 0 } },
    });
    api.getUserSkills.mockReset();
    useAuthStore.setState({ user: { uuid: "user-1" } } as never);
    useSkillsLibraryStore.setState({
      skills: [skill("mine"), skill("old-chart", "Old charts")],
    });
  });

  it("replaces the plugin skills with the ones the API gives now and keeps the user's own", async () => {
    api.getUserSkills.mockResolvedValue([
      skill("mine"),
      skill("flow-diagrams", "React Flow"),
    ]);

    renderHook(() => usePluginRegistrySync(), { wrapper });

    await waitFor(() => expect(slugs()).toEqual(["mine", "flow-diagrams"]));
  });

  it("loads the skills again when a plugin change refreshes the plugin queries", async () => {
    api.getUserSkills.mockResolvedValue([
      skill("mine"),
      skill("flow-diagrams", "React Flow"),
    ]);
    renderHook(() => usePluginRegistrySync(), { wrapper });
    await waitFor(() => expect(slugs()).toEqual(["mine", "flow-diagrams"]));

    api.getUserSkills.mockResolvedValue([skill("mine"), skill("maps", "Map")]);
    void queryClient.invalidateQueries({ queryKey: ["widget-plugins"] });

    await waitFor(() => expect(slugs()).toEqual(["mine", "maps"]));
    expect(api.getUserSkills).toHaveBeenCalledTimes(2);
  });

  it("never overwrites a skill the user saved after the request started", async () => {
    let answer: (skills: Skill[]) => void = () => {};
    api.getUserSkills.mockReturnValue(
      new Promise<Skill[]>((resolve) => (answer = resolve)),
    );
    renderHook(() => usePluginRegistrySync(), { wrapper });

    useSkillsLibraryStore.setState({
      skills: [skill("mine"), skill("just-saved"), skill("old-chart", "Old charts")],
    });
    answer([skill("mine"), skill("flow-diagrams", "React Flow")]);

    await waitFor(() =>
      expect(slugs()).toEqual(["mine", "just-saved", "flow-diagrams"]),
    );
  });

  it("neither polls the skills nor loads them again on window focus", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      api.getUserSkills.mockResolvedValue([skill("mine")]);
      renderHook(() => usePluginRegistrySync(), { wrapper });
      await waitFor(() => expect(api.getUserSkills).toHaveBeenCalledTimes(1));

      await act(async () => {
        await vi.advanceTimersByTimeAsync(20 * 60_000);
      });
      act(() => {
        focusManager.setFocused(false);
        focusManager.setFocused(true);
      });
      await act(async () => {
        await vi.advanceTimersByTimeAsync(1_000);
      });

      expect(api.getUserSkills).toHaveBeenCalledTimes(1);
    } finally {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    }
  });
});

describe("refreshPluginSkills", () => {
  beforeEach(() => {
    appQueryClient.clear();
    api.getUserSkills.mockReset();
    useAuthStore.setState({ user: { uuid: "user-1" } } as never);
    useSkillsLibraryStore.setState({
      skills: [skill("mine"), skill("old-chart", "Old charts")],
    });
  });

  it("loads the skills and puts the plugin skills in the list", async () => {
    api.getUserSkills.mockResolvedValue([skill("mine"), skill("maps", "Map")]);

    await refreshPluginSkills();

    expect(slugs()).toEqual(["mine", "maps"]);
  });

  it("asks the API again only when the skills are older than 30 seconds", async () => {
    api.getUserSkills.mockResolvedValue([skill("mine"), skill("maps", "Map")]);
    await refreshPluginSkills();
    await refreshPluginSkills();
    expect(api.getUserSkills).toHaveBeenCalledTimes(1);

    appQueryClient.setQueryData(pluginKeys.skills("user-1"), [skill("mine")], {
      updatedAt: Date.now() - PLUGIN_SKILLS_FRESH_MS - 1,
    });
    api.getUserSkills.mockResolvedValue([skill("mine"), skill("charts", "Charts")]);
    await refreshPluginSkills();

    expect(api.getUserSkills).toHaveBeenCalledTimes(2);
    expect(slugs()).toEqual(["mine", "charts"]);
  });

  it("keeps the list it has when the skills cannot be loaded", async () => {
    api.getUserSkills.mockRejectedValue(new Error("offline"));

    await refreshPluginSkills();

    expect(slugs()).toEqual(["mine", "old-chart"]);
  });

  it("asks nothing without a signed-in user", async () => {
    useAuthStore.setState({ user: null } as never);

    await refreshPluginSkills();

    expect(api.getUserSkills).not.toHaveBeenCalled();
  });
});
