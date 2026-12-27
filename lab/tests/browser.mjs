// Chromium regression with an isolated database and fake credentials.
import { chromium } from "@playwright/test";
import { DatabaseSync } from "node:sqlite";
import { strict as assert } from "node:assert";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, readdirSync } from "node:fs";
import { resolve, join } from "node:path";
import { start } from "../.cache/api/start.mjs";

const cache = resolve(".cache", "phase-4b");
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
  browser = await chromium.launch({ channel: "chromium" });
  const context = await browser.newContext({
    locale: "en-US",
    viewport: { width: 1366, height: 900 },
    acceptDownloads: true,
  });
  const page = await context.newPage();
  page.setDefaultTimeout(10000);
  page.on("pageerror", (err) => errors.push(err.message));
  page.on("request", (req) => {
    if (!req.url().startsWith(origin + "/")) errors.push("Unexpected nonlocal request");
  });
  page.on("response", async (response) => {
    if (response.url().includes("/api/") && (await response.text().catch(() => "")).includes(marker))
      errors.push("Credential in API response");
  });
  const button = (name) => page.getByRole("button", { name, exact: true });
  const field = (name) => page.getByLabel(name, { exact: true });
  const show = (text) => page.getByText(text, { exact: true }).first().waitFor();
  const click = (name) => button(name).click();
  const image = (name) => page.screenshot({ path: join(cache, name + ".png"), fullPage: true });
  await page.goto(origin);
  await show("Lab environment");
  await image("dashboard");
  for (const path of [
    "server/api.ts",
    "runner/smoke.ts",
    ".env.example",
    "../src/lib/ai/client.ts",
    "../package.json",
  ]) {
    const response = await page.request.get(origin + "/@fs/" + resolve(path).replaceAll("\\", "/"));
    assert.equal(response.status(), 403);
  }
  await click("Presets");
  await page.getByRole("button", { name: /^Models ·/ }).click();
  await show("Not configured");
  for (const id of ["alpha", "beta"]) {
    await click("+ New model");
    await field("Name").fill("Test " + id);
    assert.equal(await field("Preset ID").count(), 0);
    await field("Provider model ID").fill("test-" + id);
    await click("Save Preset");
    await show("test-" + id);
  }
  await image("models");
  await page.goto(origin + "/#models-providers");
  await page.waitForURL(/#presets\/models$/);
  await show("test-beta");
  await click("Experiment Setup");
  await click("+ New experiment");
  await field("Name").fill("Self trial");
  assert.equal(await field("Preset ID").count(), 0);
  await field("Players").selectOption("7");
  await field("Language").selectOption("en");
  await click("Save Preset");
  await show("Experiment saved");
  await field("Seed count").fill("12");
  await click("Save changes");
  await page.getByText("Self trial · v2", { exact: true }).waitFor({ state: "attached" });
  await field("Experiment preset").selectOption("self-play-v1");
  await field("Experiment mode").selectOption("model_vs_model");
  await field("Execution mode").selectOption("remote");
  const [alpha] = await field("Group A model").selectOption({ label: "Test alpha · test-alpha" });
  assert.match(alpha, /^model-[0-9a-f-]{36}$/);
  await field("Group B model").selectOption(alpha);
  await show("Choose two distinct provider/model IDs.");
  const [beta] = await field("Group B model").selectOption({ label: "Test beta · test-beta" });
  await click("Preview Plan");
  await show("20 games · 10 pairs");
  await show("Qwen Plan is not configured. Remote execution is blocked.");
  assert(await button("Start Experiment").isDisabled());
  await page.getByRole("link", { name: /Configure provider/ }).waitFor();
  await page.locator("article.preview").first().waitFor();
  assert.equal(await page.locator("article.preview").count(), 6);
  await image("preview");
  await click("Save As");
  const dialog = page.getByRole("dialog");
  await dialog.getByLabel("Name", { exact: true }).fill("Model trial");
  assert.equal(await dialog.getByLabel("Preset ID").count(), 0);
  await click("Save copy");
  await show("Experiment saved");
  await page.reload();
  await click("Dashboard");
  await page.getByRole("button", { name: /Model trial/ }).click();
  assert.equal(await field("Group B model").inputValue(), beta);
  await field("Seed count").fill("0");
  await page.getByRole("alert").filter({ hasText: "seedCount" }).waitFor();
  page.once("dialog", (d) => d.accept());
  await click("Reset");
  assert.equal(await field("Seed count").inputValue(), "10");
  await field("Experiment preset").selectOption("reflection-comparison-v1");
  await show("Reflection");
  await field("Group A harness").selectOption("baseline-v1");
  await show("History");
  await page.getByRole("button", { name: /2 unexpected differences/ }).waitFor();
  await page.evaluate(() => window.scrollTo(0, 0));
  await image("setup");
  await click("Presets");
  await click("Copy");
  await field("Name").fill("Custom harness");
  assert.equal(await field("Preset ID").count(), 0);
  await field("Memory").selectOption("hybrid");
  await field("Prompt expression").selectOption("compact");
  await field("Context strategy").selectOption("action_aware");
  await field("Target tokens").fill("4021");
  await click("Reset action");
  assert.equal(await field("Target tokens").inputValue(),"4500");
  await field("Target tokens").fill("4200");
  await page.setViewportSize({width:360,height:780});
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await page.setViewportSize({width:1440,height:940});
  await click("Save Preset");
  await show("Custom harness");
  const downloadPromise = page.waitForEvent("download");
  await click("Export JSON");
  const download = await downloadPromise;
  const json = readFileSync(await download.path(), "utf8");
  assert.equal(JSON.parse(json).memory.strategy, "hybrid");
  assert.equal(JSON.parse(json).prompt.actionPolicies.TEAM_PROPOSAL.targetTokens,4200);
  page.once("dialog", (d) => d.accept());
  await click("Delete");
  await page.getByText("Custom harness", { exact: true }).first().waitFor({ state: "detached" });
  await page
    .locator("input[type=file]")
    .setInputFiles({ name: "custom.json", mimeType: "application/json", buffer: Buffer.from(json) });
  await show("Custom harness");
  await image("presets");
  await click("Edit");
  assert.equal(await field("Target tokens").inputValue(),"4200");
  await click("Reset all actions");
  await click("Save as copy");
  await show("Custom harness copy");
  await click("Dashboard");
  page.once("dialog", (d) => d.accept());
  await page.getByRole("button", { name: /Reflection Comparison/ }).click();
  await show("Reflection");
  await click("Start Experiment");
  await dialog.getByText("20 games · 10 pairs").waitFor();
  await dialog.getByText("Scenario", { exact: true }).waitFor();
  await dialog.getByText("Evaluation", { exact: true }).waitFor();
  await page.screenshot({ path: join(cache, "confirmation.png") });
  assert.equal(await dialog.getByText("10 from 1000").count(), 1);
  await dialog.getByRole("button", { name: "Start Experiment" }).press("Enter");
  await show("running");
  const runUrl = page.url();
  const runId = new URL(runUrl).hash.split("/")[1];
  await click("Pause");
  await show("paused");
  await page.goto("about:blank");
  await server.close();
  server = await start(options);
  await page.goto(runUrl);
  await show("paused");
  const observer = await page.context().newPage();
  await observer.goto(runUrl);
  await observer.locator(".heading .badge").filter({ hasText: "paused" }).waitFor();
  await page.route("**/progress", (r) => r.abort());
  const alert = page.getByRole("alert").first();
  await alert.waitFor();
  await page.unroute("**/progress");
  await alert.waitFor({ state: "hidden" });
  await click("Resume");
  await dialog.getByRole("button", { name: "Resume" }).click();
  await page.getByRole("progressbar").waitFor();
  await page.waitForFunction(() => document.querySelector("progress")?.value > 0);
  await image("progress");
  await page.getByText("20 / 20 games completed", { exact: true }).waitFor({ timeout: 90000 });
  await page.locator(".tabs a[href$=results]").click();
  await show("Balanced win rate · A − B");
  await observer.locator(".heading .badge.ok").waitFor();
  await observer.close();
  await image("results");
  const metrics = await page.evaluate(
    async (id) =>
      (await (await fetch("/api/runs/" + id + "/evaluation", { headers: { "x-avalon-lab": "1" } })).json())
        .result,
    runId,
  );
  assert.equal(new Set(metrics.metrics.map((m) => m.id)).size, 16);
  await click("Recalculate");
  await page.waitForFunction(
    async ({ id, stamp }) => {
      const job = await (
        await fetch("/api/runs/" + id + "/evaluation", { headers: { "x-avalon-lab": "1" } })
      ).json();
      return job.status === "ready" && job.result.generatedAt !== stamp;
    },
    { id: runId, stamp: metrics.generatedAt },
  );
  for (const section of [
    "Game Performance",
    "Reliability",
    "Efficiency",
    "Harness telemetry",
    "Data quality",
    "Token Analysis",
    "Paired Analysis",
  ]) {
    await click(section);
    if(section==="Token Analysis"){
      await page.locator(".questPlot").waitFor();
      await field("Break down by").selectOption("role");
      await image("token-analysis");
    }
    await page.locator(".research section.panel").waitFor();
  }
  await page.locator(".pairline").first().waitFor();
  assert.equal(await page.locator(".pairline").count(), 10);
  await image("pairs");
  await field("Outcome").selectOption("incomplete");
  await page.locator(".pairline").first().waitFor({ state: "detached" });
  await field("Outcome").selectOption("split");
  await page.locator(".pairplot a").first().click();
  await page.locator(".event.SPEECH").first().waitFor();
  assert.equal(await page.getByText("Speech unavailable").count(), 0);
  await image("inspector");
  await page.goBack();
  await page.locator(".pairline").first().waitFor();
  await page.goForward();
  await page.locator(".event.SPEECH").first().waitFor();
  await page.getByRole("button", { name: /^Decisions ·/ }).click();
  await page.locator(".decision").first().click();
  await page.locator(".detail").waitFor();
  await image("decision");
  await page.reload();
  await page.locator(".detail").waitFor();
  await page.locator(".tabs a[href$=games]").click();
  await field("Seed").fill("1000");
  await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 2);
  await image("games");
  await click("中文");
  await show("对局列表");
  await image("games-zh");
  await page.reload();
  await show("对局列表");
  await click("English");
  await page.locator(".tabs a[href$=export]").click();
  await show("Research export");
  await field("Format").selectOption("html");
  await field("Report language").selectOption("en");
  await click("Generate export");
  const reportDownload = page.waitForEvent("download");
  await click("Download report-en.html");
  const downloaded = readFileSync(await (await reportDownload).path(), "utf8");
  assert(downloaded.includes("AI Avalon research report"));
  const offlinePage = await browser.newPage({ offline: true, viewport: { width: 1200, height: 800 } });
  offlinePage.on("request", () => errors.push("External report dependency"));
  await offlinePage.setContent(downloaded);
  assert((await offlinePage.locator("figure svg").count()) >= 2);
  assert(await offlinePage.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const pdf = await offlinePage.pdf({ preferCSSPageSize: true });
  assert(pdf.toString("ascii", 0, 4) === "%PDF");
  await offlinePage.close();
  await image("export");
  for (const format of ["html", "markdown", "csv", "jsonl", "bundle"]) {
    await field("Format").selectOption(format);
    if (format === "html" || format === "markdown") await field("Report language").selectOption("zh");
    await click("Generate export");
    await page
      .getByRole("button", { name: /^Download / })
      .first()
      .waitFor({ timeout: 30000 });
    const path = await page.locator("main section.export>code").innerText();
    const dir = join(root, "exports", path.split("/").at(-1));
    if (format === "html") {
      const off = await browser.newPage({ offline: true, viewport: { width: 360, height: 780 } });
      await off.setContent(readFileSync(join(dir, "report-zh.html"), "utf8"));
      assert((await off.locator("svg").count()) >= 2);
      assert(await off.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      await off.close();
    }
    if (format === "markdown") assert(readFileSync(join(dir, "report-zh.md"), "utf8").includes("平衡胜率"));
    if (format === "csv") {
      const csv = readFileSync(join(dir, "metrics.csv"), "utf8");
      assert.equal(csv.trim().split(/\r?\n/).length, metrics.metrics.length + 1);
      for (const m of metrics.metrics) assert(csv.includes('"' + m.id + '"'));
    }
    if (format === "bundle") assert(readFileSync(join(dir, "research.zip")).length > 1000);
  }
  await page.reload();
  await show("Results");
  await click("Run Again");
  await dialog.getByRole("button", { name: "Run Again" }).click();
  await page.waitForURL((url) => !url.hash.includes(runId) && url.hash.startsWith("#runs/"));
  page.once("dialog", (d) => d.accept());
  await click("Cancel Run");
  await show("cancelled");
  await show("Results");
  await click("Runs");
  await page.locator(".runline").first().waitFor();
  const choose = page.getByRole("checkbox", { name: /^Compare / });
  await choose.nth(0).check();
  await choose.nth(1).check();
  await click("Compare runs");
  await show("Configuration differences");
  await field("Break down by").selectOption("modules");
  await image("compare");
  await page.reload();
  await show("Configuration differences");
  await click("Clear selection");
  await click("Usage");
  const usage = page.locator("section.usage").last();
  await usage.getByRole("button", { name: /Reflection Comparison/ }).waitFor();
  await image("usage");
  await usage.getByRole("button", { name: /Reflection Comparison/ }).click();
  await usage.getByRole("button", { name: new RegExp(runId.slice(0, 8)) }).click();
  await show("No remote requests.");
  await click("All experiments");
  await field("From").fill("2100-01-01");
  await show("No matching runs.");
  await click("All dates");
  await page.goto(runUrl);
  await show("Results");
  await page.goto("about:blank");
  await server.close();
  const db = new DatabaseSync(join(root, "runs", "lab.sqlite"), { readOnly: true });
  try {
    const count = (sql) => db.prepare(sql).get(runId).n;
    assert.equal(
      count("SELECT count(*) n FROM games WHERE runId=? AND winner IS NOT NULL AND winReason IS NOT NULL"),
      20,
    );
    assert.equal(count("SELECT count(*) n FROM pairs WHERE runId=? AND status='completed'"), 10);
    assert.equal(count("SELECT count(*) n FROM players WHERE runId=?"), 100);
    assert.equal(count("SELECT count(*) n FROM game_attempts WHERE runId=?"), 20);
    assert.equal(count("SELECT count(*) n FROM run_segments WHERE runId=?"), 2);
    assert.equal(
      count(
        "SELECT count(*) n FROM game_events JOIN game_attempts USING(gameAttemptId) WHERE runId=? AND json_extract(event,'$.kind')='GAME_OVER'",
      ),
      20,
    );
    assert.equal(count("SELECT count(*) n FROM llm_calls WHERE runId=?"), 0);
    const summary = JSON.parse(db.prepare("SELECT data FROM run_summaries WHERE runId=?").get(runId).data);
    assert.equal(
      count(
        "SELECT count(commitIndex) n FROM decisions JOIN game_attempts USING(gameAttemptId) WHERE runId=?",
      ),
      summary.decisions,
    );
    console.log("Reflection results", JSON.stringify(summary));
  } finally {
    db.close();
  }
  writeFileSync(envFile, "LAB_QWEN_API_KEY=" + marker + "\nLAB_QWEN_BASE_URL=https://example.invalid/v1");
  server = await start(options);
  await page.goto(runUrl);
  await page.locator(".tabs a[href$=results]").click();
  await show("Balanced win rate · A − B");
  await page.setViewportSize({ width: 360, height: 780 });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.keyboard.press("Tab");
  assert(await page.evaluate(() => document.activeElement.matches(":focus-visible")));
  await image("mobile-results");
  await field("Analysis view").selectOption("7");
  await page.locator(".questPlot").waitFor();
  assert(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth));
  await field("Analysis view").selectOption("2");
  await page.locator(".pairline").first().waitFor();
  assert(await page.locator(".tabs.sub").isHidden());
  assert(
    await page
      .locator(".sample .scroll")
      .evaluateAll((tables) => tables.every((t) => t.scrollWidth <= t.clientWidth)),
  );
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  await page.goto(origin);
  await page.getByRole("button", { name: /Model trial/ }).click();
  await show("Valid configuration");
  await click("Start Experiment");
  await dialog.getByRole("checkbox").waitFor();
  assert(await dialog.getByRole("button", { name: "Start Experiment" }).isDisabled());
  await click("Cancel");
  await click("Menu");
  await click("Presets");
  await page.getByRole("button", { name: /^Models ·/ }).click();
  await show("Configured");
  await show("test-beta");
  for (const nav of ["Dashboard", "Experiment Setup", "Runs", "Presets"]) {
    await page.setViewportSize({ width: 360, height: 780 });
    await click("Menu");
    await click(nav);
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), nav);
  }
  // Check nested creation, isolation and recovery in a Chinese experiment draft.
  await page.setViewportSize({ width: 1366, height: 900 });
  await click("中文");
  await click("实验配置");
  await field("实验预设").selectOption("reflection-comparison-v1");
  await field("种子数").fill("13");
  const drawerName = dialog.getByLabel("名称", { exact: true });
  await click("复制调整场景");
  assert.match(await drawerName.inputValue(), /副本$/);
  await drawerName.fill("中文场景");
  await page.screenshot({ path: join(cache, "drawer-zh.png") });
  await click("保存并使用");
  await dialog.waitFor({ state: "hidden" });
  const scenario = await field("场景").inputValue();
  assert.match(scenario, /^scenario-[0-9a-f-]{36}$/);
  await click("复制调整场景");
  await drawerName.fill("中文场景");
  await click("保存并使用");
  await dialog.waitFor({ state: "hidden" });
  const second = await field("场景").inputValue();
  assert.notEqual(second, scenario);
  assert.equal(
    await field("场景")
      .locator("option")
      .filter({ hasText: /中文场景 · [a-f0-9]{8}/ })
      .count(),
    2,
  );
  await click("新建评价方案");
  await drawerName.fill("评价副本");
  await click("保存并使用");
  await dialog.waitFor({ state: "hidden" });
  assert.match(await field("评价方案").inputValue(), /^evaluation-/);
  await click("复制调整A 组 策略");
  await drawerName.fill("策略一");
  await click("保存并使用");
  await dialog.waitFor({ state: "hidden" });
  assert.match(await field("A 组 策略").inputValue(), /^harness-/);
  assert.equal(await field("B 组 策略").inputValue(), "reflective-v1");
  await click("新建共享模型");
  await drawerName.fill("共享测试");
  await dialog.getByLabel("供应商模型 ID").fill("shared");
  await click("保存并使用");
  await dialog.waitFor({ state: "hidden" });
  const modelId = await field("共享模型").inputValue();
  assert.match(modelId, /^model-/);
  await page.locator(".group .spec strong").filter({ hasText: "共享测试" }).nth(1).waitFor();
  assert.equal(await field("种子数").inputValue(), "13");
  page.once("dialog", (d) => d.dismiss());
  await field("实验预设").selectOption("self-play-v1");
  assert.equal(await field("实验预设").inputValue(), "reflection-comparison-v1");
  await page.reload();
  await page.locator(".readiness .flag").waitFor();
  assert.equal(await field("共享模型").inputValue(), modelId);
  await image("setup-zh");
  await page.getByRole("button", { name: /更改执行方式/ }).click();
  assert(await field("执行方式").evaluate((el) => document.activeElement === el));
  assert.equal(await field("执行方式").inputValue(), "mock");
  await page.evaluate(() => window.scrollTo(0, 0));
  await page.setViewportSize({ width: 360, height: 780 });
  await image("mobile-setup-zh");
  await click("复制调整共享模型");
  await drawerName.fill("不应保存");
  await page.screenshot({ path: join(cache, "mobile-drawer-zh.png") });
  assert(await dialog.evaluate((el) => el.offsetWidth === innerWidth && el.scrollWidth <= innerWidth));
  page.once("dialog", (d) => d.dismiss());
  await page.keyboard.press("Escape");
  assert(await dialog.isVisible());
  page.once("dialog", (d) => d.accept());
  await click("取消");
  await dialog.waitFor({ state: "hidden" });
  assert.equal(await field("共享模型").inputValue(), modelId);
  assert.equal(await field("种子数").inputValue(), "13");
  await page.setViewportSize({ width: 1366, height: 900 });
  await page.goto(origin + "/#presets/scenarios");
  await page
    .locator(".list button")
    .filter({ hasText: second.slice(-8) })
    .click();
  await click("编辑");
  await drawerName.fill("中文场景改名");
  await click("保存预设");
  await show("中文场景改名");
  await page.getByText("技术详情", { exact: true }).click();
  const edited = JSON.parse(await page.locator(".library pre").innerText());
  assert.equal(edited.id, second);
  assert.equal(edited.version, 2);
  assert.equal(edited.name, "中文场景改名");
  await click("实验配置");
  assert.equal(await field("场景").inputValue(), second);
  await click("另存为");
  await drawerName.fill("实验甲");
  await click("保存副本");
  await dialog.waitFor({ state: "hidden" });
  const savedId = await field("实验预设").inputValue();
  assert.match(savedId, /^experiment-/);
  const stored = JSON.parse(readFileSync(join(root, "presets", "experiments", savedId + ".json"), "utf8"));
  assert.equal(stored.groupA.modelPresetId, modelId);
  assert.equal(stored.groupB.modelPresetId, modelId);
  assert.equal(stored.scenarioPresetId, second);
  for (const f of readdirSync("dist/assets"))
    assert(!readFileSync(join("dist/assets", f), "utf8").includes(marker));
  assert.deepEqual(errors, []);
  console.log(
    "Browser checks passed · Chromium · CRUD / compare / pause / restart / resume / usage / isolation",
  );
} catch (error) {
  console.error(errors);
  console.error(
    (
      await browser
        ?.contexts()[0]
        ?.pages()[0]
        ?.locator("body")
        .innerText({ timeout: 1000 })
        .catch(() => "")
    )?.slice(0, 1200),
  );
  throw error;
} finally {
  await browser?.close();
  await server?.close();
  if (root.startsWith(join(cache, "browser-"))) rmSync(root, { recursive: true, force: true });
}
