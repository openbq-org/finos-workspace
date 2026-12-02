import { describe, expect, it } from "vitest";
import { apiSourcesToWidgets } from "~/components/AI/hooks/useGetAppWidgets";
import type { Source } from "~/lib/state/backendConnector";
import { convertAdvancedBackend } from "~/lib/utils";
import { usePluginRegistryStore } from "~/plugins/registry";

const source = {
  id: "bench",
  name: "Plugin test bench",
  url: "http://localhost:7900",
  widgets: {
    plotly_bar: {
      widgetId: "plotly_bar",
      name: "Notional by desk",
      description: "A bar chart",
      type: "plotly",
      endpoint: "/plotly/bar",
    },
    notes: {
      widgetId: "notes",
      name: "Notes",
      description: "Markdown",
      type: "markdown",
      endpoint: "/notes",
    },
  },
} as unknown as Source;

const ids = (widgets: { widgetId?: string }[]) => widgets.map((w) => w.widgetId).sort();

describe("the widgets of a backend, by the plugin types that render them", () => {
  it("leaves out a plugin type that no plugin renders", () => {
    expect(ids(apiSourcesToWidgets([source], new Set()))).toEqual(["notes"]);
  });

  it("keeps a plugin type once a plugin renders it", () => {
    expect(ids(apiSourcesToWidgets([source], new Set(["plotly"])))).toEqual([
      "notes",
      "plotly_bar",
    ]);
  });

  it("checks the plugin types it is given, not the registry at the time of the call", () => {
    usePluginRegistryStore.setState({ vizHandlers: {} });
    expect(ids(convertAdvancedBackend(source, new Set(["plotly"])))).toEqual([
      "notes",
      "plotly_bar",
    ]);
  });

  it("reads the registry when it is given no plugin types", () => {
    usePluginRegistryStore.setState({ vizHandlers: {} });
    expect(ids(convertAdvancedBackend(source))).toEqual(["notes"]);
  });
});
