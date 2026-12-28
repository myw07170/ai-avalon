import { z } from "zod";
import { runStatusSchema } from "../core/records";
import { compare as groupDiff } from "../core/resolve";
import {
  outcomes,
  type Details,
  type Tally,
  type Progress,
  type Resources,
  type Results,
  type RunInfo,
} from "../core/runs";
import { InvalidConfig } from "../core/resolve";
import { Queries } from "./queries";

const infoFields = `runId,experimentId,coalesce(sourceId,(SELECT original FROM run_lineage WHERE child=r.runId)) sourceId,name,status,reason,executionMode,experimentMode,models,gameCount,pairCount,
  concurrency,maxApiCalls,createdAt,startedAt,finishedAt,elapsedMs,
  (SELECT count(*) FROM games WHERE runId=r.runId AND status='completed') AS completed,
  (SELECT count(*) FROM games WHERE runId=r.runId AND status='failed') AS failed,
  (SELECT count(*) FROM games WHERE runId=r.runId AND status='cancelled') AS cancelled,
  (SELECT count(*) FROM pairs WHERE runId=r.runId AND status='completed') AS completedPairs`;
type Row = Omit<RunInfo, "models"> & { models: string };
const info = (row: Row): RunInfo => ({
  ...row,
  models: JSON.parse(row.models),
  // The immutable plan also accounts for seeds not materialized yet when preparation was cancelled.
  cancelled: row.status === "cancelled" ? row.gameCount - row.completed - row.failed : row.cancelled,
});

