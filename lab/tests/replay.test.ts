import { describe, it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { builtins } from "../config/builtins";
import { Manager } from "../server/manager";
import { providerContext } from "../server/providers";
import { libraryPage } from "../server/library-index";
import { filters, scenarios } from "../core/replay";
import { deleteRun, impact } from "../server/lifecycle";
import { evaluateReplay } from "../core/replay-evaluation";
import { adapters, unknownSeats } from "../core/scenarios";
import { observation } from "../server/replay-data";
const roots: string[] = [];
let m: Manager;
function start() {
  const root = mkdtempSync(join(tmpdir(), "avalon-replay-"));
  roots.push(root);
  m = new Manager(
    root,
    () => builtins,
    providerContext(join(root, "none")),
    () => {
      throw Error("Network disabled");
    },
  );
  return root;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await m?.close();
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
async function make(detailed: boolean) {
  const experiment = {
    ...builtins.experiments[0]!,
    groupA: { harnessPresetId: "reflective-v1", modelPresetId: "mock-v1" },
    seedStart: 42,
    seedCount: detailed ? 1 : 6,
    traceDetailLevel: detailed ? "detailed" : "basic",
  };
  const { token } = m.prepare({ operation: "start", experiment });
  const { runId } = m.launch({ token, acceptCharges: false }, "start");
  await m.idle();
  const ids = libraryPage(m.db, { runId }).items.map((g) => g.archiveId);
  const sets = m.replay.sets;
  const { id } = sets.scan({ selection: { ids } });
  while (!sets.pool(id).done) await yieldTurn();
  const filter = filters.parse({ strata: "scenario", limit: detailed ? 10 : 32 });
  const summary = sets.preview(id, filter, 0);
  expect(summary.summary.issues.invalid_history).toBeUndefined();
  if (!detailed) expect(Object.keys(summary.summary.usable).sort()).toEqual([...scenarios].sort());
  const d = sets.freeze({ scan: id, name: "Avalon · Offline 8", filter, frozen: true });
  return { runId, d };
}
describe("Decision Replay", () => {
  it("freezes engine-verified basic inputs, preserves versions after deletion, runs all adapters", async () => {
    start();
    const { runId, d } = await make(false);
    const r = m.replay;
    const pack = r.sets.pack(d.id);

    const before = r.sets.rows(d.id);
    expect(new Set(before.map((s) => s.scenario)).size).toBe(8);
    expect(before.every((x) => !x.private)).toBe(true);
    expect(() => r.sets.import(pack.replace("Offline", "Edited"))).toThrow();
    const imported = r.sets.import(pack);
    expect(
      r.sets
        .rows(imported.id)
        .map((x) => x.key)
        .sort(),
    ).toEqual(before.map((x) => x.key).sort());
    deleteRun(roots[0]!, m, runId, false, impact(m, runId).confirmation);
    expect(r.sets.details(d.id, before[0]!.key).linked).toBe(false);
    const exp = { ...r.presets().defaults, dataset: d.id, repeats: { belief: 2 } };
    const { token } = r.prepare({ experiment: exp });
    const { id } = r.launch({ token, acceptCharges: false });
    expect(r.launch({ token, acceptCharges: false }).id).toBe(id);
    await m.idle();
    expect(r.progress(id)).toMatchObject({ status: "completed", reserved: 0, failed: 0 });
    const result = r.results(id).evaluation;
    expect(result.rows.length).toBe(16);
    expect(result.total.calls).toBe(0);
    expect(result).toEqual(evaluateReplay(r.study(id)));
    expect(libraryPage(m.db, {}).total).toBe(0);
    expect(() => r.sets.update({ id: d.id, op: "delete" })).toThrow();
  }, 60000);
  it("enforces frozen compatibility and independent replay memory, pause and resume", async () => {
    start();
    const { d } = await make(true);
    const r = m.replay;
    expect(r.sets.rows(d.id).every((s) => s.private)).toBe(true);
    expect(r.sets.import(r.sets.pack(d.id)).hash).toBe(d.hash);
    const e = {
      ...r.presets().defaults,
      dataset: d.id,
      groups: ["memory-v1", "reflective-v1"].map((harnessPresetId) => ({
        harnessPresetId,
        modelPresetId: "mock-v1",
      })),
    };
    expect(() => r.prepare({ experiment: e })).toThrow(/Incompatible/);
    const { token } = r.prepare({ experiment: { ...e, mode: "reconstructed" } });
    const { id } = r.launch({ token, acceptCharges: false });
    r.control(id, "pause");
    await m.idle();
    expect(r.progress(id).status).toBe("paused");
    const resume = r.prepare({ operation: "resume", sourceId: id });
    r.launch({ token: resume.token, acceptCharges: false });
    await m.idle();
    expect(r.progress(id)).toMatchObject({ status: "completed", failed: 0 });
    expect(r.study(id).steps.some((x) => x.phase === "rebuild")).toBe(true);
  }, 60000);
  it("scores probabilities, corrections and abstentions", () => {
    expect(
      adapters.belief.score({ labels: [0, 1] }, [
        [1, 0],
        [0, 1],
      ]),
    ).toMatchObject({ improvement: 1, corrected: 1, introduced: null });
    expect(adapters.evil.score({ labels: [1, 0] }, [[0.5, 0.5]])).toMatchObject({
      topK: 1,
      brier: 0.25,
      accuracy: 0.5,
    });
    expect(() => adapters.percival.parse!({ id: "", targets: [1, 2] }, { p: [0.1, 0.2] })).toThrow();
  });
});

import example from "../config/replay-example.jsonl?raw";
import { replayFiles, decodeReplay } from "../server/replay-export";
import type { FetchFn } from "@/lib/ai/client";

import { execFileSync } from "node:child_process";
function localProvider(transport: FetchFn) {
  const root = mkdtempSync(join(tmpdir(), "avalon-provider-"));
  roots.push(root);
  const catalog = structuredClone(builtins);
  catalog.models.push({
    ...catalog.models[0]!,
    id: "sim",
    providerProfileId: "qwen-plan",
    model: "sim",
    maxRetries: 1,
    enableThinking: true,
    thinkingBudget: 1024,
  });
  const env = join(root, "sim.env");
  writeFileSync(env, "LAB_QWEN_API_KEY=secret-lab-simulator\nLAB_QWEN_BASE_URL=https://example.invalid/v1");
  m = new Manager(root, () => catalog, providerContext(env), transport);
  const r = m.replay;
  const d = r.sets.import(example);
  return {
    ...r.presets().defaults,
    dataset: d.id,
    executionMode: "remote",
    groups: ["baseline-v1", "context-v1"].map((harnessPresetId) => ({
      harnessPresetId,
      modelPresetId: "sim",
    })),
    filter: { scenarios: ["vote"], limit: 1 },
    requestConcurrency: 1,
    repeats: { vote: 2 },
  };
}
const response = (value: unknown, usage = true) =>
  Response.json({
    choices: [{ message: { content: JSON.stringify(value) } }],
    usage: usage ? { prompt_tokens: 6, completion_tokens: 2 } : undefined,
  });
it("meters local simulated calls, blocks unconfirmed sends, retries invalid outputs, and reproduces exports", async () => {
  const prompts: string[] = [];
  let active = 0,
    max = 0;
  const e = localProvider(async (_, init) => {
    const body = JSON.parse(String(init.body));
    prompts.push(body.messages[0].content);
    active++;
    max = Math.max(active, max);
    await yieldTurn();
    active--;
    return response(prompts.length === 1 ? { bad: true } : { p: [0.4] }, prompts.length !== 2);
  });
  const r = m.replay;
  const { token } = r.prepare({ experiment: e });
  expect(prompts).toHaveLength(0);
  expect(() => r.launch({ token, acceptCharges: false })).toThrow();
  const { id } = r.launch({ token, acceptCharges: true });
  await m.idle();
  expect(r.progress(id)).toMatchObject({ status: "completed", reserved: 5, failed: 0 });
  expect(max).toBe(1);
  const { evaluation: a } = r.results(id);
  expect(a.total).toMatchObject({ calls: 5, retries: 1, total: { value: 32, known: 4 } });
  expect(prompts.join("")).not.toMatch(
    /groundTruth|sourceId|gameAttemptId|pending\.votes|secret-lab-simulator|example\.invalid/,
  );
  const files = replayFiles(r.study(id), false);
  expect(decodeReplay(files["records.jsonl"].trim().split("\n"))).toEqual(a);
  expect(JSON.stringify(files)).not.toMatch(
    /secret-lab-simulator|example\.invalid|privateState|reasoning_content/,
  );
  const script = ".cache/offline/recalculate.mjs";
  if (process.env.REPLAY_OFFLINE === "1") {
    const f = join(roots[0]!, "records.jsonl");
    writeFileSync(f, files["records.jsonl"]);
    writeFileSync(join(roots[0]!, "evaluations.json"), files["evaluations.json"]);
    expect(JSON.parse(execFileSync(process.execPath, [script, f], { encoding: "utf8" }))).toEqual(a);
  }
}, 30000);
it("keeps pre-tests blind, reads settled evidence only for post-tests and ignores pre-test outputs", async () => {
  const messages: string[] = [];
  const e = localProvider(async (_, init) => {
    const text = JSON.parse(String(init.body)).messages[0].content as string;
    messages.push(text);
    const n =
      text
        .match(/阵营|坏方的概率 ([0-9, ]+)/g)
        ?.at(-1)
        ?.split(",").length ?? 0;
    return response({ p: Array(n).fill(0.123456789) });
  });
  const r = m.replay;
  const source = r.sets.source.bind(r.sets);
  vi.spyOn(r.sets, "source").mockImplementation((id, a) => {
    const src = source(id, a);
    src.source.archive.review.timeline.at(-1)!.content = "LATE_EVENT_SENTINEL";
    Object.assign(src.source.archive.groundTruth, { marker: "ROLE_SENTINEL" });
    src.source.private.other = {
      before: { beliefs: { playerBeliefs: [], currentStrategy: "OTHER_PRIVATE_SENTINEL" }, recent: [] },
      context: null,
    };
    return src;
  });
  const { token } = r.prepare({
    experiment: { ...e, filter: { scenarios: ["belief"], limit: 1 }, concurrency: 1 },
  });
  const { id } = r.launch({ token, acceptCharges: true });
  await m.idle();
  expect(r.progress(id).failed).toBe(0);
  expect(messages.length).toBe(4);
  for (const [i, text] of messages.entries()) {
    expect(text.includes("刚公布的结果")).toBe(i % 2 === 1);
    expect(text).not.toMatch(/0\.123456789|SENTINEL/);
  }
});
it("exhausts the request budget without retrying paid work", async () => {
  let calls = 0;
  const e = localProvider(async () => {
    calls++;
    return response({ p: [0.7] });
  });
  const r = m.replay;
  const { token } = r.prepare({ experiment: { ...e, maxApiCalls: 1 } });
  const { id } = r.launch({ token, acceptCharges: true });
  await m.idle();
  expect(calls).toBe(1);
  expect(r.progress(id)).toMatchObject({ status: "failed", reason: "budget_exhausted", reserved: 1 });
});
it("reconstructs only prior fixed actions, shares no pretest answer, cancels in flight", async () => {
  let sent = 0;
  const e = localProvider(async (_, init) => {
    sent++;
    if (sent === 1) return response({ note: "test", memoryUpdate: { playerBeliefs: [] } });
    return new Promise<Response>((_, reject) =>
      init.signal!.addEventListener("abort", () => reject(Error("aborted"))),
    );
  });
  const r = m.replay;
  const { token } = r.prepare({
    experiment: {
      ...e,
      groups: e.groups.map((g) => ({ ...g, harnessPresetId: "memory-v1" })),
      mode: "reconstructed",
    },
  });
  const { id } = r.launch({ token, acceptCharges: true });
  while (sent < 2 && r.active) await yieldTurn();
  r.control(id, "cancel");
  await m.idle();
  expect(r.progress(id)).toMatchObject({ status: "cancelled" });
  expect(r.study(id).steps.some((s) => s.phase === "rebuild")).toBe(true);
  expect(example).not.toContain("secret-lab-simulator");
});

it("restarts interrupted work without replaying completed trials and rechecks the frozen build", async () => {
  const root = start();
  const d = m.replay.sets.import(example);
  const { token } = m.replay.prepare({
    experiment: { ...m.replay.presets().defaults, concurrency: 1, repeats: { vote: 3 } },
  });
  const { id } = m.replay.launch({ token, acceptCharges: false });
  while (m.replay.active && !m.replay.progress(id).finished) await yieldTurn();
  await m.close();
  m = new Manager(
    root,
    () => builtins,
    providerContext(join(root, "none")),
    () => {
      throw Error("Offline");
    },
  );
  expect(m.replay.progress(id).status).toBe("interrupted");
  const previous = m.replay.study(id).steps.map((x) => x.id);
  expect(previous.length).toBeGreaterThan(0);
  const resume = m.replay.prepare({ operation: "resume", sourceId: id });
  expect(resume.snapshot.datasetHash).toBe(d.hash);
  m.replay.launch({ token: resume.token, acceptCharges: false });
  await m.idle();
  const study = m.replay.study(id);
  expect(study.status).toBe("completed");
  expect(study.steps.slice(0, previous.length).map((x) => x.id)).toEqual(previous);
  expect(study.steps.filter((x) => x.phase !== "post").length).toBe(study.trials.length);
  const rerun = m.replay.prepare({ operation: "rerun", sourceId: id });
  const child = m.replay.launch({ token: rerun.token, acceptCharges: false });
  await m.idle();
  expect(m.replay.study(child.id).trials).toEqual(study.trials);
}, 30000);
it("splits English seven-seat sources by game, deduplicates and validates private-free inputs", async () => {
  start();
  const experiment = {
    ...builtins.experiments[0]!,
    scenarioPresetId: "standard-7p-en-v1",
    seedStart: 50,
    seedCount: 3,
  };
  const { token } = m.prepare({ operation: "start", experiment });
  const { runId } = m.launch({ token, acceptCharges: false }, "start");
  await m.idle();
  const ids = libraryPage(m.db, { runId }).items.map((g) => g.archiveId);
  const sets = m.replay.sets;
  const { id } = sets.scan({ selection: { ids: [...ids, ...ids] } });
  while (!sets.pool(id).done) await yieldTurn();
  const filter = filters.parse({ locale: "en", players: 7, perGame: 6, strata: "both" });
  const d = sets.freeze({ scan: id, name: "EN", filter, frozen: true });
  const rows = sets.rows(d.id);
  expect(rows).toHaveLength(18);
  expect(new Set(rows.map((s) => s.split)).size).toBe(3);
  expect(new Set(rows.map((s) => s.key)).size).toBe(18);
  for (const game of ids) {
    const own = rows.filter((s) => s.archiveId === game);
    expect(new Set(own.map((s) => s.split)).size).toBe(1);
    for (const x of Object.values(sets.source(d.id, game).inputs)) {
      expect(x.locale).toBe("en");
      expect(x.view.reveal).toBeNull();
      expect(x.view.missionHistory.some((m) => "cards" in m)).toBe(false);
      if (x.kind === "VOTE") expect(x.view.progress.submitted).toBe(0);
    }
  }
}, 30000);

it("charges once per group for shared reconstruction and separately per repeat when requested", async () => {
  const bodies: string[] = [];
  const input = localProvider(async (_, init) => {
    const prompt = JSON.parse(String(init.body)).messages[0].content as string;
    bodies.push(prompt);
    return response(
      prompt.includes("本人已执行此动作")
        ? { note: "OBSERVED", memoryUpdate: { playerBeliefs: [] } }
        : { p: [0.5] },
    );
  });
  const r = m.replay;
  const groups = ["memory-v1", "reflective-v1"].map((harnessPresetId) => ({
    harnessPresetId,
    modelPresetId: "sim",
  }));
  expect(() => r.prepare({ experiment: { ...input, groups: [groups[0], groups[0]] } })).toThrow(
    /compatible samples/,
  );
  const config = { ...input, groups, mode: "reconstructed" };
  let rebuilds = 0;
  for (const rebuildEach of [false, true]) {
    const x = r.prepare({ experiment: { ...config, rebuildEach } });
    const { id } = r.launch({ token: x.token, acceptCharges: true });
    await m.idle();
    const steps = r.study(id).steps;
    const cost = steps.filter((step) => step.phase === "rebuild").length;
    expect(cost).toBeGreaterThan(0);
    expect(r.progress(id)).toMatchObject({ status: "completed", failed: 0, reserved: x.stats.expectedCalls });
    expect(steps.filter((step) => step.phase === "probe")).toHaveLength(4);
    if (rebuildEach) expect(cost).toBe(2 * rebuilds);
    else rebuilds = cost;
  }
  expect(bodies.every((x) => !x.includes("ROLE_SENTINEL"))).toBe(true);
}, 30000);
it("omits forced votes and known factions and accepts only legal probe answers", () => {
  start();
  const d = m.replay.sets.import(example);
  const r = m.replay.sets;
  const id = r.rows(d.id)[0]!.archiveId;
  const { frames } = r.source(d.id, id);
  const f = frames.find((x) => x.decision.kind === "VOTE")!;
  const { view: v } = observation(f, "zh");
  const point = { v, kind: "VOTE" as const, zh: true, legalTargets: [] };
  expect(adapters.vote.extract(point, { evil: [], merlin: 1 })).toEqual([]);
  expect(adapters.vote.eligible({ ...point, v: { ...v, selfSubmitted: true } })).toBe(false);
  expect(
    unknownSeats({
      ...v,
      selfTeam: "GOOD",
      selfRole: "MERLIN",
      knowledge: [
        { kind: "IS_EVIL", playerId: 1 },
        { kind: "IS_EVIL", playerId: 2 },
      ],
      selfId: 0,
    }),
  ).toEqual([]);
  expect(() => adapters.vote.parse!({ id: "vote", targets: [1] }, { p: [1.001] })).toThrow();
  expect(() =>
    adapters.recall.parse!({ id: "team", targets: [], format: "team", size: 2 }, { a: [1, 1] }),
  ).toThrow();
});
