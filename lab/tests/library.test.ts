import { exportGame, importGame } from "../server/exchange";
import { deleteRun, impact } from "../server/lifecycle";
import { it, expect, afterEach, beforeEach } from "vitest";
import { join } from "node:path";
import { randomUUID } from "node:crypto";
import { tmpdir } from "node:os";
import { existsSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { Manager } from "../server/manager";
import { providerContext } from "../server/providers";
import { builtins } from "../config/builtins";
import { backfill, libraryPage } from "../server/library-index";
import { digest } from "../server/snapshots";
import {
  readGameArchive,
  readDecisionSnapshot,
  libraryInspection,
  readPrivateState,
  readPlayerObservation,
  iterateLearningSources,
  runDecision,
  iterateDecisionScenarios,
} from "../server/archives";

let m: Manager, root: string;
function open() {
  return new Manager(
    root,
    () => builtins,
    providerContext(join(root, "none")),
    () => {
      throw Error("Network disabled");
    },
  );
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "avalon-archive-"));
  m = open();
});
afterEach(async () => {
  await m.close();
  rmSync(root, { recursive: true, force: true });
});
async function run(traceDetailLevel: "basic" | "detailed", index = 0) {
  const experiment = {
    ...builtins.experiments[index]!,
    seedCount: 1,
    traceDetailLevel,
    groupA: {
      ...builtins.experiments[index]!.groupA,
      ...(index === 0 ? { harnessPresetId: "reflective-v1" } : {}),
    },
  };
  const { token } = m.prepare({ operation: "start", experiment });
  const id = m.launch({ token, acceptCharges: false }, "start").runId;
  await m.idle();
  expect(m.get(id).status).toBe("completed");
  return libraryPage(m.db, { runId: id }).items[0]!.archiveId;
}
it("keeps actions, costs and batch views identical and private", async () => {
  const basic = await run("basic"),
    id = await run("detailed");
  const a = readGameArchive(m, id),
    b = readGameArchive(m, basic);
  expect(a.review.decisions.map((d) => [d.committedAction, d.profile])).toEqual(
    b.review.decisions.map((d) => [d.committedAction, d.profile]),
  );
  expect(libraryInspection(m, id).capabilities.contextReplay).toBe(a.review.decisions.length);
  expect(libraryInspection(m, basic).capabilities.contextReplay).toBe(0);
  const previous = new Map<number, unknown>();
  for (const d of a.review.decisions) {
    const t = readDecisionSnapshot(m, id, d.decisionId)!;
    expect(t.status).toBe("committed");
    expect(t.observation?.view.reveal).toBeNull();
    expect(t.observation?.view.selfId).toBe(d.playerId);
    if (d.kind === "VOTE" || d.kind === "MISSION_CARD")
      expect(t.observation?.view.progress.submitted).toBe(0);
    expect(t.observation?.view.missionHistory.every((r) => !("cards" in r))).toBe(true);
    if (d.auto) {
      expect(t.prompt).toBeNull();
      expect(t.response).toBeNull();
    } else expect(t.prompt?.simulated).toBe(true);
    if (previous.has(d.playerId)) expect(t.privateState?.before.beliefs).toEqual(previous.get(d.playerId));
    previous.set(d.playerId, t.privateState!.after!.beliefs);
  }
  const first = a.review.decisions[0]!;
  expect(() => readPrivateState(m, id, first.decisionId, 999)).toThrow();
  const observation = readPlayerObservation(m, id, first.decisionId, first.playerId);
  expect(Object.keys(observation!).sort()).toEqual(["legalActions", "locale", "persona", "view"]);
  expect([...iterateLearningSources(m, [id], "public")]).toEqual([
    expect.objectContaining({ archiveId: id, status: "not_started" }),
  ]);
  expect([...iterateDecisionScenarios(m, [id], "promptReplay")]).toHaveLength(
    a.review.decisions.filter((d) => !d.auto).length,
  );
}, 30000);
it("round-trips both scopes and keeps detached detailed games readable", async () => {
  const id = await run("detailed"),
    r = readGameArchive(m, id).source.runId;
  const review = JSON.parse(JSON.stringify(exportGame(m, id, false)));
  const detailed = JSON.parse(JSON.stringify(exportGame(m, id, true)));
  expect(review.snapshots).toHaveLength(0);
  m.db.write(
    "CREATE TRIGGER fail_write BEFORE INSERT ON game_archives BEGIN SELECT RAISE(ABORT,'archive failed'); END",
  );
  expect(() => deleteRun(root, m, r, true, impact(m, r).confirmation)).toThrow();
  expect(m.get(r).status).toBe("completed");
  expect(m.research.ready(r).quality.valid).toBe(1);
  m.db.write("DROP TRIGGER fail_write");
  deleteRun(root, m, r, true, impact(m, r).confirmation);
  expect(m.list(0).runs).toHaveLength(0);
  expect(libraryInspection(m, id).capabilities.contextReplay).toBeGreaterThan(0);
  await m.close();
  rmSync(root, { recursive: true, force: true });
  root = mkdtempSync(join(tmpdir(), "avalon-reimport-"));
  m = open();
  expect(importGame(m, review)).toBe("imported");
  expect(importGame(m, detailed)).toBe("upgraded");
  expect(importGame(m, detailed)).toBe("skipped");
  const { checksum: _, ...injected } = structuredClone(detailed);
  injected.snapshots[0].privateState.before.beliefs.currentStrategy = "future";
  expect(() => importGame(m, { ...injected, checksum: digest(injected) })).toThrow();
  const { checksum, ...bad } = structuredClone(detailed);
  bad.snapshots[0].observation.view.goodScore = 3;
  expect(() => importGame(m, { ...bad, checksum: digest(bad) })).toThrow();
  expect(checksum).not.toEqual(digest(bad));
  expect(m.db.all("PRAGMA foreign_key_check")).toEqual([]);
  expect(m.list(0).runs).toHaveLength(0);
  m.library.update({ op: "deleteArchive", confirm: true, selection: { ids: [id] } });
  expect(m.db.all("SELECT * FROM trace_blobs")).toHaveLength(0);
}, 30000);

