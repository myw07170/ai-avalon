import { z } from "zod";
import { immutable, type Presets } from "./presets";

type Modules = Presets["evaluations"]["modules"];
export const metrics = immutable([
  ["G01", "Balanced Win Rate", "gamePerformance", "group"],
  ["G02", "Good Win Rate", "gamePerformance", "good"],
  ["G03", "Evil Win Rate", "gamePerformance", "evil"],
  ["G06", "Quest Win Rate", "gamePerformance", "good"],
  ["G07", "Assassination Accuracy", "gamePerformance", "assassin"],
  ["G08", "Merlin Survival Rate", "gamePerformance", "merlin"],
  ["G09", "Win Reason Distribution", "gamePerformance", "game"],
  ["G10", "Paired Outcomes", "gamePerformance", "pair"],
  ["R01", "Game Completion Rate", "reliability", "game"],
  ["R03", "Retry Rate", "reliability", "decision"],
  ["R04", "Fallback Rate", "reliability", "decision"],
  ["R05", "Rescue Rate", "reliability", "decision"],
  ["E01", "Token Usage", "efficiency", "call"],
  ["E02", "Tokens per Game", "efficiency", "game/group"],
  ["E04", "Decision Latency", "efficiency", "decision/call"],
  ["E06", "Calls per Game", "efficiency", "game/group"],
] as const satisfies readonly [string, string, keyof Modules, string][]);
export type MetricId = typeof metrics[number][0];
export const enabledMetrics = (modules: Modules) => metrics.filter(([, , module]) => modules[module]);

const count = z.int().nonnegative();
const measurement = z.number().nonnegative().nullable();
export const proportionSchema = z.strictObject({ numerator: count, denominator: count, value: measurement })
  .refine(r => r.numerator <= r.denominator && r.value === (r.denominator ? r.numerator / r.denominator : null));
export function proportion(numerator: number, denominator: number) {
  return proportionSchema.parse({ numerator, denominator, value: denominator ? numerator / denominator : null });
}
export type Proportion = z.infer<typeof proportionSchema>;
export const distributionSchema = z.strictObject({ sampleSize: count, mean: measurement, p50: measurement, p95: measurement });
export const usageSchema = z.strictObject({
  inputTokens: count.nullable(), outputTokens: count.nullable(), totalTokens: count.nullable(),
});
export type MetricResult = {
  id: MetricId; group: "A" | "B" | null; sampleSize: number;
  coverage?: Proportion; confidence95?: [number, number]; randomBaseline?: number | null;
  data: Proportion | Record<string, Proportion> | z.infer<typeof distributionSchema> |
    z.infer<typeof usageSchema> | { value: number | null; good: Proportion; evil: Proportion } | { value: number | null };
};
