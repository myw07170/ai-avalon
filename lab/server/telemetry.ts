import { setImmediate as yieldTurn } from "node:timers/promises";
import { planGames } from "../core/plan";
import type { Resolution } from "../core/resolve";
import type { LabDecision, LlmCall, Status } from "../core/records";
import type { GameState } from "@/lib/game";
import type { Changes, GameSink, PlannedGame } from "../runner/experiment";
import { Database, now } from "./database";

function opening(game: PlannedGame) {
  return JSON.stringify({ config: game.state.config, locale: game.preview.locale, rngState: game.rng.getState(),
    initialLeaderId: game.state.currentLeaderId, seats: game.preview.seats.map(({playerId, role, personaId, name}) =>
      ({playerId, role, personaId, name})) });
}
export class Telemetry implements GameSink {
  constructor(private db: Database, private id: string, private elapsed: () => number) {}

  private plan(game: PlannedGame) {
    const { gameId, pairId, seed, good, evil, seats } = game.preview;
    const db = this.db;
    if (pairId) db.write(`INSERT OR IGNORE INTO pairs VALUES(?,?,?,?,?,'planned',NULL)`, this.id, pairId, seed,
      JSON.stringify(["game-" + seed + "-1", "game-" + seed + "-2"]),
      JSON.stringify([{GOOD:"A", EVIL:"B"}, {GOOD:"B", EVIL:"A"}]));
    const data = opening(game);
    const inserted = db.write(`INSERT OR IGNORE INTO games(runId,gameId,pairId,seed,status,opening,good,evil)
      VALUES(?,?,?,?,'planned',?,?,?)`, this.id, gameId, pairId, seed, data, good, evil);
    if (!inserted) {
      if (!db.one("SELECT 1 FROM games WHERE runId=? AND gameId=? AND opening=? AND good=? AND evil=?",
        this.id, gameId, data, good, evil)) throw new Error("Opening mismatch");
      return;
    }
    for (const s of seats) db.write("INSERT INTO players VALUES(?,?,?,?,?,?,?,?,?,?)", this.id, gameId,
      s.playerId, s.seat, s.role, s.faction, s.personaId, s.groupId, s.harnessPresetId, s.modelPresetId);
  }
  async prepare(resolution: Resolution, signal: AbortSignal) {
    const games = planGames(resolution);
    let done = false;
    while (!done && !signal.aborted) {
      this.db.transaction(() => {
        for (let n = 0; n < 100; n++) {
          const item = games.next();
          if (item.done) { done = true; break; }
          this.plan(item.value);
        }
      });
      await yieldTurn();
    }
  }
  begin(game: PlannedGame, attemptId: string) {
    const { gameId, pairId } = game.preview;
    const db = this.db;
    return db.transaction(() => {
      const time = now();
      if (!db.write(`UPDATE games SET status='running',startedAt=?,finishedAt=NULL,failureReason=NULL
        WHERE runId=? AND gameId=? AND status IN ('planned','interrupted')`, time, this.id, gameId)) return false;
      if (pairId) db.write("UPDATE pairs SET status='running',reason=NULL WHERE runId=? AND pairId=?", this.id, pairId);
      db.write("INSERT INTO game_attempts VALUES(?,?,?,'running',?,NULL,NULL)", attemptId, this.id, gameId, time);
      db.event(this.id, gameId + " started");
      return true;
    });
  }
  private decision(d: LabDecision) {
    this.db.write(`INSERT INTO decisions VALUES(?,?,?,?,?,?,?) ON CONFLICT(decisionId) DO UPDATE SET
      status=excluded.status,commitIndex=excluded.commitIndex,data=excluded.data`,
      d.decisionId,d.gameAttemptId,d.playerId,d.kind,d.status,d.commitIndex,JSON.stringify(d));
  }
  private append(attempt:string, {decisions,events,offset}:Changes) {
    for (const d of decisions) this.decision(d);
    events.forEach((event, i) => this.db.write("INSERT INTO game_events VALUES(?,?,?)", attempt, offset+i, JSON.stringify(event)));
    this.db.write("UPDATE runs SET elapsedMs=? WHERE runId=?", this.elapsed(), this.id);
  }
  flush(attempt: string, changes: Changes) {
    if (!changes.decisions.length && !changes.events.length) return;
    this.db.transaction(() => this.append(attempt,changes));
  }
  reserve(d: LabDecision, c: LlmCall) {
    return this.db.transaction(() => {
      if (!this.db.write(`UPDATE runs SET reserved=reserved+1 WHERE runId=? AND status='running'
        AND reason IS NULL AND reserved<maxApiCalls`, this.id)) return false;
      this.decision({...d,attempts:c.attemptIndex+1});
      this.db.write(`INSERT INTO llm_calls(callId,runId,decisionId,attemptIndex,providerProfileId,requestedModel,startedAt,status)
        VALUES(?,?,?,?,?,?,?,'running')`, c.callId,this.id,c.decisionId,c.attemptIndex,c.providerProfileId,c.requestedModel,c.startedAt!);
      return true;
    });
  }
  finish(c: LlmCall) {
    this.db.write(`UPDATE llm_calls SET actualModel=?,finishedAt=?,latencyMs=?,status=?,errorCategory=?,
      inputTokens=?,outputTokens=?,totalTokens=?,totalDerived=? WHERE callId=?`, c.actualModel,c.finishedAt!,
      c.latencyMs,c.status,c.errorCategory,c.inputTokens,c.outputTokens,c.totalTokens,Number(c.totalDerived),c.callId);
  }
  end(game: PlannedGame, attempt: string, state: GameState, targets: number[] | null, status: Status, reason: string | null, changes: Changes) {
    const {gameId, pairId} = game.preview;
    const db = this.db;
    const time = now();
    db.transaction(() => {
      this.append(attempt,changes);
      db.write("UPDATE game_attempts SET status=?,finishedAt=?,errorCategory=? WHERE gameAttemptId=?", status,time,reason,attempt);
      db.write(`UPDATE games SET status=?,finishedAt=?,failureReason=?,cancelledByUser=?,winner=?,winReason=?,
        missionResults=?,assassination=?,legalAssassinationTargets=? WHERE runId=? AND gameId=?`,
        status,time,reason,Number(status==="cancelled"),state.winner,state.winReason,
        JSON.stringify(state.missionHistory.map(({missionIndex,attempt,succeeded,failCount}) => ({missionIndex,attempt,succeeded,failCount}))),
        JSON.stringify(state.assassination),JSON.stringify(targets),this.id,gameId);
      if (pairId) {
        const games = db.all<{status:Status; good:string; evil:string; opening:string}>(`
          SELECT status,good,evil,opening FROM games WHERE runId=? AND pairId=? ORDER BY gameId`, this.id, pairId);
        const [a,b] = games;
        if (a && b && a.status === "completed" && b.status === "completed") {
          const valid = a.opening === b.opening && a.good === b.evil && a.evil === b.good && a.good !== a.evil;
          db.write("UPDATE pairs SET status=?,reason=? WHERE runId=? AND pairId=?",
            valid ? "completed" : "incomplete", valid ? null : "opening_mismatch",this.id,pairId);
        }
      }
      db.event(this.id, gameId + " " + status + (reason ? " · " + reason : ""));
    });
  }
}

