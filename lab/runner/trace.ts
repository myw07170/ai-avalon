import type { AiDecisionRequest, AiDecisionResult } from "@/lib/ai/decision";
import type { AiDecisionKind, GameState } from "@/lib/game";
import { getLegalActions, toPlayerView } from "@/lib/game";
import { applyMemoryUpdate, type BeliefState } from "@/lib/ai/harness/belief";
import { eligible, recentEntry } from "@/lib/ai/harness/memory-context";
import { createReflection } from "@/lib/ai/harness/reflection";
import { usesRecent } from "@/lib/ai/harness/config";
import type { DecisionRecord } from "@/lib/ai/orchestrator";
import type { TrackedDecision } from "../core/records";
import type { Resolution } from "../core/resolve";
import { forbidden, snapshotSchema, type SeatMemory } from "../core/snapshot";
import type { PlannedGame } from "./experiment";
import type { preparePrompt } from "./prompt";
import type { Connection } from "./remote";

export function safeText<T>(value: T, connection?: Connection): T | null {
  try {
    connection?.assertSafe(value);
    return forbidden(value) ? null : value;
  } catch {
    return null;
  }
}

// The observer advances only from the orchestrator's committed traces. It never owns the game RNG.
export function traceCollector(game: PlannedGame, resolution: Resolution, connection?: Connection) {
  const seats = game.harnesses.map((h) => ({
    tainted: false,
    beliefs: { playerBeliefs: [] } as BeliefState,
    recent: [] as string[],
    reflection: h.memory.reflection === "social_v1" ? createReflection() : undefined,
  }));
  const { groupA, groupB } = resolution.snapshot;
  function memory(id: number, view: AiDecisionRequest<AiDecisionKind>["view"]): SeatMemory {
    const { beliefs, recent, reflection } = seats[id]!;
    return structuredClone({ beliefs, recent, reflection: reflection?.read(view).context });
  }
  return {
    start(
      d: TrackedDecision,
      state: GameState,
      req?: AiDecisionRequest<AiDecisionKind>,
      prepared?: ReturnType<typeof preparePrompt>,
    ) {
      const id = d.playerId,
        view = req?.view ?? toPlayerView(state, id);
      const group = game.preview.seats[id]!.groupId === "A" ? groupA : groupB!;
      const observation = safeText(
        {
          view: { ...view, reveal: null },
          legalActions: req?.legalActions ?? getLegalActions(state, id),
          persona: req?.persona ?? null,
          locale: game.preview.locale,
        },
        connection,
      );
      const privateState = seats[id]!.tainted
        ? null
        : safeText(
            {
              before: memory(id, view),
              context: req?.memory ?? null,
              after: null,
              applied: null,
              changedPlayers: [],
            },
            connection,
          );
      const prompt = prepared
        ? safeText(
            {
              text: prepared.text,
              parts: prepared.parts,
              simulated: !connection,
              visible: prepared.history.visible.map((s) => s.seq),
              verbatim: prepared.history.verbatim.map((s) => s.seq),
              reviewable: prepared.reviewable,
            },
            connection,
          )
        : null;
      d.trace = snapshotSchema.parse({
        schemaVersion: 1,
        decisionId: d.decisionId,
        gameAttemptId: d.gameAttemptId,
        playerId: id,
        kind: d.kind,
        startedAt: d.startedAt,
        batchIndex: d.batchIndex,
        proposalAttempt: d.proposalAttempt,
        status: "started",
        redacted: !observation || !privateState || (!!prepared && !prompt),
        observation,
        privateState,
        config: { model: group.model, harness: group.harness, execution: d.source },
        prompt,
        requests: [],
        response: null,
        experience: null,
      });
    },
    answer(d: TrackedDecision, a: AiDecisionResult<AiDecisionKind>) {
      const trace = d.trace!;
      const response = safeText(
        {
          payload: a.payload,
          proposed: a.memoryUpdate ?? null,
          invalidUpdate: !!a.memoryUpdateValidationFailed,
          fallback: a.fallback,
        },
        connection,
      );
      if (!response) trace.redacted = true;
      trace.response = structuredClone(response);
    },
    commit(d: TrackedDecision, record: DecisionRecord) {
      const t = d.trace!,
        id = d.playerId,
        seat = seats[id]!,
        p = t.privateState;
      t.status = "committed";
      if (record.experienceTrace) {
        const { eligible, injected, used, invalid } = record.experienceTrace;
        t.experience = { eligible, injected, used, invalid };
      }
      if (!p || !t.observation) {
        seat.tainted = true;
        return;
      }
      if (eligible(record)) {
        const mt = record.memoryTrace;
        if (mt?.memoryUpdateStatus === "updated") {
          const delta = structuredClone(t.response?.proposed);
          if (!delta) {
            seat.tainted = true;
            t.redacted = true;
            t.privateState = null;
            return;
          }
          if (!mt.reflection?.predictionMade) delete delta.speechPrediction;
          if (!mt.reflection?.feedback) delete delta.predictionFeedback;
          const next = applyMemoryUpdate(seat.beliefs, delta);
          const ids = new Set([...seat.beliefs.playerBeliefs, ...next.playerBeliefs].map((x) => x.playerId));
          p.changedPlayers = [...ids].filter(
            (i) =>
              JSON.stringify(seat.beliefs.playerBeliefs.find((x) => x.playerId === i)) !==
              JSON.stringify(next.playerBeliefs.find((x) => x.playerId === i)),
          );
          p.applied = delta;
          seat.beliefs = next;
        }
        seat.reflection?.observe(record, p.applied ?? undefined);
        const config = game.harnesses[id]!.memory;
        if (usesRecent(config.strategy)) {
          const line = safeText(recentEntry(record, seats.length), connection);
          if (!line) {
            seat.tainted = true;
            t.redacted = true;
            t.privateState = null;
            return;
          }
          seat.recent.push(line);
          seat.recent = seat.recent.slice(-config.windowSize);
        }
      }
      p.after = memory(id, t.observation.view);
    },
  };
}
