// Optional browser regression uses the repository's existing Playwright installation.
import { chromium } from "@playwright/test";
import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { start } from "../.cache/api/start.mjs";

const cache = resolve(".cache");
mkdirSync(cache, { recursive: true });
const root = mkdtempSync(join(cache, "browser-"));
const port = 5187;
const origin = "http://127.0.0.1:" + port;
const envFile = join(root, ".env.local");
const marker = "dummy-secret-browser-123456789";
const errors = [];
const options = { root, envFile, port };
let server, browser;
try {
  server = await start(options);
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1366, height: 900 }, acceptDownloads: true });
  page.setDefaultTimeout(6000);
  page.on("pageerror", err => errors.push(err.message));
  page.on("request", req => {
    if (!req.url().startsWith(origin + "/")) errors.push("Unexpected nonlocal request");
  });
  page.on("response", async response => {
    if (response.url().includes("/api/") && (await response.text().catch(() => "")).includes(marker))
      errors.push("Credential in API response");
  });
  const button = name => page.getByRole("button", { name, exact: true });
  const field = name => page.getByLabel(name, { exact: true });
  const show = text => page.getByText(text, { exact: true }).first().waitFor();
  const click = name => button(name).click();
  const image = name => page.screenshot({ path: join(cache, name + ".png"), fullPage: true });
  await page.goto(origin);
  await show("Lab environment");
  await image("dashboard");
  for (const path of ["server/api.ts", "runner/smoke.ts", ".env.example", "../src/lib/ai/client.ts", "../package.json"]) {
    const response = await page.request.get(origin + "/@fs/" + resolve(path).replaceAll("\\", "/"));
    assert.equal(response.status(), 403);
  }
  await click("Models & Providers");
  await show("Not configured");
  for (const id of ["alpha", "beta"]) {
    await click("+ New model");
    await field("Name").fill("Test " + id);
    await field("Preset ID").fill(id);
    await field("Model ID").fill("test-" + id);
    await click("Save Preset");
    await show("test-" + id);
  }
  await image("models");
  await click("Experiment Setup");
  await click("+ New experiment");
  await field("Name").fill("Self trial");
  await field("Preset ID").fill("self-trial");
  await field("Players").selectOption("7");
  await field("Language").selectOption("en");
  await click("Save Preset");
  await show("Experiment saved");
  await field("Seed count").fill("12");
  await click("Save Preset");
  await page.getByText("Self trial · v2", {exact:true}).waitFor({ state: "attached" });
  await field("Experiment preset").selectOption("self-play-v1");
  await field("Experiment mode").selectOption("model_vs_model");
  await field("Execution mode").selectOption("remote");
  await field("Group B model").selectOption("alpha");
  await show("Choose two distinct provider/model IDs.");
  await field("Group B model").selectOption("beta");
  await click("Preview Plan");
  await show("20 games · 10 pairs");
  await show("Qwen Plan is not configured. Remote execution is blocked.");
  await page.locator("article.preview").first().waitFor();
  assert.equal(await page.locator("article.preview").count(), 6);
  await image("preview");
  await click("Save As");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Model trial");
  await dialog.getByLabel("Preset ID").fill("trial");
  await click("Save copy");
  await show("Experiment saved");
  await page.reload();
  await page.getByRole("button", { name: /Model trial/ }).click();
  assert.equal(await field("Group B model").inputValue(), "beta");
  await field("Seed count").fill("0");
  await click("Validate");
  await page.getByRole("alert").filter({ hasText: "seedCount" }).waitFor();
  await click("Reset");
  assert.equal(await field("Seed count").inputValue(), "10");
  await field("Experiment preset").selectOption("reflection-comparison-v1");
  await show("memory.reflection");
  await field("Group A harness").selectOption("baseline-v1");
  await show("context.history.strategy");
  await image("setup");
  await click("Presets");
  await click("Copy");
  await field("Name").fill("Custom harness");
  await field("Preset ID").fill("custom-h");
  await field("Memory").selectOption("hybrid");
  await click("Save Preset");
  await show("Custom harness");
  const downloadPromise = page.waitForEvent("download");
  await click("Export JSON");
  const download = await downloadPromise;
  const json = readFileSync(await download.path(), "utf8");
  assert.equal(JSON.parse(json).memory.strategy, "hybrid");
  page.once("dialog", d => d.accept());
  await click("Delete");
  await page.getByText("Custom harness", { exact: true }).first().waitFor({ state: "detached" });
  await page.locator("input[type=file]").setInputFiles({ name: "custom.json", mimeType: "application/json", buffer: Buffer.from(json) });
  await show("Custom harness");
  await image("presets");
  await page.goto("about:blank");
  await server.close();
  writeFileSync(envFile, "LAB_QWEN_API_KEY=" + marker + "\nLAB_QWEN_BASE_URL=https://example.invalid/v1");
  server = await start(options);
  await page.goto(origin);
  await page.getByRole("button", { name: /Model trial/ }).click();
  await show("Valid configuration");
  await click("Models & Providers");
  await show("Configured");
  await show("test-beta");
  for (const nav of ["Dashboard", "Experiment Setup", "Presets", "Models & Providers"]) {
    await page.setViewportSize({ width: 360, height: 780 });
    await click(nav);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), nav);
  }
  for (const f of readdirSync("dist/assets"))
    assert(!readFileSync(join("dist/assets", f), "utf8").includes(marker));
  assert.deepEqual(errors, []);
  console.log("Browser checks passed · Chromium · CRUD / compare / preview / restart / isolation");
} catch (error) {
  console.error(errors);
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  if (root.startsWith(join(cache, "browser-"))) rmSync(root, { recursive: true, force: true });
}
