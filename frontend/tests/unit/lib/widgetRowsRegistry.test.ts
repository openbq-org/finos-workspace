import { describe, expect, it } from "vitest";
import {
  provideWidgetContext,
  provideWidgetRows,
  widgetContext,
  widgetRows,
} from "~/lib/widgetRowsRegistry";

describe("the widget rows registry", () => {
  it("asks the card's newest view, and the earlier one again once that view closes", async () => {
    expect(widgetRows("card")).toBeUndefined();
    const card = provideWidgetRows("card", async () => ["card"]);
    const fullscreen = provideWidgetRows("card", async () => ["fullscreen"]);
    await expect(widgetRows("card")).resolves.toEqual(["fullscreen"]);
    fullscreen();
    await expect(widgetRows("card")).resolves.toEqual(["card"]);
    card();
    expect(widgetRows("card")).toBeUndefined();
  });

  it("keeps a card's context apart from its rows", async () => {
    const context = provideWidgetContext("card", async () => ({ shows: "context" }));
    expect(widgetRows("card")).toBeUndefined();
    await expect(widgetContext("card")).resolves.toEqual({ shows: "context" });
    const rows = provideWidgetRows("card", async () => ["row"]);
    await expect(widgetRows("card")).resolves.toEqual(["row"]);
    context();
    expect(widgetContext("card")).toBeUndefined();
    await expect(widgetRows("card")).resolves.toEqual(["row"]);
    rows();
  });
});
