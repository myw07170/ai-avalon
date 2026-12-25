import { z } from "zod";
import type { AnyView } from "./game";
import type { DecisionRecord } from "./ai/orchestrator";
import type { MemoryCheckpoint } from "./ai/harness/memory";
import { applyMemoryUpdate, feedbackSchema, isSpeech, playerBeliefSchema, predictionSchema,
  type BeliefState } from "./ai/harness/belief";
import { checkVote } from "./ai/harness/reflection";

const index = z.int().nonnegative();
const entry = z.strictObject({
  decision: index, attempt: index.optional(),
  afterMission: z.int().min(1).max(5).optional(),
  changes: z.array(z.union([playerBeliefSchema, z.strictObject({ playerId: index, removed: z.literal(true) })])),
  forecast: predictionSchema.optional(),
  reaction: feedbackSchema.optional(),
});
export type ReflectionEntry = z.infer<typeof entry>;
export type ReflectionReview = ReflectionEntry[];

/** A final-only projection. Identity, action, speech and votes stay in the existing review. */
export function projectReflection(view: AnyView | null, decisions: readonly DecisionRecord[],
  memory?: MemoryCheckpoint): ReflectionReview | undefined {
  if (!view?.reveal || view.phase !== "GAME_OVER" || !memory?.configs.some(c => c.reflection === "social_v1"))
    return undefined;
  const states: BeliefState[] = memory.configs.map(() => ({ playerBeliefs: [] }));
  const forecasts = new Map<number, ReflectionEntry>();
  const events: ReflectionReview = [];
  const deltas = new Map(memory.deltas.map(d => [d.index, d]));
  for (const [index, record] of decisions.entries()) {
    const { playerId } = record;
    const delta = deltas.get(index);
    if (memory.configs[playerId]?.reflection !== "social_v1" || view.players[playerId]?.isHuman ||
      record.auto || record.rescued || record.result.fallback || (delta && delta.playerId !== playerId)) continue;
    const update = delta?.update ?? {};
    const trace = record.memoryTrace?.reflection;
    const afterMission = trace?.afterMission ? trace.missions : undefined;
    if (!delta && !afterMission && record.kind !== "ASSASSINATION") continue;
    const previous = states[playerId]!;
    const next = applyMemoryUpdate(previous, update);
    states[playerId] = next;
    const changes: ReflectionEntry["changes"] = [];
    for (const p of next.playerBeliefs) {
      const before = previous.playerBeliefs.find(b => b.playerId === p.playerId);
      if (JSON.stringify(p) !== JSON.stringify(before)) changes.push(playerBeliefSchema.parse(p));
    }
    for (const p of previous.playerBeliefs) {
      if (!next.playerBeliefs.some(b => b.playerId === p.playerId)) changes.push({ playerId: p.playerId, removed: true });
    }
    const prior = forecasts.get(playerId);
    if (prior && update.predictionFeedback) prior.reaction = feedbackSchema.parse(update.predictionFeedback);
    // Show the beliefs carried into a milestone even if no probabilities changed.
    const milestone = (afterMission || record.kind === "ASSASSINATION") && next.playerBeliefs.length;
    if (!changes.length && !update.speechPrediction && !milestone) continue;
    const event: ReflectionEntry = { decision: index, attempt: record.attempt, afterMission, changes };
    if (update.speechPrediction) {
      event.forecast = predictionSchema.parse(update.speechPrediction);
      forecasts.set(playerId, event);
    }
    events.push(event);
  }
  return events.length ? events : undefined;
}

export function validReflectionReview(data: unknown, view: AnyView, decisions: readonly DecisionRecord[]) {
  if (view.phase !== "GAME_OVER" || !view.reveal) return false;
  const parsed = z.array(entry).min(1).max(decisions.length).safeParse(data);
  return parsed.success && parsed.data.every((event, i, all) => {
    const record = decisions[event.decision];
    if (!record || !view.players[record.playerId] || view.players[record.playerId]!.isHuman ||
      record.auto || record.rescued || record.result?.fallback || (i && all[i-1]!.decision >= event.decision)) return false;
    const validId = (id: number) => id < view.players.length && id !== record.playerId;
    return new Set(event.changes.map(p => p.playerId)).size === event.changes.length &&
      event.changes.every(p => validId(p.playerId)) && (!event.reaction || event.forecast) &&
      (!event.forecast || (validId(event.forecast.playerId) && isSpeech(record.kind) && event.attempt !== undefined));
  });
}

export function forecastResult(view: AnyView, record: DecisionRecord, event: ReflectionEntry) {
  const p = event.forecast;
  if (!p || event.attempt === undefined) return "unknown";
  const result = checkVote(view.proposalHistory, record.missionIndex, event.attempt, p.playerId, p.approve);
  return result === "pending" ? "unknown" : result;
}
