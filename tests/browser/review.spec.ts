import { test, expect } from "@playwright/test";
import { reviewFixture } from "./review-fixture";
import { describeGameOver } from "../../src/components/review/game-over-model";
import { describeReviewRounds } from "../../src/components/review/review-round-model";
import { messagesFor } from "../../src/i18n/messages";

test("a stale ten-player review link cannot display the saved game", async ({ page }) => {
  const review = await reviewFixture("en");
  review.summary.playerCount = 10;
  await page.addInitScript(() => localStorage.setItem("avalon.locale", "en"));
  await page.route("**/api/game-sessions/*/review", route => route.fulfill({ json: { review } }));
  await page.goto("/reviews/retired-game");
  await expect(page.getByText(messagesFor("en").history.unavailable, { exact: true })).toBeVisible();
});

for (const locale of ["zh", "en"] as const) {
  test(`social reflection follows one AI at a time (${locale})`, async ({ page }) => {
    const review = await reviewFixture(locale, true, false, true);
    const msg = messagesFor(locale);
    expect(review.schemaVersion).toBe(2);
    await page.setViewportSize({ width: locale === "zh" ? 390 : 768, height: 900 });
    await page.addInitScript(lang => localStorage.setItem("avalon.locale", lang), locale);
    await page.route("**/api/game-sessions/*/review", route => route.fulfill({ json: { review } }));
    await page.goto("/reviews/reflection");
    await expect(page.getByRole("heading", { name: msg.reflection.title })).toBeVisible();
    const select = page.getByRole("combobox", { name: msg.reflection.observer });
    await expect(select.locator("option")).toHaveCount(9);
    const timeline = page.getByRole("list", { name: msg.reflection.guess });
    const first = await timeline.innerText();
    await select.selectOption("1");
    await expect.poll(() => timeline.innerText()).not.toBe(first);
    await expect(timeline.getByText(msg.reflection.forecast, { exact: false }).first()).toBeVisible();
    await timeline.locator("summary").first().click();
    await expect(timeline.locator("details").first()).toHaveAttribute("open", "");
    expect(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth)).toBe(false);
    await page.screenshot({ path: `test-results/ui/reflection-${locale}.png` });
  });
  for (const width of [390, 768, 1440]) {
    test.describe(`${locale} review at ${width}px`, () => {
      test.use({ locale: locale === "zh" ? "zh-CN" : "en-US", viewport: { width, height: 950 }, reducedMotion: "reduce" });
      test("overview, paired reasoning, round navigation and full text", async ({ page }) => {
        const errors: string[] = [];
        page.on("pageerror", (error) => errors.push(error.message));
        const snapshot = await reviewFixture(locale);
        const msg = messagesFor(locale);
        const brief = describeGameOver(snapshot.view, snapshot.decisions, msg)!;
        const rounds = describeReviewRounds(brief, msg);
        expect(rounds.length).toBeGreaterThan(1);
        await page.route("**/api/game-sessions/*/review", (route) => route.fulfill({ json: { review: snapshot } }));
        await page.goto("/reviews/ui-fixture");
        await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
        await expect(page).toHaveTitle(msg.app.title);
        await expect(page.getByRole("banner").getByRole("link", { name: msg.app.title, exact: true })).toBeVisible();
        await expect(page.getByRole("tab", { name: msg.ui.overview, exact: true })).toHaveAttribute("aria-selected", "true");
        await expect(page.getByRole("heading", { name: msg.gameOver.allRoles, exact: true })).toBeVisible();
        await expect(page.locator("[data-role-art]")).toHaveCount(snapshot.view.players.length);
        await expect(page.getByText(msg.gameOver.reviewTitle, { exact: true })).toHaveCount(0);
        const overflow = () => page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
        expect(await overflow()).toBe(false);
        await page.screenshot({ path: `test-results/ui/review-overview-${locale}-${width}.png`, fullPage: true });

        const first = rounds[0]!;
        await page.getByRole("tab", { name: first.label, exact: true }).click();
        const panel = page.getByRole("tabpanel");
        await expect(panel.getByRole("heading", { name: `${first.label} · ${msg.gameOver.reviewTitle}`, exact: true })).toBeVisible();
        await expect.poll(async () => (await panel.boundingBox())?.y ?? -1).toBeGreaterThanOrEqual(0);
        await expect(panel.getByRole("table").locator("tbody tr")).toHaveCount(first.matrix.rows.length);
        const speeches = first.items.filter((item) => item.type === "speech");
        const paired = speeches.find((item) => item.mind && item.entry.content);
        expect(paired).toBeDefined();
        await expect(panel.getByText(paired!.entry.content, { exact: true }).first()).toBeVisible();
        await expect(panel.getByText(paired!.mind!.reasoning, { exact: true }).first()).toBeVisible();
        await page.screenshot({ path: `test-results/ui/review-round-viewport-${locale}-${width}.png` });
        await page.screenshot({ path: `test-results/ui/review-round-${locale}-${width}.png`, fullPage: true });
        expect(await overflow()).toBe(false);

        if (first.tail.length) {
          await panel.locator("details").last().locator("summary").click();
          await expect(panel.getByText(first.tail[0]!.reasoning, { exact: true }).first()).toBeVisible();
        }
        await page.getByRole("tab", { name: first.label, exact: true }).focus();
        await page.keyboard.press("End");
        await expect(page.getByRole("tab", { name: rounds.at(-1)!.label, exact: true })).toHaveAttribute("aria-selected", "true");
        await expect(page.getByRole("button", { name: msg.ui.next, exact: true })).toBeDisabled();
        if (!rounds.at(-1)!.mission) await expect(panel.getByText(msg.ui.noMission, { exact: true })).toBeVisible();
        await page.keyboard.press("Home");
        await expect(page.getByRole("tab", { name: msg.ui.overview, exact: true })).toHaveAttribute("aria-selected", "true");
        await expect(page.getByRole("button", { name: msg.ui.previous, exact: true })).toBeDisabled();
        await page.keyboard.press("ArrowRight");
        await expect(page.getByRole("tab", { name: first.label, exact: true })).toHaveAttribute("aria-selected", "true");
        await page.keyboard.press("ArrowLeft");
        await expect(page.getByRole("tab", { name: msg.ui.overview, exact: true })).toHaveAttribute("aria-selected", "true");
        expect(errors).toEqual([]);
      });
    });
  }
}

