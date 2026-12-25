import type { DecisionRecord } from "@/lib/ai/orchestrator";
import type { PlayerBelief } from "@/lib/ai/harness/belief";
import type { ReflectionReview } from "@/lib/reflection-review";

export function describeReflections(events: ReflectionReview, records: readonly DecisionRecord[], observer: number) {
  const current = new Map<number, PlayerBelief>();
  const leaders = new Map<number, { playerId: number; probability: number }[]>();
  const timeline = events.filter(e => records[e.decision]!.playerId === observer).map(event => {
    const record = records[event.decision]!;
    const changes = event.changes.map(p => {
      const before = current.get(p.playerId);
      if ("removed" in p) current.delete(p.playerId);
      else current.set(p.playerId, p);
      return { before, after: current.get(p.playerId), id: p.playerId };
    });
    const all = [...current.values()].sort((a, b) => a.playerId - b.playerId);
    const candidates = all.flatMap(p => (p.roleHypotheses ?? []).filter(h => h.role === "MERLIN")
      .map(h => ({ playerId: p.playerId, probability: h.probability })));
    const top = Math.max(0, ...candidates.map(c => c.probability));
    leaders.set(record.kind === "ASSASSINATION" ? -1 : record.missionIndex,
      candidates.filter(c => c.probability === top && top > 0));
    return { event, record, changes, all };
  });
  return { timeline, leaders: [...leaders] };
}
