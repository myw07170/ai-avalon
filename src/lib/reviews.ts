import type { DecisionRecord } from "@/lib/ai/orchestrator";
import type { AnyView, PlayerId, Team, WinReason } from "@/lib/game";
import { isPlayablePlayerCount } from "@/lib/game/config";
import { validReflectionReview, type ReflectionReview } from "./reflection-review";

export const REVIEW_SCHEMA_VERSION = 2;

/** Only the existing review fields may reach the UI or the review API. */
export function reviewDecision(record: DecisionRecord): DecisionRecord {
  const { playerId, kind, phase, missionIndex, action, result, rescued, auto, latencyMs } = record;
  return { playerId, kind, phase, missionIndex, action, rescued, auto, latencyMs,
    result: { payload: result.payload, fallback: result.fallback } };
}

export type LearningStage = "unlearned" | "queued" | "reviewing" | "curating" | "partial" | "complete" | "failed" | "expired" | "unavailable";
export interface ReviewSummary {
  learning?: { maxBatch: number; stage: LearningStage; unavailable?: "MODEL" | "DATA" };
  id: string;
  endedAt: string;
  playerCount: number;
  humanSeat: PlayerId | null;
  winner: Team;
  winReason: WinReason;
  goodScore: number;
  evilScore: number;
  aiCallsUsed: number;
}

export interface SavedReviewSnapshot {
  schemaVersion: 1 | typeof REVIEW_SCHEMA_VERSION;
  reflection?: ReflectionReview;
  savedAt: string;
  summary: Omit<ReviewSummary, "id" | "endedAt">;
  view: AnyView;
  decisions: DecisionRecord[];
  avatarSeed: number;
}

export function createSavedReviewSnapshot({
  view,
  decisions,
  reflection,
  avatarSeed,
  savedAt = new Date().toISOString(),
}: {
  view: AnyView | null;
  decisions: readonly DecisionRecord[];
  reflection?: ReflectionReview;
  avatarSeed: number;
  savedAt?: string;
}): SavedReviewSnapshot | null {
  if (!view?.reveal || !isPlayablePlayerCount(view.players.length)) return null;

  return {
    schemaVersion: reflection?.length ? REVIEW_SCHEMA_VERSION : 1,
    ...(reflection?.length ? { reflection } : {}),
    savedAt,
    summary: {
      playerCount: view.players.length,
      humanSeat: view.selfId,
      winner: view.reveal.winner,
      winReason: view.reveal.winReason,
      goodScore: view.goodScore,
      evilScore: view.evilScore,
      aiCallsUsed: decisions.filter((decision) => !decision.auto).length,
    },
    view,
    decisions: decisions.map(reviewDecision),
    avatarSeed,
  };
}

export function isSavedReviewSnapshot(value: unknown): value is SavedReviewSnapshot {
  if (typeof value !== "object" || value === null) return false;
  const candidate = value as Partial<SavedReviewSnapshot>;
  return (
    (candidate.schemaVersion === 1 || candidate.schemaVersion === REVIEW_SCHEMA_VERSION) &&
    typeof candidate.savedAt === "string" &&
    typeof candidate.avatarSeed === "number" &&
    typeof candidate.summary === "object" &&
    candidate.summary !== null &&
    isPlayablePlayerCount(candidate.summary.playerCount) &&
    typeof candidate.view === "object" &&
    candidate.view !== null &&
    Array.isArray(candidate.view.players) &&
    candidate.view.players.length === candidate.summary.playerCount &&
    Array.isArray(candidate.decisions) &&
    (candidate.reflection === undefined || (candidate.schemaVersion === REVIEW_SCHEMA_VERSION &&
      validReflectionReview(candidate.reflection, candidate.view, candidate.decisions)))
  );
}
