import { z } from "zod";
import { MAX_PLAYERS, ROLE_ORDER } from "../../game/config";
import type { PlayerId, PlayerView, Role } from "../../game/types";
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

const patch = z.strictObject({
  playerId,
  evilProbability: probability.nullish(),
  confidence: probability.nullish(),
  roleHypotheses: hypotheses.nullish(),
  evidence: list(3, 80).nullish(),
}).refine(value => Object.keys(value).length > 1);

export const memoryUpdateSchema = z.strictObject({
  playerBeliefs: z.array(z.union([patch, z.strictObject({ playerId, remove: z.literal(true) })]))
    .max(MAX_PLAYERS - 1).refine(items => new Set(items.map(p => p.playerId)).size === items.length).optional(),
  currentStrategy: text(240).nullish(),
  openQuestions: list(4, 100).nullish(),
  roleNotes: list(4, 100).nullish(),
});
export type MemoryUpdate = z.infer<typeof memoryUpdateSchema>;

interface PlayerBelief {
  playerId: PlayerId;
  evilProbability?: number;
  confidence?: number;
  roleHypotheses?: Array<{ role: Role; probability: number }>;
  evidence?: string[];
}
export interface BeliefState {
  playerBeliefs: PlayerBelief[];
  currentStrategy?: string;
  openQuestions?: string[];
  roleNotes?: string[];
}

type Scope = Pick<PlayerView, "selfId" | "roleComposition"> & { playerCount: number };
export function validTargets(update: MemoryUpdate, scope: Scope) {
  return (update.playerBeliefs ?? []).every(p =>
    p.playerId >= 0 && p.playerId < scope.playerCount && p.playerId !== scope.selfId &&
    ("remove" in p || (p.roleHypotheses ?? []).every(h => scope.roleComposition[h.role] > 0)));
}

/** 只有 Provider 的显式 JSON 使用展示座位号。HTTP 返回值、Mock 和存档均为内部编号。 */
export function validateMemoryUpdate(raw: unknown, view: PlayerView, displaySeats = false) {
  const parsed = memoryUpdateSchema.safeParse(raw);
  if (!parsed.success) return undefined;
  const update = parsed.data;
  if (displaySeats) {
    for (const p of update.playerBeliefs ?? []) p.playerId = fromDisplaySeatNumber(p.playerId);
  }
  return validTargets(update, { selfId: view.selfId, playerCount: view.players.length,
    roleComposition: view.roleComposition }) ? update : undefined;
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
  const { playerBeliefs, ...fields } = delta;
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
    const belief = merge<PlayerBelief>(players.get(id) ?? { playerId: id }, patch);
    if (Object.keys(belief).length === 1) players.delete(id);
    else players.set(id, belief);
  }
  next.playerBeliefs = [...players.values()].sort((a, b) => a.playerId - b.playerId);
  return next;
}
