import { z } from "zod";
import type { HistoryTrace } from "@/lib/ai/harness/history";
import type { MemoryTrace } from "@/lib/ai/harness/memory";
import type { GameEvent, GameState, MissionRecord, Player, Team } from "@/lib/game";
import type { DecisionRecord } from "@/lib/ai/orchestrator";
import type { Snapshot } from "./resolve";
import { usageSchema } from "./evaluation";

const count = z.int().nonnegative();
const duration = z.number().nonnegative().nullable();
export const statusSchema = z.enum(["planned", "running", "completed", "failed", "cancelled", "interrupted"]);
export type GameStatus = z.infer<typeof statusSchema>;
export const runStatusSchema = statusSchema.or(z.enum(["pausing","paused"]));
export type RunStatus = z.infer<typeof runStatusSchema>;
export type AttemptStatus = Exclude<GameStatus,"planned">;
export type DecisionStatus = AttemptStatus;
export type CallStatus = LlmCall["status"];
type GroupId = "A" | "B";
type Assignment = Record<Team, GroupId>;
export interface ExperimentRecord {
  experimentId: string; name: string; createdAt: string; source: string;
}
export interface RunRecord {
  experimentId: string; runId: string; schemaVersion: 1 | 2 | 3 | 4 | 5; status: RunStatus;
  createdAt: string; startedAt: string | null; finishedAt: string | null;
  gitCommit: string | null; dirty:boolean|null; build:string; rng:string;
  snapshot:Snapshot; sourceId:string|null; elapsedMs:number; reason:string|null;
  reserved:number; maxApiCalls:number;
}
export interface PairRecord {
  pairId: string; runId: string; seed: number; status: GameStatus | "incomplete"; reason: string | null; openingValid: boolean | null;
  gameIds: [string, string]; groupAssignments: [Assignment, Assignment];
}
export interface GameRecord extends Pick<GameState, "config" | "winner" | "winReason" | "assassination"> {
  gameId: string; runId: string; pairId: string | null; status: GameStatus; seed: number;
  seats: {playerId:number; role:Player["role"]; personaId:string; name:string}[];
  rngState: number; players: PlayerRecord[];
  startedAt: string | null; finishedAt: string | null; failureReason: string | null; cancelledByUser: boolean;
  locale: Snapshot["scenario"]["locale"]; initialLeaderId: Player["id"]; groupAssignment: Assignment;
  missionResults: Pick<MissionRecord, "missionIndex" | "attempt" | "succeeded" | "failCount">[] | null;
  missionHistory: MissionRecord[] | null;
  legalAssassinationTargets: Player["id"][] | null;
}
export interface PlayerRecord extends Pick<Player, "role"> {
  runId: string; harnessVersion: number; modelVersion: number;
  gameId: string; playerId: Player["id"]; seat: number; faction: Team;
  groupId: GroupId; personaId: string; modelPresetId: string; harnessPresetId: string;
}
export interface LabDecision extends Pick<DecisionRecord, "playerId" | "kind" | "missionIndex" | "auto"> {
  gameAttemptId: string; commitIndex: number | null; startedAt: string; finishedAt: string | null;
  errorCategory: string | null;
  gameId: string; decisionId: string; status: DecisionStatus; batchIndex: number | null; preparedAt: string | null;
  proposalAttempt: number | null;
  committedAction: DecisionRecord["action"] | null; source: "auto" | "remote" | "mock";
  fallback: boolean | null; rescued: boolean | null; legalityChecked: boolean | null;
  maxRetries: number; attempts: number | null; latencyMs: number | null;
}
export const callSchema = z.strictObject({
  cachedTokens: count.nullish(), reasoningTokens: count.nullish(), estimatedInput: count.nullish(), retryTokens:count.nullish(),
  parseStatus: z.enum(["valid","invalid_json","invalid_action"]).nullable().optional(),
  startedAt: z.string().optional(), finishedAt: z.string().nullable().optional(),
  usageComplete: z.boolean().nullable().optional(), totalDerived: z.boolean().nullable().optional(), uncertain: z.boolean().optional(),
  callId: z.string().min(1), decisionId: z.string().min(1), providerProfileId: z.string().min(1),
  requestedModel: z.string().min(1), actualModel: z.string().nullable(), attemptIndex: count,
  ...usageSchema.shape, latencyMs: duration, status: z.enum(["running","completed","failed","timeout","cancelled","interrupted"]),
  errorCategory: z.string().nullable(),
});
export type LlmCall = z.infer<typeof callSchema>;

export interface AttemptResult extends Pick<GameState,"missionHistory"|"assassination"|"winner"|"winReason"> {
  legalAssassinationTargets: number[] | null;
}
export interface GameAttempt {
  runId: string; gameId: string; gameAttemptId: string; attemptIndex: number | null;
  startedAt: string; finishedAt: string | null; status: AttemptStatus; errorCategory: string | null;
  result: AttemptResult | null;
}
export interface HarnessObservation {
  profile?: import("./policy").PromptProfile | null;
  history: Omit<HistoryTrace,"playerId"|"decisionKind"> | null;
  memory: MemoryTrace | null;
  experience: {
    pool?:number;declared?:number;tokens?:number;systemTokens?:number;use: boolean; learn: boolean; eligible: number | null; injected: number | null;
    used: number | null; invalid: boolean | null; chars: number | null;
  } | null;
}
export type TrackedDecision = LabDecision & { use?:import("../runner/experience").Use; observation: HarnessObservation; trace?: import('./snapshot').DecisionSnapshotV1 };
export type DecisionRef = Pick<LabDecision,"gameId"|"gameAttemptId"|"decisionId"|"playerId"|"kind"|"commitIndex">;
export type ObservationRecord = DecisionRef & HarnessObservation;
export type CallRecord = LlmCall & DecisionRef & {runId:string; budgetReserved:boolean};
export interface RunEvent {
  id:number; time:string; message:string; status:RunStatus|null; reason:string|null;
}
export interface AttemptEvent { gameId:string; gameAttemptId:string; position:number; event:GameEvent }
export interface Segment {
  segmentId:number; runId:string; startedAt:string; endedAt:string|null; baseMs:number;
  elapsedMs:number|null; status:RunStatus|null; reason:string|null;
}
export type GameSummary = Pick<GameRecord,"gameId"|"runId"|"pairId"|"seed"|"status"|"winner"|"winReason"|"failureReason"|"startedAt"|"finishedAt">;
export interface Records {
  games: GameSummary; pairs: PairRecord; attempts: GameAttempt; decisions: LabDecision;
  calls: CallRecord; events: RunEvent; gameEvents: AttemptEvent; telemetry: ObservationRecord; segments: Segment;
}
export type RecordKind = keyof Records;
export interface Page<T> { items:T[]; nextCursor:number|null }
export interface RecordQuery {
  cursor?:number; limit?:number; gameId?:string; pairId?:string; gameAttemptId?:string; decisionId?:string;
}
