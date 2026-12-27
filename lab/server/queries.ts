import { z } from "zod";
import type { Database } from "./database";
import { InvalidConfig, type Snapshot } from "../core/resolve";
import type {
  AttemptResult,
  GameRecord,
  Page,
  PairRecord,
  PlayerRecord,
  RecordKind,
  RecordQuery,
  Records,
} from "../core/records";
import type { UsageQuery } from "../core/runs";
import { usage } from "./usage";

const gameId = z.string().regex(/^game-\d{1,10}-[12]$/);
const pairId = z.string().regex(/^pair-\d{1,10}$/);
const pageSchema = z.strictObject({
  limit: z.coerce.number().int().min(1).max(250).default(100),
  cursor: z.coerce.number().int().nonnegative().default(0),
  gameId: gameId.optional(),
  pairId: pairId.optional(),
  gameAttemptId: z.uuid().optional(),
  decisionId: z.uuid().optional(),
});

const decisionJoin = "decisions d JOIN game_attempts a USING(gameAttemptId)";
const ref = "a.gameId,d.gameAttemptId,d.playerId,d.kind,d.commitIndex";
const gameFields =
  "g.runId,g.gameId,g.seed,g.pairId,g.status,g.winner,g.winReason,g.startedAt,g.finishedAt,g.failureReason";
// Only these fixed fragments participate in SQL. Query values are always bound.
const sources: Record<RecordKind, [string, string, string, string]> = {
  games: ["games g", "g", gameFields, "g"],
  pairs: ["pairs p", "p", "p.*", "p"],
  attempts: ["game_attempts a", "a", "a.*", "a"],
  decisions: [decisionJoin, "d", "d.data,d.decisionId,d.status," + ref, "d"],
  calls: [decisionJoin + " JOIN llm_calls c ON c.decisionId=d.decisionId", "c", "c.*," + ref, "c"],
  events: ["run_events e", "e", "e.id,e.time,e.message,e.status,e.reason", "e"],
  gameEvents: [
    "game_events e JOIN game_attempts a USING(gameAttemptId)",
    "e",
    "e.gameAttemptId,e.position,e.event,a.gameId",
    "e",
  ],
  telemetry: [
    decisionJoin + " LEFT JOIN harness_observations h USING(decisionId)",
    "d",
    ref + ",d.decisionId,h.history,h.memory,h.experience,h.profile",
    "d",
  ],
  segments: ["run_segments s", "s", "s.*", "s"],
};
const bool = (v: unknown) => (v === null ? null : !!v);
type Row = Record<string, string | number | null>;
const json = (v: unknown) => (typeof v === "string" ? JSON.parse(v) : null);
function decode<K extends RecordKind>(kind: K, row: Row): Records[K] {
  const parsed = () => {
    switch (kind) {
      case "pairs":
        return {
          ...row,
          openingValid: bool(row.openingValid),
          gameIds: json(row.gameIds),
          groupAssignments: json(row.groupAssignments),
        };
      case "decisions": {
        const { data, ...ref } = row;
        return { batchIndex: null, preparedAt: null, ...json(data), ...ref };
      }
      case "calls":
        return {
          ...row,
          budgetReserved: true,
          uncertain: !!row.uncertain,
          totalDerived: bool(row.totalDerived),
          usageComplete: bool(row.usageComplete),
        };
      case "attempts":
        return { ...row, result: json(row.result) };
      case "gameEvents":
        return { ...row, event: json(row.event) };
      case "telemetry":
        return { ...row, history: json(row.history), memory: json(row.memory), experience: json(row.experience), profile:json(row.profile) };
      default:
        return row;
    }
  };
  return parsed() as Records[K];
}

