import {experienceResult} from "./experience-results";
import { z } from "zod";
import {TokenAnalysis,analysisSchema} from "./token-analysis";
import { metrics, proportion, proportionSchema } from "./evaluation";
import { bootstrap } from "./statistics";
import {
  interval,
  parameters,
  rowSchema,
  version,
  type Bootstrap,
  type GameInput,
  type PairResult,
  type ResearchRecord,
  type RunInput,
} from "./research";
import { Performance, Rows, validGame, validatePair } from "./performance";
import { increment, Observations, usage } from "./observations";

const count = z.int().nonnegative();
export const evaluationSchema = z
  .object({
    schemaVersion: z.literal(1),
    evaluationVersion: z.string(),
    runId: z.string(),
    revision: z.int().nonnegative(),
    quality: z.object({
      started: count,
      planned: count,
      completed: count,
      valid: count,
      invalid: count,
      paired: count,
      pairCoverage: proportionSchema,
      tokenCoverage: proportionSchema,
    }),
    observations: z
      .array(
        z
          .object({
            decisions: count,
            committed: count,
            uncommitted: count,
            coverage: z.record(z.string(), proportionSchema),
            resources: z.record(
              z.string(),
              z
                .object({
                  calls: count,
                  reserved: count,
                  uncertain: count,
                  complete: count,
                  retries: count,
                  derived: count,
                  known: z.record(z.string(), count),
                  sum: z.record(z.string(), count.nullable()),
                })
                .refine((u) => u.calls + u.uncertain === u.reserved && u.complete <= u.calls && u.retries <= u.calls),
            ),
          })
          .refine((o) => o.decisions === o.committed + o.uncommitted),
      )
      .min(2)
      .max(3),
    tokenAnalysis:analysisSchema,
    metrics: z.array(rowSchema),
    effect: z
      .object({
        value: z.number().min(-1).max(1).nullable(),
        confidence95: interval.nullable(),
        sampleSize: z.int().nonnegative(),
      })
      .nullable(),
  })
  .passthrough()
  .refine(
    ({ quality: q, effect, metrics: items }) =>
      q.started <= q.planned &&
      q.completed <= q.started &&
      q.valid + q.invalid === q.completed &&
      q.paired * 2 <= q.valid &&
      q.paired === q.pairCoverage.numerator &&
      (!effect || effect.sampleSize === q.paired) &&
      new Set(items.map((m) => m.id)).size === metrics.length &&
      new Set(items.map((m) => [m.id, m.scope, m.group, m.field].join("/"))).size === items.length,
  );

