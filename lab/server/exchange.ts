import { isDeepStrictEqual as same } from "node:util";
import {
  createGame,
  createConfig,
  createRng,
  getAwaitingPlayerIds,
  getLegalActions,
  getSystemActions,
  reduce,
  toPlayerView,
} from "@/lib/game";
import { applyMemoryUpdate, validateMemoryUpdate } from "@/lib/ai/harness/belief";
import { AI_SCHEMAS } from "@/lib/ai/schema";
import { decisionKindOf } from "@/lib/ai/orchestrator";
import { assignPersonas, PERSONA_CATALOG } from "@/lib/persona-catalog";
import { ROLE_TEAM } from "@/lib/game";

import { validGame } from "../core/performance";
import { packageSchema, type ArchivePackage, type GameArchiveV1 } from "../core/archive";
import { forbidden, type DecisionSnapshotV1, type SeatMemory } from "../core/snapshot";
import { InvalidConfig } from "../core/resolve";
import type { Manager } from "./manager";
import { readGameArchive, readDecisionSnapshot } from "./archives";
import { archiveKey, duration, indexGame } from "./library-index";
import { compress, digest, persistSnapshot } from "./snapshots";

export function exportGame(m: Manager, id: string, detailed: boolean): ArchivePackage {
  const archive = readGameArchive(m, id);
  const snapshots = detailed
    ? archive.review.decisions.flatMap((d) => readDecisionSnapshot(m, id, d.decisionId) ?? [])
    : [];
  const meta = m.db.one<{ favorite: number; note: string }>(
    "SELECT favorite,note FROM game_annotations WHERE archiveId=?",
    id,
  );
  const tags = m.db
    .all<{ tag: string }>("SELECT tag FROM game_tags WHERE archiveId=? ORDER BY tag", id)
    .map((x) => x.tag);
  const value = {
    format: "avalon-game-v1" as const,
    scope: detailed ? ("detailed" as const) : ("review" as const),
    archive,
    snapshots,
    annotations: { favorite: !!meta?.favorite, note: meta?.note ?? "", tags },
  };
  if (forbidden(value)) throw new InvalidConfig("Unsafe data.");
  return { ...value, checksum: digest(value) };
}
function check(condition: unknown): asserts condition {
  if (!condition) throw new InvalidConfig("Invalid or conflicting archive.");
}

