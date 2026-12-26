import { proportion } from "./evaluation";
import type { Experiment } from "./presets";
import type { Status } from "./records";
import type { Snapshot } from "./resolve";
import type { Team } from "@/lib/game";

export interface RunInfo {
  runId: string; name: string; status: Status; reason: string | null;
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
  active: string[]; events: { time: string; message: string }[];
};
export type Details = RunInfo & {
  snapshot: Snapshot; gitCommit: string | null; dirty: boolean | null; build: string;
};
export type Operation = "start" | "resume" | "rerun";
export interface Confirmation {
  token: string; operation: Operation; sourceId?: string; snapshot: Snapshot;
  warnings: string[]; gameCount: number; pairCount: number; reserved: number; uncertain: number; remainingGames: number;
}
export interface Outcome {
  winner: Team; good: "A" | "B"; evil: "A" | "B"; pairId: string | null;
}

export function outcomes(rows: Outcome[], paired: boolean) {
  const good = rows.filter(r => r.winner === "GOOD").length;
  const byGroup = (group: "A" | "B") => {
    const wins = rows.filter(r => (r.winner === "GOOD" ? r.good : r.evil) === group).length;
    const side = (team: Team) => {
      const games = rows.filter(r => (team === "GOOD" ? r.good : r.evil) === group);
      return proportion(games.filter(r => r.winner === team).length, games.length);
    };
    return { wins, losses: rows.length - wins, good: side("GOOD"), evil: side("EVIL") };
  };
  return { games: rows.length, good: proportion(good, rows.length), evil: proportion(rows.length - good, rows.length),
    groups: paired ? { A: byGroup("A"), B: byGroup("B") } : null };
}
export interface Results {
  all: ReturnType<typeof outcomes>; paired: ReturnType<typeof outcomes> | null;
  pairs: { a: number; b: number; split: number; incomplete: number } | null;
  issues: { id: string; reason: string }[];
  decisions: number; uncommitted: number; auto: number; fallback: number; rescue: number;
  resources: Resources; elapsedMs: number;
}
