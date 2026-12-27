import { it, expect } from "vitest";
import { builtins } from "../config/builtins";
import { resolveExperiment } from "../core/resolve";
import { planGames } from "../core/plan";
import { evaluate } from "../core/engine";
import { bootstrap, wilson, Timings } from "../core/statistics";
import { validatePair } from "../core/performance";
import {
  gameSchema,
  decisionSchema,
  type RunInput,
  type GameInput,
  type DecisionInput,
  type ResearchRecord,
} from "../core/research";
import type { MetricId } from "../core/evaluation";

function fixture() {
  const r = resolveExperiment(builtins, { ...builtins.experiments[3], seedCount: 2 });
  const run: RunInput = {
    snapshot: r.snapshot,
    gameCount: 4,
    pairCount: 2,
    runId: "r",
    revision: 1,
    experimentId: "e",
    schemaVersion: 3,
    gitCommit: null,
    build: "v",
    dirty: false,
    status: "completed",
    rng: null,
    startedAt: null,
    finishedAt: null,
    createdAt: "",
    sourceId: null,
    elapsedMs: 1,
    reserved: 4,
  };
  const games: GameInput[] = Array.from(planGames(r), ({ preview: p, state }, i) => {
    const merlin = p.seats.find((s) => s.role === "MERLIN")!.playerId,
      assassin = p.seats.find((s) => s.role === "ASSASSIN")!.playerId;
    const hit = i === 1,
      shot = i < 2;
    const missionResults = [0, 1, 2].map((missionIndex) => ({
      missionIndex,
      succeeded: shot,
      attempt: 0,
      failCount: shot ? 0 : 1,
    }));
    return gameSchema.parse({
      ...p,
      runId: "r",
      groupAssignment: { GOOD: p.good, EVIL: p.evil },
      config: state.config,
      initialLeaderId: state.currentLeaderId,
      players: p.seats.map((s) => ({ ...s, harnessVersion: 1, modelVersion: 1 })),
      startedAt: "t",
      finishedAt: "t",
      cancelledByUser: false,
      status: "completed",
      winner: i === 0 ? "GOOD" : "EVIL",
      winReason: ["ASSASSINATION_MISS", "ASSASSINATION_HIT", "THREE_MISSIONS", "THREE_MISSIONS"][i]!,
      assassination: shot ? { assassinId: assassin, targetId: hit ? merlin : assassin, hit } : null,
      legalAssassinationTargets: hit ? [assassin, merlin] : p.seats.map((s) => s.playerId),
      missionResults,
      pair: {
        seed: p.seed,
        pairId: p.pairId!,
        gameIds: [1, 2].map((j) => "game-" + p.seed + "-" + j),
        groupAssignments: [
          { GOOD: "A", EVIL: "B" },
          { GOOD: "B", EVIL: "A" },
        ],
      },
      attempts: [{ gameAttemptId: p.gameId, attemptIndex: 0, startedAt: "t", finishedAt: "t", status: "completed" }],
    });
  });
  return { run, games };
}
function decision(g: GameInput, i: number): DecisionInput {
  const decisionId = "d" + i;
  return {
    runId: "r",
    gameId: g.gameId,
    decisionId,
    gameAttemptId: g.gameId,
    kind: "VOTE",
    source: "remote",
    playerId: g.players.find((p) => p.groupId === (i === 2 ? "B" : "A"))!.playerId,
    status: "completed",
    commitIndex: i === 1 ? null : i,
    latencyMs: [10, 20, 30][i],
    legalityChecked: true,
    fallback: i === 0,
    rescued: i === 1,
    calls: Array.from({ length: i === 0 ? 2 : 1 }, (_, j) => ({
      callId: decisionId + j,
      decisionId,
      attemptIndex: j,
      providerProfileId: "p",
      requestedModel: "m",
      actualModel: null,
      status: "completed",
      inputTokens: 2,
      outputTokens: i === 2 ? null : 3,
      totalTokens: null,
      errorCategory: null,
      latencyMs: 1 + i,
    })),
  };
}
function calculate(run: RunInput, games: GameInput[], decisions: DecisionInput[] = []) {
  const input: ResearchRecord[] = [{ type: "run", data: run }];
  for (const g of games) {
    input.push({ type: "game", data: g });
    for (const d of decisions.filter((d) => d.gameId === g.gameId))
      input.push({ type: "decision", data: decisionSchema.parse(d) });
  }
  input.push({
    type: "end",
    data: {
      runId: "r",
      games: games.length,
      decisions: decisions.length,
      calls: decisions.reduce((n, d) => n + d.calls.length, 0),
    },
  });
  return evaluate(input);
}
it("hand checks the 16 metrics, actual candidates, asymmetric token coverage and uncommitted rescue", async () => {
  const { run, games } = fixture(),
    g = games[0]!;
  const result = await calculate(
    run,
    games,
    [0, 1, 2].map((i) => decision(g, i)),
  );
  const get = (id: MetricId, field: string, group: string | null = null) =>
    result.metrics.find((x) => x.id === id && x.field === field && x.group === group)!;
  expect(result.tokenAnalysis.rows[0]).toMatchObject({calls:4,decisions:3,profiles:0,baseTokens:null,inputTokens:8,outputTokens:9,totalTokens:15,derived:3,perDecision:7.5,perGame:null});
  expect(get("G01", "balanced", "A").value).toBe(0.75);
  expect(get("G02", "good", "A").value).toBe(0.5);
  expect(get("G03", "evil", "A").value).toBe(1);
  expect(get("G06", "quests", "B").value).toBe(0.5);
  expect(get("G07", "accuracy", "A").value).toBe(1);
  expect(get("G07", "randomBaseline", "A").value).toBe(0.5);
  expect(get("G07", "randomBaseline", "B").value).toBe(0.2);
  expect(get("G08", "survival", "B").value).toBe(0);
  expect(get("G09", "THREE_MISSIONS").value).toBe(0.5);
  expect(get("G10", "A").value).toBe(0.5);
  expect(get("G10", "split").value).toBe(0.5);
  expect(result.effect).toMatchObject({ value: 0.5, confidence95: [0, 1], sampleSize: 2 });
  expect(get("R01", "completion").value).toBe(1);
  expect(get("R03", "retried").value).toBe(1 / 3);
  expect(get("R04", "fallback").value).toBe(1 / 3);
  expect(get("R05", "rescue").value).toBe(0.5);
  expect(get("E01", "totalTokens")).toMatchObject({ value: 15, coverage: { value: 0.75 } });
  expect(get("E02", "tokensPerGame").value).toBeNull();
  expect(get("E02", "tokensPerGame", "A").value).toBe(15);
  expect(get("E02", "tokensPerGame", "B").value).toBeNull();
  expect(get("E04", "decision.mean").value).toBe(20);
  expect(get("E04", "request.p50").value).toBe(1);
  expect(get("E04", "decision.p95").value).toBe(30);
  expect(get("E06", "callsPerGame").value).toBe(1);
  expect(result.observations[0]!.actions.uncommitted.rescue).toBe(1);
});
it("separates restart cost and counts actual sends only", async () => {
  const { run, games } = fixture(),
    g = games[0]!;
  g.attempts.unshift({ ...g.attempts[0]!, status: "interrupted", gameAttemptId: "old" });
  g.attempts[1]!.attemptIndex = 1;
  const d = decision(g, 0);
  d.gameAttemptId = "old";
  d.calls[1]!.uncertain = true;
  const r = await calculate(run, games, [d, decision(g, 1)]);
  expect(r.observations[0]!.resources.interrupted).toMatchObject({ reserved: 2, calls: 1, uncertain: 1, retries: 0 });
  expect(r.metrics.find((m) => m.id === "E02")!.value).toBe(5);
  expect(r.metrics.find((m) => m.id === "E06")!.value).toBe(0.25);
});
it("handles empty plans and every module combination", async () => {
  const { run, games } = fixture();
  for (let mask = 0; mask < 8; mask++) {
    const data = structuredClone(run);
    const modules = (data.snapshot.evaluation.modules = {
      gamePerformance: !!(mask & 1),
      reliability: !!(mask & 2),
      efficiency: !!(mask & 4),
    });
    const result = await calculate(data, games);
    expect(new Set(result.metrics.map((m) => m.id)).size).toBe(16);
    expect(result.metrics.filter((m) => m.status === "disabled")).toHaveLength(
      16 - 8 * Number(modules.gamePerformance) - 4 * Number(modules.reliability) - 4 * Number(modules.efficiency),
    );
    expect(!!result.effect).toBe(modules.gamePerformance);
  }
  const empty = await calculate(run, []);
  expect(empty.quality.excluded.not_generated).toBe(2);
  expect(empty.metrics.find((m) => m.id === "R01")?.value).toBeNull();
  expect(empty.effect?.confidence95).toBeNull();
});
it("rejects invalid endings and broken pairs without excluding valid single games", async () => {
  const { run, games } = fixture();
  const mutations: ((g: GameInput) => void)[] = [
    (g) => g.seed++,
    (g) => (g.pairId = null),
    (g) => (g.runId = "different"),
    (g) => (g.locale = "en"),
    (g) => g.config!.maxRejects++,
    (g) => (g.initialLeaderId = 55),
    (g) => (g.seats[0]!.personaId = "other"),
    (g) => g.players[1]!.seat++,
    (g) => (g.seats[0]!.role = "other"),
    (g) => (g.groupAssignment = { GOOD: "A", EVIL: "B" }),
    (g) => (g.winReason = "invalid"),
  ];
  for (const change of mutations) {
    const pair = structuredClone(games.slice(0, 2));
    change(pair[1]!);
    expect(validatePair(run, pair).outcome).toBe("incomplete");
  }
  games[1]!.winner = "GOOD";
  const r = await calculate(run, games);
  expect(r.quality).toMatchObject({ valid: 3, invalid: 1, paired: 1 });
  expect(r.effect?.confidence95).toBeNull();
  expect(r.metrics.filter((m) => m.id === "G09" && m.field === "THREE_MISSIONS").map((m) => m.denominator)).toEqual([
    3, 2,
  ]);
});
it("uses Wilson, nearest rank and deterministic pair resampling", () => {
  expect(wilson(5, 10)![0]).toBeCloseTo(0.236593, 5);
  expect(wilson(0, 0)).toBeNull();
  expect(bootstrap([1], 42, 10000)).toBeNull();
  expect(bootstrap([-1, 1, 1, 0], 42, 10000)).toEqual(bootstrap([-1, 1, 1, 0], 42, 10000));
  const t = new Timings();
  for (let i = 20; i; i--) t.add(i);
  expect(t.summarize()).toMatchObject({ p50: 10, p95: 19, mean: 10.5 });
});
