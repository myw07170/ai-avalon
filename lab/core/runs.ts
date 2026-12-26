import { proportion } from "./evaluation";
import type { Experiment } from "./presets";
import type { RunStatus, RunEvent, RunRecord } from "./records";
import type { Snapshot } from "./resolve";
import type { Team } from "@/lib/game";

export interface RunInfo {
  runId: string; experimentId:string; sourceId:string|null; name: string; status: RunStatus; reason: string | null;
  executionMode: Experiment["executionMode"]; experimentMode: Experiment["experimentMode"];
  models: string[]; gameCount: number; pairCount: number; concurrency: number; maxApiCalls: number;
  createdAt: string; startedAt: string | null; finishedAt: string | null; elapsedMs: number;
  completed: number; failed: number; cancelled: number; completedPairs: number;
}
export interface Resources {
  calls: number; reserved: number; uncertain: number; retries: number;
  input: number | null; output: number | null; total: number | null;
  inputKnown: number; outputKnown: number; totalKnown: number;
}
export type Progress = RunInfo & Resources & {
  active: string[]; currentGames: {gameId:string; seed:number; gameNumber:number}[];
  prepared:number; waiting:number; running:number; incompletePairs:number;
  gamesPerMinute:number|null; etaMs:number|null; events:RunEvent[];
};
export type Details = RunInfo & RunRecord;
export type Operation = "start" | "resume" | "rerun";
export interface Confirmation {
  token: string; resumeRevision?: number; operation: Operation; sourceId?: string; snapshot: Snapshot;
  warnings: string[]; gameCount: number; pairCount: number; reserved: number; uncertain: number; remainingGames: number;
}
export interface Outcome {
  winner: Team; good: "A" | "B"; evil: "A" | "B"; pairId: string | null;
}

export interface Tally extends Outcome { n?:number }
export function outcomes(rows: Tally[], paired: boolean) {
  const count = (sample:Tally[])=>sample.reduce((n,r)=>n+(r.n ?? 1),0);
  const games=count(rows);
  const good = count(rows.filter(r => r.winner === "GOOD"));
  const byGroup = (group: "A" | "B") => {
    const wins = count(rows.filter(r => (r.winner === "GOOD" ? r.good : r.evil) === group));
    const side = (team: Team) => {
      const sample = rows.filter(r => (team === "GOOD" ? r.good : r.evil) === group);
      return proportion(count(sample.filter(r => r.winner === team)), count(sample));
    };
    return { wins, losses: games - wins, good: side("GOOD"), evil: side("EVIL") };
  };
  return { games, good: proportion(good,games), evil: proportion(games-good,games),
    groups: paired ? { A: byGroup("A"), B: byGroup("B") } : null };
}
export interface Results {
  all: ReturnType<typeof outcomes>; paired: ReturnType<typeof outcomes> | null;
  pairs: { a: number; b: number; split: number; incomplete: number } | null;
  issues: { id: string; reason: string }[];
  decisions: number; uncommitted: number; auto: number; fallback: number; rescue: number;
  resources: Resources; elapsedMs: number;
}

export type UsageGroup = "experiment" | "run" | "model" | "globalModel" | "provider";
export interface UsageQuery {
  groupBy?:UsageGroup; experimentId?:string; runId?:string; from?:string; to?:string; page?:number;
}
export interface UsageRow extends Resources {
  budget:number;occupied:number;
  experimentId:string; name:string; runId:string|null; createdAt:string|null;
  providerProfileId:string|null; requestedModel:string|null;
  runs:number; seeds:number; planned:number; completed:number; gameAttempts:number;
  failures:number; timedOut:number; cancelled:number; interrupted:number; inFlight:number;
  completeKnown:number; extraAttemptReservations:number;
}
export interface UsagePage { rows:UsageRow[]; more:boolean }
