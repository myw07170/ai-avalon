import { setImmediate as yieldTurn } from "node:timers/promises";
import { Worker } from "node:worker_threads";
import { z } from "zod";
import { evaluate, type EvaluationJob } from "../core/engine";
import { bootstrap } from "../core/statistics";
import {
  decisionSchema,
  gameSchema,
  runSchema,
  version,
  type Bootstrap,
  type PairResult,
  type ResearchRecord,
} from "../core/research";
import { InvalidConfig } from "../core/resolve";
import type { GameAttempt, LlmCall } from "../core/records";
import { now } from "./database";
import type { Reports } from "./results";

const threaded: Bootstrap = (...args) =>
  new Promise((resolve, reject) => {
    // Only trusted program code is evaluated. Data is transferred via structured clone.
    const worker = new Worker(
      'const {parentPort,workerData}=require("node:worker_threads");parentPort.postMessage((' +
        bootstrap.toString() +
        ")(...workerData))",
      { eval: true, workerData: args },
    );
    worker.once("message", resolve);
    worker.once("error", reject);
    worker.once("exit", (code) => {
      if (code) reject(Error("Worker stopped"));
    });
  });
type RawDecision = {
  seq: number;
  decisionId: string;
  gameAttemptId: string;
  kind: string;
  status: string;
  playerId: number;
  commitIndex: number | null;
  data: string;
  history: string | null;
  memory: string | null;
  experience: string | null;
  profile:string|null;
};
const parse = (v: string | null) => (v ? JSON.parse(v) : null);
const stable = "status NOT IN ('running','planned','pausing')";

