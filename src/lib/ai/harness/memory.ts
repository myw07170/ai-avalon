import { z } from "zod";
import type { PlayerId, PlayerView, RoleCounts, Speech } from "../../game/types";
import { createReflection, reflectionTraceSchema } from "./reflection";
import type { DecisionRecord } from "../orchestrator";
import type { PromptCopy } from "../prompt-copy";
import { applyMemoryUpdate, memoryUpdateSchema, validTargets, type BeliefState, type MemoryUpdate } from "./belief";
import { memoryConfigSchema, strategySchema, usesBeliefs, usesRecent, type HarnessConfig } from "./config";
import { buildMemoryContext, eligible, recentEntry } from "./memory-context";

const index = z.int().nonnegative();
export const memoryTraceSchema = z.strictObject({
  reflection: reflectionTraceSchema.optional(),
  memoryStrategy: strategySchema,
  memoryWindowSize: index,
  availableMemoryEntries: index,
  injectedMemoryEntries: index,
  memoryContextChars: index,
  memoryTruncated: z.boolean(),
  memoryUpdateStatus: z.enum(["not_applicable", "pending", "updated", "unchanged", "missing", "invalid", "discarded"]),
  memoryUpdateValidationFailed: z.boolean(),
});
export type MemoryTrace = z.infer<typeof memoryTraceSchema>;

export const memoryCheckpointSchema = z.strictObject({
  configs: z.array(memoryConfigSchema),
  committedCount: index,
  deltas: z.array(z.strictObject({ index, playerId: index, update: memoryUpdateSchema })),
});
export type MemoryCheckpoint = z.infer<typeof memoryCheckpointSchema>;

export function newMemoryCheckpoint(harnesses: readonly HarnessConfig[]): MemoryCheckpoint {
  return { configs: harnesses.map(h => h.memory), committedCount: 0, deltas: [] };
}

/** A human may start assassination before queued AI speeches are presented. */
export function rewindMemory(saved: MemoryCheckpoint, count: number): MemoryCheckpoint {
  return { ...saved, committedCount: count, deltas: saved.deltas.filter(d => d.index < count) };
}

/** Validate the sparse log against the authoritative committed decision sequence. */
export function checkMemoryLog(saved: MemoryCheckpoint, records: readonly DecisionRecord[],
  playerCount: number, roleComposition: RoleCounts, humanSeat: PlayerId | null) {
  if (saved.configs.length !== playerCount || records.length !== saved.committedCount) throw new Error("Invalid memory cursor");
  let cursor = 0;
  records.forEach((record, index) => {
    const { playerId, action, memoryTrace } = record;
    const config = saved.configs[playerId];
    if (!config || playerId === humanSeat || !("playerId" in action) || action.playerId !== playerId ||
        memoryTrace?.memoryUpdateStatus === "pending" || (!record.auto && memoryTrace?.memoryStrategy !== config.strategy) ||
        !!memoryTrace?.reflection !== (!record.auto && config.reflection === "social_v1"))
      throw new Error("Invalid memory owner");
    if (memoryTrace?.memoryUpdateStatus !== "updated") return;
    const delta = saved.deltas[cursor++];
    if (!delta || delta.index !== index || delta.playerId !== playerId || !eligible(record) ||
        !usesBeliefs(config.strategy) || !validTargets(delta.update, { selfId: playerId, playerCount, roleComposition,
          social: config.reflection === "social_v1", kind: record.kind }) ||
        (delta.update.speechPrediction && record.attempt === undefined))
      throw new Error("Invalid memory delta");
  });
  if (cursor !== saved.deltas.length) throw new Error("Unexpected memory delta");
}

/** Private to one run. The serialized form contains neither a second transcript nor cached beliefs. */
export function restoreMemory(saved: MemoryCheckpoint, records: readonly DecisionRecord[]) {
  const { configs } = saved;
  const beliefs: BeliefState[] = configs.map(() => ({ playerBeliefs: [] }));
  const recent: string[][] = configs.map(() => []);
  const reflection = configs.map(c => c.reflection === "social_v1" ? createReflection() : undefined);
  const remember = (record: DecisionRecord, update?: MemoryUpdate) => {
    const id = record.playerId;
    if (!eligible(record)) return;
    reflection[id]?.observe(record, update);
    if (usesRecent(configs[id]!.strategy))
      recent[id]!.push(recentEntry(record, configs.length));
  };
  let cursor = 0;
  records.forEach((record, index) => {
    const delta = saved.deltas[cursor];
    if (delta?.index !== index) return remember(record);
    cursor++;
    beliefs[record.playerId] = applyMemoryUpdate(beliefs[record.playerId]!, delta.update);
    remember(record, delta.update);
  });

  return {
    read(id: PlayerId, view: PlayerView, copy: PromptCopy, verbatim?: readonly Speech[]) {
      return buildMemoryContext(id, configs[id]!, copy, recent[id]!, beliefs[id]!, verbatim, reflection[id]?.read(view));
    },
    commit(record: DecisionRecord, update?: MemoryUpdate) {
      const { playerId, memoryTrace } = record;
      let committed: MemoryUpdate | undefined;
      if (update && memoryTrace?.memoryUpdateStatus === "pending" && eligible(record) && usesBeliefs(configs[playerId]!.strategy)) {
        const next = applyMemoryUpdate(beliefs[playerId]!, update);
        if (!update.speechPrediction && !update.predictionFeedback && JSON.stringify(next) === JSON.stringify(beliefs[playerId])) {
          memoryTrace.memoryUpdateStatus = "unchanged";
        } else {
          const trace = memoryTrace.reflection;
          if (trace) {
            const previous = beliefs[playerId]!.playerBeliefs;
            const ids = new Set([...previous, ...next.playerBeliefs].map(p => p.playerId));
            trace.changedPlayers = [...ids].filter(id => JSON.stringify(previous.find(p => p.playerId === id)) !==
              JSON.stringify(next.playerBeliefs.find(p => p.playerId === id))).length;
            trace.predictionMade = !!update.speechPrediction;
            if (update.predictionFeedback) trace.feedback = update.predictionFeedback.outcome;
          }
          committed = update;
          beliefs[playerId] = next;
          saved.deltas.push({ index: saved.committedCount, playerId, update });
          memoryTrace.memoryUpdateStatus = "updated";
        }
      }
      remember(record, committed);
      saved.committedCount++;
    },
  };
}
