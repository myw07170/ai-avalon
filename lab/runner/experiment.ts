import { randomUUID } from "node:crypto";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { setMaxListeners } from "node:events";
import { runGame, type DecisionRecord } from "@/lib/ai/orchestrator";
import { createMockAiClient } from "@/lib/ai/mock";
import type { AiClient } from "@/lib/ai/decision";
import type { AiDecisionKind, GameEvent, GameState, RngFn } from "@/lib/game";
import { planGames } from "../core/plan";
import type { Resolution } from "../core/resolve";
import type { LabDecision, Status } from "../core/records";
import { ProviderQueue, remoteClient, type CallSink, type Connection } from "./remote";

export type PlannedGame = ReturnType<typeof planGames> extends Generator<infer G> ? G : never;
export interface Changes { decisions: LabDecision[]; events: GameEvent[]; offset: number }
export interface GameSink extends CallSink {
  begin(game: PlannedGame, attemptId: string): boolean;
  flush(attemptId: string, changes: Changes): void;
  end(game: PlannedGame, attemptId: string, state: GameState, targets: number[] | null,
    status: Status, reason: string | null, changes: Changes): void;
}
export interface RunControl {
  signal: AbortSignal;
  stop(reason: string): void;
}
const utc = () => new Date().toISOString();

async function play(game: PlannedGame, sink: GameSink, control: RunControl,
  queue: ProviderQueue, connection?: Connection) {
  const attempt = randomUUID();
  if (!sink.begin(game, attempt)) return;
  const local = new AbortController();
  const signal = AbortSignal.any([control.signal, local.signal]);
  setMaxListeners(0, signal);
  const current = new Map<number, LabDecision>();
  const changes = new Map<string, LabDecision>();
  const pending = new Set<Promise<unknown>>();
  let state = game.state;
  let targets: number[] | null = null;
  let cursor = 0, sequence = 0, batches = 0;
  let submitting: DecisionRecord | undefined;
  function track(d: LabDecision) { changes.set(d.decisionId, d); }
  function snapshot(): Changes {
    return { decisions:Array.from(changes.values()), events:state.log.slice(cursor), offset:cursor };
  }
  function flush() {
    try { sink.flush(attempt, snapshot()); }
    catch (err) { control.stop("storage_error"); throw err; }
    cursor = state.log.length;
    changes.clear();
  }
  function start(playerId: number, kind: AiDecisionKind, auto: boolean) {
    const d: LabDecision = {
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
    decide(req) {
      const id = req.view.selfId;
      const d = start(id, req.kind, false);
      if (req.kind === "ASSASSINATION") targets = req.legalActions.flatMap(a => a.type === "ASSASSINATE" ? [a.targetId] : []);
      const model = game.modelFor(id);
      const started = performance.now();
      const task = connection ? queue.use(signal, () => {
        const client = remoteClient(model, rng, d, connection, signal, sink, control.stop, pending, queue);
        return client.decide({ ...req, maxRetries: model.maxRetries });
      }) : createMockAiClient(rng).decide({ ...req, maxRetries: 0 });
      pending.add(task);
      return task.then(answer => {
        d.fallback = answer.fallback;
        return answer;
      }, err => {
        d.errorCategory ??= signal.aborted ? "aborted" : "decision_failed";
        throw err;
      }).finally(() => {
        pending.delete(task);
        d.latencyMs = performance.now() - started;
        track(d);
      });
    },
  });
  let status: Status = "completed";
  let reason: string | null = null;
  try {
    const final = await runGame({
      state, rng: game.rng, locale: game.preview.locale, signal,
      isolatedRng: true, clientForTurn: route, client: route(game.rng),
      harnessByPlayer: Object.fromEntries(game.harnesses.entries()),
      hooks: {
        async beforeBatch() {
          if (connection || ++batches % 16 === 0) flush();
          await yieldTurn();
        },
        onDecisionPrepared(record) {
          const d = record.auto ? start(record.playerId, record.kind, true) : current.get(record.playerId)!;
          Object.assign(d, { fallback: record.fallback, rescued: record.rescued,
            legalityChecked: !record.auto, latencyMs: record.latencyMs });
          track(d);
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
            try { connection.assertSafe(d.committedAction); }
            catch {
              const action = structuredClone(submitting.action);
              if ("content" in action) action.content = "[redacted]";
              if ("statement" in action) action.statement = "[redacted]";
              d.committedAction = action;
            }
          }
          track(d);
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
    for (const d of current.values()) {
      d.status = status === "completed" ? "failed" : status;
      d.finishedAt = utc();
      d.errorCategory ??= reason;
      track(d);
    }
    sink.end(game, attempt, state, targets, status, reason, snapshot());
  }
}

export async function executeExperiment(resolution: Resolution, sink: GameSink, control: RunControl, connection?: Connection) {
  const { concurrency, executionMode } = resolution.snapshot.experiment;
  if ((executionMode === "remote") !== !!connection) throw new Error("Execution mode mismatch");
  const games = planGames(resolution);
  const queue = new ProviderQueue(concurrency);
  async function worker() {
    try {
      while (!control.signal.aborted) {
        const item = games.next();
        if (item.done) break;
        await play(item.value, sink, control, queue, connection);
        await yieldTurn();
      }
    } catch { control.stop("storage_error"); }
  }
  await Promise.all(Array.from({length: Math.min(concurrency, resolution.gameCount)}, worker));
}
