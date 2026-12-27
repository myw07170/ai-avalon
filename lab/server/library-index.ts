import { z } from "zod";
import { digest } from "./snapshots";
import type { Database } from "./database";
import type { Snapshot } from "../core/resolve";
import { validGame } from "../core/performance";
import type { GameStatus, AttemptResult } from "../core/records";

export const archiveKey = (run: string, game: string) => digest(["avalon-game-v1", run, game]);
type Outcome = {
  runId: string;
  gameId: string;
  gameAttemptId: string | null;
  seed: number;
  winner: string;
  reason: string;
  finishedAt: string | null;
};
type Stats = {
  rounds: number | null;
  decisions: number | null;
  calls: number | null;
  tokens: number | null;
  known: number | null;
  estimated: number | null;
  duration: number | null;
};
export type LibraryRow = Outcome &
  Stats & {
    archiveId: string;
    experimentId: string;
    name: string;
    mode: string;
    execution: string;
    level: string;
    playerCount: number;
    locale: string;
    roles: string;
    models: string;
    harnesses: string;
    source: number;
    archived: number;
    favorite: number;
    note: string;
    tags: string;
    removed: number;
  };
export function indexGame(
  db: Database,
  g: Outcome,
  snapshot: Snapshot,
  stats: Stats,
  source: boolean,
  level: string,
) {
  const e = snapshot.experiment,
    scenario = snapshot.scenario,
    groups = snapshot.groupB ? [snapshot.groupA, snapshot.groupB] : [snapshot.groupA];
  const unique = (values: string[]) => JSON.stringify([...new Set(values)]);
  db.write(
    `INSERT INTO game_library(archiveId,runId,gameId,gameAttemptId,seed,experimentId,name,mode,execution,level,finishedAt,
 playerCount,locale,roles,models,harnesses,winner,reason,rounds,decisions,calls,tokens,known,estimated,duration,source)
 VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?) ON CONFLICT(runId,gameId) DO NOTHING`,
    archiveKey(g.runId, g.gameId),
    g.runId,
    g.gameId,
    g.gameAttemptId,
    g.seed,
    e.id,
    e.name,
    e.experimentMode,
    e.executionMode,
    level,
    g.finishedAt,
    scenario.playerCount,
    scenario.locale,
    [...scenario.roles].sort().join(","),
    unique(groups.map((x) => x.model.model)),
    unique(groups.map((x) => x.harness.id)),
    g.winner,
    g.reason,
    stats.rounds,
    stats.decisions,
    stats.calls,
    stats.tokens,
    stats.known,
    stats.estimated,
    stats.duration,
    Number(source),
  );
}
export function duration(start?: string | null, end?: string | null) {
  const ms = Date.parse(end ?? "") - Date.parse(start ?? "");
  return Number.isFinite(ms) && ms >= 0 ? ms : null;
}
export function indexCompleted(db: Database, runId: string, gameId: string) {
  const g = db.one<
    Outcome & { snapshot: string; startedAt: string | null; schemaVersion: number; missions: number | null }
  >(
    `
 SELECT g.runId,g.gameId,g.seed,g.winner,g.winReason reason,g.startedAt,g.finishedAt,r.snapshot,r.schemaVersion,
 CASE WHEN json_valid(g.missionResults) THEN json_array_length(g.missionResults) END missions
 FROM games g JOIN runs r USING(runId) WHERE g.runId=? AND gameId=? AND g.status='completed'`,
    runId,
    gameId,
  );
  if (!g) return false;
  if (g.schemaVersion >= 5 && !g.finishedAt) return false;
  const attempts = db.all<{
    gameAttemptId: string;
    status: GameStatus;
    result: string | null;
    startedAt: string;
    finishedAt: string | null;
  }>("SELECT * FROM game_attempts WHERE runId=? AND gameId=?", runId, gameId);
  const done = attempts.filter((a) => a.status === "completed"),
    a = done[0];
  if (done.length > 1 || (!a && (attempts.length || g.schemaVersion > 1))) return false;
  const result: AttemptResult | null = a?.result ? JSON.parse(a.result) : null;
  if (g.schemaVersion >= 5 && (!result?.winner || !result.winReason || !a?.finishedAt)) return false;
  if (
    !validGame({
      status: "completed",
      winner: g.winner,
      winReason: g.reason,
      attempts: a ? [{ status: a.status, winner: result?.winner, winReason: result?.winReason }] : [],
    })
  )
    return false;
  const attempt = a?.gameAttemptId ?? null;
  const last = db.one<{ event: string }>(
    "SELECT event FROM game_events WHERE gameAttemptId=? ORDER BY position DESC LIMIT 1",
    attempt,
  );
  if (last) {
    const endings = db.one<{ n: number }>(
      "SELECT count(*) n FROM game_events WHERE gameAttemptId=? AND CASE WHEN json_valid(event) THEN json_extract(event,'$.kind')='GAME_OVER' ELSE 1 END",
      attempt,
    );
    if (endings?.n !== 1) return false;
    const e = JSON.parse(last.event);
    if (e.kind !== "GAME_OVER" || e.winner !== g.winner || e.reason !== g.reason) return false;
  } else if (g.schemaVersion >= 5) return false;
  const stats = db.one<Stats>(
    `SELECT count(*) decisions,
 max(CASE WHEN d.kind!='ASSASSINATION' AND json_valid(d.data) THEN json_extract(d.data,'$.missionIndex')+1 END) rounds, sum(CASE WHEN json_valid(h.profile) THEN json_extract(h.profile,'$.estimatedInput') END) estimated
 FROM decisions d LEFT JOIN harness_observations h USING(decisionId)
 WHERE d.gameAttemptId=? AND d.commitIndex IS NOT NULL`,
    attempt,
  )!;
  const usage = db.one<Pick<Stats, "tokens" | "known" | "calls">>(
    `SELECT count(*) calls,sum(totalTokens) tokens,count(totalTokens) known
 FROM decisions d JOIN llm_calls c USING(decisionId) WHERE d.gameAttemptId=?`,
    attempt,
  )!;
  const snapshot: Snapshot = JSON.parse(g.snapshot);
  indexGame(
    db,
    { ...g, gameAttemptId: attempt },
    snapshot,
    {
      ...stats,
      ...usage,
      decisions: stats.decisions || null,
      calls: attempt ? usage.calls : null,
      rounds: stats.rounds ?? result?.missionHistory?.length ?? g.missions,
      duration: duration(a?.startedAt ?? g.startedAt, a?.finishedAt ?? g.finishedAt),
    },
    true,
    snapshot.experiment.traceDetailLevel ?? "basic",
  );
  return true;
}
export function backfill(db: Database) {
  let cursor = 0;
  for (;;) {
    const rows = db.all<{ seq: number; runId: string; gameId: string }>(
      `SELECT g.rowid seq,g.runId,g.gameId FROM games g
  WHERE g.rowid>? AND g.status='completed' AND NOT EXISTS(SELECT 1 FROM game_library l WHERE l.runId=g.runId AND l.gameId=g.gameId)
  ORDER BY g.rowid LIMIT 64`,
      cursor,
    );
    if (!rows.length) return;
    db.transaction(() => {
      for (const r of rows) {
        try {
          indexCompleted(db, r.runId, r.gameId);
        } catch (error) {
          if (!(error instanceof SyntaxError || error instanceof TypeError)) throw error;
          console.warn("Skipped malformed historical game", r.seq);
        }
        cursor = r.seq;
      }
    });
  }
}