// Reapply recorded legal actions only. Never regenerate a prompt or call a model on import.
export type Frame = {base:ReturnType<typeof createGame>; decision:GameArchiveV1["review"]["decisions"][number]};
export function verify(a: GameArchiveV1, snapshots: DecisionSnapshotV1[], frames?:Frame[]) {
  const { game: g, selected, timeline, decisions } = a.review,
    { source, groundTruth: truth } = a;
  const { scenario, experiment } = source.snapshot;
  check(
    source.schemaVersion >= 1 &&
      source.schemaVersion <= 5 &&
      a.archiveId === archiveKey(g.runId, g.gameId) &&
      source.runId === g.runId &&
      source.gameId === g.gameId &&
      experiment.id === source.experimentId &&
      g.seed >= experiment.seedStart &&
      g.seed < experiment.seedStart + experiment.seedCount &&
      (selected?.gameAttemptId ?? null) === source.gameAttemptId &&
      (!selected || (selected.runId === g.runId && selected.gameId === g.gameId)),
  );
  check(
    validGame({ ...g, attempts: selected ? [{ status: selected.status, ...selected.result }] : [] }) &&
      g.attempts.length === 0 &&
      !g.pair,
  );
  const last = timeline.at(-1)?.event;
  check(
    timeline.every(
      ({ position, event, content }, i) =>
        position === i &&
        (event.kind !== "GAME_OVER" || i === timeline.length - 1) &&
        (event.kind === "SPEECH" || content === null),
    ),
  );
  check(
    (!last && source.schemaVersion < 5) ||
      (last?.kind === "GAME_OVER" && last.winner === g.winner && last.reason === g.winReason),
  );
  check(
    !snapshots.length ||
      (experiment.traceDetailLevel === "detailed" && snapshots.length === decisions.length),
  );
  const traces = new Map(snapshots.map((t) => [t.decisionId, t]));
  check(
    traces.size === snapshots.length && new Set(decisions.map((d) => d.decisionId)).size === decisions.length,
  );
  const { playerCount, locale } = scenario;
  const rng = createRng(g.seed);
  const config = createConfig(playerCount, { ...scenario, seed: g.seed });
  const personas = assignPersonas({ playerCount, locale, seed: g.seed, humanSeat: null });
  let state = createGame({ config, rng, humanSeat: null, personas: structuredClone(personas) });
  check(
    g.gameId === "game-" + g.seed + "-1" ||
      (!!source.snapshot.groupB && g.gameId === "game-" + g.seed + "-2"),
  );
  if (source.schemaVersion >= 5) {
    const contest = !!source.snapshot.groupB;
    const second = g.gameId.endsWith("-2");
    check(
      selected?.result?.winner === g.winner &&
        selected?.result?.winReason === g.winReason &&
        g.pairId === (contest ? "pair-" + g.seed : null) &&
        g.groupAssignment?.GOOD === (second ? "B" : "A") &&
        g.groupAssignment.EVIL === (contest && !second ? "B" : "A"),
    );
  }
  if (source.schemaVersion >= 5 || truth.players.length) {
    check(
      truth.players.length === playerCount &&
        truth.seats.length === playerCount &&
        g.initialLeaderId === state.currentLeaderId &&
        same(g.config, config) &&
        g.locale === locale,
    );
    for (const [i, p] of truth.players.entries()) {
      const seat = truth.seats[i]!,
        actual = state.players[i]!;
      const group = p.groupId === "A" ? source.snapshot.groupA : source.snapshot.groupB;
      if (source.schemaVersion >= 5)
        check(
          seat.name === actual.name &&
            p.personaId === PERSONA_CATALOG.find((x) => x[locale] === personas[i])?.id,
        );
      check(
        p.playerId === i &&
          p.seat === i + 1 &&
          seat.playerId === i &&
          p.role === actual.role &&
          seat.role === actual.role &&
          seat.personaId === p.personaId &&
          p.faction === ROLE_TEAM[actual.role] &&
          g.groupAssignment?.[p.faction] === p.groupId &&
          p.modelPresetId === group?.model.id &&
          p.harnessPresetId === group.harness.id &&
          p.modelVersion === group.model.version &&
          p.harnessVersion === group.harness.version,
      );
    }
  }
  const calls = new Set<string>();
  for (const [i, d] of decisions.entries()) {
    check(
      d.runId === g.runId &&
        d.gameId === g.gameId &&
        d.gameAttemptId === source.gameAttemptId &&
        d.playerId < playerCount &&
        d.commitIndex === i &&
        d.status === "completed" &&
        (!d.committedAction ||
          (d.committedAction.playerId === d.playerId && decisionKindOf(d.committedAction) === d.kind)),
    );
    for (const c of d.calls) {
      check(c.decisionId === d.decisionId && !calls.has(c.callId));
      calls.add(c.callId);
    }
  }
  if (
    source.schemaVersion < 5 &&
    !snapshots.length &&
    (!decisions.length || decisions.some((d) => !d.committedAction))
  )
    return;
  const prior = new Map<number, SeatMemory>();
  let cursor = 0;
  while (state.phase !== "GAME_OVER") {
    const seats = getAwaitingPlayerIds(state),
      base = state;
    if (!seats.length) {
      state = reduce(state, getSystemActions(state)[0]!, rng);
      continue;
    }
    seats.forEach(() => rng());
    for (const id of seats) {
      const legal = getLegalActions(base, id);
      if (base.phase === "ROLE_REVEAL") {
        state = reduce(state, legal[0]!, rng);
        continue;
      }
      const d = decisions[cursor++];
      check(d?.committedAction && d.playerId === id);
      if (source.schemaVersion >= 5)
        check(
          d.missionIndex === base.missionIndex && d.source === (d.auto ? "auto" : experiment.executionMode),
        );
      if (snapshots.length) {
        const t = traces.get(d.decisionId);
        const group = truth.players[id]!.groupId === "A" ? source.snapshot.groupA : source.snapshot.groupB;
        check(
          t &&
            t.kind === d.kind &&
            t.playerId === id &&
            t.gameAttemptId === d.gameAttemptId &&
            t.status === "committed" &&
            t.config.execution === d.source &&
            t.batchIndex === d.batchIndex &&
            t.startedAt === d.startedAt &&
            t.proposalAttempt === d.proposalAttempt &&
            same(group?.harness, t.config.harness) &&
            same(group?.model, t.config.model) &&
            (!t.privateState?.context || t.privateState.context.selfId === id),
        );
        check(t.redacted || (t.observation && t.privateState?.after));
        check(
          t.requests.length === d.calls.length &&
            t.requests.every(
              (r, i) =>
                r.attemptIndex === i &&
                d.calls[i]?.attemptIndex === i &&
                (!r.output || AI_SCHEMAS[t.kind].safeParse(r.output).success),
            ),
        );
        if (t.response)
          check(
            AI_SCHEMAS[t.kind].safeParse(t.response.payload).success && t.response.fallback === d.fallback,
          );
        if (d.auto) check(!t.prompt && !t.response && !t.requests.length);
        else if (!t.redacted) check(t.prompt && t.response);
        const p = t.privateState;
        if (p?.after && t.observation) {
          const last = prior.get(id);
          check(
            same(p.before.beliefs, last?.beliefs ?? { playerBeliefs: [] }) &&
              same(p.before.recent, last?.recent ?? []),
          );
          if (p.applied) {
            check(!d.auto && !d.rescued && !d.fallback && d.memory?.memoryUpdateStatus === "updated");
            check(
              validateMemoryUpdate(
                p.applied,
                t.observation.view,
                false,
                t.config.harness.memory.reflection === "social_v1",
                t.kind,
              ),
            );
          }
          check(
            same(
              p.after.beliefs,
              p.applied ? applyMemoryUpdate(p.before.beliefs, p.applied) : p.before.beliefs,
            ),
          );
          prior.set(id, p.after);
        }
        if (t.observation)
          check(
            same(t.observation.view, toPlayerView(base, id)) &&
              same(t.observation.legalActions, legal) &&
              t.observation.locale === locale &&
              same(t.observation.persona, d.auto ? null : personas[id]),
          );
        if (t.prompt)
          check([...t.prompt.visible, ...t.prompt.verbatim].every((seq) => base.speeches[seq]?.seq === seq));
        if (t.prompt)
          check(
            t.prompt.text ===
              Object.values(t.prompt.parts)
                .filter((x) => x !== null)
                .join("\n\n") &&
              !d.auto &&
              t.prompt.simulated === (experiment.executionMode === "mock"),
          );
      }
      frames?.push({base,decision:d});
      state = reduce(state, d.committedAction, rng);
    }
  }
  if (source.schemaVersion >= 5) {
    check(
      same(
        selected?.result?.missionHistory,
        state.missionHistory.map(({ cards: _, ...mission }) => mission),
      ),
    );
    check(
      same(
        g.missionResults,
        state.missionHistory.map(({ missionIndex, attempt, succeeded, failCount }) => ({
          missionIndex,
          attempt,
          succeeded,
          failCount,
        })),
      ),
    );
  }
  check(
    cursor === decisions.length &&
      g.winner === state.winner &&
      g.winReason === state.winReason &&
      same(truth.assassination, state.assassination),
  );
  check(
    state.log.length === timeline.length &&
      timeline.every(
        ({ event, position, content }, i) =>
          i === position &&
          same(event, state.log[i]) &&
          content === (event.kind === "SPEECH" ? state.speeches[event.seq]?.content : null),
      ),
  );
  return state;
}

