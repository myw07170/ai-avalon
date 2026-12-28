import type {ExperienceSnapshot} from "@/lib/ai/harness/experience";
import {retrieve,visible,counts} from "./experience";
import {traceCollector,safeText} from "./trace";
import {preparePrompt} from "./prompt";
import { randomUUID } from "node:crypto";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { setMaxListeners } from "node:events";
import { runGame, type DecisionRecord } from "@/lib/ai/orchestrator";
import { createMockAiClient } from "@/lib/ai/mock";
import type { AiClient } from "@/lib/ai/decision";
import type { AiDecisionKind, GameEvent, GameState, RngFn } from "@/lib/game";
import { planGames } from "../core/plan";
import type { Resolution } from "../core/resolve";
import type { TrackedDecision, AttemptStatus, AttemptResult } from "../core/records";
import { ProviderQueue, remoteClient, type CallSink, type Connection } from "./remote";

export type PlannedGame = ReturnType<typeof planGames> extends Generator<infer G> ? G : never;
export interface Changes { result:AttemptResult; decisions: TrackedDecision[]; events: GameEvent[]; offset: number }
export interface GameSink extends CallSink {
  begin(game: PlannedGame, attemptId: string): boolean;
  flush(attemptId: string, changes: Changes): void;
  end(game: PlannedGame, attemptId: string, state: GameState, targets: number[] | null,
    status: AttemptStatus, reason: string | null, changes: Changes): void;
}
export interface RunControl {
  signal: AbortSignal;
  pausing():boolean;
  stop(reason: string): void;
}
const utc = () => new Date().toISOString();