const str = z.string().max(256);
const date = z.iso
  .datetime({ offset: true })
  .transform((v) => new Date(v).toISOString())
  .optional();
const filters = z.strictObject({
  page: z.coerce.number().int().min(0).max(9999999).default(0),
  search: str.optional(),
  from: date,
  to: date,
  experimentId: str.optional(),
  runId: str.optional(),
  model: str.optional(),
  harness: str.optional(),
  playerCount: z.coerce.number().int().optional(),
  locale: str.optional(),
  roles: str.optional(),
  mode: str.optional(),
  winner: str.optional(),
  reason: str.optional(),
  execution: str.optional(),
  level: str.optional(),
  tag: str.optional(),
  favorite: z.enum(["1", "0"]).optional(),
  removed: z.enum(["1", "0"]).default("0"),
  sort: z.enum(["recent", "oldest", "duration", "decisions", "tokens", "rounds", "seed"]).default("recent"),
});
export function libraryPage(db: Database, raw: unknown, all = false) {
  const q = filters.parse(raw),
    terms = ["(x.archiveId IS NOT NULL)=?"],
    args: (string | number)[] = [+q.removed];
  function add(where: string, value: string | number) {
    terms.push(where);
    args.push(value);
  }
  for (const key of [
    "experimentId",
    "runId",
    "playerCount",
    "locale",
    "roles",
    "mode",
    "winner",
    "reason",
    "execution",
    "level",
  ] as const)
    if (q[key] != null) add("g." + key + "=?", q[key]);
  if (q.search)
    add(
      "instr(lower(g.name||' '||g.experimentId||' '||g.runId||' '||g.gameId||' '||g.archiveId||' '||coalesce(a.note,'')),lower(?))>0",
      q.search,
    );
  if (q.from) add("g.finishedAt>=?", q.from);
  if (q.to) add("g.finishedAt<?", q.to);
  if (q.favorite) add("coalesce(a.favorite,0)=?", +q.favorite);
  if (q.tag) add("EXISTS(SELECT 1 FROM game_tags t WHERE t.archiveId=g.archiveId AND t.tag=?)", q.tag);
  if (q.model) add("? IN(SELECT value FROM json_each(g.models))", q.model);
  if (q.harness) add("? IN(SELECT value FROM json_each(g.harnesses))", q.harness);
  const order = {
    recent: "finishedAt DESC",
    oldest: "finishedAt",
    seed: "seed",
    duration: "duration DESC",
    tokens: "tokens DESC",
    decisions: "decisions DESC",
    rounds: "rounds DESC",
  }[q.sort];
  const sql =
    " FROM game_library g LEFT JOIN game_annotations a USING(archiveId) LEFT JOIN library_exclusions x USING(archiveId) WHERE " +
    terms.join(" AND ");
  const total = db.one<{ n: number }>("SELECT count(*) n" + sql, ...args)!.n;
  const items = db.all<LibraryRow>(
    `SELECT ${
      all
        ? "g.archiveId"
        : `g.*,coalesce(a.favorite,0) favorite,coalesce(a.note,'') note,x.archiveId IS NOT NULL removed,
  EXISTS(SELECT 1 FROM game_archives b WHERE b.archiveId=g.archiveId) archived,
  (SELECT json_group_array(tag) FROM game_tags t WHERE t.archiveId=g.archiveId) tags`
    }` +
      sql +
      " ORDER BY " +
      order +
      ",g.archiveId" +
      (all ? "" : " LIMIT 20 OFFSET ?"),
    ...args,
    ...(all ? [] : [q.page * 20]),
  );
  return { total, items };
}
export function facets(db: Database) {
  const values = (field: string) =>
    db
      .all<{ value: string }>("SELECT DISTINCT " + field + " value FROM game_library ORDER BY value")
      .map((r) => r.value);
  return {
    experiments: values("experimentId"),
    models: [...new Set(values("models").flatMap((v) => JSON.parse(v) as string[]))],
    harnesses: [...new Set(values("harnesses").flatMap((v) => JSON.parse(v) as string[]))],
    roles: values("roles"),
    tags: db.all<{ tag: string }>("SELECT DISTINCT tag FROM game_tags ORDER BY tag").map((r) => r.tag),
  };
}