it("isolates removals, survives backfill and removes only related exports and runs", async () => {
  const id = await run("basic"),
    runId = readGameArchive(m, id).source.runId;
  const { token } = m.prepare({ operation: "rerun", sourceId: runId });
  const child = m.launch({ token, acceptCharges: false }, "rerun", runId).runId;
  await m.idle();
  const opts = { format: "csv", runIds: [runId, child], baselineRunId: runId };
  const job = m.exports.create(opts);
  await m.exports.idle();
  expect(m.exports.get(job.exportId).status).toBe("ready");
  const selection = { ids: [id] },
    initial = m.research.ready(runId);
  m.library.update({ selection, op: "archive" });
  m.library.update({
    selection,
    op: "edit",
    annotations: { favorite: true, note: "review", tags: ["alpha"] },
  });
  m.library.update({ selection, op: "remove", confirm: true });
  expect(m.library.list({}).total).toBe(1);
  m.db.write("DELETE FROM export_runs");
  await m.close();
  m = open();
  await m.idle();
  backfill(m.db);
  expect(m.library.list({ removed: "1", tag: "alpha", favorite: "1", search: "review" }).total).toBe(1);
  m.library.update({ selection, op: "restore" });
  expect(m.research.ready(runId)).toEqual(initial);
  const info = impact(m, runId);
  expect(info.packages).toHaveLength(1);
  expect(() => deleteRun(root, m, runId, false, "wrong")).toThrow();
  expect(deleteRun(root, m, runId, false, info.confirmation).cleanupPending).toBe(0);
  expect(existsSync(join(root, "exports", job.exportId))).toBe(false);
  expect(m.get(child).sourceId).toBe(runId);
  expect(m.research.ready(child).quality.valid).toBe(1);
  expect(m.library.list({}).total).toBe(1);
  expect(m.db.all("PRAGMA foreign_key_check")).toEqual([]);
}, 30000);

it("resumes a pending export cleanup after a crash without deleting other files", async () => {
  const exportId = randomUUID(),
    dir = join(root, "exports", exportId);
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, "report-en.md"), "test");
  writeFileSync(join(root, "exports", "unmanaged.md"), "unrelated");
  const files = ["report-en.md", "manifest.json"].map((name) => ({ name, fileId: randomUUID(), bytes: 4 }));
  m.db.write("INSERT INTO cleanup_jobs VALUES(?,?)", exportId, JSON.stringify(files));
  await m.close();
  m = open();
  expect(existsSync(dir)).toBe(false);
  expect(existsSync(join(root, "exports", "unmanaged.md"))).toBe(true);
  expect(m.db.all("SELECT * FROM cleanup_jobs")).toHaveLength(0);
});

