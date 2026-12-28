import { z } from "zod";
import {
  gameArchiveSchema,
  capabilitiesSchema,
  scenarios,
  type GameArchiveV1,
  type LearningSource,
} from "../core/archive";
import { InvalidConfig } from "../core/resolve";

import { inspect, unlocked, projectDecision, type Inspection } from "./inspect";
import type { Manager } from "./manager";
import { loadSnapshot, compress, decompress } from "./snapshots";
import { type LibraryRow } from "./library-index";
import type { Database } from "./database";

export function entry(db: Database, id: string) {
  const row = db.one<LibraryRow>("SELECT * FROM game_library WHERE archiveId=?", id);
  if (!row) throw new InvalidConfig("Unknown game.");
  return row;
}
export function access(m: Manager, g: LibraryRow) {
  if (!g.source) return true;
  return (
    unlocked(m, g.runId, g.seed) &&
    !!m.db.one(
      `SELECT 1 FROM games WHERE runId=? AND gameId=? AND status='completed' AND seed=? AND winner=? AND winReason=?
 AND (? IS NULL OR EXISTS(SELECT 1 FROM game_attempts a WHERE a.runId=games.runId AND a.gameId=games.gameId AND a.gameAttemptId=? AND a.status='completed'))`,
      g.runId,
      g.gameId,
      g.seed,
      g.winner,
      g.reason,
      g.gameAttemptId,
      g.gameAttemptId,
    )
  );
}
export function readGameArchive(m: Manager, id: string): GameArchiveV1 {
  const g = entry(m.db, id);
  if (!access(m, g)) throw new InvalidConfig("Protected game.");
  const stored = m.db.one<{ data: Uint8Array }>("SELECT data FROM game_archives WHERE archiveId=?", id);
  if (stored) {
    const a = gameArchiveSchema.parse(decompress(stored.data));
    if (
      a.archiveId !== id ||
      a.source.runId !== g.runId ||
      a.source.gameId !== g.gameId ||
      a.source.gameAttemptId !== g.gameAttemptId
    )
      throw new InvalidConfig("Archive source mismatch.");
    return a;
  }
  const run = m.details(g.runId);
  const {
    game: { players, seats, assassination, visible, ...game },
    selected,
    timeline,
    decisions,
  } = inspect(m, g.runId, g.gameId, { attempt: g.gameAttemptId ?? undefined });
  if (!visible || (selected && selected.status !== "completed")) throw new InvalidConfig("Protected game.");
  return gameArchiveSchema.parse({
    schemaVersion: 1,
    archiveId: id,
    source: {
      runId: g.runId,
      experimentId: g.experimentId,
      gameId: g.gameId,
      gameAttemptId: g.gameAttemptId,
      gitCommit: run.gitCommit,
      dirty: run.dirty,
      build: run.build,
      rng: run.rng,
      schemaVersion: run.schemaVersion,
      snapshot: run.snapshot,
    },
    groundTruth: { players, seats, assassination },
    review: { game, selected: selected ?? null, timeline, decisions },
  });
}
export function materialize(m: Manager, id: string) {
  const a = readGameArchive(m, id);
  // Conversion must not strand a game whose detailed content is damaged.
  if (entry(m.db, id).level === "detailed") {
    for (const d of a.review.decisions) {
      const t = readDecisionSnapshot(m, id, d.decisionId);
      if (!t || t.playerId !== d.playerId || t.kind !== d.kind)
        throw new InvalidConfig("Incomplete detailed archive.");
    }
  }
  m.db.write("INSERT OR IGNORE INTO game_archives VALUES(?,?)", id, compress(a));
}
export function readDecisionSnapshot(m: Manager, id: string, decisionId: string) {
  const g = entry(m.db, id);
  if (!access(m, g) || !g.gameAttemptId) throw new InvalidConfig("Protected game.");
  const trace = loadSnapshot(m.db, g.runId, g.gameId, g.gameAttemptId, decisionId);
  if (trace && trace.status !== "committed") throw new InvalidConfig("Uncommitted decision.");
  return trace;
}
function own(m: Manager, id: string, decision: string, playerId: number) {
  const t = readDecisionSnapshot(m, id, decision);
  if (!t || t.playerId !== playerId || t.redacted) throw new InvalidConfig("Seat data unavailable.");
  return t;
}
export function readPlayerObservation(m: Manager, id: string, decision: string, playerId: number) {
  return own(m, id, decision, playerId).observation;
}
export function readPrivateState(m: Manager, id: string, decision: string, playerId: number) {
  const p = own(m, id, decision, playerId).privateState;
  return p && { before: p.before, context: p.context };
}

