import { z } from "zod";
import { decisionSchema } from "../active-game/snapshot";
import { ROLE_ORDER, rolesToCounts, validateConfig } from "../game/config";
import { ROLE_TEAM } from "../game/types";
import { isSavedReviewSnapshot } from "../reviews";
import { safeModelSettings, userLlmConfigSchema, type UserLlmConfig } from "../ai/user-config";
import { traceSchema } from "../ai/harness/experience/selection";
import { category, enabled, type ExperienceSnapshot } from "../ai/harness/experience/model";
import { preparePublicReview, type LearningInput, type LearningTrace } from "../ai/harness/experience/learning";
import { command, ExperienceError } from "./experience";

const seat = z.int().min(0).max(8);
const round = z.object({
  missionIndex: z.int().min(0).max(4),
  attempt: z.int().nonnegative(),
  leaderId: seat,
  team: z.array(seat).max(9),
});
// Zod strips unknown keys at EACH depth. In particular reveal.missions is private.
const publicFields = z.object({
  phase: z.literal("GAME_OVER"),
  maxRejects: z.int().positive(),
  missionConfigs: z
    .array(z.object({ teamSize: z.int().positive(), failsRequired: z.int().positive() }))
    .length(5),
  speeches: z.array(
    z.object({
      seq: z.int(),
      playerId: seat,
      missionIndex: z.int(),
      attempt: z.int(),
      phase: z.enum(["TEAM_BUILDING", "PROPOSAL_DISCUSSION"]),
      content: z.string(),
    }),
  ),
  proposalHistory: z.array(
    round.extend({
      votes: z.record(z.string().regex(/^[0-8]$/), z.boolean()),
      approved: z.boolean(),
      forced: z.boolean(),
    }),
  ),
  missionHistory: z.array(round.extend({ failCount: z.int().nonnegative(), succeeded: z.boolean() })).max(5),
  goodScore: z.int(),
  evilScore: z.int(),
  reveal: z.object({
    roles: z.record(z.string().regex(/^[0-8]$/), z.enum(ROLE_ORDER)),
    assassination: z.object({ assassinId: seat, targetId: seat, hit: z.boolean() }).nullable(),
    winner: z.enum(["GOOD", "EVIL"]),
    winReason: z.enum(["ASSASSINATION_MISS", "ASSASSINATION_HIT", "REJECT_LIMIT", "THREE_MISSIONS"]),
  }),
});
const details = z.object({
  records: z.array(z.object({ attempt: z.int().nonnegative().nullable(), trace: traceSchema.nullable() })),
  versions: z.record(z.uuid(), z.int().positive()),
  generations: z.partialRecord(category, z.int().nonnegative()),
});
export type Method = "public" | "detailed";
export type Source = "platform" | "user";
type StoredSource = {
  review: unknown;
  source: Source;
  endedAt: string;
  winner: string;
  reason: string;
  count: number;
  good: number;
  evil: number;
  eligible: boolean;
  locale: "zh" | "en" | null;
  model: unknown;
  detail: unknown;
  status: LearningStatus | null;
  reports: LearningStatus[];
};
export type LearningStatus = {
  stage: string;
  total: number;
  attempt: number;
  runId: string;
  confirmedAt: string | null;
  source: Source;
  method: Method | null;
  retryable: boolean;
  steps: { seat: number; state: string; busy: boolean; metrics?: Partial<LearningTrace> }[];
  summary: Partial<import("../ai/harness/experience/apply").LearningSummary>;
};