it("locks paired identities and snapshots while the other game can resume", async () => {
  const id = await run("detailed", 3),
    a = readGameArchive(m, id);
  const other = m.library.list({}).items.find((g) => g.archiveId !== id)!;
  m.db.write("UPDATE games SET status='interrupted' WHERE runId=? AND gameId=?", other.runId, other.gameId);
  expect(m.library.list({}).items.every((g) => g.locked)).toBe(true);
  expect(() => readDecisionSnapshot(m, id, a.review.decisions[0]!.decisionId)).toThrow();
  expect(() => exportGame(m, id, false)).toThrow();
  const first = a.review.decisions[0]!;
  expect(
    runDecision(m, a.source.runId, a.source.gameId, first.gameAttemptId, first.decisionId),
  ).toMatchObject({
    trace: null,
    decision: { playerId: null, kind: null, committedAction: null, memory: null, profile: null },
  });
  m.db.write("UPDATE games SET status='failed' WHERE runId=? AND gameId=?", other.runId, other.gameId);
  expect(readGameArchive(m, id)).toEqual(a);
}, 30000);

it("records only application payloads from a simulated provider including retries", async () => {
  await m.close();
  const key = "fake-credential-48";
  writeFileSync(
    join(root, "fake"),
    "LAB_QWEN_API_KEY=" + key + "\nLAB_QWEN_BASE_URL=https://example.invalid/v1",
  );
  const model = {
    ...builtins.models[0]!,
    id: "test",
    model: "virtual",
    providerProfileId: "qwen-plan" as const,
    maxRetries: 1,
  };
  let calls = 0;
  const requests: string[] = [];
  m = new Manager(
    root,
    () => ({ ...builtins, models: [model] }),
    providerContext(join(root, "fake")),
    async (_, init) => {
      calls++;
      requests.push(String(init.body));
      const req = JSON.parse(String(init.body));
      const content =
        req.messages.length === 1
          ? "invalid " + key
          : JSON.stringify({
              reasoning: "allowed",
              memoryUpdate: { currentStrategy: "review evidence" },
              statement: "proposal",
              team: [1, 2],
              content: "speech",
              approve: true,
              success: true,
              targetId: 1,
              debug: key,
            });
      return Response.json({
        choices: [{ message: { content, reasoning_content: "NEVER-STORE" } }],
        usage: { prompt_tokens: 11, completion_tokens: 2 },
      });
    },
  );
  const experiment = {
    ...builtins.experiments[0]!,
    seedCount: 1,
    traceDetailLevel: "detailed",
    executionMode: "remote",
    maxApiCalls: 1000,
    groupA: { modelPresetId: "test", harnessPresetId: "reflective-v1" },
  };
  const { token } = m.prepare({ operation: "start", experiment });
  const runId = m.launch({ token, acceptCharges: true }, "start").runId;
  await m.idle();
  expect(m.get(runId).status).toBe("completed");
  expect(calls).toBe(m.progress(runId).reserved);
  const id = m.library.list({}).items[0]!.archiveId;
  expect(m.library.list({ execution: "remote" }).total).toBe(1);
  const pack = exportGame(m, id, true);
  expect(importGame(m, JSON.parse(JSON.stringify(pack)))).toBe("skipped");
  expect(pack.snapshots[0]!.requests).toHaveLength(2);
  expect(
    pack.snapshots.some((t) => t.privateState?.after?.beliefs.currentStrategy === "review evidence"),
  ).toBe(true);
  expect(
    pack.snapshots.some((t) => t.privateState?.before.beliefs.currentStrategy === "review evidence"),
  ).toBe(true);
  expect(JSON.stringify(m.records(runId, "decisions"))).not.toContain("review evidence");
  expect(JSON.stringify(exportGame(m, id, false))).not.toContain("review evidence");
  expect(pack.snapshots[0]!.response?.payload.reasoning).toBe("allowed");
  expect(JSON.stringify(pack)).not.toMatch(/NEVER-STORE|fake-credential|reasoning_content/);
  expect(pack.snapshots[0]!.prompt?.simulated).toBe(false);
  const observed = requests.splice(0);
  const basic = m.prepare({ operation: "start", experiment: { ...experiment, traceDetailLevel: "basic" } });
  const ref = m.launch({ token: basic.token, acceptCharges: true }, "start").runId;
  await m.idle();
  expect(m.get(ref).status).toBe("completed");
  // Concurrency may interleave independent requests differently.
  expect(requests.sort()).toEqual(observed.sort());
  const other = readGameArchive(m, m.library.list({ runId: ref }).items[0]!.archiveId);
  expect(other.review.decisions.map((d) => [d.committedAction, d.profile])).toEqual(
    pack.archive.review.decisions.map((d) => [d.committedAction, d.profile]),
  );
  expect(m.db.one("SELECT 1 FROM decision_snapshots WHERE runId=?", ref)).toBeUndefined();
}, 30000);
