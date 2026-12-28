import { z } from "zod";
import { metrics, proportionSchema } from "./evaluation";
import type { MetricId } from "./evaluation";
import { schemas, providerSchema, frozenSchema } from "./presets";
import { callSchema, runStatusSchema, statusSchema } from "./records";
import { memoryTraceSchema } from "@/lib/ai/harness/memory";

import {profileSchema} from "./policy";
export const version = "4b.2";
export const parameters = {
  algorithm: "paired-percentile-linear/mulberry32-v1",
  seed: 42,
  iterations: 10000,
  level: 0.95,
  scope: "complete_pairs",
} as const;
const descriptions: Record<MetricId, [string, string, string, string]> = {
  G01: [
    "平衡胜率",
    "两个阵营胜率的算术平均，缺任一侧或自对弈不适用",
    "Mean of both faction rates. Requires both sides in a contest.",
    "game",
  ],
  G02: ["好人胜率", "好人获胜局数 / 作为好人的有效局", "Good wins / valid games as Good", "game"],
  G03: ["坏人胜率", "坏人获胜局数 / 作为坏人的有效局", "Evil wins / valid games as Evil", "game"],
  G06: [
    "任务胜率",
    "达成任务胜利阈值局数 / 任务结果可观测的好人局",
    "Quest threshold reached / Good games with known missions",
    "game",
  ],
  G07: [
    "刺杀准确率",
    "命中梅林 / 已结算刺杀，按刺客归组",
    "Hits / observed assassinations by assassin group",
    "assassination",
  ],
  G08: [
    "梅林存活率",
    "未命中 / 已结算刺杀，按梅林归组",
    "Misses / observed assassinations by Merlin group",
    "assassination",
  ],
  G09: ["胜利原因分布", "各终局原因计数 / 有效局", "Count per ending / valid games", "game"],
  G10: ["配对结果", "各交换结果计数 / 完整配对，仅对抗", "Outcome counts / valid swapped pairs, contests only", "pair"],
  R01: [
    "游戏完成率",
    "完成局 / 已启动局，另列剔除人工取消的比例",
    "Completions / started games, also excluding user cancellations",
    "game",
  ],
  R03: ["重试率", "实际重试决策 / 已发请求决策", "Decisions retried / decisions with sent calls", "decision"],
  R04: [
    "兜底率",
    "实际兜底 / 已发请求决策，含未提交",
    "Fallbacks / decisions with sent calls, including uncommitted",
    "decision",
  ],
  R05: [
    "救援率",
    "实际救援 / 已校验的非兜底远程决策",
    "Replacements / checked non-fallback remote decisions",
    "decision",
  ],
  E01: [
    "Token 用量",
    "所有尝试已知用量小计，覆盖率按占用请求计算",
    "Known usage across attempts, coverage over reservations",
    "request",
  ],
  E02: [
    "每局 Token",
    "用量完整的完成尝试总量 / 对应局数",
    "Total tokens / completed attempts with complete usage",
    "game",
  ],
  E04: [
    "决策延迟",
    "有耗时的实际请求和远程决策，分位数按最近秩",
    "Timed calls and remote decisions, nearest-rank quantiles",
    "request/decision",
  ],
  E06: [
    "每局调用",
    "完成尝试实际请求含重试 / 完成局",
    "Sent calls including retries in completed attempts / completed games",
    "game",
  ],
};
export const registry = metrics.map(([id, en, module, appliesTo]) => {
  const [zh, definitionZh, definitionEn, statisticalUnit] = descriptions[id];
  return {
    id,
    module,
    appliesTo,
    statisticalUnit,
    version,
    name: { en, zh },
    definition: { en: definitionEn, zh: definitionZh },
    missing: {
      zh: "缺失单列，零分母无值",
      en: "Missing observations tracked separately. Empty denominator yields null.",
    },
  };
});
const n = z.int().nonnegative(),
  s = z.string(),
  b = z.boolean(),
  num = z.number();
const group = z.enum(["A", "B"]),
  assignment = z.object({ GOOD: group, EVIL: group });
const reason = s
  .regex(/^[a-z_0-9]{1,64}$/)
  .nullish()
  .catch(null);
const resolved = z.strictObject({ frozen:frozenSchema.optional(), harness: schemas.harnesses, model: schemas.models, provider: providerSchema });
const mission = z.object({ teamSize: n, failsRequired: n });
export const runSchema = z.object({
  runId: s,
  experimentId: s,
  sourceId: s.nullable(),
  schemaVersion: n,
  status: runStatusSchema,
  reason,
  revision: n,
  gitCommit: s.nullable(),
  dirty: b.nullable(),
  build: s.nullable(),
  rng: s.nullable(),
  createdAt: s,
  startedAt: s.nullable(),
  finishedAt: s.nullable(),
  elapsedMs: n.nullable(),
  reserved: n,
  gameCount: n,
  pairCount: n,
  snapshot: z.strictObject({
    schemaVersion: n,
    experiment: schemas.experiments,
    evaluation: schemas.evaluations,
    scenario: schemas.scenarios,
    missions: z.array(mission),
    groupA: resolved,
    groupB: resolved.nullable(),
  }),
});
export type RunInput = z.infer<typeof runSchema>;
const seat = z.object({ playerId: n, role: s, personaId: s, name: s });
const player = seat
  .omit({ name: true })
  .extend({
    seat: n,
    faction: z.enum(["GOOD", "EVIL"]),
    groupId: group,
    harnessPresetId: s,
    modelPresetId: s,
    harnessVersion: n,
    modelVersion: n,
  });
