import { expect, type Route, test } from "@playwright/test";

const STUB_ANSWER =
  "This answer came from the stubbed model that the end-to-end stack runs instead of a provider";

test.describe("the Copilot", () => {
  test.setTimeout(120_000);

  test("keeps the completed answer on an immediate reload", async ({ page }) => {
    await page.goto("/");

    const question = page.getByPlaceholder("Ask a question", { exact: false });
    await expect(page.locator("#tabs")).toBeVisible({ timeout: 30_000 });
    if (!(await question.isVisible())) await page.keyboard.press("ControlOrMeta+KeyL");
    await expect(question).toBeVisible({ timeout: 30_000 });
    await expect(question).toBeEnabled({ timeout: 30_000 });

    const answers = page.getByText(STUB_ANSWER, { exact: false });
    const before = await answers.count();

    let reloading = false;
    await page.route("**/app/copilot-chats", (route) =>
      !reloading && route.request().method() === "POST"
        ? route.abort()
        : route.continue(),
    );
    const prompt = `Say hello ${crypto.randomUUID()}`;
    await question.fill(prompt);
    await page.locator("#send-copilot-message").click();

    await expect(page.getByText(prompt, { exact: true }).first()).toBeVisible({
      timeout: 30_000,
    });

    await answers.nth(before).waitFor({ state: "visible", timeout: 90_000 });
    reloading = true;
    const saved = page.waitForResponse(
      (res) =>
        res.url().endsWith("/app/copilot-chats") &&
        res.request().method() === "POST" &&
        res.ok() &&
        res.request().postData()?.includes(prompt) === true,
    );
    await page.reload();
    await expect(page.locator("#tabs")).toBeVisible();
    if (!(await question.isVisible())) await page.keyboard.press("ControlOrMeta+KeyL");
    await expect(page.getByText(prompt, { exact: true }).first()).toBeVisible();
    await expect(answers.nth(before)).toBeVisible();
    await saved;
  });
  test("runs and stops separate chats in the same tab", async ({ page }) => {
    await page.goto("/");
    const question = page.getByPlaceholder("Ask a question", { exact: false });
    await expect(page.locator("#tabs")).toBeVisible({ timeout: 30_000 });
    if (!(await question.isVisible())) await page.keyboard.press("ControlOrMeta+KeyL");

    const routes: Route[] = [];
    await page.route("**/v1/query", (route) => {
      routes.push(route);
    });
    const send = async (prompt: string) => {
      const index = routes.length;
      await question.fill(prompt);
      await page.getByRole("button", { name: "Send message", exact: true }).click();
      await expect.poll(() => routes.length).toBe(index + 1);
      return routes[index];
    };
    const respond = (route: Route, answer: string) =>
      route.fulfill({
        contentType: "text/event-stream",
        headers: { "X-Trace-Id": route.request().headers()["x-trace-id"] },
        body: `event: copilotMessageChunk\ndata: ${JSON.stringify({ delta: answer })}\n\n`,
      });

    const newChat = page.getByRole("button", { name: "Create a new chat" });
    await newChat.click();
    const first = await send("First concurrent question");
    await newChat.click();
    const second = await send("Question to stop");
    const firstId = first.request().headers()["x-trace-id"];
    const secondId = second.request().headers()["x-trace-id"];
    expect(firstId).toBeTruthy();
    expect(secondId).toBeTruthy();
    expect(secondId).not.toBe(firstId);

    const picker = page.getByRole("combobox", { name: /^Select chat,/ });
    const firstRow = page.locator(`[data-chat-uuid="${firstId}"]`);
    const secondRow = page.locator(`[data-chat-uuid="${secondId}"]`);
    await picker.click();
    await expect(firstRow).toContainText("Generating");
    await expect(secondRow).toContainText("Generating");
    await firstRow.click();
    await expect(
      page.getByText("First concurrent question", { exact: true }).first(),
    ).toBeVisible();
    await picker.click();
    await secondRow.click();
    await page.getByRole("button", { name: "Stop response" }).click();
    await second.abort();
    await expect(page.getByRole("button", { name: "Send message" })).toBeVisible();
    await picker.click();
    await expect(firstRow).toContainText("Generating");
    await expect(secondRow).not.toContainText("Generating");
    await secondRow.click();

    const resumed = await send("Another question in the second chat");
    expect(resumed.request().headers()["x-trace-id"]).toBe(secondId);
    const answerA = `First answer ${crypto.randomUUID()}`;
    const answerB = `Second answer ${crypto.randomUUID()}`;
    const saved = page.waitForResponse(
      (res) =>
        res.url().endsWith("/app/copilot-chats") &&
        res.request().method() === "POST" &&
        res.ok() &&
        res.request().postData()?.includes(answerA) === true,
    );
    await respond(first, answerA);
    await saved;
    await expect(page.getByRole("button", { name: "Stop response" })).toBeVisible();
    await expect(page.getByText(answerA, { exact: true })).toHaveCount(0);
    await respond(resumed, answerB);
    await expect(page.getByText(answerB, { exact: true })).toBeVisible();
    await picker.click();
    await firstRow.click();
    await expect(page.getByText(answerA, { exact: true })).toBeVisible();
    await expect(page.getByText(answerB, { exact: true })).toHaveCount(0);
  });
});
