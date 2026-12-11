import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  getPluginVersionSkill,
  type PlatformPlugin,
  type PlatformVersion,
  type ReviewItem,
} from "~/api/plugins.api";
import { TrustSummary } from "~/components/AdminPlugins/TrustSummary";

vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("~/api/plugins.api", () => ({
  approvePluginVersion: vi.fn(),
  getPluginVersionSkill: vi.fn(),
}));

function version(overrides: Partial<PlatformVersion>): PlatformVersion {
  return {
    version: "1.0.1",
    state: "development",
    blocked_reason: null,
    digest: "sha256-current",
    declared_checksum: "sha256-declared",
    checksum: "sha256-declared",
    pin_status: "unpinned",
    path: "test-chart/1.0.1",
    files: {},
    findings: { errors: [], warnings: [] },
    discovered_at: null,
    approved_at: null,
    approved_by_uuid: null,
    manifest: { name: "Test chart" },
    csp: { declared: {}, notes: {}, approved: {}, effective: {}, egress: [], risk: {} },
    server: {
      network: { declared: [], approved: [] },
      private: false,
      proxies: [],
      secrets: [],
      backend: null,
      data_sources: [],
      identity: "none",
    },
    review: [],
    ...overrides,
  };
}

const plugin: PlatformPlugin = {
  plugin_id: "test-chart",
  name: "Test chart",
  status: "enabled",
  active_version: "1.0.0",
  update_available: null,
  overrides: {},
  enabled_entities: 1,
  enabled_for: [],
  versions: [],
  secrets: [],
  backend: { registered: false, identity: null, breaker: "closed" },
};

function renderSummary(shown: PlatformVersion) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <TrustSummary plugin={plugin} version={shown} />
    </QueryClientProvider>,
  );
}

describe("TrustSummary integrity", () => {
  it("says the checksum matches when the computed one is the declared one", () => {
    renderSummary(version({}));

    expect(screen.getByText("matches the manifest")).toBeInTheDocument();
  });

  it("says a version in development needs its current checksum before approval", () => {
    renderSummary(version({ checksum: "sha256-computed" }));

    expect(
      screen.getByText(
        "does not match the manifest: write the current checksum before approving",
      ),
    ).toBeInTheDocument();
    expect(screen.queryByText("matches the manifest")).not.toBeInTheDocument();
  });

  it("describes server-side code without internal labels", () => {
    renderSummary(
      version({
        server: {
          network: { declared: [], approved: [] },
          private: false,
          proxies: [],
          secrets: [],
          backend: { protocol: 1, routes: [] },
          data_sources: [],
          identity: "none",
        },
      }),
    );

    expect(
      screen.getByText("Yes, in a separate process the deployer runs and isolates"),
    ).toBeInTheDocument();
  });
});

describe("TrustSummary skills", () => {
  const TEXT = "Ask for the region first, then draw the chart.";
  const skill = (added: boolean): ReviewItem => ({
    key: "skill:forecast-charts",
    family: "skills",
    slug: "forecast-charts",
    label: "gives the agent the skill forecast-charts: How to draw a forecast",
    risk: "medium",
    added,
  });

  beforeEach(() => {
    vi.mocked(getPluginVersionSkill).mockReset();
  });

  it("shows the text of a skill the version adds under its own heading", async () => {
    vi.mocked(getPluginVersionSkill).mockResolvedValue({
      slug: "forecast-charts",
      description: "How to draw a forecast",
      file: "skills/forecast.md",
      sha256: "abc",
      text: TEXT,
    });

    renderSummary(version({ review: [skill(true)] }));

    expect(screen.getByText("Skills the agent gets")).toBeInTheDocument();
    expect(await screen.findByText(TEXT)).toBeInTheDocument();
    expect(getPluginVersionSkill).toHaveBeenCalledWith(
      "test-chart",
      "1.0.1",
      "forecast-charts",
    );
  });

  it("loads the text of an unchanged skill only when asked", async () => {
    vi.mocked(getPluginVersionSkill).mockResolvedValue({
      slug: "forecast-charts",
      description: "How to draw a forecast",
      file: "skills/forecast.md",
      sha256: "abc",
      text: TEXT,
    });
    renderSummary(version({ review: [skill(false)] }));
    expect(getPluginVersionSkill).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Read the text" }));

    expect(await screen.findByText(TEXT)).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Hide the text" })).toHaveAttribute(
      "aria-expanded",
      "true",
    );
  });

  it("says why the text cannot be shown", async () => {
    vi.mocked(getPluginVersionSkill).mockRejectedValue({
      response: {
        data: {
          detail:
            "The skill's file changed since the plugins were scanned; rescan them",
        },
      },
    });

    renderSummary(version({ review: [skill(true)] }));

    expect(
      await screen.findByText(
        "The skill's file changed since the plugins were scanned; rescan them",
      ),
    ).toBeInTheDocument();
  });
});
