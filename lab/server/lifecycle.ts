import { lstatSync, readFileSync, rmdirSync, unlinkSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { InvalidConfig } from "../core/resolve";
import { materialize } from "./archives";
import type { Manager } from "./manager";
import type { Database } from "./database";
import { collectBlobs, digest } from "./snapshots";
import { backfill } from "./library-index";
import { exportSchema } from "../core/comparison";

const fileList = z.array(
  z.strictObject({
    name: z.string().regex(/^[-a-z0-9_]+\.[a-z0-9]+$/),
    fileId: z.uuid(),
    bytes: z.int().nonnegative(),
  }),
);
function checked(root: string, id: string, raw: string) {
  const base = join(root, "exports"),
    dir = join(base, z.uuid().parse(id));
  const files = fileList.parse(JSON.parse(raw));
  for (const p of [root, base, dir]) {
    const stat = lstatSync(p, { throwIfNoEntry: false });
    if (!stat) return null;
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw new InvalidConfig("Unsafe export directory.");
  }
  const names = readdirSync(dir);
  for (const name of names) {
    const file = files.find((x) => x.name === name);
    const stat = lstatSync(join(dir, name));
    if (!file || !stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || file.bytes !== stat.size)
      throw new InvalidConfig("Unsafe export file.");
  }
  return { dir, names };
}

export function indexExports(root: string, db: Database) {
  for (const row of db.all<{
    exportId: string;
    data: string;
  }>(`SELECT exportId,data FROM exports WHERE status='ready'
  AND NOT EXISTS (SELECT 1 FROM export_runs r WHERE r.exportId=exports.exportId)`)) {
    try {
      const info = checked(root, row.exportId, row.data);
      if (!info) continue;
      if (!info.names.includes("manifest.json")) throw Error();
      const manifest = JSON.parse(readFileSync(join(info.dir, "manifest.json"), "utf8"));
      const ids = exportSchema.parse(manifest.options).runIds;
      if (
        !Array.isArray(manifest.runs) ||
        manifest.runs.length !== ids.length ||
        !ids.every((id) => manifest.runs.some((r: { runId: string }) => r.runId === id))
      )
        throw Error();
      db.transaction(() => {
        for (const id of ids) db.write("INSERT INTO export_runs VALUES(?,?)", row.exportId, id);
      });
    } catch {
      console.warn("Unable to verify historical export manifest", row.exportId);
    }
  }
}
// Committing the job revokes download access. Missing files are successful retries after a crash.
export function cleanExports(root: string, db: Database) {
  for (const row of db.all<{ exportId: string; files: string }>("SELECT * FROM cleanup_jobs")) {
    try {
      const info = checked(root, row.exportId, row.files);
      if (info) {
        for (const name of info.names) unlinkSync(join(info.dir, name));
        rmdirSync(info.dir);
      }
      db.write("DELETE FROM cleanup_jobs WHERE exportId=?", row.exportId);
    } catch {
      console.warn("Export cleanup pending", row.exportId);
    }
  }
  return db.one<{ n: number }>("SELECT count(*) n FROM cleanup_jobs")!.n;
}
export function impact(m: Manager, id: string) {
  const run = m.get(id),
    db = m.db;
  if (!["completed", "failed", "cancelled"].includes(run.status))
    throw new InvalidConfig("Finish or cancel the run first.");
  const count = (sql: string) => db.one<{ n: number }>(sql, id)!.n;
  const packages = db.all<{ exportId: string; status: string; runIds: string }>(
    `SELECT e.exportId,e.status,
 (SELECT group_concat(runId) FROM export_runs r WHERE r.exportId=e.exportId) runIds FROM exports e JOIN export_runs x USING(exportId)
 WHERE x.runId=? AND e.status!='failed' ORDER BY e.exportId`,
    id,
  );
  if (
    packages.some((p) => p.status !== "ready") ||
    db.one("SELECT 1 FROM evaluations WHERE runId=? AND status IN ('pending','running')", id)
  )
    throw new InvalidConfig("Wait for evaluation and export jobs.");
  const summary = {
    runId: id,
    replayDatasets: count("SELECT count(DISTINCT dataset) n FROM replay_sources WHERE runId=?"),
    games: count("SELECT count(*) n FROM games WHERE runId=?"),
    planned: run.gameCount,
    library: count("SELECT count(*) n FROM game_library WHERE runId=?"),
    archived: count("SELECT count(*) n FROM game_library JOIN game_archives USING(archiveId) WHERE runId=?"),
    evaluations:
      count("SELECT count(*) n FROM evaluations WHERE runId=?") +
      count("SELECT count(*) n FROM evaluations_v3 WHERE runId=?"),
    packages,
    revision: m.research.revision(id),
  };
  return { ...summary, confirmation: digest(summary) };
}
export function deleteRun(root: string, m: Manager, id: string, keep: boolean, confirmation: string) {
  const db = m.db;
  backfill(db);
  const info = impact(m, id);
  if (confirmation !== info.confirmation) throw new InvalidConfig("Review changed deletion scope.");
  if (!keep) {
    for (const row of db.all<{ exportId: string; data: string }>(
      `SELECT exportId,data FROM exports WHERE status='ready' AND NOT EXISTS(SELECT 1 FROM export_runs r WHERE r.exportId=exports.exportId)`,
    ))
      if (checked(root, row.exportId, row.data))
        throw new InvalidConfig("Cannot verify historical export manifest.");
  }
  db.transaction(() => {
    if (keep) {
      if (info.library !== m.get(id).completed) throw new InvalidConfig("Cannot archive incomplete records.");
      for (const row of db.all<{ archiveId: string }>("SELECT archiveId FROM game_library WHERE runId=?", id))
        materialize(m, row.archiveId);
      db.write("UPDATE game_library SET source=0 WHERE runId=?", id);
      db.write(
        `DELETE FROM decision_snapshots WHERE runId=? AND NOT EXISTS (SELECT 1 FROM game_library g
   WHERE g.runId=decision_snapshots.runId AND g.gameId=decision_snapshots.gameId AND g.gameAttemptId=decision_snapshots.attempt)`,
        id,
      );
    } else {
      for (const item of info.packages) {
        const data = db.one<{ data: string }>(
          "SELECT data FROM exports WHERE exportId=?",
          item.exportId,
        )!.data;
        checked(root, item.exportId, data);
        db.write("INSERT INTO cleanup_jobs VALUES(?,?)", item.exportId, data);
      }
      db.write("DELETE FROM exports WHERE exportId IN (SELECT exportId FROM export_runs WHERE runId=?)", id);
      db.write("DELETE FROM decision_snapshots WHERE runId=?", id);
      db.write("DELETE FROM game_library WHERE runId=?", id);
    }
    db.write("INSERT OR REPLACE INTO run_lineage SELECT runId,sourceId FROM runs WHERE sourceId=?", id);
    db.write("UPDATE runs SET sourceId=NULL WHERE sourceId=?", id);
    db.write(
      "DELETE FROM harness_observations WHERE decisionId IN (SELECT decisionId FROM decisions WHERE ownerRunId=?)",
      id,
    );
    db.write("DELETE FROM experience_uses WHERE run=?",id);
    db.write("DELETE FROM llm_calls WHERE runId=?", id);
    db.write("DELETE FROM decisions WHERE ownerRunId=?", id);
    db.write("DELETE FROM game_events WHERE ownerRunId=?", id);
    for (const table of [
      "game_attempts",
      "players",
      "games",
      "pairs",
      "run_events",
      "run_segments",
      "run_summaries",
      "submissions",
      "evaluation_pairs_v3",
      "evaluations_v3",
      "evaluations",
      "runs",
    ])
      db.write("DELETE FROM " + table + " WHERE runId=?", id);
    collectBlobs(db);
  });
  return { deleted: true, cleanupPending: cleanExports(root, db) };
}
