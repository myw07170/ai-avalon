import { z } from "zod";
import type { GameState, MissionRecord, Player, Team } from "@/lib/game";
import type { DecisionRecord } from "@/lib/ai/orchestrator";
import type { Snapshot } from "./resolve";
import { usageSchema } from "./evaluation";

const count = z.int().nonnegative();
const duration = z.number().nonnegative().nullable();
export const statusSchema = z.enum(["planned", "running", "completed", "failed", "cancelled", "interrupted"]);
export type Status = z.infer<typeof statusSchema>;
type GroupId = "A" | "B";
type Assignment = Record<Team, GroupId>;
export interface ExperimentRecord {
  schemaVersion: 1; experimentId: string; experimentName: string; createdAt: string;
}
export interface RunRecord {
  experimentId: string; runId: string; schemaVersion: 1; status: Status;
  createdAt: string; startedAt: string | null; finishedAt: string | null;
  gitCommit: string | null; resolvedConfigSnapshot: Snapshot;
  runtimeParameters: Pick<Snapshot["experiment"], "seedStart" | "seedCount" | "executionMode" | "concurrency" | "maxApiCalls">;
}
export interface PairRecord {
  pairId: string; runId: string; seed: number; status: Status | "incomplete";
  gameIds: [string, string]; groupAssignments: [Assignment, Assignment];
}
export interface GameRecord extends Pick<GameState, "config" | "winner" | "winReason" | "assassination"> {
  gameId: string; runId: string; pairId: string | null; status: Status;
  startedAt: string | null; finishedAt: string | null; failureReason: string | null; cancelledByUser: boolean;
  locale: Snapshot["scenario"]["locale"]; initialLeaderId: Player["id"]; groupAssignment: Assignment;
  missionResults: Pick<MissionRecord, "missionIndex" | "attempt" | "succeeded" | "failCount">[];
  legalAssassinationTargets: Player["id"][] | null;
}
export interface PlayerRecord extends Pick<Player, "role"> {
  gameId: string; playerId: Player["id"]; seat: number; faction: Team;
  groupId: GroupId; personaId: string; modelPresetId: string; harnessPresetId: string;
}
export interface LabDecision extends Pick<DecisionRecord, "playerId" | "kind" | "missionIndex" | "auto"> {
  gameAttemptId: string; commitIndex: number | null; startedAt: string; finishedAt: string | null;
  errorCategory: string | null;
  gameId: string; decisionId: string; status: Status; proposalAttempt: number | null;
  committedAction: DecisionRecord["action"] | null; source: "auto" | "remote" | "mock";
  fallback: boolean | null; rescued: boolean | null; legalityChecked: boolean | null;
  maxRetries: number; attempts: number | null; latencyMs: number | null;
}
export const callSchema = z.strictObject({
  startedAt: z.string().optional(), finishedAt: z.string().nullable().optional(),
  totalDerived: z.boolean().optional(), uncertain: z.boolean().optional(),
  callId: z.string().min(1), decisionId: z.string().min(1), providerProfileId: z.string().min(1),
  requestedModel: z.string().min(1), actualModel: z.string().nullable(), attemptIndex: count,
  ...usageSchema.shape, latencyMs: duration, status: statusSchema.exclude(["planned"]),
  errorCategory: z.string().nullable(),
});
export type LlmCall = z.infer<typeof callSchema>;