export class Reports extends Queries {
  list(input: unknown) {
    const date = z.iso
      .datetime({ offset: true })
      .transform((v) => new Date(v).toISOString())
      .optional();
    const q = z
      .strictObject({
        page: z.coerce.number().int().min(0).max(9999999).default(0),
        search: z.string().max(200).optional(),
        status: runStatusSchema.or(z.enum(["active", "recoverable"])).optional(),
        mode: z.enum(["self_play", "harness_vs_harness", "model_vs_model"]).optional(),
        execution: z.enum(["mock", "remote"]).optional(),
        model: z.string().max(256).optional(),
        from: date,
        to: date,
        sort: z.enum(["recent", "oldest", "duration", "size"]).default("recent"),
      })
      .parse(typeof input === "number" ? { page: input } : input);
    const terms = ["1"],
      args: string[] = [];
    const add = (where: string, ...values: string[]) => {
      terms.push(where);
      args.push(...values);
    };
    if (q.search) add("instr(lower(name||' '||experimentId||' '||runId),lower(?))>0", q.search);
    if (q.status === "active") add("status IN ('running','planned','pausing')");
    else if (q.status === "recoverable") add("status IN ('paused','interrupted')");
    else if (q.status) add("status=?", q.status);
    if (q.mode) add("experimentMode=?", q.mode);
    if (q.execution) add("executionMode=?", q.execution);
    if (q.model)
      add(
        "? IN(json_extract(snapshot,'$.groupA.model.model'),json_extract(snapshot,'$.groupB.model.model'))",
        q.model,
      );
    if (q.from) add("createdAt>=?", q.from);
    if (q.to) add("createdAt<?", q.to);
    const order = {
      recent: "status IN ('planned','running','pausing') DESC,createdAt DESC",
      oldest: "createdAt",
      duration: "elapsedMs DESC",
      size: "gameCount DESC",
    }[q.sort];
    const where = " FROM runs r WHERE " + terms.join(" AND ");
    const total = this.db.one<{ n: number }>("SELECT count(*) n" + where, ...args)!.n;
    const rows = this.db.all<Row>(
      "SELECT " + infoFields + where + " ORDER BY " + order + ",rowid DESC LIMIT 21 OFFSET ?",
      ...args,
      q.page * 20,
    );
    return { runs: rows.slice(0, 20).map(info), more: rows.length > 20, total };
  }
  view(id: string) {
    const run = this.details(id);
    const { groupA, groupB, experiment } = run.snapshot;
    return { ...run, sourceAvailable:!!run.sourceId&&!!this.db.one("SELECT 1 FROM runs WHERE runId=?",run.sourceId), diff: groupB ? groupDiff(groupA, groupB, experiment.expectedDifferences ?? []) : [] };
  }
  get(id: string) {
    const row = this.db.one<Row>("SELECT " + infoFields + " FROM runs r WHERE runId=?", id);
    if (!row) throw new InvalidConfig("Run not found.");
    return info(row);
  }
  details(id: string): Details {
    const run = this.get(id);
    const row = this.db.one<{
      snapshot: string;
      gitCommit: string | null;
      dirty: number | null;
      build: string;
      schemaVersion: 1 | 2 | 3 | 4 | 5;
      rng: string;
      reserved: number;
    }>("SELECT snapshot,schemaVersion,rng,gitCommit,dirty,build,reserved FROM runs WHERE runId=?", id)!;
    return { ...run, ...row, snapshot: JSON.parse(row.snapshot), dirty: row.dirty === null ? null : !!row.dirty };
  }
  resources(id: string) {
    return this.db.one<Resources>(
      `SELECT count(*) AS reserved, count(*) FILTER(WHERE uncertain=0) AS calls,
      count(*) FILTER(WHERE uncertain=1) AS uncertain, count(*) FILTER(WHERE attemptIndex>0 AND uncertain=0) AS retries,
      sum(inputTokens) AS input, sum(outputTokens) AS output, sum(totalTokens) AS total,
      count(inputTokens) AS inputKnown, count(outputTokens) AS outputKnown, count(totalTokens) AS totalKnown
      FROM llm_calls WHERE runId=?`,
      id,
    )!;
  }
  progress(id: string, liveMs?: number): Progress {
    const run = this.get(id);
    const elapsedMs = liveMs ?? run.elapsedMs;
    const prepared = this.db.one<{ n: number }>("SELECT count(*) n FROM games WHERE runId=?", id)!.n;
    const currentGames = this.db.all<Progress["currentGames"][number]>(
      `
      SELECT gameId,seed,(seed-json_extract(r.snapshot,'$.experiment.seedStart'))*
        (CASE WHEN pairId IS NULL THEN 1 ELSE 2 END)+cast(substr(gameId,-1) AS INTEGER) AS gameNumber
      FROM games g JOIN runs r USING(runId) WHERE runId=? AND g.status='running' ORDER BY gameNumber`,
      id,
    );
    const done =
      run.completed +
      this.db.one<{ n: number }>(
        "SELECT count(*) n FROM games WHERE runId=? AND status='failed' AND startedAt IS NOT NULL",
        id,
      )!.n;
    const remaining = run.gameCount - run.completed - run.failed - run.cancelled;
    const gamesPerMinute = done && elapsedMs ? (done * 60000) / elapsedMs : null;
    return {
      ...run,
      ...this.resources(id),
      elapsedMs,
      prepared,
      currentGames,
      active: currentGames.map((g) => g.gameId),
      running: currentGames.length,
      waiting: run.status === "failed" ? 0 : remaining - currentGames.length,
      incompletePairs: run.pairCount - run.completedPairs,
      gamesPerMinute,
      etaMs:
        done >= 2 && gamesPerMinute && run.status === "running"
          ? Math.round((60000 * remaining) / gamesPerMinute)
          : null,
      events: this.db.all(
        "SELECT id,time,message,status,reason FROM run_events WHERE runId=? ORDER BY id DESC LIMIT 10",
        id,
      ),
    };
  }
  results(id: string): Results {
    const row = this.db.one<{ data: string }>("SELECT data FROM run_summaries WHERE runId=?", id);
    if (!row) throw new InvalidConfig("Results are not ready.");
    return JSON.parse(row.data);
  }
  summarize(id: string) {
    const run = this.get(id);
    const rows = this.db.all<Tally & { validPair: number }>(
      `SELECT winner,good,evil,NULL AS pairId,
      p.status='completed' AS validPair,count(*) AS n FROM games g LEFT JOIN pairs p USING(runId,pairId)
      WHERE g.runId=? AND g.status='completed' AND winner IN ('GOOD','EVIL') AND winReason IS NOT NULL
      GROUP BY winner,good,evil,validPair`,
      id,
    );
    const valid = rows.filter((r) => r.validPair);
    const pairs = run.pairCount
      ? this.db.one<NonNullable<Results["pairs"]>>(
          `
      SELECT count(*) FILTER(WHERE wins=2) a,count(*) FILTER(WHERE wins=0) b,
        count(*) FILTER(WHERE wins=1) split, ?-count(*) incomplete FROM (
          SELECT sum((CASE winner WHEN 'GOOD' THEN good ELSE evil END)='A') wins
          FROM games g JOIN pairs p USING(runId,pairId)
          WHERE g.runId=? AND p.status='completed' AND g.status='completed' AND winner IN ('GOOD','EVIL')
            AND winReason IS NOT NULL GROUP BY g.pairId HAVING count(*)=2)`,
          run.pairCount,
          id,
        )!
      : null;
    const counts = this.db.one<Pick<Results, "decisions" | "uncommitted" | "auto" | "fallback" | "rescue">>(
      `SELECT
      count(commitIndex) AS decisions, count(*)-count(commitIndex) AS uncommitted,
      count(commitIndex) FILTER(WHERE json_extract(data,'$.auto')) AS auto,
      count(commitIndex) FILTER(WHERE json_extract(data,'$.fallback')) AS fallback,
      count(commitIndex) FILTER(WHERE json_extract(data,'$.rescued')) AS rescue
      FROM decisions JOIN game_attempts USING(gameAttemptId) WHERE runId=?`,
      id,
    )!;
    const result: Results = {
      ...counts,
      resources: this.resources(id),
      elapsedMs: run.elapsedMs,
      all: outcomes(rows, !!run.pairCount),
      paired: run.pairCount ? outcomes(valid, true) : null,
      pairs,
      issues: this.db.all(
        `SELECT gameId AS id,coalesce(failureReason,status) AS reason FROM games
        WHERE runId=? AND status!='completed' UNION ALL
        SELECT pairId,coalesce(reason,status) FROM pairs WHERE runId=? AND status!='completed' LIMIT 20`,
        id,
        id,
      ),
    };
    this.db.write("INSERT OR REPLACE INTO run_summaries VALUES (?,?)", id, JSON.stringify(result));
  }
}
