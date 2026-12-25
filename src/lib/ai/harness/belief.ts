import { z } from "zod";
import { MAX_PLAYERS, ROLE_ORDER } from "../../game/config";
import type { AiDecisionKind, PlayerView } from "../../game/types";
import { fromDisplaySeatNumber } from "../../seat-number";

export const chars = (value: string) => Array.from(value).length;
const text = (max: number) => z.string().trim().min(1).refine(s => chars(s) <= max);
const list = (count: number, length: number) =>
  z.array(text(length)).max(count).transform(items => [...new Set(items)]);
const probability = z.number().min(0).max(1);
const playerId = z.int().nonnegative();
const hypotheses = z.array(z.strictObject({
  role: z.enum(ROLE_ORDER), probability,
})).max(3).refine(items => new Set(items.map(h => h.role)).size === items.length);

const opinion = z.strictObject({
  evilProbability: probability.nullish(),
  confidence: probability.nullish(),
  roleHypotheses: hypotheses.nullish(),
  evidence: list(3, 80).nullish(),
});
const patch = z.strictObject({
  playerId,
  ...opinion.shape,
  trust: probability.nullish(),
  counterEvidence: list(2, 80).nullish(),
  perceivedBy: opinion.refine(p => Object.keys(p).length > 0).nullish(),
}).refine(value => Object.keys(value).length > 1);

export const predictionSchema = z.strictObject({
  playerId,
  suspicion: z.enum(["up", "down", "same"]).optional(),
  role: z.enum(ROLE_ORDER).optional(),
  approve: z.boolean().optional(),
  reason: text(80),
}).refine(p => p.suspicion !== undefined || p.role !== undefined || p.approve !== undefined);
export const feedbackSchema = z.strictObject({
  outcome: z.enum(["supported", "contradicted", "unknown"]),
  evidence: text(80),
});
export const isSpeech = (kind?: AiDecisionKind) => kind === "SPEECH" || kind === "TEAM_PROPOSAL";

export const memoryUpdateSchema = z.strictObject({
  speechPrediction: predictionSchema.optional(),
  predictionFeedback: feedbackSchema.optional(),
  playerBeliefs: z.array(z.union([patch, z.strictObject({ playerId, remove: z.literal(true) })]))
    .max(MAX_PLAYERS - 1).refine(items => new Set(items.map(p => p.playerId)).size === items.length).optional(),
  currentStrategy: text(240).nullish(),
  openQuestions: list(4, 100).nullish(),
  roleNotes: list(4, 100).nullish(),
});
export type MemoryUpdate = z.infer<typeof memoryUpdateSchema>;

const opinionState = z.strictObject({
  evilProbability: probability.optional(), confidence: probability.optional(),
  roleHypotheses: hypotheses.optional(), evidence: list(3, 80).optional(),
});
export const playerBeliefSchema = opinionState.extend({
  playerId, trust: probability.optional(), counterEvidence: list(2, 80).optional(),
  perceivedBy: opinionState.optional(),
});
type Opinion = z.infer<typeof opinionState>;
export type PlayerBelief = z.infer<typeof playerBeliefSchema>;
export interface BeliefState {
  playerBeliefs: PlayerBelief[];
  currentStrategy?: string;
  openQuestions?: string[];
  roleNotes?: string[];
}

type Scope = Pick<PlayerView, "selfId" | "roleComposition"> & {
  playerCount: number; social?: boolean; kind?: AiDecisionKind;
};
export function validTargets(update: MemoryUpdate, scope: Scope) {
  const target = (id: number) => id >= 0 && id < scope.playerCount && id !== scope.selfId;
  const validRoles = (items?: Opinion["roleHypotheses"] | null) =>
    !items || items.every(h => scope.roleComposition[h.role] > 0);
  const forecast = update.speechPrediction;
  if (!scope.social && (forecast || update.predictionFeedback)) return false;
  if (forecast && (!isSpeech(scope.kind) || !target(forecast.playerId) ||
    (forecast.role && !scope.roleComposition[forecast.role]))) return false;
  return (update.playerBeliefs ?? []).every(p => target(p.playerId) &&
    ("remove" in p || ((scope.social || !("trust" in p || "counterEvidence" in p || "perceivedBy" in p)) &&
      validRoles(p.roleHypotheses) && validRoles(p.perceivedBy?.roleHypotheses))));
}

/** 只有 Provider 的显式 JSON 使用展示座位号。HTTP 返回值、Mock 和存档均为内部编号。 */
export function validateMemoryUpdate(raw: unknown, view: PlayerView, displaySeats = false,
  social = false, kind?: AiDecisionKind) {
  const parsed = memoryUpdateSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const update = parsed.data;
  if (displaySeats) {
    for (const p of update.playerBeliefs ?? []) p.playerId = fromDisplaySeatNumber(p.playerId);
    if (update.speechPrediction) update.speechPrediction.playerId = fromDisplaySeatNumber(update.speechPrediction.playerId);
  }
  return validTargets(update, { selfId: view.selfId, playerCount: view.players.length,
    roleComposition: view.roleComposition, social, kind }) ? update : undefined;
}

function merge<T extends object>(base: T, changes: { [K in keyof T]?: T[K] | null }): T {
  const next = { ...base };
  for (const key of Object.keys(changes) as (keyof T)[]) {
    const value = changes[key];
    if (value === null || (Array.isArray(value) && !value.length)) delete next[key];
    else if (value !== undefined) next[key] = value as T[typeof key];
  }
  return next;
}

/** 仅合并已校验的增量。空玩家数组清空全部主观判断，未提及的座位保留。 */
export function applyMemoryUpdate(previous: BeliefState, delta: MemoryUpdate): BeliefState {
  // Predictions are events attached to this decision, never sticky belief fields.
  const { playerBeliefs, currentStrategy, openQuestions, roleNotes } = delta;
  const fields = { currentStrategy, openQuestions, roleNotes };
  const next = merge<BeliefState>(previous, fields);
  if (playerBeliefs === undefined) return next;
  const players = new Map(previous.playerBeliefs.map(p => [p.playerId, p]));
  if (!playerBeliefs.length) players.clear();
  for (const patch of playerBeliefs) {
    const id = patch.playerId;
    if ("remove" in patch) {
      players.delete(id);
      continue;
    }
    const { perceivedBy, ...changes } = patch;
    const belief = merge<PlayerBelief>(players.get(id) ?? { playerId: id }, changes);
    if (perceivedBy === null) delete belief.perceivedBy;
    else if (perceivedBy) {
      const next = merge<Opinion>(belief.perceivedBy ?? {}, perceivedBy);
      if (Object.keys(next).length) belief.perceivedBy = next;
      else delete belief.perceivedBy;
    }
    if (Object.keys(belief).length === 1) players.delete(id);
    else players.set(id, belief);
  }
  next.playerBeliefs = [...players.values()].sort((a, b) => a.playerId - b.playerId);
  return next;
}