export class Research {
  private tail = Promise.resolve();
  constructor(readonly runs: Reports) {}
  get db() {
    return this.runs.db;
  }
  recover() {
    this.db.write("DELETE FROM evaluations WHERE status IN ('pending','running') OR version!=?", version);
    const stale = this.db.all<{ runId: string }>(`SELECT runId FROM runs WHERE ${stable}
      AND runId NOT IN (SELECT runId FROM evaluations WHERE status IN ('ready','failed')) ORDER BY rowid DESC`);
    for (const { runId } of stale) this.schedule(runId);
  }
  revision(id: string) {
    const r = this.db.one<{ revision: number }>(
      `SELECT coalesce((SELECT max(id) FROM run_events WHERE runId=?),0) revision
      FROM runs WHERE runId=? AND ${stable}`,
      id,
      id,
    );
    if (!r) throw new InvalidConfig("A stable run is required.");
    return r.revision;
  }
  input(id: string) {
    return runSchema.parse({ ...this.runs.details(id), revision: this.revision(id) });
  }
  async *records(id: string, revision: number): AsyncGenerator<ResearchRecord> {
    const check = () => {
      if (this.revision(id) !== revision) throw new InvalidConfig("Run changed.");
    };
    check();
    yield { type: "run", data: this.input(id) };
    let games = 0,
      decisions = 0,
      calls = 0,
      seed = -1,
      key = "";
    while (true) {
      check();
      const batch = this.db.all<{ gameId: string; seed: number }>(
        "SELECT gameId,seed FROM games WHERE runId=? AND (seed,gameId)>(?,?) ORDER BY seed,gameId LIMIT 32",
        id,
        seed,
        key,
      );
      if (!batch.length) break;
      for (const row of batch) {
        seed = row.seed;
        key = row.gameId;
        const g = this.runs.game(id, key);
        const attempts = this.db
          .all<
            Omit<GameAttempt, "result"> & { result: string | null }
          >("SELECT * FROM game_attempts WHERE runId=? AND gameId=? ORDER BY rowid", id, key)
          .map((a) => {
            const result = parse(a.result);
            return { ...result, ...a, missionResults: result?.missionHistory };
          });
        const pair = g.pairId
          ? this.db.one<{
              gameIds: string;
              groupAssignments: string;
              pairId: string;
              seed: number;
              reason: string | null;
            }>("SELECT * FROM pairs WHERE runId=? AND pairId=?", id, g.pairId)
          : null;
        const data = gameSchema.parse({
          ...g,
          rolesUnlocked: g.status==="completed" && (!g.pairId || this.db.one<{n:number}>(
            "SELECT count(*) n FROM games WHERE runId=? AND seed=? AND status IN ('completed','failed','cancelled')",id,seed)?.n===2),
          attempts,
          pair: pair
            ? { ...pair, gameIds: parse(pair.gameIds), groupAssignments: parse(pair.groupAssignments) }
            : null,
        });
        yield { type: "game", data };
        games++;
        for (const a of attempts) {
          let cursor = 0;
          while (true) {
            check();
            const page = this.db.all<RawDecision>(
              `SELECT d.rowid seq,d.decisionId,d.gameAttemptId,d.kind,d.status,d.playerId,d.commitIndex,
              d.data,h.history,h.memory,h.experience,h.profile FROM decisions d LEFT JOIN harness_observations h USING(decisionId)
              WHERE d.gameAttemptId=? AND d.rowid>? ORDER BY d.rowid LIMIT 128`,
              a.gameAttemptId,
              cursor,
            );
            if (!page.length) break;
            for (const { seq, data: raw, history, memory, experience, profile, ...ref } of page) {
              cursor = seq;
              const requests = this.db
                .all<LlmCall>(
                  "SELECT * FROM llm_calls WHERE decisionId=? AND runId=? ORDER BY attemptIndex",
                  ref.decisionId,
                  id,
                )
                .map((c) => ({
                  ...c,
                  uncertain: !!c.uncertain,
                  totalDerived: c.totalDerived == null ? null : !!c.totalDerived,
                  usageComplete: c.usageComplete == null ? null : !!c.usageComplete,
                }));
              const d = decisionSchema.parse({
                ...parse(raw),
                ...ref,
                gameId: key,
                runId: id,
                history: parse(history),
                memory: parse(memory),
                experience: parse(experience),profile:parse(profile),
                calls: requests,
              });
              yield { type: "decision", data: d };
              decisions++;
              calls += requests.length;
            }
            await yieldTurn();
            if (page.length < 128) break;
          }
        }
      }
      await yieldTurn();
    }
    check();
    yield { type: "end", data: { runId: id, games, decisions, calls } };
  }
  job(id: string): EvaluationJob {
    const row = this.db.one<{
      status: EvaluationJob["status"];
      data: string | null;
      revision: number;
      error: string | null;
    }>("SELECT * FROM evaluations WHERE runId=?", id);
    if (!row) {
      this.runs.get(id);
      return { status: "inactive", revision: 0, result: null, error: null };
    }
    const { status, revision, data, error } = row;
    return { status, revision, result: parse(data), error };
  }
  ready(id: string) {
    const job = this.job(id);
    if (job.status !== "ready" || !job.result || job.revision !== this.revision(id))
      throw new InvalidConfig("Evaluation is not ready.");
    return job.result;
  }
  pairs(id: string, params: unknown) {
    this.ready(id);
    const { cursor, limit, games, outcome } = z
      .strictObject({
        cursor: z.coerce.number().int().nonnegative().default(0),
        limit: z.coerce.number().int().min(1).max(250).default(100),
        games: z.literal("1").optional(),
        outcome: z.enum(["A", "B", "split", "incomplete"]).optional(),
      })
      .parse(params);
    const { seedStart } = this.input(id).snapshot.experiment;
    const planned = this.runs.get(id).pairCount;
    const itemsFilter = " FROM evaluation_pairs WHERE runId=? AND json_extract(data,'$.outcome') IS ?";
    let total = planned;
    let seeds: number[] = [];
    if (outcome === "incomplete") {
      // A pause during plan generation leaves trailing seeds with no stored pair.
      const finished = this.db.all<{ seed: number }>(
        "SELECT seed FROM evaluation_pairs WHERE runId=? AND json_extract(data,'$.outcome') IS NOT 'incomplete' ORDER BY seed",
        id,
      );
      total -= finished.length;
      let next = seedStart + cursor;
      for (const { seed } of finished) {
        if (seeds.length === limit) break;
        while (next < seed && seeds.length < limit) seeds.push(next++);
        next++;
      }
      while (next < seedStart + planned && seeds.length < limit) seeds.push(next++);
    } else if (outcome) {
      total = this.db.one<{ n: number }>("SELECT count(*) n" + itemsFilter, id, outcome)!.n;
      seeds = this.db
        .all<{
          seed: number;
        }>("SELECT seed" + itemsFilter + " ORDER BY seed LIMIT ? OFFSET ?", id, outcome, limit, cursor)
        .map((r) => r.seed);
    } else {
      for (let i = cursor; i < Math.min(cursor + limit, planned); i++) seeds.push(seedStart + i);
    }
    const items: PairResult[] = [];
    for (const seed of seeds) {
      const row = this.db.one<{ data: string }>(
        "SELECT data FROM evaluation_pairs WHERE runId=? AND seed=?",
        id,
        seed,
      );
      items.push(
        row
          ? parse(row.data)
          : { seed, pairId: "pair-" + seed, gameIds: [], reasons: ["not_generated"], outcome: "incomplete" },
      );
    }
    return {
      items: games
        ? items.map((p) => {
            const summaries = this.runs.records(id, "games", { pairId: p.pairId }).items;
            const verified =
              !p.reasons.length &&
              summaries.length === 2 &&
              summaries.every((g) => g.status === "completed" && g.seed === p.seed);
            const seats = verified
              ? this.db.all<{ seat: number; faction: string; role: string }>(
                  "SELECT seat,faction,role FROM players WHERE runId=? AND gameId=? ORDER BY seat",
                  id,
                  p.gameIds[0]!,
                )
              : [];
            return { ...p, games: summaries, seats };
          })
        : items,
      total,
      nextCursor: cursor + limit < total ? cursor + limit : null,
    };
  }
  schedule(id: string) {
    const revision = this.revision(id);
    const changed = this.db.write(
      `INSERT INTO evaluations(runId,revision,version,status) VALUES(?,?,?,'pending')
      ON CONFLICT(runId) DO UPDATE SET status='pending',revision=excluded.revision,version=excluded.version,data=NULL,error=NULL
      WHERE revision!=excluded.revision OR status NOT IN ('pending','running')`,
      id,
      revision,
      version,
    );
    if (changed) this.enqueue(id, revision);
    return this.job(id);
  }
  private enqueue(id: string, revision: number) {
    this.tail = this.tail
      .then(async () => {
        if (!this.db.write("UPDATE evaluations SET status='running' WHERE runId=? AND revision=?", id, revision))
          return;
        this.db.write("DELETE FROM evaluation_pairs WHERE runId=?", id);
        let buffer: PairResult[] = [];
        const flush = () => {
          if (this.revision(id) !== revision) throw Error("Stale evaluation");
          this.db.transaction(() => {
            for (const p of buffer)
              this.db.write("INSERT INTO evaluation_pairs VALUES(?,?,?)", id, p.seed, JSON.stringify(p));
          });
          buffer = [];
        };
        const result = await evaluate(
          this.records(id, revision),
          (p) => {
            buffer.push(p);
            if (buffer.length === 100) flush();
          },
          threaded,
        );
        flush();
        this.db.write(
          "UPDATE evaluations SET status='ready',data=? WHERE runId=? AND revision=?",
          JSON.stringify({ ...result, generatedAt: now() }),
          id,
          revision,
        );
      })
      .catch(() => {
        try {
          this.db.write(
            "UPDATE evaluations SET status='failed',error='evaluation_failed' WHERE runId=? AND revision=?",
            id,
            revision,
          );
        } catch {
          console.error("Cannot persist evaluation state.");
        }
      });
  }
  idle() {
    return this.tail;
  }
}
