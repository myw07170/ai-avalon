import { z } from "zod";
import type { Manager } from "./manager";
import type {
  GameSummary,
  RecordKind,
  LabDecision,
  GameAttempt,
  AttemptEvent,
  ObservationRecord,
  CallRecord,
} from "../core/records";
import { decisionSchema, gameSchema } from "../core/research";
import { InvalidConfig } from "../core/resolve";
import type { Resolution } from "../core/resolve";
import { previewPlan } from "../core/plan";

const terminal = "('completed','failed','cancelled')";
export function unlocked(m: Manager, id: string, seed: number) {
  return !!m.db.one(
    `SELECT 1 FROM runs r WHERE runId=? AND
 (SELECT count(*) FROM games g WHERE g.runId=r.runId AND seed=? AND status IN ${terminal})=CASE WHEN r.pairCount>0 THEN 2 ELSE 1 END`,
    id,
    seed,
  );
}
export function preview(m: Manager, res: Resolution) {
  return previewPlan(res).map((g) => {
    const protectedSeed = m.db
      .all<{ runId: string }>(
        `SELECT runId FROM runs WHERE status NOT IN ${terminal}
 AND ? BETWEEN json_extract(snapshot,'$.experiment.seedStart') AND json_extract(snapshot,'$.experiment.seedStart')+json_extract(snapshot,'$.experiment.seedCount')-1
 AND json_extract(snapshot,'$.scenario.playerCount')=?`,
        g.seed,
        res.snapshot.scenario.playerCount,
      )
      .some((r) => !unlocked(m, r.runId, g.seed));
    return protectedSeed ? { ...g, seats: [] } : g;
  });
}
const number = z.int().nonnegative(),
  playerId = number,
  team = z.array(number);