async function play(game: PlannedGame, sink: GameSink, control: RunControl,
  queue: ProviderQueue, resolution:Resolution, connection?: Connection,pools:(ExperienceSnapshot|undefined)[]=[]) {
  const attempt = randomUUID();
  if (!sink.begin(game, attempt)) return;
  const local = new AbortController();
  const signal = AbortSignal.any([control.signal, local.signal]);
  setMaxListeners(0, signal);
  const collector=resolution.snapshot.experiment.traceDetailLevel==="detailed"?traceCollector(game,resolution,connection):undefined;
  const current = new Map<number, TrackedDecision>();
  const injected=new WeakMap<TrackedDecision,ReturnType<typeof preparePrompt>["memoryStats"]>();
  const changes = new Map<string, TrackedDecision>();
  const pending = new Set<Promise<unknown>>();
  let state = game.state;
  let targets: number[] | null = null;
  let cursor = 0, sequence = 0, batchIndex = -1;
  let submitting: DecisionRecord | undefined;
  function track(d: TrackedDecision) { changes.set(d.decisionId, d); }
  function snapshot(): Changes {
    return { decisions:Array.from(changes.values()), events:state.log.slice(cursor), offset:cursor,
      result:{missionHistory:state.missionHistory, assassination:state.assassination, legalAssassinationTargets:targets,
        winner:state.winner,winReason:state.winReason} };
  }
  function flush() {
    try { sink.flush(attempt, snapshot()); }
    catch (err) { control.stop("storage_error"); throw err; }
    cursor = state.log.length;
    changes.clear();
  }
  function start(playerId: number, kind: AiDecisionKind, auto: boolean) {
    const previous = current.get(playerId);
    if (previous) {
      if (previous.batchIndex!==batchIndex || previous.kind!==kind || previous.auto!==auto)
        throw new Error("Unexpected decision callback");
      return previous;
    }
    const config = game.harnesses[playerId]?.experience;
    const d: TrackedDecision = {
      batchIndex, preparedAt:null, observation:{history:null,memory:null,experience:{
        use:!!config?.use,learn:!!config?.learn,eligible:null,injected:null,used:null,invalid:null,chars:null,
      }},
      decisionId: randomUUID(), gameAttemptId: attempt, gameId: game.preview.gameId, playerId, kind,
      missionIndex: state.missionIndex, proposalAttempt: kind === "ASSASSINATION" ? null :
        kind === "MISSION_CARD" ? state.proposalHistory.at(-1)?.attempt ?? null : state.rejectCount,
      startedAt: utc(), finishedAt: null, commitIndex: null, errorCategory: null,
      status: "running", committedAction: null, source: auto ? "auto" : connection ? "remote" : "mock",
      auto, fallback: null, rescued: null, legalityChecked: auto ? false : null,
      maxRetries: connection && !auto ? game.modelFor(playerId).maxRetries : 0, attempts: 0, latencyMs: null,
    };
    current.set(playerId, d);
    track(d);
    return d;
  }
  const route = (rng: RngFn): AiClient => ({
    decide(original) {
      const arm=game.preview.seats[original.view.selfId]!.groupId==="A"?0:1;
      const group=arm===0?resolution.snapshot.groupA:resolution.snapshot.groupB!;
      const {req,use,required}=retrieve(original,group,pools[arm],[game.preview.seed,batchIndex,original.view.selfId,original.kind].join("/"));
      const id = req.view.selfId;
      const d = start(id, req.kind, false);
      if (req.kind === "ASSASSINATION") {
        targets = req.legalActions.flatMap(a => a.type === "ASSASSINATE" ? [a.targetId] : []);
        if (connection) flush();
      }
      const model = game.modelFor(id);
      const prepared=preparePrompt(req,game.promptFor(id),undefined,required);
      visible(req,use,prepared.parts.experience);d.use=use;
      d.observation.profile=prepared.profile;
      collector?.start(d,state,req,prepared);
      injected.set(d,prepared.memoryStats);
      const h=d.observation.history;
      if(h){
        h.fullSpeechCount=prepared.history.verbatim.length;
        h.compressedSpeechCount=prepared.history.compressedCount;
        h.droppedSpeechCount=h.originalSpeechCount-h.fullSpeechCount-h.compressedSpeechCount;
        h.injectedHistoryChars=prepared.injectedHistoryChars;
        h.compressionRatio=1-h.injectedHistoryChars/h.originalHistoryChars;
        h.budgetTruncated ||= prepared.history.budgetTruncated;
      }
      if(collector) flush();
      const started = performance.now();
      const task = connection ? queue.use(signal, () => {
        const client = remoteClient(model, rng, d, connection, signal, sink, control.stop, pending, queue,prepared.text);
        return client.decide({ ...req, maxRetries: model.maxRetries });
      }) : createMockAiClient(rng).decide({ ...req, maxRetries: 0 });
      const tracked = task.then(answer => {
        if(use){
          use.used=answer.usedExperienceIds??[];use.invalid=!!answer.invalidExperienceIds;
          if(!connection)use.declared=use.used.length;
          delete answer.debug
        }
        collector?.answer(d,answer);
        // The orchestrator can only further restrict feedback from this final visible set.
        if(!prepared.reviewable && answer.memoryUpdate?.predictionFeedback) delete answer.memoryUpdate.predictionFeedback;
        d.fallback = answer.fallback;
        return answer;
      }, err => {
        d.errorCategory ??= signal.aborted ? "aborted" : "decision_failed";
        throw err;
      }).finally(() => {
        pending.delete(tracked);
        d.latencyMs = performance.now() - started;
        track(d);
      });
      pending.add(tracked);
      return tracked;
    },
  });
  let status: AttemptStatus = "completed";
  let reason: string | null = null;
  try {
    const final = await runGame({
      state, rng: game.rng, locale: game.preview.locale, signal,
      isolatedRng: true, clientForTurn: route, client: route(game.rng),
      harnessByPlayer: Object.fromEntries(game.harnesses.map((h,i)=>[i,h.experience?.use?{...h,experience:{...h.experience,use:false,learn:false}}:h])),
      hooks: {
        async beforeBatch() {
          batchIndex++;
          if (connection || (batchIndex+1) % 16 === 0) flush();
          await yieldTurn();
        },
        onHistoryTrace(t) {
          const d=start(t.playerId,t.decisionKind,false);
          const {historyStrategy,historyWindowSize,originalSpeechCount,fullSpeechCount,compressedSpeechCount,
            droppedSpeechCount,originalHistoryChars,injectedHistoryChars,compressionRatio,budgetTruncated}=t;
          d.observation.history={historyStrategy,historyWindowSize,originalSpeechCount,fullSpeechCount,compressedSpeechCount,
            droppedSpeechCount,originalHistoryChars,injectedHistoryChars,compressionRatio,budgetTruncated};
        },
        onMemoryTrace(t) {
          const d=current.get(t.playerId);
          if (!d || d.batchIndex!==batchIndex || d.kind!==t.decisionKind || d.auto) return;
          const {memoryStrategy,memoryWindowSize,availableMemoryEntries,injectedMemoryEntries,memoryContextChars,
            memoryTruncated,memoryUpdateStatus,memoryUpdateValidationFailed,reflection:r}=t;
          const actual=injected.get(d)??{injectedMemoryEntries,memoryContextChars};
          d.observation.memory={memoryStrategy,memoryWindowSize,availableMemoryEntries,...actual,
            memoryTruncated:memoryTruncated||actual.memoryContextChars<memoryContextChars,memoryUpdateStatus,memoryUpdateValidationFailed,
            reflection:r && {first:r.first,afterMission:r.afterMission,afterVote:r.afterVote,missions:r.missions,
              proposals:r.proposals,changedPlayers:r.changedPlayers,predictionMade:r.predictionMade,
              predictionStatus:r.predictionStatus,feedback:r.feedback}};
          track(d);
        },
        onExperienceTrace(t) {
          const d=current.get(t.playerId);
          if (!d || d.batchIndex!==batchIndex || d.kind!==t.kind || !d.observation.experience) return;
          Object.assign(d.observation.experience,{eligible:t.eligible.length,injected:t.injected.length,
            used:t.used.length,invalid:t.invalid,chars:t.chars});
          track(d);
        },
        onDecisionPrepared(record) {
          const d = record.auto ? start(record.playerId, record.kind, true) : current.get(record.playerId)!;
          if(record.auto) collector?.start(d,state);
          if(d.trace)d.trace.status="prepared";
          d.preparedAt ??= utc();
          Object.assign(d, { fallback: record.fallback, rescued: record.rescued,
            legalityChecked: !record.auto, latencyMs: record.latencyMs });
          track(d);
          // Other seats in this batch can still be waiting on the provider when the process stops.
          if (collector || (connection && current.size>1)) flush();
        },
        onDecision(record) { submitting = record; },
        onState(next) {
          state = next;
          if (!submitting) return;
          const d = current.get(submitting.playerId)!;
          d.status = "completed";
          d.commitIndex = sequence++;
          d.finishedAt = utc();
          d.committedAction = submitting.action;
          if (connection) {
            try { if(!safeText(d.committedAction,connection)) throw new Error("Unsafe action"); }
            catch {
              const action = structuredClone(submitting.action);
              if ("content" in action) action.content = "[redacted]";
              if ("statement" in action) action.statement = "[redacted]";
              d.committedAction = action;
            }
          }
          if(d.use){
            if(submitting.rescued||submitting.result.fallback)d.use.used=[];
            Object.assign(d.observation.experience!,counts(d.use));
            const {eligible,injected,used,invalid,chars}=d.use;
            submitting.experienceTrace={eligible,injected,used,invalid,chars}
          }
          collector?.commit(d,submitting);
          track(d);
          if(collector)flush();
          current.delete(d.playerId);
          submitting = undefined;
        },
      },
    });
    if (final.phase !== "GAME_OVER" || !final.winner || !final.winReason) throw new Error("Invalid ending");
  } catch {
    reason = control.signal.aborted ? String(control.signal.reason) :
      Array.from(current.values()).find(d => d.errorCategory)?.errorCategory ?? "game_failed";
    status = reason === "user_cancelled" ? "cancelled" : reason === "interrupted" ? "interrupted" : "failed";
    local.abort();
  } finally {
    // Promise.all in runGame can reject before other seats or response bodies settle.
    while (pending.size) await Promise.allSettled(Array.from(pending));
    // Let takeTurn deliver late discard callbacks after a sibling rejected Promise.all.
    if (current.size) await yieldTurn();
    for (const d of current.values()) {
      d.status = status === "completed" ? "failed" : status;
      if(d.trace)d.trace.status=d.preparedAt || status==="cancelled" ? "discarded" : status==="interrupted"?"interrupted":"failed";
      d.finishedAt = utc();
      d.errorCategory ??= reason;
      track(d);
    }
    sink.end(game, attempt, state, targets, status, reason, snapshot());
  }
}

export async function executeExperiment(resolution: Resolution, sink: GameSink, control: RunControl, connection?: Connection,pools:(ExperienceSnapshot|undefined)[]=[]) {
  const { concurrency, requestConcurrency, executionMode } = resolution.snapshot.experiment;
  if ((executionMode === "remote") !== !!connection) throw new Error("Execution mode mismatch");
  const games = planGames(resolution);
  const queue = new ProviderQueue(requestConcurrency ?? concurrency);
  async function worker() {
    try {
      while (!control.signal.aborted && !control.pausing()) {
        const item = games.next();
        if (item.done) break;
        await play(item.value, sink, control, queue, resolution, connection,pools);
        await yieldTurn();
      }
    } catch { control.stop("storage_error"); }
  }
  await Promise.all(Array.from({length: Math.min(concurrency, resolution.gameCount)}, worker));
}
