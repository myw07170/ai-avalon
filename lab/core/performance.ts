import { ROLE_TEAM, type Role } from "@/lib/game/types";
import { MISSIONS_TO_WIN } from "@/lib/game/config";
import type { GameInput, PairResult, RunInput, Group, Row, Scope } from "./research";
import { proportion, type MetricId } from "./evaluation";
import { version } from "./research";
import { wilson } from "./statistics";

export class Rows {
  items: Row[] = [];
  add(
    id: MetricId,
    scope: Scope,
    group: Group,
    field: string,
    unit: Row["unit"],
    value: number | null,
    sampleSize: number,
    eligible = sampleSize,
    extra: Partial<Row> = {},
  ) {
    this.items.push({
      id,
      scope,
      group,
      field,
      unit,
      version,
      value,
      sampleSize,
      coverage: proportion(sampleSize, eligible),
      numerator: null,
      denominator: null,
      confidence95: null,
      method: null,
      status: value === null ? "unavailable" : sampleSize < eligible ? "partial" : "available",
      ...extra,
    });
  }
  rate(
    id: MetricId,
    scope: Scope,
    group: Group,
    field: string,
    k: number,
    n: number,
    eligible = n,
    independent = false,
  ) {
    this.add(id, scope, group, field, "rate", n ? k / n : null, n, eligible, {
      numerator: k,
      denominator: n,
      confidence95: independent ? wilson(k, n) : null,
      method: independent && n ? "wilson" : null,
    });
  }
}
const endings = { ASSASSINATION_MISS: "GOOD", ASSASSINATION_HIT: "EVIL", THREE_MISSIONS: "EVIL", REJECT_LIMIT: "EVIL" };
export function validGame(g: Pick<GameInput,"status"|"winner"|"winReason"> & {attempts:Pick<GameInput["attempts"][number],"status"|"winner"|"winReason">[]}) {
  const end = g.attempts.find((a) => a.status === "completed");
  return (
    g.status === "completed" &&
    !!g.winReason &&
    Object.hasOwn(endings, g.winReason) &&
    endings[g.winReason as keyof typeof endings] === g.winner &&
    (!g.attempts.length ||
      (!!end && (!end.winner || end.winner === g.winner) && (!end.winReason || end.winReason === g.winReason)))
  );
}
const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);
export function validatePair(run: RunInput, games: GameInput[]): PairResult {
  const seed = games[0]!.seed,
    pairId = "pair-" + seed;
  const reasons = new Set<string>();
  const ids = [1, 2].map((i) => "game-" + seed + "-" + i);
  const [a, b] = games;
  if (games.length !== 2) reasons.add(games.length < 2 ? "missing_game" : "extra_game");
  for (const [i, g] of games.entries()) {
    const p = g.pair;
    if (
      !p ||
      p.pairId !== pairId ||
      g.pairId !== pairId ||
      g.runId !== run.runId ||
      !same(ids, p.gameIds) ||
      ids[i] !== g.gameId
    )
      reasons.add("pair_identity");
    if (g.seed !== seed || p?.seed !== seed || g.config?.seed !== seed) reasons.add("seed");
    if (!validGame(g))
      reasons.add(g.status === "completed" ? "invalid_ending" : g.startedAt ? g.status : "not_started");
    if (g.status !== "completed" && g.failureReason) reasons.add(g.failureReason);
    const expected = i === 0 ? { GOOD: "A", EVIL: "B" } : { GOOD: "B", EVIL: "A" };
    if (!same(g.groupAssignment, expected) || !same(p?.groupAssignments[i], expected)) reasons.add("assignment");
    const { scenario, missions } = run.snapshot;
    if (g.locale !== scenario.locale) reasons.add("locale");
    if (
      !g.config ||
      g.config.playerCount !== scenario.playerCount ||
      !same(g.config.roles, scenario.roles) ||
      !same(g.config.missions, missions) ||
      g.config.maxRejects !== scenario.maxRejects ||
      g.config.forcePassOnLastAttempt !== scenario.forcePassOnLastAttempt
    )
      reasons.add("rules");
    if (g.initialLeaderId == null || g.initialLeaderId >= scenario.playerCount) reasons.add("leader");
    if (g.players.length !== scenario.playerCount || g.seats.length !== scenario.playerCount)
      reasons.add("missing_seats");
    if (!same(g.seats.map((s) => s.role).sort(), [...scenario.roles].sort())) reasons.add("role");
    for (const [j, player] of g.players.entries()) {
      const seat = g.seats[j],
        group = player.groupId === "A" ? run.snapshot.groupA : run.snapshot.groupB;
      if (player.playerId !== j || player.seat !== j + 1 || seat?.playerId !== j) reasons.add("seat");
      if (seat?.role !== player.role || ROLE_TEAM[player.role as Role] !== player.faction) reasons.add("role");
      if (seat?.personaId !== player.personaId) reasons.add("persona");
      if (
        player.groupId !== expected[player.faction] ||
        player.modelPresetId !== group?.model.id ||
        player.harnessPresetId !== group?.harness.id
      )
        reasons.add("assignment");
    }
  }
  if (a && b) {
    if (a.initialLeaderId !== b.initialLeaderId) reasons.add("leader");
    if (a.rngState !== b.rngState) reasons.add("rng");
    a.seats.forEach((s, i) => {
      if (s.role !== b.seats[i]?.role) reasons.add("role");
      if (s.personaId !== b.seats[i]?.personaId || s.name !== b.seats[i]?.name) reasons.add("persona");
      if (s.playerId !== b.seats[i]?.playerId) reasons.add("seat");
    });
  }
  const pair = { pairId, seed, gameIds: games.map((g) => g.gameId), reasons: [...reasons] };
  if (reasons.size) return { ...pair, outcome: "incomplete" };
  if (!run.snapshot.evaluation.modules.gamePerformance) return { ...pair, outcome: null };
  const wins = games.filter(
    (g) => (g.winner === "GOOD" ? g.groupAssignment?.GOOD : g.groupAssignment?.EVIL) === "A",
  ).length;
  return { ...pair, outcome: wins === 2 ? "A" : wins === 0 ? "B" : "split" };
}

