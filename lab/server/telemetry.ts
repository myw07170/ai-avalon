import { setImmediate as yieldTurn } from "node:timers/promises";
import { planGames } from "../core/plan";
import type { Resolution } from "../core/resolve";
import type { TrackedDecision, LlmCall, AttemptStatus, GameStatus, RunStatus } from "../core/records";
import type { GameState } from "@/lib/game";
import type { Changes, GameSink, PlannedGame } from "../runner/experiment";
import { indexCompleted } from "./library-index";
import { collectBlobs, persistSnapshot } from "./snapshots";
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
    if (pairId) db.write(`INSERT OR IGNORE INTO pairs(runId,pairId,seed,gameIds,groupAssignments,status,reason) VALUES(?,?,?,?,?,'planned',NULL)`, this.id, pairId, seed,
      JSON.stringify(["game-" + seed + "-1", "game-" + seed + "-2"]),
      JSON.stringify([{GOOD:"A", EVIL:"B"}, {GOOD:"B", EVIL:"A"}]));
    const data = opening(game);
    const inserted = db.write(`INSERT OR IGNORE INTO games(runId,gameId,pairId,seed,status,opening,good,evil)
      VALUES(?,?,?,?,'planned',?,?,?)`, this.id, gameId, pairId, seed, data, good, evil);
    if (!inserted) {
      if (!db.one("SELECT 1 FROM games WHERE runId=? AND gameId=? AND opening=? AND good=? AND evil=?",
        this.id, gameId, data, good, evil)) throw new OpeningMismatch();
      return;
    }
    if (pairId && good === "B") {
      const valid = db.one(`SELECT 1 FROM games WHERE runId=? AND pairId=? AND opening=? AND good=? AND evil=?`,
        this.id,pairId,data,evil,good);
      db.write("UPDATE pairs SET openingValid=? WHERE runId=? AND pairId=?",Number(!!valid),this.id,pairId);
    }
    for (const s of seats) db.write("INSERT INTO players VALUES(?,?,?,?,?,?,?,?,?,?)", this.id, gameId,
      s.playerId, s.seat, s.role, s.faction, s.personaId, s.groupId, s.harnessPresetId, s.modelPresetId);
  }
  async prepare(resolution: Resolution, signal: AbortSignal, pausing:()=>boolean) {
    const games = planGames(resolution);
    let done = false;
    while (!done && !signal.aborted && !pausing()) {
      this.db.transaction(() => {
        for (let n = 0; n < 100; n++) {
          const item = games.next();
          if (item.done) { done = true; break; }
          this.plan(item.value);
        }
        this.db.write("UPDATE runs SET elapsedMs=? WHERE runId=?",this.elapsed(),this.id);
      });
      await yieldTurn();
    }
  }
  begin(game: PlannedGame, attemptId: string) {
    const { gameId, pairId } = game.preview;
    const db = this.db;
    return db.transaction(() => {
      const time = now();
      if (!db.write(`UPDATE games SET status='running',startedAt=coalesce(startedAt,?),finishedAt=NULL,failureReason=NULL,
        missionResults=NULL,assassination=NULL,legalAssassinationTargets=NULL
        WHERE runId=? AND gameId=? AND status IN ('planned','interrupted')
        AND EXISTS(SELECT 1 FROM runs WHERE runs.runId=games.runId AND status='running' AND reason IS NULL)`, time, this.id, gameId)) return false;
      if (pairId) db.write("UPDATE pairs SET status='running',reason=NULL WHERE runId=? AND pairId=?", this.id, pairId);
      db.write(`INSERT INTO game_attempts(gameAttemptId,runId,gameId,status,startedAt,attemptIndex)
        SELECT ?,?,?,'running',?,count(*) FROM game_attempts WHERE runId=? AND gameId=?`,
        attemptId,this.id,gameId,time,this.id,gameId);
      db.event(this.id, gameId + " started");
      return true;
    });
  }
  private decision({observation, trace,use, ...d}: TrackedDecision) {
    if(use&&d.commitIndex!=null)this.db.write("INSERT OR REPLACE INTO experience_uses VALUES(?,?,?,?)",d.decisionId,this.id,use.snapshot,JSON.stringify(use));
    if(trace)persistSnapshot(this.db,this.id,d.gameId,trace);
    this.db.write(`INSERT INTO decisions(decisionId,gameAttemptId,playerId,kind,status,commitIndex,data,ownerRunId) VALUES(?,?,?,?,?,?,?,?) ON CONFLICT(decisionId) DO UPDATE SET
      status=excluded.status,commitIndex=excluded.commitIndex,data=excluded.data`,
      d.decisionId,d.gameAttemptId,d.playerId,d.kind,d.status,d.commitIndex,JSON.stringify(d),this.id);
    const {history,memory,experience} = observation;
    this.db.write(`INSERT INTO harness_observations VALUES(?,?,?,?,?) ON CONFLICT(decisionId) DO UPDATE SET
      history=excluded.history,memory=excluded.memory,experience=excluded.experience,profile=excluded.profile`, d.decisionId,
      history && JSON.stringify(history),memory && JSON.stringify(memory),experience && JSON.stringify(experience),observation.profile?JSON.stringify(observation.profile):null);
  }
  private append(attempt:string, {decisions,events,offset,result}:Changes) {
    for (const d of decisions) this.decision(d);
    this.db.write("UPDATE game_attempts SET result=? WHERE gameAttemptId=?",JSON.stringify(result),attempt);
    events.forEach((event, i) => this.db.write("INSERT INTO game_events(gameAttemptId,position,event,ownerRunId) VALUES(?,?,?,?)", attempt, offset+i, JSON.stringify(event),this.id));
    this.db.write("UPDATE runs SET elapsedMs=? WHERE runId=?", this.elapsed(), this.id);
  }
  flush(attempt: string, changes: Changes) {
    if (!changes.decisions.length && !changes.events.length) return;
    this.db.transaction(() => this.append(attempt,changes));
  }
  reserve(d: TrackedDecision, c: LlmCall) {
    return this.db.transaction(() => {
      if (!this.db.write(`UPDATE runs SET reserved=reserved+1,elapsedMs=? WHERE runId=? AND status IN ('running','pausing')
        AND reason IS NULL AND reserved<maxApiCalls AND EXISTS(
          SELECT 1 FROM game_attempts WHERE gameAttemptId=? AND gameId=? AND runId=runs.runId AND status='running'
        )`, this.elapsed(),this.id,d.gameAttemptId,d.gameId)) return false;
      this.decision({...d,attempts:c.attemptIndex+1});
      this.db.write(`INSERT INTO llm_calls(callId,runId,decisionId,attemptIndex,providerProfileId,requestedModel,startedAt,estimatedInput,retryTokens,status)
        VALUES(?,?,?,?,?,?,?,?,?,'running')`, c.callId,this.id,c.decisionId,c.attemptIndex,c.providerProfileId,c.requestedModel,c.startedAt!,c.estimatedInput??null,c.retryTokens??null);
      return true;
    });
  }
  parsed(id:string, index:number, status:NonNullable<LlmCall["parseStatus"]>) {
    this.db.write("UPDATE llm_calls SET parseStatus=? WHERE runId=? AND decisionId=? AND attemptIndex=?",status,this.id,id,index);
  }
  finish(c: LlmCall) {
    this.db.write(`UPDATE llm_calls SET actualModel=?,finishedAt=?,latencyMs=?,status=?,errorCategory=?,
      cachedTokens=?,reasoningTokens=?,inputTokens=?,outputTokens=?,totalTokens=?,totalDerived=?,usageComplete=? WHERE callId=? AND status='running'`, c.actualModel,c.finishedAt!,
      c.latencyMs,c.status,c.errorCategory,c.cachedTokens??null,c.reasoningTokens??null,c.inputTokens,c.outputTokens,c.totalTokens,Number(c.totalDerived),Number(c.inputTokens!==null && c.outputTokens!==null && c.totalTokens!==null),c.callId);
  }
  end(game: PlannedGame, attempt: string, state: GameState, targets: number[] | null, status: AttemptStatus, reason: string | null, changes: Changes) {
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
        const games = db.all<{status:GameStatus; good:string; evil:string; opening:string}>(`
          SELECT status,good,evil,opening FROM games WHERE runId=? AND pairId=? ORDER BY gameId`, this.id, pairId);
        const [a,b] = games;
        if (a && b && a.status === "completed" && b.status === "completed") {
          const valid = a.opening === b.opening && a.good === b.evil && a.evil === b.good && a.good !== a.evil;
          db.write("UPDATE pairs SET status=?,reason=?,openingValid=? WHERE runId=? AND pairId=?",
            valid ? "completed" : "incomplete", valid ? null : "opening_mismatch",Number(valid),this.id,pairId);
        }
      }
      if(status==="completed")indexCompleted(db,this.id,gameId);
      db.event(this.id, gameId + " " + status + (reason ? " · " + reason : ""));
    });
  }
}