const action = z.discriminatedUnion("type", [
  z.object({ type: z.literal("PROPOSE_TEAM"), playerId, team, statement: z.string() }),
  z.object({ type: z.literal("SPEAK"), playerId, content: z.string() }),
  z.object({ type: z.literal("CAST_VOTE"), playerId, approve: z.boolean() }),
  z.object({ type: z.literal("CAST_MISSION_CARD"), playerId, success: z.boolean() }),
  z.object({ type: z.literal("ASSASSINATE"), playerId, targetId: number }),
]);
const event = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("GAME_STARTED"), playerCount: number }),
  z.object({ kind: z.literal("LEADER_CHANGED"), leaderId: number, missionIndex: number }),
  z.object({ kind: z.literal("TEAM_PROPOSED"), leaderId: number, team, attempt: number }),
  z.object({ kind: z.literal("SPEECH"), seq: number, playerId }),
  z.object({
    kind: z.literal("VOTE_RESOLVED"),
    approved: z.boolean(),
    votes: z.record(z.string().regex(/^\d+$/), z.boolean()),
    rejectCount: number,
  }),
  z.object({
    kind: z.literal("MISSION_RESOLVED"),
    missionIndex: number,
    succeeded: z.boolean(),
    failCount: number,
  }),
  z.object({ kind: z.literal("ASSASSINATION"), assassinId: number, targetId: number, hit: z.boolean() }),
  z.object({ kind: z.literal("GAME_OVER"), winner: z.string(), reason: z.string() }),
]);
function publicEvent(e: AttemptEvent, visible: boolean) {
  const value = event.parse(e.event);
  if (!visible && value.kind === "ASSASSINATION") return null;
  return { ...e, event: value };
}
function projectDecision(
  id: string,
  d: LabDecision,
  visible: boolean,
  complete: boolean,
  obs?: ObservationRecord,
  calls: CallRecord[] = [],
) {
  const data = decisionSchema.parse({
    ...d,
    runId: id,
    history: obs?.history,
    memory: obs?.memory,
    experience: obs?.experience,profile:visible?obs?.profile:null,
    calls,
  });
  const parsed = action.safeParse(d.committedAction);
  const a = parsed.success && parsed.data.playerId === d.playerId && d.commitIndex !== null ? parsed.data : null;
  const publicSpeech = a?.type === "SPEAK" || a?.type === "PROPOSE_TEAM";
  return {
    ...data,
    ...(!visible ? { memory: null, experience: null, history: null } : {}),
    playerId: visible ? data.playerId : null,
    kind: visible ? data.kind : null,
    committedAction: publicSpeech || (visible && complete) ? a : null,
    calls: visible
      ? data.calls
      : data.calls.map(({ requestedModel: _, actualModel: __, providerProfileId: ___, ...c }) => ({
          ...c,
          requestedModel: null,
          actualModel: null,
          providerProfileId: null,
        })),
  };
}
function attempt(a: GameAttempt) {
  const { result, ...info } = a;
  return {
    ...info,
    result: result
      ? {
          winner: result.winner,
          winReason: result.winReason,
          missionHistory: result.missionHistory.map(
            ({ missionIndex, attempt, leaderId, team, failCount, succeeded }) => ({
              missionIndex,
              attempt,
              leaderId,
              team,
              failCount,
              succeeded,
            }),
          ),
        }
      : null,
  };
}
export function gameView(m: Manager, id: string, key: string) {
  const g = m.game(id, key),
    visible = unlocked(m, id, g.seed) && g.status === "completed";
  const clean = gameSchema.parse({ ...g, attempts: [], pair: null });
  const { players, seats, rngState: _, assassination, legalAssassinationTargets: __, ...summary } = clean;
  return {
    ...summary,
    visible,
    players: visible ? players : [],
    seats: visible ? seats : [],
    assassination: visible ? assassination : null,
  };
}
const refSchema = z.object({
  decisionId: z.string(),
  gameAttemptId: z.string(),
  gameId: z.string(),
  kind: z.string(),
  playerId,
  commitIndex: number.nullable(),
});
// Raw Queries are trusted by Research. Browser access always crosses this projection.
export function recordsView(m: Manager, id: string, kind: RecordKind, params: Record<string, string>) {
  const page = m.records(id, kind, params);
  if (kind === "games" || kind === "segments" || kind === "events" || kind === "pairs") return page;
  const visible = new Map<string, boolean>();
  const paired = m.get(id).pairCount > 0;
  const items: unknown[] = [];
  for (const item of page.items) {
    if (!("gameAttemptId" in item)) continue;
    if (kind === "attempts") {
      items.push(attempt(item as GameAttempt));
      continue;
    }
    const aid = item.gameAttemptId;
    const a = m.db.one<{ seed: number; status: string; gameId: string; gameStatus: string }>(
      "SELECT seed,a.status,a.gameId,g.status gameStatus FROM game_attempts a JOIN games g USING(runId,gameId) WHERE a.runId=? AND gameAttemptId=?",
      id,
      aid,
    );
    if (!a || a.gameId !== item.gameId) continue;
    if (!visible.has(aid)) visible.set(aid, a.gameStatus === "completed" && unlocked(m, id, a.seed));
    const ok = visible.get(aid)!;
    if (kind === "gameEvents") {
      const e = publicEvent(item as AttemptEvent, ok);
      if (e) items.push(e);
      continue;
    }
    if (kind === "decisions") {
      const d = projectDecision(id, item as LabDecision, ok, a.status === "completed");
      items.push(ok ? d : { ...d, committedAction: null });
      continue;
    }
    const ref = refSchema.parse(item);
    const link = ok ? ref : { ...ref, kind: null, playerId: null };
    if (kind === "calls") {
      const c = decisionSchema.shape.calls.parse([item])[0]!;
      items.push({
        ...link,
        ...c,
        runId: id,
        budgetReserved: true,
        ...(!ok ? { providerProfileId: null, requestedModel: null, actualModel: null } : {}),
      });
    } else {
      const o = item as ObservationRecord;
      items.push({
        ...link,
        history: ok || !paired ? decisionSchema.shape.history.parse(o.history) : null,
        memory: ok ? decisionSchema.shape.memory.parse(o.memory) : null,
        profile: ok ? decisionSchema.shape.profile.parse(o.profile):null,
        experience: ok ? decisionSchema.shape.experience.parse(o.experience) : null,
      });
    }
  }
  return { items, nextCursor: page.nextCursor };
}
export function inspect(m: Manager, id: string, key: string, input: unknown) {
  const q = z
    .strictObject({
      attempt: z.string().min(1).max(128).optional(),
      decision: z.string().min(1).max(128).optional(),
    })
    .parse(input);
  const game = gameView(m, id, key);
  const attempts = Array.from(m.batches(id, "attempts", { gameId: key }))
    .flat()
    .map(attempt);
  const selected = q.attempt ? attempts.find((a) => a.gameAttemptId === q.attempt) : attempts.at(-1);
  if (q.attempt && !selected) throw new InvalidConfig("Attempt not found.");
  const pair = game.pairId ? m.pair(id, game.pairId).gameIds.find((g) => g !== key) : null;
  const filter = {
    gameId: key,
    gameAttemptId: z.uuid().safeParse(selected?.gameAttemptId).success ? selected?.gameAttemptId : undefined,
  };
  const all = <K extends RecordKind>(kind: K) =>
    selected
      ? Array.from(m.batches(id, kind, filter))
          .flat()
          .filter((v) => "gameAttemptId" in v && v.gameAttemptId === selected.gameAttemptId)
      : [];
  const obs = new Map(all("telemetry").map((o) => [o.decisionId, o]));
  const calls = new Map<string, CallRecord[]>();
  for (const c of all("calls")) {
    const list = calls.get(c.decisionId) ?? [];
    list.push(c);
    calls.set(c.decisionId, list);
  }
  const decisions = all("decisions")
    .map((d) =>
      projectDecision(
        id,
        d,
        game.visible,
        selected?.status === "completed",
        obs.get(d.decisionId),
        calls.get(d.decisionId),
      ),
    )
    .sort((a, b) => (a.commitIndex ?? Infinity) - (b.commitIndex ?? Infinity));
  const speeches = decisions
    .map((d) => d.committedAction)
    .filter((a) => a?.type === "PROPOSE_TEAM" || a?.type === "SPEAK");
  const timeline = all("gameEvents")
    .sort((a, b) => a.position - b.position)
    .flatMap((e) => {
      const value = publicEvent(e, game.visible)?.event;
      if (!value) return [];
      const speech = value.kind === "SPEECH" ? speeches[value.seq] : null;
      const content =
        value.kind === "SPEECH" && speech?.playerId === value.playerId
          ? speech.type === "SPEAK"
            ? speech.content
            : speech.statement
          : null;
      return [{ position: e.position, event: value, content }];
    });
  if (q.decision && !decisions.some((d) => d.decisionId === q.decision))
    throw new InvalidConfig("Decision not found.");
  return {
    game,
    attempts,
    selected,
    pair,
    timeline,
    decisions: (q.decision ? decisions.filter((d) => d.decisionId === q.decision) : decisions).map((d) =>
      game.visible ? d : { ...d, committedAction: null },
    ),
  };
}
export type Inspection = ReturnType<typeof inspect>;

