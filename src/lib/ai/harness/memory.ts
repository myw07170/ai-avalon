import { z } from "zod";
import type { PlayerId, RoleCounts, Speech } from "../../game/types";
import type { DecisionRecord } from "../orchestrator";
import type { PromptCopy } from "../prompt-copy";
import { applyMemoryUpdate, memoryUpdateSchema, validTargets, type BeliefState, type MemoryUpdate } from "./belief";
import { memoryConfigSchema, strategySchema, usesBeliefs, usesRecent, type HarnessConfig } from "./config";
import { buildMemoryContext, eligible, recentEntry } from "./memory-context";

const index = z.int().nonnegative();
export const memoryTraceSchema = z.strictObject({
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
        memoryTrace?.memoryUpdateStatus === "pending" || (!record.auto && memoryTrace?.memoryStrategy !== config.strategy))
      throw new Error("Invalid memory owner");
    if (memoryTrace?.memoryUpdateStatus !== "updated") return;
    const delta = saved.deltas[cursor++];
    if (!delta || delta.index !== index || delta.playerId !== playerId || !eligible(record) ||
        !usesBeliefs(config.strategy) || !validTargets(delta.update, { selfId: playerId, playerCount, roleComposition }))
      throw new Error("Invalid memory delta");
  });
  if (cursor !== saved.deltas.length) throw new Error("Unexpected memory delta");
}

/** Private to one run. The serialized form contains neither a second transcript nor cached beliefs. */
export function restoreMemory(saved: MemoryCheckpoint, records: readonly DecisionRecord[]) {
  const { configs } = saved;
  const beliefs: BeliefState[] = configs.map(() => ({ playerBeliefs: [] }));
  const recent: string[][] = configs.map(() => []);
  const remember = (record: DecisionRecord) => {
    const id = record.playerId;
    if (usesRecent(configs[id]!.strategy) && eligible(record))
      recent[id]!.push(recentEntry(record, configs.length));
  };
  for (const record of records) remember(record);
  for (const { playerId, update } of saved.deltas)
    beliefs[playerId] = applyMemoryUpdate(beliefs[playerId]!, update);

  return {
    read(id: PlayerId, copy: PromptCopy, verbatim?: readonly Speech[]) {
      return buildMemoryContext(id, configs[id]!, copy, recent[id]!, beliefs[id]!, verbatim);
    },
    commit(record: DecisionRecord, update?: MemoryUpdate) {
      const { playerId, memoryTrace } = record;
      remember(record);
      if (update && memoryTrace?.memoryUpdateStatus === "pending" && eligible(record) && usesBeliefs(configs[playerId]!.strategy)) {
        const next = applyMemoryUpdate(beliefs[playerId]!, update);
        if (JSON.stringify(next) === JSON.stringify(beliefs[playerId])) {
          memoryTrace.memoryUpdateStatus = "unchanged";
        } else {
          beliefs[playerId] = next;
          saved.deltas.push({ index: saved.committedCount, playerId, update });
          memoryTrace.memoryUpdateStatus = "updated";
        }
      }
      saved.committedCount++;
    },
  };
}