test("spectator review works without model decisions", async ({ page }) => {
  const snapshot = await reviewFixture("en", true, true);
  await page.addInitScript(() => localStorage.setItem("avalon.locale", "en"));
  await page.route("**/api/game-sessions/*/review", (route) => route.fulfill({ json: { review: snapshot } }));
  await page.goto("/reviews/no-decisions");
  const msg = messagesFor("en");
  await expect(page.getByText(msg.gameOver.spectated, { exact: true })).toBeVisible();
  await page.getByRole("tab", { name: msg.common.round(1), exact: true }).click();
  await expect(page.getByText(msg.ui.noReasoning, { exact: true }).first()).toBeVisible();
  await expect(page.getByRole("heading", { name: `${msg.common.round(1)} · ${msg.gameOver.reviewTitle}` })).toBeVisible();
});

test("review loading failure offers a working home link", async ({ page }) => {
  await page.route("**/api/game-sessions/*/review", (route) => route.fulfill({ status: 404, json: { error: "Review unavailable" } }));
  await page.goto("/reviews/missing");
  await expect(page.getByRole("main").getByRole("alert")).toHaveText("Review unavailable");
  await page.getByRole("main").locator('a[href="/"]').click();
  await expect(page.getByRole("heading", { name: /圆桌大厅|Round table lobby/ })).toBeVisible();
});