export function capabilities(db: Database, a: GameArchiveV1) {
  const { runId, gameId, gameAttemptId } = a.source;
  const { timeline, decisions } = a.review;
  const publicReview =
    timeline[0]?.event.kind === "GAME_STARTED" &&
    timeline.at(-1)?.event.kind === "GAME_OVER" &&
    timeline.every((e, i) => e.position === i && (e.event.kind !== "SPEECH" || e.content != null));
  const counts = {
    contextReplay: 0,
    promptReplay: 0,
    harnessComparison: 0,
    privateReview: 0,
    privateLearning: 0,
  };
  const decisionsById = new Map(decisions.map((d) => [d.decisionId, d]));
  for (const row of db.all<{ decisionId: string; capabilities: string }>(
    `SELECT decisionId,capabilities FROM decision_snapshots WHERE runId=? AND gameId=? AND attempt=? AND status='committed'`,
    runId,
    gameId,
    gameAttemptId,
  )) {
    const d = decisionsById.get(row.decisionId);
    if (!d || d.commitIndex == null) continue;
    const coverage = JSON.parse(row.capabilities);
    for (const k of Object.keys(counts) as (keyof typeof counts)[])
      if (coverage[k] && !(k === "privateLearning" && d.rescued)) counts[k]++;
  }
  const reasons: string[] = [];
  if (!publicReview) reasons.push("incomplete_history");
  if (!counts.contextReplay) reasons.push("no_context");
  if (!counts.privateReview) reasons.push("no_private_memory");
  if (counts.promptReplay < decisions.filter((d) => !d.auto).length) reasons.push("missing_prompt");
  return capabilitiesSchema.parse({
    schemaVersion: 1,
    publicReview,
    publicLearning: publicReview,
    total: decisions.length,
    ...counts,
    reasons,
  });
}
export function lightInspection(x: Inspection): Inspection {
  return {
    ...x,
    decisions: x.decisions.map((d) => ({
      ...d,
      profile: undefined,
      history: undefined,
      memory: undefined,
      experience: undefined,
    })),
  };
}
export function libraryInspection(m: Manager, id: string) {
  const a = readGameArchive(m, id);
  const { game, selected, timeline, decisions } = a.review;
  const inspection: Inspection = {
    game: { ...game, ...a.groundTruth, assassination: a.groundTruth.assassination ?? null, visible: true },
    attempts: selected ? [selected] : [],
    selected: selected ?? undefined,
    pair: game.pairId ? game.gameId.replace(/-[12]$/, (v) => (v === "-1" ? "-2" : "-1")) : null,
    timeline,
    decisions,
  };
  return {
    inspection: lightInspection(inspection),
    source: a.source,
    capabilities: capabilities(m.db, a),
    linked: !!entry(m.db, id).source,
  };
}
export function decisionDetail(m: Manager, id: string, decision: string) {
  const g = entry(m.db, id);
  if (g.source) {
    if (!access(m, g)) throw new InvalidConfig("Protected game.");
    return runDecision(m, g.runId, g.gameId, g.gameAttemptId ?? "", decision);
  }
  const d = readGameArchive(m, id).review.decisions.find((d) => d.decisionId === decision);
  if (!d) throw new InvalidConfig("Decision not found.");
  return { decision: d, trace: readDecisionSnapshot(m, id, decision) };
}
export function runDecision(m: Manager, run: string, game: string, attempt: string, decision: string) {
  const row = m.db.one<{
    seed: number;
    status: string;
    gameStatus: string;
    playerId: number;
    kind: string;
    commitIndex: number | null;
  }>(
    `
 SELECT g.seed,g.status gameStatus,a.status,d.playerId,d.kind,d.commitIndex FROM decisions d JOIN game_attempts a USING(gameAttemptId)
 JOIN games g USING(runId,gameId) WHERE g.runId=? AND g.gameId=? AND a.gameAttemptId=? AND d.decisionId=?`,
    run,
    game,
    attempt,
    decision,
  );
  if (!row) throw new InvalidConfig("Decision not found.");
  const allowed =
    row.gameStatus === "completed" &&
    row.status === "completed" &&
    row.commitIndex !== null &&
    unlocked(m, run, row.seed);
  const trace = allowed ? loadSnapshot(m.db, run, game, attempt, decision) : null;
  if (trace && (trace.status !== "committed" || trace.playerId !== row.playerId || trace.kind !== row.kind))
    throw new InvalidConfig("Snapshot mismatch.");
  const filter = {
    gameId: game,
    gameAttemptId: z.uuid().safeParse(attempt).success ? attempt : undefined,
    decisionId: z.uuid().safeParse(decision).success ? decision : undefined,
  };
  const read = <K extends "decisions" | "telemetry" | "calls">(kind: K) =>
    Array.from(m.batches(run, kind, filter))
      .flat()
      .filter((r) => r.gameAttemptId === attempt && r.decisionId === decision);
  const raw = read("decisions")[0];
  if (!raw) throw new InvalidConfig("Decision not found.");
  const visible = row.gameStatus === "completed" && unlocked(m, run, row.seed);
  const d = projectDecision(
    run,
    raw,
    visible,
    row.status === "completed",
    read("telemetry")[0],
    read("calls"),
  );
  const traceStatus =
    trace?.status ??
    m.db.one<{ status: string }>(
      "SELECT status FROM decision_snapshots WHERE runId=? AND gameId=? AND attempt=? AND decisionId=?",
      run,
      game,
      attempt,
      decision,
    )?.status;
  const use=allowed?m.db.one<{data:string}>("SELECT data FROM experience_uses WHERE id=? AND run=?",decision,run):undefined;
  return { decision: visible ? d : { ...d, committedAction: null }, trace, traceStatus,...(use&&{use:JSON.parse(use.data)}) };
}
export function* iterateDecisionScenarios(
  m: Manager,
  ids: Iterable<string>,
  mode: "contextReplay" | "promptReplay" | "harnessComparison",
  filter?: { kind?: string; playerId?: number },
) {
  for (const id of ids) {
    const a = readGameArchive(m, id);
    for (const d of a.review.decisions) {
      if (
        (d.auto && mode !== "contextReplay") ||
        d.commitIndex == null ||
        (filter?.kind && filter.kind !== d.kind) ||
        (filter?.playerId != null && filter.playerId !== d.playerId)
      )
        continue;
      const t = readDecisionSnapshot(m, id, d.decisionId);
      if (!t || !scenarios(t)[mode]) continue;
      yield {
        archiveId: id,
        decisionId: d.decisionId,
        observation: t.observation,
        config: t.config,
        privateState: t.privateState && { before: t.privateState.before, context: t.privateState.context },
        prompt: t.prompt,
      };
    }
  }
}
export function* iterateLearningSources(
  m: Manager,
  ids: Iterable<string>,
  mode: LearningSource["mode"],
): Generator<LearningSource> {
  for (const id of ids) {
    const a = readGameArchive(m, id),
      { runId, gameId, gameAttemptId } = a.source;
    const ref = { archiveId: id, runId, gameId, gameAttemptId, mode, status: "not_started" as const };
    if (mode === "public") {
      if (capabilities(m.db, a).publicReview) yield ref;
      continue;
    }
    for (const d of a.review.decisions) {
      if (d.commitIndex === null || d.rescued) continue;
      const t = readDecisionSnapshot(m, id, d.decisionId);
      if (scenarios(t).privateLearning) yield { ...ref, decisionId: d.decisionId, playerId: d.playerId };
    }
  }
}
