import {experienceResult} from "./experience-results";
import { adapters, mean, type Scores } from "./scenarios";
import { bootstrap, Timings } from "./statistics";
import type { ReplayRunSnapshotV1, Scenario, Answer, ReplaySampleV1 } from "./replay";
import type { LlmCall } from "./records";
import type { Output } from "../runner/replay";
import type { PromptProfile } from "./policy";

export type Trial = {
  source: Omit<ReplaySampleV1, "key" | "archiveId" | "scenario" | "private">;
  key: string;
  archiveId: string;
  scenario: Scenario;
  arm: number;
  rep: number;
  status: string;
  answer: Answer;
  result?: Output & { speechHash?: string };
  error?: string;
};
export type Step = {
  experience?:{eligible:number;injected:number;used:number;declared:number;tokens:number;systemTokens:number};
  id: string;
  key: string;
  arm: number;
  rep: number;
  phase: string;
  profile: PromptProfile;
  elapsed: number | null;
  status: string;
  calls: LlmCall[];
};
export type Study = {
  run: string;
  status: string;
  snapshot: ReplayRunSnapshotV1;
  trials: Trial[];
  steps: Step[];
};
function by<T>(rows: T[], key: (x: T) => string) {
  const groups = new Map<string, T[]>();
  for (const r of rows) {
    const k = key(r);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push(r);
  }
  return [...groups.values()];
}
function deviation(xs: number[]) {
  const m = mean(xs)!;
  return Math.sqrt(mean(xs.map((x) => (x - m) ** 2))!);
}
const probabilistic = (s: Scenario) => ["vote", "percival", "evil", "belief"].includes(s);
function consistency(rows: Trial[]): Scores {
  if (rows.length < 2) return {};
  const outputs = rows.map((x) => x.result!.values.at(-1)!),
    kind = rows[0]!.scenario;
  const agree: number[] = [],
    sets: number[] = [];
  for (let i = 0; i < rows.length; i++)
    for (let j = 0; j < i; j++) {
      const a = outputs[i]!,
        b = outputs[j]!;
      const decision = (v: number[]) =>
        JSON.stringify(
          kind === "percival" ? v.indexOf(Math.max(...v)) : probabilistic(kind) ? v.map((x) => x >= 0.5) : v,
        );
      agree.push(
        Number(
          kind === "speech"
            ? rows[i]!.result!.speechHash === rows[j]!.result!.speechHash
            : decision(a) === decision(b),
        ),
      );
      if (kind === "team") sets.push(a.filter((x) => b.includes(x)).length / new Set([...a, ...b]).size);
    }
  const scores: Scores = { agreement: mean(agree) };
  if (kind === "team") scores.jaccard = mean(sets);
  if (probabilistic(kind))
    scores.probabilitySD = mean(outputs[0]!.map((_, i) => deviation(outputs.map((a) => a[i]!))));
  if (kind === "speech") scores.lengthSD = deviation(outputs.map((a) => a[0]!));
  return scores;
}
export function resource(steps: Step[]) {
  const calls = steps.flatMap((x) => x.calls);
  const sum = (
    field:
      | "inputTokens"
      | "outputTokens"
      | "totalTokens"
      | "cachedTokens"
      | "reasoningTokens"
      | "retryTokens",
  ) => {
    const xs = calls.flatMap((c) => (c[field] == null ? [] : [c[field]]));
    return { known: xs.length, value: xs.length ? xs.reduce((a, b) => a + b, 0) : null };
  };
  const times = new Timings();
  steps.forEach((s) => times.add(s.elapsed));
  const failedCalls = calls.filter(
    (c) => c.status !== "completed" || c.parseStatus?.startsWith("invalid"),
  ).length;
  return {
    experience:steps.reduce((a,x)=>{const u=x.experience;if(u)for(const k of Object.keys(a) as (keyof typeof a)[])a[k]+=u[k];return a},{eligible:0,injected:0,used:0,declared:0,tokens:0,systemTokens:0}),
    steps: steps.length,
    calls: calls.length,
    uncertain: calls.filter((c) => c.uncertain).length,
    retries: calls.filter((c) => c.attemptIndex > 0).length,
    failed: steps.filter((x) => x.status !== "completed").length,
    failedCalls,
    failureRate: calls.length ? failedCalls / calls.length : null,
    input: sum("inputTokens"),
    output: sum("outputTokens"),
    total: sum("totalTokens"),
    cached: sum("cachedTokens"),
    reasoning: sum("reasoningTokens"),
    retry: sum("retryTokens"),
    estimated: steps.reduce((a, x) => a + x.profile.estimatedInput, 0),
    over: steps.filter((s) => s.profile.overBudget).length,
    ms: steps.reduce((a, x) => a + (x.elapsed ?? 0), 0),
    timing: times.summarize(),
  };
}
export const scores = (t: Trial) => (t.result ? adapters[t.scenario].score(t.answer, t.result.values) : {});
export function evaluateReplay({ trials, steps, snapshot }: Study) {
  const baseline = snapshot.experiment.baseline;
  const paired: {
    scenario: Scenario;
    arm: number;
    metric: string;
    delta: number | null;
    interval: number[] | null;
    games: number;
    pairs: number;
    planned: number;
  }[] = [];
  const rows = by(trials, (t) => t.scenario + "." + t.arm).map((block) => {
    const { scenario, arm } = block[0]!;
    const valid = block.filter((t) => !!t.result);
    const successful = by(valid, (t) => t.key);
    const summary = successful.map((sample) => {
      const values = sample.map(scores);
      const row: Scores = consistency(sample);
      for (const k of Object.keys(values[0]!)) row[k] = mean(values.flatMap((x) => x[k] ?? []));
      return { game: sample[0]!.archiveId, row };
    });
    const metrics: Record<string, { value: number | null; n: number; games: number }> = {};
    for (const k of new Set(summary.flatMap((x) => Object.keys(x.row)))) {
      const games = by(summary, (x) => x.game).flatMap((g) => mean(g.flatMap((x) => x.row[k] ?? [])) ?? []);
      metrics[k] = {
        value: mean(games),
        n: summary.filter((x) => x.row[k] != null).length,
        games: games.length,
      };
    }
    if (scenario === "team" || scenario === "speech") {
      const attempts = block.filter(
        (t) => t.result || t.error === "illegal" || t.error === "invalid_output" || t.error === "fallback",
      );
      metrics[scenario === "team" ? "legalRate" : "formatRate"] = {
        value: mean(attempts.map((t) => Number(!!t.result))),
        n: attempts.length,
        games: new Set(attempts.map((t) => t.archiveId)).size,
      };
    }
    const calibration = Array.from({ length: 10 }, (_, i) => ({
      bin: i,
      values: [] as number[],
      actual: [] as number[],
    }));
    if (probabilistic(scenario))
      for (const t of valid)
        t.result!.values.at(-1)!.forEach((p, i) => {
          const bin = calibration[Math.min(9, Math.floor(p * 10))]!;
          bin.values.push(p);
          bin.actual.push(t.answer.labels[i]!);
        });
    const missing: Record<string, number> = {},
      distribution: Record<string, number> = {};
    for (const t of block)
      if (!t.result) {
        const k = t.error ?? t.status;
        missing[k] = (missing[k] ?? 0) + 1;
      } else if (scenario === "team") {
        const n = scores(t).evilCount!;
        distribution[n] = (distribution[n] ?? 0) + 1;
      }
    return {
      arm,
      scenario,
      metrics,
      distribution,
      missing,
      planned: block.length,
      executed: block.filter((t) => ["failed", "completed"].includes(t.status)).length,
      valid: valid.length,
      samples: new Set(block.map((t) => t.key)).size,
      validSamples: successful.length,
      games: new Set(valid.map((t) => t.archiveId)).size,
      calibration: calibration
        .filter((c) => c.values.length)
        .map((c) => ({ n: c.values.length, p: mean(c.values)!, actual: mean(c.actual)! })),
    };
  });
  for (const block of by(trials, (t) => t.scenario)) {
    const scenario = block[0]!.scenario;
    const base = new Map(
      block.filter((x) => x.arm === baseline && x.result).map((x) => [x.key + "." + x.rep, scores(x)]),
    );
    snapshot.groups.forEach((_, arm) => {
      if (arm === baseline) return;
      const all = block.filter((t) => t.arm === arm);
      const pairs = all.flatMap((t) => {
        const left = base.get(t.key + "." + t.rep);
        return left && t.result ? [{ left, right: scores(t), t }] : [];
      });
      for (const metric of Object.keys(pairs[0]?.left ?? { coverage: 0 })) {
        const games = by(pairs, (x) => x.t.archiveId).flatMap(
          (g) =>
            mean(
              by(g, (x) => x.t.key).flatMap(
                (s) =>
                  mean(
                    s.flatMap(({ left, right }) =>
                      left[metric] == null || right[metric] == null ? [] : [right[metric]! - left[metric]!],
                    ),
                  ) ?? [],
              ),
            ) ?? [],
        );
        paired.push({
          scenario,
          arm,
          metric,
          delta: mean(games),
          interval: bootstrap(games, 42, 10000),
          games: games.length,
          pairs: pairs.filter((x) => x.left[metric] != null && x.right[metric] != null).length,
          planned: all.length,
        });
      }
    });
  }
  const resources = by(steps, (x) => x.arm + "." + x.phase).map((xs) => ({
    arm: xs[0]!.arm,
    phase: xs[0]!.phase,
    ...resource(xs),
  }));
  const experience=snapshot.groups.some(g=>g.frozen)?snapshot.groups.map((g,i)=>{
    const own=steps.filter(s=>s.arm===i),all=resource(own),valid=own.filter(s=>s.experience&&s.status==="completed");
    return experienceResult(g,"G"+(i+1),resource(valid).experience,all.input.known===all.calls?all.input.value:null,all.output.known===all.calls?all.output.value:null,valid.length)
  }):undefined;
  return { version: 1 as const, rows, paired, resources, total: resource(steps),...(experience&&{experience}) };
}
export type ReplayEvaluationV1 = ReturnType<typeof evaluateReplay>;