export async function evaluate(
  input: AsyncIterable<ResearchRecord> | Iterable<ResearchRecord>,
  savePair: (p: PairResult) => void = () => {},
  resample: Bootstrap = async (...args) => bootstrap(...args),
) {
  let run: RunInput | undefined,
    current: GameInput | undefined,
    pending: GameInput[] = [];
  const q = {
    games: 0,
    started: 0,
    completed: 0,
    valid: 0,
    invalid: 0,
    failed: 0,
    cancelled: 0,
    userCancelled: 0,
    interrupted: 0,
    attempts: 0,
    replayed: 0,
    interruptedAttempts: 0,
    missingAttempts: 0,
    missingGroup: 0,
    missingAssignment: 0,
    unknownDecisionGroup: 0,
    decisions: 0,
    calls: 0,
    paired: 0,
    excluded: {} as Record<string, number>,
  };
  const rows = new Rows(),
    all = new Performance(),
    paired = new Performance(),
    effects: number[] = [];
  const analysis=new TokenAnalysis();
  const groups: Observations[] = [];
  let local: ReturnType<typeof usage>[] = [],
    ended = false,
    missingGroup = false;
  function flushGame() {
    analysis.finishGame();
    if (!current || current.status !== "completed") return;
    const known = current.attempts.filter((a) => a.status === "completed").length === 1;
    groups.forEach((g, i) => g.finishGame(local[i]!, known && (!i || !missingGroup)));
  }
  function flushPair() {
    if (!pending.length || !run?.pairCount) return;
    const p = validatePair(run, pending);
    savePair(p);
    if (p.reasons.length) for (const reason of p.reasons) increment(q.excluded, reason);
    else {
      q.paired++;
      if (run.snapshot.evaluation.modules.gamePerformance) {
        pending.forEach((g) => paired.add(g));
        effects.push(p.outcome === "A" ? 1 : p.outcome === "B" ? -1 : 0);
      }
    }
    pending = [];
  }
  let pairRows = 0;
  for await (const record of input) {
    if (ended) throw Error("Unexpected trailing record");
    if (record.type === "run") {
      if (run) throw Error("Duplicate run");
      run = record.data;
      const modules = run.snapshot.evaluation.modules;
      groups.push(new Observations(null, modules), new Observations("A", modules));
      if (run.snapshot.groupB) groups.push(new Observations("B", modules));
      continue;
    }
    if (!run || record.data.runId !== run.runId) throw Error("Mismatched run");
    if (record.type === "end") {
      flushGame();
      flushPair();
      ended = true;
      if (record.data.games !== q.games || record.data.decisions !== q.decisions || record.data.calls !== q.calls)
        throw Error("Record count mismatch");
    } else if (record.type === "game") {
      const g = record.data;
      flushGame();
      if (current && g.seed < current.seed) throw Error("Invalid seed order");
      if (run.pairCount) {
        if (!current || current.seed !== g.seed) {
          flushPair();
          pairRows++;
        }
        pending.push(g);
      }
      current = g;
      q.games++;
      local = groups.map(() => usage());
      missingGroup = false;
      q.attempts += g.attempts.length;
      q.replayed += Math.max(0, g.attempts.length - 1);
      q.interruptedAttempts += g.attempts.filter((a) => a.status === "interrupted").length;
      if (g.startedAt || g.attempts.length || g.status === "completed") {
        q.started++;
        if (!g.attempts.length) q.missingAttempts++;
        if (g.status === "completed") q.completed++;
        if (g.status === "failed") q.failed++;
        if (g.status === "cancelled") {
          q.cancelled++;
          if (g.cancelledByUser) q.userCancelled++;
        }
        if (g.status === "interrupted") q.interrupted++;
      }
      if (!g.groupAssignment) q.missingAssignment++;
      if (validGame(g)) {
        q.valid++;
        if (run.snapshot.evaluation.modules.gamePerformance) all.add(g);
      } else if (g.status === "completed") q.invalid++;
    } else {
      const d = record.data;
      const index = current?.attempts.findIndex((a) => a.gameAttemptId === d.gameAttemptId) ?? -1;
      if (!current || current.gameId !== d.gameId || index < 0) throw Error("Missing decision parent");
      const attempt = current.attempts[index]!;
      const group = current.players.find((p) => p.playerId === d.playerId)?.groupId;
      if (!group) {
        q.unknownDecisionGroup++;
        q.missingGroup += d.calls.length;
        if (attempt.status === "completed" && d.calls.length) missingGroup = true;
      }
      analysis.decision(current,d,attempt.status==="completed"&&current.status==="completed"&&current.attempts.filter(a=>a.status==="completed").length===1);
      q.decisions++;
      q.calls += d.calls.length;
      for (const c of d.calls) {
        if (c.decisionId !== d.decisionId) throw Error("Mismatched call");
      }
      groups.forEach((item, i) => {
        if (!i || item.group === group)
          item.decision(d, attempt.status, (attempt.attemptIndex ?? index) > 0, local[i]!);
      });
    }
  }
  if (!run || !ended) throw Error("Incomplete input");
  const { modules } = run.snapshot.evaluation;
  const self = !run.snapshot.groupB;
  if (run.pairCount > pairRows) increment(q.excluded, "not_generated", run.pairCount - pairRows);
  if (modules.gamePerformance) {
    all.emit(rows, "all_valid_games", self);
    if (!self) {
      paired.emit(rows, "complete_pairs", false);
      for (const [name, score] of [
        ["A", 1],
        ["B", -1],
        ["split", 0],
      ] as const)
        rows.rate(
          "G10",
          "complete_pairs",
          null,
          name,
          effects.filter((x) => x === score).length,
          q.paired,
          run.pairCount,
          true,
        );
      rows.add("G10", "complete_pairs", null, "incomplete", "count", run.pairCount - q.paired, run.pairCount);
    }
  }
  if (modules.reliability) {
    rows.rate("R01", "run", null, "completion", q.completed, q.started);
    rows.rate("R01", "run", null, "excludingUserCancellation", q.completed, q.started - q.userCancelled);
  }
  groups.forEach((g) => g.emit(rows, q.completed));
  for (const [id] of metrics.filter((m) => !modules[m[2]]))
    rows.add(id, "run", null, "disabled", "count", null, 0, 0, { status: "disabled" });
  const effect =
    self || !modules.gamePerformance
      ? null
      : {
          direction: "A-B",
          ...parameters,
          sampleSize: effects.length,
          value: effects.length ? effects.reduce((a, b) => a + b, 0) / effects.length : null,
          confidence95: effects.length >= 2 ? await resample(effects, parameters.seed, parameters.iterations) : null,
        };
  const observations = groups.map((g) => g.summary());
  const t = observations[0]!;
  const warnings: string[] = [];
  if (run.snapshot.experiment.executionMode === "mock") warnings.push("mock_only");
  if (run.status !== "completed") warnings.push("partial_run");
  if (run.schemaVersion < 3) warnings.push("legacy");
  if (q.invalid || q.missingAttempts || q.missingAssignment || q.unknownDecisionGroup) warnings.push("missing_records");
  if (t.coverage.history.numerator < t.eligible || t.coverage.memory.numerator < t.eligible || t.parse.unknown)
    warnings.push("missing_observations");
  if (t.resources.all.reserved !== run.reserved || t.resources.all.uncertain) warnings.push("uncertain_calls");
  if (t.resources.all.complete < t.resources.all.reserved) warnings.push("partial_tokens");
  if (run.pairCount > q.paired) warnings.push("incomplete_pairs");
  if (effect && q.paired < 30) warnings.push("small_sample");
  if (effect?.confidence95 && effects.every((x) => x === effects[0])) warnings.push("degenerate");
  const groupsWithExperience=[run.snapshot.groupA,run.snapshot.groupB];
  const experience=groupsWithExperience.some(g=>g?.frozen)?observations.slice(1).map((o,i)=>{
    const u=o.resources.all;
    return experienceResult(groupsWithExperience[i]!,o.group!,o.experience,u.complete===u.reserved?u.sum.inputTokens:null,u.complete===u.reserved?u.sum.outputTokens:null,o.experience.injectedKnown??0)
  }):undefined;
  const result = {
    ...(experience&&{experience}),
    schemaVersion: 1 as const,
    evaluationVersion: version,
    runId: run.runId,
    revision: run.revision,
    preset: run.snapshot.evaluation,
    tokenAnalysis:analysis.result(),
    metrics: rows.items,
    effect,
    observations,
    quality: {
      ...q,
      planned: run.gameCount,
      notGenerated: run.gameCount - q.games,
      notStarted: run.gameCount - q.started,
      pairCoverage: proportion(q.paired, run.pairCount),
      tokenCoverage: t.coverage.tokens,
      warnings,
    },
  };
  evaluationSchema.parse(result);
  return result;
}
export type Evaluation = Awaited<ReturnType<typeof evaluate>>;
export type EvaluationJob = {
  status: "pending" | "running" | "ready" | "failed" | "inactive";
  revision: number;
  result: (Evaluation & { generatedAt: string }) | null;
  error: string | null;
};