function check(ok: unknown): asserts ok {
  if (!ok) throw new Error("INVALID_REPLAY");
}
export function parseReplay(row: StoredSource) {
  const r = row.review;
  check(row.eligible && row.endedAt && isSavedReviewSnapshot(r));
  const v = publicFields.parse(r.view);
  const { winner, winReason, assassination, roles } = v.reveal;
  const players = z
    .array(z.object({ id: seat, isHuman: z.boolean(), name: z.string() }))
    .parse(r.view.players);
  const count = players.length;
  check(
    count === row.count &&
      players.every((p, i) => p.id === i && roles[i]) &&
      Object.keys(roles).length === count &&
      players.filter((p) => p.isHuman).length <= 1,
  );
  const seats = players.filter((p) => !p.isHuman).map((p) => p.id);
  const composition = rolesToCounts(Object.values(roles));
  validateConfig({
    playerCount: count,
    roles: Object.values(roles),
    missions: v.missionConfigs,
    maxRejects: v.maxRejects,
    seed: 0,
    forcePassOnLastAttempt: v.proposalHistory.some((p) => p.forced),
  });
  check(
    winner === row.winner &&
      winReason === row.reason &&
      r.summary.winner === winner &&
      r.summary.winReason === winReason &&
      row.good === v.goodScore &&
      row.evil === v.evilScore &&
      r.summary.goodScore === row.good &&
      r.summary.evilScore === row.evil &&
      (winner === "GOOD") === (winReason === "ASSASSINATION_MISS"),
  );
  let good = 0,
    evil = 0,
    rejects = 0;
  for (const p of v.proposalHistory) {
    const i = good + evil;
    check(
      good < 3 &&
        evil < 3 &&
        rejects < v.maxRejects &&
        p.missionIndex === i &&
        p.attempt === rejects &&
        p.leaderId < count &&
        p.team.length === v.missionConfigs[i]?.teamSize &&
        new Set(p.team).size === p.team.length &&
        p.team.every((id) => id < count),
    );
    const votes = Object.values(p.votes);
    check(
      p.forced
        ? p.approved && !votes.length && rejects === v.maxRejects - 1
        : votes.length === count &&
            players.every((x) => x.id in p.votes) &&
            p.approved === votes.filter(Boolean).length * 2 > count,
    );
    if (!p.approved) {
      rejects++;
      continue;
    }
    const m = v.missionHistory[i];
    // Early assassination may end a game before the approved mission resolves.
    if (!m && assassination && p === v.proposalHistory.at(-1)) break;
    check(
      m &&
        m.missionIndex === i &&
        m.attempt === rejects &&
        m.leaderId === p.leaderId &&
        m.team.join() === p.team.join() &&
        m.failCount <= p.team.filter((id) => ROLE_TEAM[roles[id]!] === "EVIL").length &&
        m.succeeded === m.failCount < v.missionConfigs[i]!.failsRequired,
    );
    if (m.succeeded) good++;
    else evil++;
    rejects = 0;
  }
  check(v.proposalHistory.length > 0 || v.speeches.some((s) => s.content.trim().length > 0));
  check(
    good === row.good &&
      evil === row.evil &&
      good + evil === v.missionHistory.length &&
      v.speeches.every((s) => s.playerId < count && s.missionIndex >= 0 && s.missionIndex <= good + evil),
  );
  if (assassination) {
    check(
      roles[assassination.assassinId] === "ASSASSIN" &&
        assassination.targetId < count &&
        assassination.hit === (roles[assassination.targetId] === "MERLIN") &&
        winReason === (assassination.hit ? "ASSASSINATION_HIT" : "ASSASSINATION_MISS") &&
        evil < 3 &&
        rejects < v.maxRejects,
    );
  } else
    check(
      (evil === 3 && winReason === "THREE_MISSIONS") ||
        (rejects === v.maxRejects && winReason === "REJECT_LIMIT"),
    );
  const replay = { ...v, roleComposition: composition };
  preparePublicReview(row.locale ?? "en", replay, enabled);
  const detail = details.safeParse(row.detail);
  const decisions =
    detail.success && detail.data.records.length === r.decisions.length
      ? z.array(decisionSchema).safeParse(r.decisions)
      : null;
  const detailed =
    detail.success &&
    decisions?.success &&
    seats.every((id) => decisions.data.some((d) => d.playerId === id)) &&
    decisions.data.every(
      (d, i) =>
        seats.includes(d.playerId) &&
        "playerId" in d.action &&
        d.action.playerId === d.playerId &&
        (d.auto || detail.data.records[i]?.trace),
    )
      ? { ...detail.data, decisions: decisions.data }
      : null;
  // Use only validated public fields, even when reviewing a single seat.
  const view: LearningInput["view"] = { ...replay, players, reveal: { ...v.reveal, missions: [] } };
  return { replay, view, seats, detailed };
}

export async function loadSource(owner: string, id: string) {
  const row = await command<StoredSource | null>(owner, "manual_source", { id });
  if (!row) throw new ExperienceError("MISSING", 404);
  let parsed: ReturnType<typeof parseReplay> | undefined;
  let model: Omit<UserLlmConfig, "apiKey"> | undefined;
  try {
    parsed = parseReplay(row);
  } catch {
    /* Keep existing reports readable. */
  }
  if (row.source === "user" && row.model) {
    const cfg = userLlmConfigSchema.safeParse({ ...row.model, apiKey: "validation-only" });
    if (cfg.success) {
      const { apiKey: _key, ...settings } = cfg.data;
      if (safeModelSettings(settings)) model = settings;
    }
  }
  const unavailable = !parsed ? "DATA" : row.source === "user" && !model ? "MODEL" : undefined;
  const { status, reports, source, endedAt } = row;
  const info = {
    id,
    source,
    endedAt,
    unavailable,
    model: model?.model,
    provider: model?.provider,
    endpoint: model?.baseUrl,
    stage: status?.stage ?? (unavailable ? "unavailable" : "unlearned"),
    previous: status?.runId ?? null,
    unknown: status?.steps.some((s) => ["sent", "unknown"].includes(s.state)),
    detailedCalls: parsed?.detailed ? parsed.seats.length + 1 : null,
  };
  return { info, status, reports, parsed, model };
}

export function inputFor(
  parsed: ReturnType<typeof parseReplay>,
  method: Method,
  library: ExperienceSnapshot,
  locale: "zh" | "en",
): LearningInput {
  const input: LearningInput = { view: parsed.view, locale, library, decisions: [] };
  if (method === "public") return input;
  const d = parsed.detailed;
  if (!d) throw new ExperienceError("UNAVAILABLE");
  // Never attribute a newer version of a strategy to an earlier decision.
  const valid = new Set(library.entries.filter((e) => d.versions[e.id] === e.version).map((e) => e.id));
  input.library = {
    ...library,
    generations: d.generations,
    entries: library.entries.filter((e) => valid.has(e.id)),
  };
  input.decisions = d.decisions.map((record, i) => {
    const { trace, attempt } = d.records[i]!;
    const keep = (id: string) => valid.has(id);
    return {
      ...record,
      attempt: attempt ?? undefined,
      experienceTrace: trace
        ? {
            ...trace,
            eligible: trace.eligible.filter(keep),
            injected: trace.injected.filter(keep),
            used: trace.used.filter(keep),
          }
        : undefined,
    };
  });
  return input;
}
