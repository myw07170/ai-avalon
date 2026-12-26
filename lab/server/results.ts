import { outcomes, type Details, type Outcome, type Progress, type Resources, type Results, type RunInfo } from "../core/runs";
import { InvalidConfig } from "../core/resolve";
import type { Database } from "./database";

const infoFields = `runId,name,status,reason,executionMode,experimentMode,models,gameCount,pairCount,
  concurrency,maxApiCalls,createdAt,startedAt,finishedAt,elapsedMs,
  (SELECT count(*) FROM games WHERE runId=r.runId AND status='completed') AS completed,
  (SELECT count(*) FROM games WHERE runId=r.runId AND status='failed') AS failed,
  (SELECT count(*) FROM games WHERE runId=r.runId AND status='cancelled') AS cancelled,
  (SELECT count(*) FROM pairs WHERE runId=r.runId AND status='completed') AS completedPairs`;
type Row = Omit<RunInfo, "models"> & {models: string};
const info = (row: Row): RunInfo => ({
  ...row, models: JSON.parse(row.models),
  // The immutable plan also accounts for seeds not materialized yet when preparation was cancelled.
  cancelled: row.status === "cancelled" ? row.gameCount - row.completed - row.failed : row.cancelled,
});

export class Reports {
  constructor(readonly db: Database) {}
  list(page: number) {
    const rows = this.db.all<Row>("SELECT " + infoFields + " FROM runs r ORDER BY status IN ('planned','running') DESC,rowid DESC LIMIT 21 OFFSET ?", page * 20);
    return { runs: rows.slice(0, 20).map(info), more: rows.length > 20 };
  }
  get(id: string) {
    const row = this.db.one<Row>("SELECT " + infoFields + " FROM runs r WHERE runId=?", id);
    if (!row) throw new InvalidConfig("Run not found.");
    return info(row);
  }
  details(id: string): Details {
    const run = this.get(id);
    const row = this.db.one<{snapshot:string; gitCommit:string|null; dirty:number|null; build:string}>(
      "SELECT snapshot,gitCommit,dirty,build FROM runs WHERE runId=?", id)!;
    return { ...run, ...row, snapshot: JSON.parse(row.snapshot), dirty: row.dirty === null ? null : !!row.dirty };
  }
  resources(id: string) {
    return this.db.one<Resources>(`SELECT count(*) AS reserved, count(*) FILTER(WHERE uncertain=0) AS calls,
      count(*) FILTER(WHERE uncertain=1) AS uncertain, count(*) FILTER(WHERE attemptIndex>0 AND uncertain=0) AS retries,
      sum(inputTokens) AS input, sum(outputTokens) AS output, sum(totalTokens) AS total,
      count(inputTokens) AS inputKnown, count(outputTokens) AS outputKnown, count(totalTokens) AS totalKnown
      FROM llm_calls WHERE runId=?`, id)!;
  }
  progress(id: string): Progress {
    return { ...this.get(id), ...this.resources(id),
      active: this.db.all<{gameId:string}>("SELECT gameId FROM games WHERE runId=? AND status='running'", id).map(g => g.gameId),
      events: this.db.all("SELECT time,message FROM run_events WHERE runId=? ORDER BY id DESC LIMIT 10", id) };
  }
  results(id: string): Results {
    const row = this.db.one<{data:string}>("SELECT data FROM run_summaries WHERE runId=?", id);
    if (!row) throw new InvalidConfig("Results are not ready.");
    return JSON.parse(row.data);
  }
  summarize(id: string) {
    const run = this.get(id);
    const rows = this.db.all<Outcome & {validPair:number}>(`SELECT winner,good,evil,g.pairId,p.status='completed' AS validPair
      FROM games g LEFT JOIN pairs p USING(runId,pairId)
      WHERE g.runId=? AND g.status='completed' AND winner IN ('GOOD','EVIL') AND winReason IS NOT NULL`, id);
    const valid = rows.filter(r => r.validPair);
    const scores = new Map<string, number>();
    for (const g of valid) {
      const won = (g.winner === "GOOD" ? g.good : g.evil) === "A";
      scores.set(g.pairId!, (scores.get(g.pairId!) ?? 0) + Number(won));
    }
    const totals = Array.from(scores.values());
    const counts = this.db.one<Pick<Results,"decisions"|"uncommitted"|"auto"|"fallback"|"rescue">>(`SELECT
      count(commitIndex) AS decisions, count(*)-count(commitIndex) AS uncommitted,
      count(commitIndex) FILTER(WHERE json_extract(data,'$.auto')) AS auto,
      count(commitIndex) FILTER(WHERE json_extract(data,'$.fallback')) AS fallback,
      count(commitIndex) FILTER(WHERE json_extract(data,'$.rescued')) AS rescue
      FROM decisions JOIN game_attempts USING(gameAttemptId) WHERE runId=?`, id)!;
    const result: Results = {
      ...counts, resources: this.resources(id), elapsedMs: run.elapsedMs,
      all: outcomes(rows, !!run.pairCount), paired: run.pairCount ? outcomes(valid, true) : null,
      pairs: run.pairCount ? { a: totals.filter(s => s === 2).length, b: totals.filter(s => !s).length,
        split: totals.filter(s => s === 1).length, incomplete: run.pairCount - scores.size } : null,
      issues: this.db.all(`SELECT gameId AS id,coalesce(failureReason,status) AS reason FROM games
        WHERE runId=? AND status!='completed' UNION ALL
        SELECT pairId,coalesce(reason,status) FROM pairs WHERE runId=? AND status!='completed' LIMIT 20`, id, id),
    };
    this.db.write("INSERT OR REPLACE INTO run_summaries VALUES (?,?)", id, JSON.stringify(result));
  }
}
