import { it, expect, afterEach, beforeEach } from "vitest";
import { mkdtempSync, rmSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { builtins } from "../config/builtins";
import { resolveExperiment } from "../core/resolve";
import { Manager } from "../server/manager";
import { providerContext } from "../server/providers";
import { preview, inspect, recordsView, searchGames, gameView } from "../server/inspect";
import { trend } from "../server/usage";

let root: string, m: Manager;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "lab-ui-"));
  m = new Manager(
    root,
    () => builtins,
    providerContext(join(root, "fake.env")),
    () => {
      throw new Error("Network disabled");
    },
  );
});
afterEach(async () => {
  await m.close();
  rmSync(root, { recursive: true, force: true });
});
function start(index = 3) {
  const experiment = { ...builtins.experiments[index]!, seedCount: 2 };
  const { token } = m.prepare({ operation: "start", experiment });
  return m.launch({ token, acceptCharges: false }, "start").runId;
}
const game = "game-1000-1";
it("unlocks completed seeds only and projects all browser records without identity or pending votes", async () => {
  const id = start();
  const res = resolveExperiment(builtins, builtins.experiments[3]!);
  expect(preview(m, res)[0]!.seats).toEqual([]);
  await m.idle();
  const complete = inspect(m, id, game, {});
  expect(complete.game.players).toHaveLength(5);
  const texts = complete.decisions.flatMap((d) =>
    d.committedAction?.type === "SPEAK"
      ? [d.committedAction.content]
      : d.committedAction?.type === "PROPOSE_TEAM"
        ? [d.committedAction.statement]
        : [],
  );
  expect(texts.length).toBeGreaterThan(0);
  expect(complete.timeline.filter((e) => e.event.kind === "SPEECH").map((e) => e.content)).toEqual(texts);
  const other = inspect(m, id, "game-1000-2", {});
  expect(() => inspect(m, id, game, { attempt: other.selected!.gameAttemptId })).toThrow("Attempt");
  expect(() => inspect(m, id, game, { decision: other.decisions[0]!.decisionId })).toThrow("Decision");
  const d = complete.decisions[0]!;
  m.db.write(
    "UPDATE decisions SET data=json_set(data,'$.reasoning','private-marker','$.debug','private-marker','$.committedAction.debug','private-marker') WHERE decisionId=?",
    d.decisionId,
  );
  expect(JSON.stringify(inspect(m, id, game, {}))).not.toContain("private-marker");
  expect(JSON.stringify(recordsView(m, id, "decisions", { gameId: game }))).not.toContain("private-marker");
  for (const status of ["planned", "running", "interrupted"]) {
    m.db.write("UPDATE games SET status=? WHERE runId=? AND gameId='game-1000-2'", status, id);
    expect(gameView(m, id, game).visible).toBe(false);
    expect(gameView(m, id, "game-1001-1").visible).toBe(true);
    const library = m.library.list({ runId: id });
    expect(library.items.filter((g) => g.seed === 1000).every((g) => g.locked)).toBe(true);
    expect(library.items.filter((g) => g.seed === 1001).every((g) => !g.locked)).toBe(true);
    const hidden = inspect(m, id, game, {});
    expect(hidden.game.seats).toEqual([]);
    expect(hidden.decisions.every((d) => d.playerId === null && !d.committedAction && !d.memory)).toBe(true);
    for (const k of ["gameEvents", "decisions", "attempts", "telemetry"] as const) {
      const json = JSON.stringify(recordsView(m, id, k, { gameId: game }));
      expect(json).not.toMatch(/CAST_VOTE|CAST_MISSION_CARD|"cards"|"role"|private-marker|"assassinId"/);
    }
  }
  m.db.write("UPDATE games SET status='failed' WHERE runId=? AND gameId='game-1000-2'", id);
  expect(gameView(m, id, game).visible).toBe(true);
  expect(inspect(m, id, "game-1000-2", {}).game.visible).toBe(false);
}, 15000);
it("restricts paused and interrupted multi-run exports to statistical files, then allows permanent cancellation", async () => {
  const other = start(0);
  await m.idle();
  expect(gameView(m, other, game).visible).toBe(true);
  const id = start();
  m.pause(id);
  await m.idle();
  expect(m.get(id).status).toBe("paused");
  const options = { runIds: [other, id], baselineRunId: other };
  for (const format of ["jsonl", "bundle"])
    expect(() => m.exports.create({ ...options, format })).toThrow("Finish or cancel");
  for (const format of ["csv", "html", "markdown"]) {
    const j = m.exports.create({ ...options, format });
    await m.exports.idle();
    const { files, status } = m.exports.get(j.exportId);
    expect(status).toBe("ready");
    const metadata = JSON.parse(readFileSync(join(root, "exports", j.exportId, "manifest.json"), "utf8"));
    expect(metadata.scope).toBe("statistics");
    expect(files.map((f) => f.name).join()).not.toMatch(
      /players|decisions|games\.csv|calls\.csv|records|attempts|telemetry/,
    );
    if (format === "csv") expect(files.filter((f) => f.name.endsWith(".csv"))).toHaveLength(9);
  }
  m.db.write("UPDATE runs SET status='interrupted' WHERE runId=?", id);
  expect(() => m.exports.create({ ...options, format: "jsonl" })).toThrow();
  expect(m.cancel(id).status).toBe("cancelled");
  await m.idle();
  expect(() => m.prepare({ operation: "resume", sourceId: id })).toThrow();
  const job = m.exports.create({ ...options, format: "csv" });
  await m.exports.idle();
  expect(m.exports.get(job.exportId).files.filter((f) => f.name.endsWith(".csv"))).toHaveLength(15);
  const file = m.exports.get(job.exportId).files.find((f) => f.name === "players.csv")!;
  const download = () => m.exports.file(job.exportId, file.fileId);
  const { stream } = await download();
  for await (const chunk of stream) expect(chunk.length).toBeGreaterThan(0);
  m.research.schedule(other);
  await m.idle();
  await expect(download()).rejects.toThrow();
});
it("searches frozen settings, games and paired summaries without crossing runs", async () => {
  const id = start();
  await m.idle();
  const other = start(0);
  await m.idle();
  expect(
    m.list({
      search: "reflection",
      status: "completed",
      mode: "harness_vs_harness",
      execution: "mock",
      model: "mock",
      sort: "size",
    }),
  ).toMatchObject({ total: 1, runs: [{ runId: id }] });
  expect(m.list({ from: "2099-01-01T00:00:00Z" }).total).toBe(0);
  expect(() => m.list({ sort: ";delete" })).toThrow();
  const a = searchGames(m, id, {
    seed: "1000",
    pairId: "pair-1000",
    status: "completed",
    fallback: "no",
    rescue: "no",
  });
  expect(a.total).toBe(2);
  expect(searchGames(m, other, { group: "B" }).total).toBe(0);
  const first = a.items[0]!;
  expect(
    searchGames(m, id, { winner: first.winner, reason: first.winReason }).items.every(
      (g) => g.winReason === first.winReason,
    ),
  ).toBe(true);
  expect(searchGames(m, id, { flag: "any" }).total).toBe(0);
  expect(m.research.pairs(id, { limit: 1, games: "1" }).items[0]).toMatchObject({
    seed: 1000,
    games: [{ gameId: game }, { gameId: "game-1000-2" }],
  });
  expect(m.research.pairs(id, { outcome: "split", limit: 1 })).toMatchObject({ total: 2, nextCursor: 1 });
  expect(m.research.pairs(id, { outcome: "A" }).total).toBe(0);
  m.db.write("DELETE FROM evaluation_pairs WHERE runId=? AND seed=1001", id);
  expect(m.research.pairs(id, { outcome: "incomplete" })).toMatchObject({
    total: 1,
    items: [{ seed: 1001, reasons: ["not_generated"] }],
  });
  expect(trend(m.db, { zone: "Asia/Shanghai" })).toMatchObject({
    days: [],
    summary: { calls: 0, uncertain: 0, total: null },
  });
  expect(() => trend(m.db, { zone: "bad" })).toThrow();
});