const history = z.object({
  historyStrategy: s,
  historyWindowSize: n,
  originalSpeechCount: n,
  fullSpeechCount: n,
  compressedSpeechCount: n,
  droppedSpeechCount: n,
  originalHistoryChars: n,
  injectedHistoryChars: n,
  compressionRatio: num,
  budgetTruncated: b,
});
const experience = z.object({
  pool:n.optional(), declared:n.optional(),tokens:n.optional(),systemTokens:n.optional(),
  use: b,
  learn: b,
  eligible: n.nullable(),
  injected: n.nullable(),
  used: n.nullable(),
  invalid: b.nullable(),
  chars: n.nullable(),
});
const ending = z.object({
  missionResults: z.array(z.object({ missionIndex: n, attempt: n, succeeded: b, failCount: n })).nullish(),
  assassination: z.object({ assassinId: n, targetId: n, hit: b }).nullish(),
  legalAssassinationTargets: z.array(n).nullish(),
  winner: s.nullish(),
  winReason: s.nullish(),
});
const attempt = ending.extend({
  gameAttemptId: s,
  attemptIndex: n.nullable(),
  status: statusSchema,
  startedAt: s,
  finishedAt: s.nullable(),
  errorCategory: reason,
});
export const gameSchema = ending.extend({
  rolesUnlocked:b.optional(),
  runId: s,
  gameId: s,
  seed: n,
  pairId: s.nullable(),
  status: statusSchema,
  startedAt: s.nullable(),
  finishedAt: s.nullable(),
  cancelledByUser: b,
  failureReason: reason,
  groupAssignment: assignment.nullable().catch(null),
  config: z
    .object({
      playerCount: n,
      roles: z.array(s),
      missions: z.array(mission),
      maxRejects: n,
      forcePassOnLastAttempt: b,
      seed: n,
    })
    .optional(),
  locale: s.optional(),
  initialLeaderId: n.optional(),
  rngState: n.optional(),
  seats: z.array(seat).default([]),
  players: z.array(player),
  attempts: z.array(attempt),
  pair: z.object({ pairId: s, seed: n, gameIds: z.array(s), groupAssignments: z.array(assignment), reason }).nullable(),
});
export type GameInput = z.infer<typeof gameSchema>;
export const decisionSchema = z.object({
  runId: s,
  gameId: s,
  gameAttemptId: s,
  decisionId: s,
  playerId: n,
  kind: s,
  commitIndex: n.nullable(),
  batchIndex: n.nullish(),
  missionIndex: n.nullish(),
  proposalAttempt: n.nullish(),
  startedAt: s.nullish(),
  preparedAt: s.nullish(),
  finishedAt: s.nullish(),
  source: z.enum(["auto", "mock", "remote"]).nullish(),
  auto: b.nullish(),
  status: statusSchema,
  errorCategory: reason,
  fallback: b.nullish(),
  rescued: b.nullish(),
  legalityChecked: b.nullish(),
  latencyMs: num.nonnegative().nullish(),
  profile:profileSchema.nullish(),
  history: history.nullish(),
  memory: memoryTraceSchema.nullish(),
  experience: experience.nullish(),
  calls: z.array(
    callSchema
      .extend({ providerProfileId: s.nullable(), requestedModel: s.nullable(), errorCategory: reason })
      .strip()
      .transform((c) => {
        if (
          c.totalTokens === null &&
          c.inputTokens !== null &&
          c.outputTokens !== null &&
          Number.isSafeInteger(c.inputTokens + c.outputTokens)
        ) {
          c.totalTokens = c.inputTokens + c.outputTokens;
          c.totalDerived = true;
        }
        return c;
      }),
  ),
});
export type DecisionInput = z.infer<typeof decisionSchema>;
export const recordSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("run"), data: runSchema }),
  z.object({ type: z.literal("game"), data: gameSchema }),
  z.object({ type: z.literal("decision"), data: decisionSchema }),
  z.object({ type: z.literal("end"), data: z.object({ runId: s, games: n, decisions: n, calls: n }) }),
]);
export type ResearchRecord = z.infer<typeof recordSchema>;
export type PairResult = {
  seed: number;
  pairId: string;
  gameIds: string[];
  reasons: string[];
  outcome: "A" | "B" | "split" | "incomplete" | null;
};
export const interval = z.tuple([num, num]).refine(([lo, hi]) => lo <= hi && lo >= -1 && hi <= 1);
export const rowSchema = z
  .object({
    id: z.enum(metrics.map((m) => m[0])),
    version: s,
    scope: z.enum(["all_valid_games", "complete_pairs", "run"]),
    group: group.nullable(),
    field: s,
    unit: z.enum(["rate", "tokens", "ms", "calls", "count"]),
    status: z.enum(["available", "partial", "unavailable", "not_applicable", "disabled"]),
    sampleSize: n,
    numerator: num.nonnegative().nullable(),
    denominator: n.nullable(),
    value: num.nullable(),
    coverage: proportionSchema,
    confidence95: interval.nullable(),
    method: z.literal("wilson").nullable(),
  })
  .refine((r) => r.value === null || (r.value >= 0 && (r.unit !== "rate" || r.value <= 1)))
  .refine(
    (r) =>
      r.denominator === null ||
      (r.sampleSize === r.denominator &&
        (r.numerator === null
          ? r.status === "unavailable" && !r.coverage.numerator
          : r.value === (r.denominator ? r.numerator / r.denominator : null))),
  )
  .refine((r) => ["available", "partial"].includes(r.status) === (r.value !== null));
export type Row = z.infer<typeof rowSchema>;
export type Group = Row["group"];
export type Scope = Row["scope"];
export type Interval = [number, number];
export type Bootstrap = (effects: number[], seed: number, iterations: number) => Promise<Interval | null>;
