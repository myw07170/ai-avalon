import { z } from "zod";
import type { AiDecisionKind, PlayerView, PublicProposalRecord, Speech } from "../../game/types";
import { fromDisplaySeatNumber, toDisplaySeatNumber } from "../../seat-number";
import type { DecisionRecord } from "../orchestrator";
import type { PromptCopy } from "../prompt-copy";
import { feedbackSchema, isSpeech, predictionSchema, type MemoryUpdate } from "./belief";

const index = z.int().nonnegative();
const focus = z.strictObject({
  first: z.boolean(), afterMission: z.boolean(), afterVote: z.boolean(),
});
export const reflectionTraceSchema = focus.extend({
  missions: index, proposals: index, changedPlayers: index, predictionMade: z.boolean(),
  predictionStatus: z.enum(["none", "pending", "hit", "miss", "unknown"]),
  feedback: z.enum(["supported", "contradicted", "unknown"]).optional(),
});
type Trace = z.infer<typeof reflectionTraceSchema>;

export const priorSchema = z.strictObject({
  mission: z.int().min(1).max(5), attempt: z.int().positive(),
  prediction: predictionSchema, reviewed: z.boolean(), feedback: feedbackSchema.optional(),
});
export const reflectionContextSchema = focus.extend({ prior: priorSchema.optional() });
export type ReflectionContext = z.infer<typeof reflectionContextSchema>;
type Prior = z.infer<typeof priorSchema>;
type VisibleLine = Pick<Speech, "seq" | "playerId" | "missionIndex" | "attempt">;

/** Only a matching public proposal can resolve a vote forecast. */
export function checkVote(proposals: readonly PublicProposalRecord[], missionIndex: number,
  attempt: number, playerId: number, approve?: boolean) {
  const proposal = proposals.find(p => p.missionIndex === missionIndex && p.attempt === attempt);
  if (!proposal) return "pending";
  const actual = proposal.votes[playerId];
  if (proposal.forced || actual === undefined || approve === undefined) return "unknown";
  return actual === approve ? "hit" : "miss";
}

export function validPrior(prior: Prior, view: PlayerView) {
  const target = fromDisplaySeatNumber(prior.prediction.playerId);
  return Array.isArray(view.players) && Array.isArray(view.speeches) && !!view.roleComposition &&
    target >= 0 && target < view.players.length && target !== view.selfId &&
    (!prior.prediction.role || view.roleComposition[prior.prediction.role] > 0) &&
    view.speeches.some(s => s?.playerId === view.selfId && s.missionIndex === prior.mission - 1 &&
      s.attempt === prior.attempt - 1);
}

/** Response visibility is limited to kept quotes and verbatim lines from the same discussion. */
export function canReview(prior: Prior, view: PlayerView, visible: readonly VisibleLine[]) {
  if (prior.reviewed || (!prior.prediction.suspicion && !prior.prediction.role) || !validPrior(prior, view)) return false;
  const own = view.speeches.find(s => s.playerId === view.selfId &&
    s.missionIndex === prior.mission - 1 && s.attempt === prior.attempt - 1)!;
  return visible.some(s => s.seq > own.seq && s.missionIndex === own.missionIndex &&
    s.attempt === own.attempt && s.playerId === fromDisplaySeatNumber(prior.prediction.playerId));
}

/** Replayed from eligible decisions, including decisions with no memory delta. */
export function createReflection() {
  let last: Trace | undefined;
  let prior: Prior | undefined;
  let recent: number[] = [];
  return {
    observe(record: DecisionRecord, update?: MemoryUpdate) {
      const trace = record.memoryTrace?.reflection;
      if (!trace) return;
      last = trace;
      if (trace.predictionStatus !== "pending") prior = undefined;
      else if (prior && update?.predictionFeedback) prior = { ...prior, reviewed: true, feedback: update.predictionFeedback };
      const prediction = update?.speechPrediction;
      if (prediction) {
        prior = { mission: record.missionIndex + 1, attempt: record.attempt! + 1,
          prediction: { ...prediction, playerId: toDisplaySeatNumber(prediction.playerId) }, reviewed: false };
      }
      if (update?.playerBeliefs) {
        recent = [...new Set([...update.playerBeliefs.map(p => p.playerId), ...recent])];
      }
    },
    read(view: PlayerView) {
      const missions = view.missionHistory.length;
      const proposals = view.proposalHistory.length;
      const flags = {
        first: !last, afterMission: missions > (last?.missions ?? 0),
        afterVote: view.proposalHistory.slice(last?.proposals ?? 0).some(p => !p.forced),
      };
      const trace: Trace = {
        ...flags, missions, proposals, changedPlayers: 0, predictionMade: false,
        predictionStatus: prior ? checkVote(view.proposalHistory, prior.mission - 1, prior.attempt - 1,
          fromDisplaySeatNumber(prior.prediction.playerId), prior.prediction.approve) : "none",
      };
      const context: ReflectionContext = prior ? { ...flags, prior: structuredClone(prior) } : flags;
      return { trace, context, priority: [...(view.proposedTeam ?? []), ...recent] };
    },
  };
}

export type ReflectionRead = ReturnType<ReturnType<typeof createReflection>["read"]>;

export function reflectionPrompt(view: PlayerView, kind: AiDecisionKind, copy: PromptCopy,
  data: ReflectionContext | undefined, visible: readonly VisibleLine[]) {
  const c = copy.reflection;
  const role = view.selfRole;
  const question = role === "MERLIN" && view.roleComposition.MORDRED && data?.afterMission
    ? c.hidden : c.roles[role];
  const prior = data?.prior;
  const status = prior && checkVote(view.proposalHistory, prior.mission - 1, prior.attempt - 1,
    fromDisplaySeatNumber(prior.prediction.playerId), prior.prediction.approve);
  const focus = data?.afterMission ? c.mission : data?.afterVote ? c.vote : !data || data.first ? c.first : "";
  return [copy.header(c.title), c.guide, focus, c.stage[kind], question,
    data?.afterMission && data.afterVote && c.compareVotes,
    status && c.result[status],
    prior && canReview(prior, view, visible) && c.feedback,
    c.fields, isSpeech(kind) && c.forecast,
  ].filter(Boolean).join("\n");
}