export function importGame(m: Manager, raw: unknown) {
  const parsed = packageSchema.safeParse(raw);
  check(parsed.success && same(parsed.data, raw) && !forbidden(raw));
  const { checksum, ...data } = parsed.data;
  check(digest(data) === checksum && (data.scope === "detailed" || !data.snapshots.length));
  const { archive: a, snapshots, annotations } = data,
    id = a.archiveId;
  verify(a, snapshots);
  const { game: g, selected, decisions } = a.review;
  const db = m.db;
  return db.transaction(() => {
    const existing = db.one<{ source: number }>("SELECT source FROM game_library WHERE archiveId=?", id);
    if (existing) {
      check(same(JSON.parse(JSON.stringify(readGameArchive(m, id))), a));
      const previous = exportGame(m, id, true).snapshots;
      if (!snapshots.length || previous.length) {
        check(!snapshots.length || same(JSON.parse(JSON.stringify(previous)), snapshots));
        return "skipped";
      }
      check(!existing.source);
    } else {
      check(!db.one("SELECT 1 FROM runs WHERE runId=?", g.runId));
      const calls = decisions.flatMap((d) => d.calls);
      const sum = (values: (number | null | undefined)[]) =>
        values.reduce<number | null>((n, v) => (v == null ? n : (n ?? 0) + v), null);
      indexGame(
        db,
        { ...g, gameAttemptId: a.source.gameAttemptId, winner: g.winner!, reason: g.winReason! },
        a.source.snapshot,
        {
          decisions: decisions.length || null,
          calls: selected ? calls.length : null,
          tokens: sum(calls.map((c) => c.totalTokens)),
          known: calls.filter((c) => c.totalTokens != null).length,
          estimated: sum(decisions.map((d) => d.profile?.estimatedInput)),
          duration: duration(selected?.startedAt ?? g.startedAt, selected?.finishedAt ?? g.finishedAt),
          rounds:
            decisions.reduce(
              (n, d) =>
                d.kind === "ASSASSINATION" || d.missionIndex == null ? n : Math.max(n, d.missionIndex + 1),
              0,
            ) ||
            (selected?.result?.missionHistory.length ?? g.missionResults?.length ?? null),
        },
        false,
        "basic",
      );
      db.write("INSERT INTO game_archives VALUES(?,?)", id, compress(a));
      db.write(
        "INSERT INTO game_annotations VALUES(?,?,?)",
        id,
        Number(annotations.favorite),
        annotations.note,
      );
      for (const tag of annotations.tags) db.write("INSERT OR IGNORE INTO game_tags VALUES(?,?)", id, tag);
    }
    for (const t of snapshots) persistSnapshot(db, g.runId, g.gameId, t);
    if (snapshots.length) db.write("UPDATE game_library SET level='detailed' WHERE archiveId=?", id);
    return existing ? "upgraded" : "imported";
  });
}
