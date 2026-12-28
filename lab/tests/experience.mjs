import { execFileSync } from "node:child_process";
import { chromium } from "@playwright/test";
import { mkdtempSync, rmSync } from "node:fs";
import { resolve, join } from "node:path";
import assert from "node:assert/strict";
import { start } from "../.cache/api/start.mjs";
const root = mkdtempSync(resolve(".cache", "experience-")),
  port = 5196,
  origin = "http://127.0.0.1:" + port;
let browser, server;
async function api(path, data) {
  const r = await fetch(origin + "/api/" + path, {
    method: data ? "POST" : "GET",
    headers: { origin, "x-avalon-lab": "1", "content-type": "application/json" },
    body: JSON.stringify(data),
  });
  assert(r.ok, path);
  return r.json();
}
try {
  server = await start({ root, port, envFile: join(root, "none") });
  const { catalog } = await api("catalog");
  const { token } = await api("runs/prepare", {
    operation: "start",
    experiment: { ...catalog.experiments[0], seedCount: 1 },
  });
  const { runId } = await api("runs", { token, acceptCharges: false });
  browser = await chromium.launch({ channel: "chromium" });
  const page = await browser.newPage({ locale: "en-US", viewport: { width: 1380, height: 920 } });
  page.setDefaultTimeout(15000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(e.message));
  page.on("dialog", (d) => {
    if (d.type() === "prompt") void d.accept("E1");
    else {
      errors.push(d.message());
      void d.dismiss();
    }
  });
  const click = (name) => page.getByRole("button", { name, exact: true }).click();
  while ((await api("runs/" + runId + "/progress")).status === "running") await page.waitForTimeout(80);
  assert.deepEqual(await api("learning-jobs"), []);
  await page.goto(origin + "/#game-library");
  await page.locator(".gameRow input").first().check();
  await click("Generate Experience");
  await page.getByLabel("New library name").fill("Mock study");
  await click("Preview cost and samples");
  await click("Confirm learning");
  await click("Accept all pending");
  await page.getByText("accepted", { exact: true }).waitFor();
  await page.getByRole("link", { name: "Mock study", exact: true }).click();
  await click("Freeze snapshot");
  await page.getByRole("heading", { name: /E1/ }).waitFor();
  const books = await api("experience-libraries");
  const snap = books.find((x) => x.name === "E1");
  assert.equal(snap.games, 1);
  assert.equal(snap.total, 1);
  await click("Experiment Setup");
  await page.getByText("Experience comparison templates", { exact: true }).click();
  await page.locator(".xpTemplate select").nth(1).selectOption(snap.id);
  await click("Create and apply presets");
  await page.locator(".xpSummary").first().waitFor();
  const harnesses = (await api("catalog")).catalog.harnesses.filter((h) =>
    h.name.includes("Frozen Experience"),
  );
  assert.equal(harnesses.length, 2);
  assert.equal(harnesses.filter((h) => h.experience.use).length, 1);
  await page.goto(origin + "/#experience-libraries/" + snap.id);
  await page.setViewportSize({ width: 360, height: 800 });
  await page.getByRole("heading", { name: /E1/ }).waitFor();
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
  const enabled = harnesses.find((h) => h.experience.use);
  const preview = await api("runs/prepare", {
    operation: "start",
    experiment: {
      ...catalog.experiments[0],
      seedCount: 1,
      groupA: { ...catalog.experiments[0].groupA, harnessPresetId: enabled.id },
    },
  });
  const run = await api("runs", { token: preview.token, acceptCharges: false });
  const waitReady = async (path) => {
    for (let i = 0; i < 300; i++) {
      const job = await api(path);
      assert.notEqual(job.status, "failed", path);
      if (job.status === "ready") return job;
      await page.waitForTimeout(100);
    }
    throw Error("Waiting for " + path);
  };
  while ((await api("runs/" + run.runId + "/progress")).status === "running") await page.waitForTimeout(80);
  const { result } = await waitReady("runs/" + run.runId + "/evaluation");
  assert(result.experience[0].injected > 0);
  const { exportId } = await api("exports", {
    format: "bundle",
    language: "zh",
    runIds: [run.runId],
    baselineRunId: run.runId,
  });
  await waitReady("exports/" + exportId);
  const cwd = join(root, "exports", exportId);
  const offline = JSON.parse(
    execFileSync(process.execPath, ["recalculate.mjs", "records.jsonl"], {
      cwd,
      encoding: "utf8",
      windowsHide: true,
    }),
  );
  const { generatedAt, ...expected } = result;
  assert.deepEqual(offline, [expected]);
  assert.equal((await api("learning-jobs")).length, 1);
  assert.deepEqual(errors, []);
  console.log(
    "Manual learning · review · frozen snapshot · presets · mobile layout · frozen experience offline recomputation passed",
  );
} finally {
  await browser?.close();
  await server?.close();
  rmSync(root, { recursive: true, force: true });
}