export class OpeningMismatch extends Error {}

export function settle(db: Database, id: string, status: Exclude<RunStatus,"planned"|"running"|"pausing">,
  reason: string | null, elapsedMs: number, recovered=false) {
  const time = now();
  db.transaction(() => {
    const paused = status === "paused";
    // A crash between cancelling a paused run and rebuilding its summary must not leave stale results.
    db.write("DELETE FROM run_summaries WHERE runId=?",id);
    db.write("DELETE FROM evaluations WHERE runId=?",id);
    if (!paused) {
      db.write(`UPDATE llm_calls SET status='interrupted',uncertain=1,errorCategory='unknown_outcome'
        WHERE runId=? AND status='running'`, id);
      db.write("UPDATE decision_snapshots SET status=CASE status WHEN 'prepared' THEN 'discarded' ELSE 'interrupted' END WHERE runId=? AND status IN ('started','prepared')",id);
      db.write(`UPDATE decisions SET status='interrupted',data=json_set(data,'$.status','interrupted','$.errorCategory','interrupted')
        WHERE status='running' AND gameAttemptId IN (SELECT gameAttemptId FROM game_attempts WHERE runId=?)`, id);
      db.write(`UPDATE game_attempts SET status='interrupted',errorCategory='interrupted'
        WHERE runId=? AND status='running'`, id);
      const interrupted = status === "interrupted";
      db.write(`UPDATE games SET status=?,failureReason=?,cancelledByUser=?,finishedAt=?
        WHERE runId=? AND (status IN ('running','interrupted') OR (status='planned' AND ?=0))`,
        status === "completed" ? "failed" : status, reason,Number(status==="cancelled"),interrupted ? null : time,id,Number(interrupted));
    }
    db.write(`UPDATE pairs SET status='incomplete', reason=coalesce(nullif(nullif(reason,'paused'),'interrupted'),
      (SELECT failureReason FROM games g WHERE g.runId=pairs.runId AND g.pairId=pairs.pairId AND failureReason IS NOT NULL
        ORDER BY g.status='failed' DESC,g.gameId LIMIT 1),?)
      WHERE runId=? AND status!='completed'`, paused ? "paused" : reason ?? "missing_game",id);
    db.write("UPDATE runs SET status=?,reason=?,elapsedMs=?,finishedAt=? WHERE runId=?",
      status,reason,elapsedMs,paused || status==="interrupted" ? null : time,id);
    db.write(`UPDATE run_segments SET endedAt=?,elapsedMs=?-baseMs,status=?,reason=?
      WHERE runId=? AND status IS NULL`,recovered ? null : time,elapsedMs,status,reason,id);
    // A final memory snapshot supersedes the prepared one. Reclaim only unreferenced blobs.
    if(db.one("SELECT 1 FROM decision_snapshots WHERE runId=? LIMIT 1",id))collectBlobs(db);
    db.event(id,status + (reason ? " · " + reason : ""),status,reason);
  });
}
