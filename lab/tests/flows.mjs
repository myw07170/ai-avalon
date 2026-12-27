import { chromium } from "@playwright/test";
import assert from "node:assert/strict";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { start } from "../.cache/api/start.mjs";
const cache = resolve(".cache", "phase-4b");
mkdirSync(cache, { recursive: true });
const root = mkdtempSync(join(cache, "flows-")),
  envFile = join(root, "test.env"),
  port = 5190;
const origin = "http://127.0.0.1:" + port,
  marker = "virtual-credential-browser-1218";
writeFileSync(envFile, "LAB_QWEN_API_KEY=" + marker + "\nLAB_QWEN_BASE_URL=https://sandbox.invalid/v1");
let browser,
  server,
  calls = 0;
const models = new Set(),
  errors = [],
  original = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://sandbox.invalid/")) throw Error("External HTTP disabled");
  const { model, enable_thinking, thinking_budget } = JSON.parse(init.body);
  if (
    enable_thinking !== (model === "virtual-beta") ||
    thinking_budget !== (model === "virtual-beta" ? 768 : undefined)
  )
    errors.push("thinking parameters");
  models.add(model);
  calls++;
  if (calls === 1) return new Response("{}", { status: 503 });
  await new Promise((resolve) => setImmediate(resolve));
  const content =
    calls <= 5
      ? "bad-json"
      : JSON.stringify({
          team: [1],
          statement: "Team proposal",
          content: "Public statement",
          approve: true,
          success: true,
          targetId: 1,
          reasoning: "private-test-value",
        });
  return Response.json({
    model,
    choices: [{ message: { content } }],
    usage: calls % 4 ? { prompt_tokens: 14, completion_tokens: 6 } : undefined,
  });
};
try {
  server = await start({ root, envFile, port });
  browser = await chromium.launch({ channel: "chromium" });
  const page = await browser.newPage({
    locale: "zh-CN",
    viewport: { width: 1440, height: 940 },
    reducedMotion: "reduce",
  });
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("response", async (r) => {
    if (
      r.url().includes("/api/") &&
      /virtual-credential-browser|private-test-value/.test(await r.text().catch(() => ""))
    )
      errors.push("private data");
  });
  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  const field = (name) => page.getByLabel(name, { exact: true });
  const shot = (name) => page.screenshot({ path: join(cache, name + ".png"), fullPage: true });
  const get = async (path) => {
    const response = await page.request.get(origin + "/api/" + path, { headers: { "x-avalon-lab": "1" } });
    assert.equal(response.status(), 200, path);
    return response.json();
  };
  await page.goto(origin);
  await page.getByText("快速开始", { exact: true }).waitFor();
  await click("English");
  await page.getByRole("button", { name: /Model Comparison Template/ }).click();
  const drawer = page.getByRole("dialog");
  const modelIds = [];
  for (const model of ["alpha", "beta"]) {
    await click("+ New model");
    await drawer.getByLabel("Name", { exact: true }).fill(model);
    await drawer.getByLabel("Provider model ID").fill("virtual-" + model);
    const thinking = field("Deep thinking"),
      budget = field("Thinking budget (tokens)");
    assert.equal(await thinking.isChecked(), false);
    assert(await budget.isDisabled());
    if (model === "beta") {
      await thinking.check();
      assert.equal(await budget.inputValue(), "1024");
      await budget.fill("768");
      await thinking.uncheck();
      assert(await budget.isDisabled());
      await thinking.check();
      assert.equal(await budget.inputValue(), "768");
    }
    await click("Save and use");
    await drawer.waitFor({ state: "hidden" });
    const chosen = await field(model === "alpha" ? "Group A model" : "Group B model").inputValue();
    assert.match(chosen, /^model-[0-9a-f-]{36}$/);
    modelIds.push(chosen);
  }
  await click("Preview Plan");
  await page.locator("article.preview").first().waitFor();
  assert.equal(calls, 0);
  page.once("dialog", (d) => d.accept());
  async function run(preset, remote) {
    await click("Dashboard");
    await page.getByRole("button", { name: preset }).click();
    await field("Seed count").fill("1");
    const level=field("Trace detail level");
    assert.equal(await level.inputValue(),"basic");
    if(remote)await level.selectOption("detailed");
    if (remote) {
      await field("Group A model").selectOption(modelIds[0]);
      await field("Group B model").selectOption(modelIds[1]);
      const limit = field("Request concurrency");
      assert.equal(await field("Game concurrency").inputValue(), "1");
      assert.equal(await limit.getAttribute("placeholder"), "Automatic · 5");
      await field("Players").selectOption("7");
      assert.equal(await limit.getAttribute("placeholder"), "Automatic · 7");
      await limit.fill("3");
      await field("Players").selectOption("5");
      assert.equal(await limit.inputValue(), "3");
    }
    await click("Preview Plan");
    await page.locator("article.preview").first().waitFor();
    assert.equal(calls, 0);
    await click("Start Experiment");
    const modal = page.getByRole("dialog");
    if (remote) {
      await modal.getByText("Detailed · includes private memory",{exact:true}).waitFor();
      await modal.getByText("Request concurrency", { exact: true }).waitFor();
      assert.match(await modal.innerText(), /Deep thinking On · 768 tokens/);
      await modal.getByRole("checkbox").check();
      assert.equal(calls, 0);
    }
    await modal.getByRole("button", { name: "Start Experiment" }).dblclick();
    await page.waitForURL(/runs\/.+\/monitor/);
    await page.locator(".heading .badge.ok").waitFor({ timeout: 90000 });
    const id = new URL(page.url()).hash.split("/")[1];
    await page.locator(".tabs a[href$=results]").click();
    await page.locator(".research").waitFor();
    const job = await get("runs/" + id + "/evaluation");
    assert.equal(job.result.quality.valid, remote ? 2 : 1);
    return id;
  }
  const one = await run(/Self-play Baseline/, false);
  page.once("dialog", (d) => d.accept());
  const two = await run(/Model Comparison Template/, true);
  assert.equal((await get("runs/" + two)).snapshot.experiment.requestConcurrency, 3);
  assert.equal((await get("game-library?mode=model_vs_model&execution=remote")).total,2);
  assert.equal((await get("game-library?mode=self_play&execution=mock")).total,1);
  assert.equal(models.size, 2);
  assert.equal((await get("runs")).total, 2);
  const summary = (await get("runs/" + two + "/evaluation")).result;
  assert(summary.quality.warnings.includes("partial_tokens"));
  assert.equal(summary.observations[0].resources.all.reserved, calls);
  assert(summary.metrics.some((m) => m.id === "R05" && m.value > 0));
  await click("中文");
  await click("效率");
  await shot("efficiency-zh");
  await click("可靠性");
  await shot("reliability-zh");
  await click("用量统计");
  await click("供应商");
  await page.getByText("qwen-plan", { exact: true }).first().waitFor();
  await shot("usage-zh");
  await click("模型");
  await page.getByText("virtual-alpha", { exact: true }).first().waitFor();
  await page.goto(origin + "/#compare?ids=" + one + "," + two + "&baseline=" + two);
  await page.getByText(/混合了 Mock/).waitFor();
  await page.getByText("模型请求并发数", { exact: true }).first().waitFor();
  await page.getByText("开启 · 768 tokens", { exact: true }).first().waitFor();
  await shot("compare-zh");
  await page.getByLabel("基准运行").selectOption(one);
  await page.reload();
  await page.getByText(/混合了 Mock/).waitFor();
  assert.equal(await page.getByLabel("基准运行").inputValue(), one);
  await click("实验总览");
  await page.locator(".runline").first().waitFor();
  await shot("dashboard-zh");
  for (const route of [
    "usage",
    "compare?ids=" + one + "," + two,
    "runs/" + two + "/games",
    "runs/" + two + "/games/game-1000-1",
    "runs/" + two + "/results?view=2",
    "runs/" + two + "/results?view=7",
    "runs/" + two + "/export",
    "runs/" + two + "/configuration",
  ]) {
    await page.setViewportSize({ width: 360, height: 780 });
    await page.goto(origin + "/#" + route);
    await page.locator("main section.panel").first().waitFor();
    if (route.endsWith("results?view=2")) {
      await page.locator(".pairline").first().waitFor();
      await shot("mobile-pairs-zh");
    }
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), route);
  }
  assert.deepEqual(errors, []);
  console.log(
    "UI modes verified · Self-play, virtual Model vs Model · Chinese locale, mixed comparison, budget and coverage",
    calls,
  );
} finally {
  globalThis.fetch = original;
  await browser?.close();
  await server?.close();
  rmSync(root, { recursive: true, force: true });
}
