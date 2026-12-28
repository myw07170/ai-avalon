import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { start } from "../.cache/api/start.mjs";
const port = 5193,
  origin = "http://127.0.0.1:" + port,
  root = mkdtempSync(resolve(".cache", "game-library-"));
let server, browser;
const sizes = {};
async function api(path, data) {
  const r = await fetch(origin + "/api/" + path, {
    method: data ? "POST" : "GET",
    headers: { "X-Avalon-Lab": "1", origin, "content-type": "application/json" },
    body: JSON.stringify(data),
  });
  assert.equal(r.ok, true, path);
  return r.json();
}
try {
  const options = { port, root, envFile: join(root, "none") };
  const errors = [];
  for (const level of ["basic", "detailed"]) {
    server = await start(options);
    const { catalog } = await api("catalog");
    const experiment = { ...catalog.experiments[3], seedCount: 2, traceDetailLevel: level };
    const { token } = await api("runs/prepare", { operation: "start", experiment });
    const { runId } = await api("runs", { token, acceptCharges: false });
    let p;
    do {
      await sleep(80);
      p = await api("runs/" + runId + "/progress");
    } while (p.status === "running");
    assert.equal(p.completed, 4);
    assert.equal(p.reserved, 0);
    await server.close();
    server = null;
    const bytes = statSync(join(root, "runs", "lab.sqlite")).size;
    sizes[level] = { ms: p.elapsedMs, bytes: bytes - (sizes.basic?.bytes ?? 0) };
  }
  console.log("Four matched games per level", sizes);
  server = await start(options);
  browser = await chromium.launch({ channel: "chromium" });
  const page = await browser.newPage({
    locale: "en-US",
    viewport: { width: 1440, height: 920 },
    acceptDownloads: true,
  });
  page.setDefaultTimeout(10000);
  page.on("pageerror", (e) => errors.push(e.message));
  const messages = [];
  page.on("dialog", (d) => {
    messages.push(d.message());
    return d.accept();
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const click = (name) => button(name).click();
  const screenshot = (name) => page.screenshot({ path: resolve(".cache", "library-" + name + ".png") });
  await page.goto(origin);
  await click("Game Library");
  await page.locator(".gameRow").first().waitFor();
  assert.equal(await page.locator(".gameRow").count(), 8);
  await page.getByLabel("Trace", { exact: true }).selectOption("detailed");
  await page.waitForFunction(() => document.querySelectorAll(".gameRow").length === 4);
  await click("Select all matches");
  await page.locator(".selection").waitFor();
  await page.locator(".gameRow input").first().uncheck();
  await page.getByText("Selected · 3").waitFor();
  await click("Create Replay Dataset");
  await click("Scan scenarios");
  await page.getByLabel("Sample limit · 0 = all").fill("12");
  await click("Freeze dataset");
  await click("New replay");
  await click("Preview replay");
  await click("Start replay");
  await click("Paired comparison");
  await click("Sample inspector");
  await page.locator(".rpGroupCards").first().waitFor();
  await screenshot("replay");
  await click("Overview");
  const bundle = page.waitForEvent("download");
  await click("Export research ZIP · CSV / JSONL / Markdown");
  assert(statSync(await (await bundle).path()).size > 1000);
  await click("中文");
  await page.getByText("场景指标", { exact: true }).waitFor();
  await click("English");
  await page.goto(origin + "/#game-library?level=detailed");
  await click("Select all matches");
  await page.locator(".gameRow input").first().uncheck();
  await click("★ Favorite");
  await page.waitForFunction(() => document.querySelectorAll(".star[aria-pressed=true]").length === 3);
  await button("Notes & tags").first().click();
  await page.locator("textarea[name=note]").fill("Example game");
  await page.locator("textarea[name=tags]").fill("alpha");
  await click("Save");
  await page.getByText("alpha Example game").waitFor();
  await screenshot("collection");
  await page.locator(".gameRow input").first().check();
  const download = page.waitForEvent("download");
  await click("Export detailed");
  const file = await (await download).path();
  assert(JSON.parse(readFileSync(file, "utf8")).snapshots.length > 0);
  const response = page.waitForResponse((r) => r.url().endsWith("/game-library/import"));
  await page.locator("input.file").setInputFiles(file);
  assert((await response).ok());
  await sleep(300);
  assert(
    messages.some((t) => t.includes("0 / 0 / 1 / 0")),
    messages.join(" "),
  );
  await page.locator(".gameRow a").first().click();
  await page.locator(".eventLink").first().click();
  await click("Add to Replay Dataset");
  await click("Scan scenarios");
  await page.getByText("03 · Sample and split by game").waitFor();
  await click("Cancel");
  await click("Load offline example");
  await page
    .getByText(/Avalon · Offline 8/)
    .first()
    .waitFor();
  await page.goto(origin + "/#game-library?level=detailed");
  await page.locator(".gameRow a").first().click();
  await page.locator(".eventLink").first().click();
  await click("Prompt");
  await page.getByText("Mock rendering · not sent").waitFor();
  await page.locator(".detail details").first().locator("summary").click();
  await screenshot("decision");
  await click("Full screen");
  await page.locator(".expanded").waitFor();
  await page.reload();
  await page.locator(".expanded .detail").waitFor();
  await click("Memory & Beliefs");
  await page.getByLabel("Seat", { exact: true }).selectOption("0");
  await page.locator(".decision").first().waitFor();
  await page.setViewportSize({ width: 360, height: 780 });
  await screenshot("mobile");
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.keyboard.press("Escape");
  await page.locator(".expanded").waitFor({ state: "detached" });
  await page.goto(origin + "/#game-library");
  await page.locator(".gameRow").first().waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  await page.locator(".gameRow input").first().check();
  await click("Remove");
  await click("Removed");
  await page.locator(".gameRow").first().waitFor();
  assert.equal(await page.locator(".gameRow").count(), 1);
  await page.locator(".gameRow input").first().check();
  await click("Restore");
  await page.locator(".gameRow").first().waitFor({ state: "detached" });
  await page.goto(origin + "/#game-library?level=detailed");
  await page.locator(".gameRow a").first().click();
  await page.getByText("Manage source run", { exact: true }).click();
  const before = messages.length;
  await click("Permanently delete run");
  await page.waitForURL(origin + "/#runs");
  assert.equal(messages.length, before + 2);
  assert(messages.at(-1).includes("entire run"));
  assert.equal((await api("game-library")).total, 4);
  assert.equal((await api("game-library?level=detailed")).total, 0);
  assert.deepEqual(errors, []);
  console.log("Library browser checks passed");
} finally {
  await browser?.close();
  await server?.close();
  rmSync(root, { recursive: true, force: true });
}