const side = () => ({
  good: 0,
  evil: 0,
  goodWins: 0,
  evilWins: 0,
  quests: 0,
  questKnown: 0,
  shots: 0,
  expectedShots: 0,
  hits: 0,
  baseline: 0,
  baselineKnown: 0,
  targets: 0,
  expectedTargets: 0,
  survived: 0,
});
export class Performance {
  private groups = { A: side(), B: side() };
  private reasons = { ASSASSINATION_MISS: 0, ASSASSINATION_HIT: 0, THREE_MISSIONS: 0, REJECT_LIMIT: 0 };
  private count = 0;
  add(g: GameInput) {
    this.count++;
    this.reasons[g.winReason as keyof typeof endings]++;
    if (!g.groupAssignment) return;
    const good = this.groups[g.groupAssignment.GOOD],
      evil = this.groups[g.groupAssignment.EVIL];
    good.good++;
    evil.evil++;
    if (g.winner === "GOOD") good.goodWins++;
    else evil.evilWins++;
    const final = g.attempts.find((a) => a.status === "completed");
    const missions = final?.missionResults ?? g.missionResults;
    if (missions) {
      good.questKnown++;
      if (missions.filter((m) => m.succeeded).length >= MISSIONS_TO_WIN) good.quests++;
    }
    if (!g.winReason?.startsWith("ASSASSINATION_")) return;
    evil.expectedShots++;
    good.expectedTargets++;
    const strike = final?.assassination ?? g.assassination;
    if (!strike || strike.hit !== (g.winReason === "ASSASSINATION_HIT")) return;
    evil.shots++;
    good.targets++;
    if (strike.hit) evil.hits++;
    else good.survived++;
    const candidates = final?.legalAssassinationTargets ?? g.legalAssassinationTargets;
    const seats = g.seats.length ? g.seats : g.players;
    if (
      candidates?.length &&
      new Set(candidates).size === candidates.length &&
      candidates.includes(strike.targetId) &&
      seats.some((p) => p.role === "MERLIN") &&
      candidates.every((id) => seats.some((p) => p.playerId === id))
    ) {
      evil.baselineKnown++;
      evil.baseline +=
        seats.filter((p) => p.role === "MERLIN" && candidates.includes(p.playerId)).length / candidates.length;
    }
  }
  emit(rows: Rows, scope: Scope, self: boolean) {
    for (const group of (self ? ["A"] : ["A", "B"]) as ("A" | "B")[]) {
      const g = this.groups[group],
        n = g.good + g.evil;
      const independent = self || scope === "complete_pairs";
      rows.add(
        "G01",
        scope,
        group,
        "balanced",
        "rate",
        !self && g.good && g.evil ? (g.goodWins / g.good + g.evilWins / g.evil) / 2 : null,
        self ? 0 : n,
        self ? 0 : this.count,
        self ? { status: "not_applicable" } : {},
      );
      rows.rate("G02", scope, group, "good", g.goodWins, g.good, g.good, independent);
      rows.rate("G03", scope, group, "evil", g.evilWins, g.evil, g.evil, independent);
      rows.rate("G06", scope, group, "quests", g.quests, g.questKnown, g.good, independent);
      rows.rate("G07", scope, group, "accuracy", g.hits, g.shots, g.expectedShots, independent);
      rows.add(
        "G07",
        scope,
        group,
        "randomBaseline",
        "rate",
        g.baselineKnown ? g.baseline / g.baselineKnown : null,
        g.baselineKnown,
        g.expectedShots,
      );
      rows.rate("G08", scope, group, "survival", g.survived, g.targets, g.expectedTargets, independent);
    }
    for (const [reason, k] of Object.entries(this.reasons))
      rows.rate("G09", scope, null, reason, k, this.count, this.count, self);
    if (self) rows.add("G10", scope, null, "outcomes", "rate", null, 0, 0, { status: "not_applicable" });
  }
}