const signals = {
  fallback: "json_extract(d.data,'$.fallback')=1",
  rescue: "json_extract(d.data,'$.rescued')=1",
  retry: "c.attemptIndex>0 AND c.uncertain=0",
  uncertain: "c.uncertain=1",
  missing: "c.callId IS NOT NULL AND coalesce(c.usageComplete,0)=0",
  uncommitted: "d.commitIndex IS NULL",
  error: "d.status='failed' OR c.errorCategory IS NOT NULL OR c.parseStatus IN ('invalid_json','invalid_action')",
  observation: "coalesce(json_extract(d.data,'$.auto'),0)=0 AND (h.history IS NULL OR h.memory IS NULL)",
};
export type GameRow = GameSummary & {
  good: string;
  evil: string;
  flags: string[];
  calls: number;
  decisions: number;
};
export function searchGames(m: Manager, id: string, input: unknown) {
  m.get(id);
  const q = z
    .strictObject({
      page: z.coerce.number().int().min(0).max(9999999).default(0),
      seed: z.coerce.number().int().nonnegative().optional(),
      pairId: z.string().optional(),
      status: z.string().optional(),
      winner: z.string().optional(),
      reason: z.string().optional(),
      group: z.enum(["A", "B"]).optional(),
      flag: z.enum([...Object.keys(signals), "any"]).optional(),
      fallback: z.enum(["yes", "no"]).optional(),
      rescue: z.enum(["yes", "no"]).optional(),
    })
    .parse(input);
  const fields = Object.entries(signals);
  const sql = `WITH stats AS (SELECT a.gameId,count(distinct d.decisionId) decisions,count(c.callId) calls,
 ${fields.map(([key, expr]) => "max(CASE WHEN " + expr + " THEN 1 ELSE 0 END) AS " + key).join(",")}
 FROM game_attempts a JOIN decisions d USING(gameAttemptId) LEFT JOIN llm_calls c USING(decisionId)
 LEFT JOIN harness_observations h USING(decisionId) WHERE a.runId=? GROUP BY a.gameId)
 SELECT g.runId,g.gameId,g.pairId,g.seed,g.status,g.winner,g.winReason,g.failureReason,g.startedAt,g.finishedAt,g.good,g.evil,
 coalesce(decisions,0) decisions,coalesce(calls,0) calls,${fields.map(([k]) => "stats." + k).join(",")}
 FROM games g LEFT JOIN stats USING(gameId) WHERE g.runId=?`;
  const terms: string[] = [],
    args: (string | number)[] = [id, id];
  for (const [field, val] of Object.entries({
    seed: q.seed,
    pairId: q.pairId,
    status: q.status,
    winner: q.winner,
    winReason: q.reason,
  })) {
    if (val !== undefined) {
      terms.push("g." + field + "=?");
      args.push(val);
    }
  }
  if (q.group) {
    terms.push("(CASE g.winner WHEN 'GOOD' THEN good WHEN 'EVIL' THEN evil END)=?");
    args.push(q.group);
  }
  for (const key of ["fallback", "rescue"] as const)
    if (q[key]) terms.push("stats." + key + "=" + (q[key] === "yes" ? 1 : 0));
  if (q.flag)
    terms.push(
      q.flag === "any"
        ? "(g.status IN ('failed','interrupted','cancelled') OR " +
            fields.map(([k]) => "stats." + k + "=1").join(" OR ") +
            ")"
        : "stats." + q.flag + "=1",
    );
  const query = sql + terms.map((s) => " AND " + s).join("");
  const rows = m.db.all<GameRow & Record<string, unknown> & { total: number }>(
    "SELECT *,count(*) OVER() AS total FROM (" + query + ") ORDER BY seed,gameId LIMIT 20 OFFSET ?",
    ...args,
    q.page * 20,
  );
  return {
    total: rows[0]?.total ?? 0,
    items: rows.map((r) => ({ ...r, flags: fields.filter(([k]) => r[k]).map(([k]) => k) })),
  };
}