export class Queries {
  constructor(readonly db: Database) {}
  usage(input: UsageQuery = {}) {
    return usage(this.db, input);
  }
  records<K extends RecordKind>(id: string, kind: K, input: RecordQuery = {}): Page<Records[K]> {
    if (!this.db.one("SELECT 1 FROM runs WHERE runId=?", id)) throw new InvalidConfig("Run not found.");
    const q = pageSchema.parse(input);
    const [from, alias, fields, owner] = sources[kind];
    const scoped = owner === "d" || kind === "gameEvents";
    const clauses = [owner + (scoped ? ".ownerRunId=?" : ".runId=?"), alias + ".rowid>?"];
    const args: (string | number)[] = [id, q.cursor];
    const decision = kind === "decisions" || kind === "telemetry" || kind === "calls";
    const attempt = decision || kind === "attempts" || kind === "gameEvents";
    function filter(value: string | undefined, sql: string | false) {
      if (value === undefined) return;
      if (!sql) throw new InvalidConfig("Unsupported filter for this record type.");
      clauses.push(sql);
      args.push(value);
    }
    filter(q.gameId, kind === "games" ? "g.gameId=?" : attempt && "a.gameId=?");
    filter(
      q.pairId,
      kind === "games" || kind === "pairs"
        ? alias + ".pairId=?"
        : attempt && "a.gameId IN (SELECT gameId FROM games WHERE runId=a.runId AND pairId=?)",
    );
    filter(q.gameAttemptId, attempt && "a.gameAttemptId=?");
    filter(q.decisionId, decision && "d.decisionId=?");
    const rows = this.db.all<Row & { seq: number }>(
      `SELECT ${alias}.rowid AS seq,${fields} FROM ${from}
      WHERE ${clauses.join(" AND ")} ORDER BY ${alias}.rowid LIMIT ?`,
      ...args,
      q.limit + 1,
    );
    const nextCursor = rows.length > q.limit ? rows[q.limit - 1]!.seq : null;
    return { items: rows.slice(0, q.limit).map(({ seq, ...row }) => decode(kind, row)), nextCursor };
  }
  *batches<K extends RecordKind>(id: string, kind: K, query: RecordQuery = {}) {
    let cursor = query.cursor;
    do {
      const page: Page<Records[K]> = this.records(id, kind, { ...query, cursor });
      if (page.items.length) yield page.items;
      cursor = page.nextCursor ?? undefined;
    } while (cursor !== undefined);
  }
  pair(id: string, key: string): PairRecord {
    const pair = this.records(id, "pairs", { pairId: key }).items[0];
    if (!pair) throw new InvalidConfig("Pair not found.");
    return pair;
  }
  game(id: string, key: string): GameRecord {
    const row = this.db.one<Row>(
      `SELECT ${gameFields},opening,good,evil,cancelledByUser,missionResults,
      assassination,legalAssassinationTargets,snapshot FROM games g JOIN runs r USING(runId)
      WHERE g.runId=? AND gameId=?`,
      id,
      gameId.parse(key),
    );
    if (!row) throw new InvalidConfig("Game not found.");
    const { opening, snapshot, good, evil, ...summary } = row;
    const config: Snapshot = json(snapshot);
    const players = this.db
      .all<
        Omit<PlayerRecord, "modelVersion" | "harnessVersion">
      >("SELECT * FROM players WHERE runId=? AND gameId=? ORDER BY playerId", id, key)
      .map((p) => {
        const group = p.groupId === "A" ? config.groupA : config.groupB!;
        return { ...p, harnessVersion: group.harness.version, modelVersion: group.model.version };
      });
    const last = this.db.one<{ result: string | null }>(
      "SELECT result FROM game_attempts WHERE runId=? AND gameId=? ORDER BY rowid DESC LIMIT 1",
      id,
      key,
    );
    const result: AttemptResult | null = json(last?.result);
    return {
      ...summary,
      ...json(opening),
      players,
      groupAssignment: { GOOD: good, EVIL: evil },
      cancelledByUser: !!row.cancelledByUser,
      missionResults: json(row.missionResults),
      missionHistory: result?.missionHistory ?? null,
      assassination: json(row.assassination),
      legalAssassinationTargets: result?.legalAssassinationTargets ?? json(row.legalAssassinationTargets),
    };
  }
}
