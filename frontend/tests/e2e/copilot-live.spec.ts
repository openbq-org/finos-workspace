import { expect, test } from "@playwright/test";

test.describe("the Copilot with a live model and web tools", () => {
  test.skip(
    !process.env.E2E_LIVE_AGENT,
    "Set E2E_LIVE_AGENT on a stack that runs a real model and a web search service (frontend/TESTING.md)",
  );
  test.setTimeout(300_000);

  test("searches the web, reads a result page and cites it", async ({ page }) => {
    await page.goto("/");

    const question = page.getByPlaceholder("Ask a question", { exact: false });
    const opened = await question.waitFor({ state: "visible", timeout: 30_000 }).then(
      () => true,
      () => false,
    );
    if (!opened) await page.keyboard.press("ControlOrMeta+KeyL");
    await expect(question).toBeVisible({ timeout: 30_000 });
    await expect(question).toBeEnabled({ timeout: 30_000 });

    const newChat = page.locator("#ws-copilot-header-buttons button").first();
    await expect(newChat).toBeEnabled({ timeout: 30_000 });
    await newChat.click();

    const toolCount = page
      .locator("#mcp-tools-btn")
      .locator("xpath=ancestor::div[contains(@class,'relative')][1]/span");
    await expect
      .poll(async () => Number(await toolCount.textContent()), {
        timeout: 60_000,
        message: "the web app never listed the agent's MCP tools",
      })
      .toBeGreaterThan(0);

    const searched = page.getByText(/web_search completed/);
    const fetched = page.getByText(/fetch_webpage completed/);
    const cited = page.locator('a[href*="finos.org/"]:visible');
    const before = {
      searched: await searched.count(),
      fetched: await fetched.count(),
      cited: await cited.count(),
    };

    const ask =
      "Use web search to find the FINOS Open Source in Finance Forum, then fetch the forum's page on finos.org and tell me in two sentences what the forum is, with a link to the page you read.";
    await question.fill(ask);
    await question.press("Enter");
    await expect(page.getByText(ask).first()).toBeVisible({ timeout: 30_000 });

    await expect
      .poll(() => searched.count(), {
        timeout: 150_000,
        message: "web_search never completed",
      })
      .toBeGreaterThan(before.searched);
    await expect
      .poll(() => fetched.count(), {
        timeout: 200_000,
        message: "fetch_webpage never completed",
      })
      .toBeGreaterThan(before.fetched);
    await expect
      .poll(() => cited.count(), {
        timeout: 240_000,
        message: "the answer never cited a finos.org page",
      })
      .toBeGreaterThan(before.cited);
  });
});