export function settle(db: Database, id: string, status: Status, reason: string | null, elapsedMs: number) {
  const time = now();
  db.transaction(() => {
    db.write(`UPDATE llm_calls SET status='interrupted',uncertain=1,errorCategory='unknown_outcome'
      WHERE runId=? AND status='running'`, id);
    db.write(`UPDATE decisions SET status='interrupted',data=json_set(data,'$.status','interrupted','$.errorCategory','interrupted')
      WHERE status='running' AND gameAttemptId IN (SELECT gameAttemptId FROM game_attempts WHERE runId=?)`, id);
    db.write(`UPDATE game_attempts SET status='interrupted',errorCategory='interrupted'
      WHERE runId=? AND status='running'`, id);
    const interrupted = status === "interrupted";
    db.write(`UPDATE games SET status=?,failureReason=?,cancelledByUser=?,finishedAt=?
      WHERE runId=? AND (status IN ('running','interrupted') OR (status='planned' AND ?=0))`,
      status === "completed" ? "failed" : status, reason,Number(status==="cancelled"),interrupted ? null : time,id,Number(interrupted));
    db.write(`UPDATE pairs SET status='incomplete', reason=coalesce(reason,
      (SELECT failureReason FROM games g WHERE g.runId=pairs.runId AND g.pairId=pairs.pairId AND failureReason IS NOT NULL LIMIT 1),?)
      WHERE runId=? AND status!='completed'`, reason ?? "missing_game",id);
    db.write("UPDATE runs SET status=?,reason=?,elapsedMs=?,finishedAt=? WHERE runId=?",
      status,reason,elapsedMs,interrupted ? null : time,id);
    db.event(id,status + (reason ? " · " + reason : ""));
  });
}
