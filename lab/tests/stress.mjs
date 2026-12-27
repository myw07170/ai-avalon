// Run the built service and inspect the isolated database only after the owner closes it.
import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, statSync, cpSync, mkdirSync, readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { chromium } from "@playwright/test";
import { start } from "../.cache/api/start.mjs";

const port = 5189;
const origin = "http://127.0.0.1:" + port;
const root = mkdtempSync(resolve(".cache", "stress-"));
let server;
async function request(path, body) {
  const r = await fetch(origin + "/api/" + path, {
    method: body ? "POST" : "GET",
    headers: { origin, "x-avalon-lab": "1", "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  assert(r.ok, path + " " + r.status);
  return r.json();
}
try {
  server = await start({ root, envFile: join(root, "none"), port });
  const { catalog } = await request("catalog");
  const experiment = {
    ...catalog.experiments.find((e) => e.id === "reflection-comparison-v1"),
    seedCount: 100,
    concurrency: 4,
    executionMode: "mock",
    researchQuestion: "Can the evaluation pipeline reproduce a 100-seed faction swap offline?",
    hypothesis: "The exported records reproduce the database evaluation exactly.",
  };
  const { token } = await request("runs/prepare", { operation: "start", experiment });
  const { runId } = await request("runs", { token, acceptCharges: false });
  const base = "runs/" + runId;
  let p,
    peak = 0;
  const end = Date.now() + 300000;
  do {
    assert(Date.now() < end, "stress test timeout");
    await delay(100);
    p = await request(base + "/progress");
    peak = Math.max(peak, p.running);
    assert(p.running <= 4 && p.reserved === 0);
  } while (p.status === "running");
  assert.equal(p.status, "completed");
  assert.equal(p.completed, 200);
  assert.equal(p.completedPairs, 100);
  let peakRSS = 0,
    maxResponseMs = 0;
  async function wait(path) {
    const start = Date.now();
    for (;;) {
      const before = Date.now();
      const job = await request(path);
      maxResponseMs = Math.max(maxResponseMs, Date.now() - before);
      peakRSS = Math.max(peakRSS, process.memoryUsage().rss);
      assert.notEqual(job.status, "failed", JSON.stringify(job));
      if (job.status === "ready") return [job, Date.now() - start];
      assert(Date.now() < end, "evaluation/export timeout");
      await delay(30);
    }
  }
  const [job, evaluationMs] = await wait(base + "/evaluation");
  assert.equal(job.result.effect.sampleSize, 100);
  assert.equal(job.result.quality.valid, 200);
  assert.equal((await request(base + "/evaluation/pairs?limit=10")).nextCursor, 10);
  assert.equal((await request(base + "/evaluation/quality")).paired, 100);
  assert.equal((await request(base + "/evaluation/observations")).length, 3);
  {
  const pageStarted=performance.now();
  const library=await request("game-library?page=9");
  assert.equal(library.total,200);
  assert.equal(library.items.length,20);
  console.log("Library page ms",Math.round(performance.now()-pageStarted));
  const selection=await request("game-library/select",{execution:"mock"});
  assert.equal(selection.total,200);
  const marked=await request("game-library/batch",{selection:{token:selection.token,exclude:[selection.ids[0]]},op:"edit",annotations:{favorite:true}});
  assert.equal(marked.updated,199);
  assert.equal((await request("game-library?favorite=1")).total,199);
  }
  const { exportId } = await request("exports", {
    format: "bundle",
    language: "zh",
    runIds: [runId],
    baselineRunId: runId,
  });
  const [out, exportMs] = await wait("exports/" + exportId);
  const dir = join(root, "exports", exportId);
  const offline = join(root, "isolated");
  mkdirSync(offline);
  if (process.platform === "win32")
    execFileSync("tar.exe", ["-xf", join(dir, "research.zip"), "-C", offline], { windowsHide: true });
  else execFileSync("unzip", ["-q", join(dir, "research.zip"), "-d", offline]);
  const startVerify = Date.now();
  const actual = JSON.parse(
    execFileSync(process.execPath, ["recalculate.mjs", "records.jsonl"], {
      cwd: offline,
      windowsHide: true,
      encoding: "utf8",
    }),
  );
  const { generatedAt, ...expected } = job.result;
  assert.deepEqual(actual, [expected]);
  for (const lang of ["zh", "en"])
    for (const ext of ["html", "md"]) {
      const body = readFileSync(join(offline, "report-" + lang + "." + ext), "utf8");
      assert(body.includes(runId) && body.includes("G01") && body.includes("E06"));
      if (ext === "html") assert(body.includes("<svg") && !body.includes("<script"));
    }
  console.log(
    JSON.stringify({
      evaluationMs,
      exportMs,
      verifyMs: Date.now() - startVerify,
      peakRSS,
      maxResponseMs,
      files: out.files.length,
      zipBytes: statSync(join(dir, "research.zip")).size,
      jsonlBytes: statSync(join(dir, "records.jsonl")).size,
      effect: expected.effect,
    }),
  );
  // Exercise the same large dataset in the actual Web UI, including the last pages.
  const browser = await chromium.launch({ channel: "chromium" });
  try {
    const page = await browser.newPage({ locale: "zh-CN", viewport: { width: 1440, height: 960 } });
    const cache = resolve(".cache", "phase-4b");
    mkdirSync(cache, { recursive: true });
    for (const name of ["research.zip", "report-zh.html", "report-en.html", "manifest.json"])
      cpSync(join(dir, name), join(cache, name));
    const errors = [];
    page.on("pageerror", (e) => errors.push(e.message));
    await page.goto(origin + "/#game-library");
    await page.locator(".gameRow").first().waitFor();
    assert.equal(await page.locator(".gameRow").count(),20);
    await page.getByRole("button",{name:"全选筛选结果"}).click();
    await page.getByText("已选择 · 200").waitFor();
    await page.getByRole("button",{name:"下一页"}).click();
    await page.locator(".gameRow input").first().uncheck();
    await page.getByText("已选择 · 199").waitFor();
    await page.getByRole("button",{name:"上一页"}).click();
    await page.waitForFunction(()=>document.querySelectorAll(".gameRow input:checked").length===20);
    await page.goto(origin + "/#" + base + "/results?view=2");
    await page.locator(".pairline").first().waitFor();
    assert.equal(await page.locator(".pairline").count(), 12);
    await page.screenshot({ path: join(cache, "stress-pairs.png"), fullPage: true });
    await page.getByRole("button", { name: "下一页" }).click();
    await page.getByText("种子 1012", { exact: true }).waitFor();
    await page.goto(origin + "/#" + base + "/results?view=2&page=8");
    await page.getByText("种子 1099", { exact: true }).waitFor();
    assert.equal(await page.locator(".pairline").count(), 4);
    await page.goto(origin + "/#" + base + "/games?page=9");
    await page.getByText("game-1099-2", { exact: false }).first().waitFor();
    assert.equal(await page.locator("tbody tr").count(), 20);
    await page.screenshot({ path: join(cache, "stress-games.png"), fullPage: true });
    await page.getByLabel("种子", { exact: true }).fill("1099");
    await page.waitForFunction(() => document.querySelectorAll("tbody tr").length === 2);
    await page.goto(origin + "/#" + base + "/results");
    await page.getByText("平衡胜率差 · A − B", { exact: true }).waitFor();
    assert.equal(await page.locator(".measure").count(), 3);
    await page.screenshot({ path: join(cache, "stress-overview.png"), fullPage: true });
    await page.goto(origin + "/#" + base + "/export");
    await page.getByRole("button", { name: "生成导出文件" }).click();
    await page.getByRole("button", { name: /research.zip/ }).waitFor({ timeout: 60000 });
    assert.deepEqual(errors, []);
  } finally {
    await browser.close();
  }
  const ids = new Set();
  let cursor = 0;
  do {
    const page = await request(base + "/games?limit=17&cursor=" + cursor);
    for (const game of page.items) ids.add(game.gameId);
    cursor = page.nextCursor;
  } while (cursor !== null);
  assert.equal(ids.size, 200);
  const game = await request(base + "/games/game-1000-1");
  assert.equal(game.players.length, 5);
  assert.equal((await request(base + "/pairs/" + game.pairId)).openingValid, true);
  const attempt = (await request(base + "/attempts?gameId=" + game.gameId)).items[0];
  const query = "?gameAttemptId=" + attempt.gameAttemptId;
  const d = (await request(base + "/decisions" + query)).items[0];
  assert.equal((await request(base + "/telemetry?decisionId=" + d.decisionId)).items[0].commitIndex, 0);
  assert.equal((await request(base + "/gameEvents" + query)).items[0].event.kind, "GAME_STARTED");
  assert.equal((await request(base + "/events")).items[0].status, "planned");
  const usage = (await request("usage")).rows[0];
  assert.equal(usage.completed, 200);
  assert.equal(usage.gameAttempts, 200);
  assert.equal(usage.calls, 0);
  const result = await request(base + "/results");
  const second = { ...catalog.experiments[0], executionMode: "mock", seedCount: 1 };
  const draft = await request("runs/prepare", { operation: "start", experiment: second });
  const other = await request("runs", { token: draft.token, acceptCharges: false });
  const [secondJob] = await wait("runs/" + other.runId + "/evaluation");
  const selection = { runIds: [other.runId, runId], baselineRunId: runId };
  const comparison = await request("evaluations/compare", selection);
  assert(comparison.comparisons[0].warnings.includes("mode"));
  for (const format of ["markdown", "jsonl"]) {
    const exportJob = await request("exports", { ...selection, format, language: "en" });
    const [ready] = await wait("exports/" + exportJob.exportId);
    const directory = join(root, "exports", ready.exportId);
    if (format === "markdown") {
      const body = readFileSync(join(directory, "report-en.md"), "utf8");
      assert(body.includes("Cross-run comparison") && body.includes(runId) && body.includes(other.runId));
    } else {
      const output = JSON.parse(
        execFileSync(process.execPath, ["recalculate.mjs", "records.jsonl"], {
          cwd: directory,
          windowsHide: true,
          encoding: "utf8",
        }),
      );
      const { generatedAt: time, ...single } = secondJob.result;
      assert.deepEqual(output, [single, expected]);
    }
  }
  const denied = await fetch(origin + "/api/exports/" + exportId + "/files/" + out.files[0].fileId);
  assert.equal(denied.status, 403);
  console.log("Cross-run markdown, JSONL, independent verification and download isolation passed.");
  await server.close();
  server = undefined;
  const path = join(root, "runs", "lab.sqlite");
  const db = new DatabaseSync(path, { readOnly: true });
  try {
    const n = (sql) => db.prepare(sql).get(runId).n;
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check, "ok");
    assert.equal(db.prepare("PRAGMA foreign_key_check").get(), undefined);
    assert.equal(n("SELECT count(*) n FROM players WHERE runId=?"), 1000);
    assert.equal(db.prepare("SELECT count(*) n FROM players WHERE runId=?").get(other.runId).n, 5);
    assert.equal(n("SELECT count(*) n FROM pairs WHERE runId=? AND openingValid=1"), 100);
    assert.equal(n("SELECT count(*) n FROM decisions WHERE ownerRunId=? AND commitIndex IS NULL"), 0);
    const observations =
      "SELECT count(*) n FROM harness_observations JOIN decisions USING(decisionId) WHERE ownerRunId=?";
    assert.equal(n(observations), result.decisions);
    const measured = n(observations + " AND history IS NOT NULL AND memory IS NOT NULL");
    assert.equal(measured, result.decisions - result.auto);
    console.log(
      JSON.stringify({
        games: p.completed,
        pairs: p.completedPairs,
        elapsedMs: p.elapsedMs,
        peak,
        bytes: statSync(path).size,
        decisions: result.decisions,
        auto: result.auto,
        measured,
        calls: p.calls,
      }),
    );
  } finally {
    db.close();
  }
  if (process.argv.includes("--keep-export")) {
    const destination = resolve("../lab-data/exports", exportId);
    cpSync(dir, destination, { recursive: true, force: false, errorOnExist: true });
    console.log("Sample", destination);
  }
} finally {
  await server?.close();
  rmSync(root, { recursive: true, force: true });
}
