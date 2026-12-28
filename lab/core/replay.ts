import { z } from "zod";
import { seed } from "./presets";
import type { ResolvedGroup } from "./resolve";
import type { Role, AiDecisionKind } from "@/lib/game";

export const scenarios = [
  "assassination",
  "percival",
  "evil",
  "belief",
  "team",
  "recall",
  "vote",
  "speech",
] as const;
export type Scenario = (typeof scenarios)[number];
export const scenario = z.enum(scenarios);
const count = z.int().nonnegative(),
  name = z.string().trim().min(1).max(120);
export const splits = ["train", "dev", "test"] as const;
export const filters = z.strictObject({
  scenarios: z.array(scenario).default([]),
  role: z.string().optional(),
  round: count.optional(),
  attempt: count.optional(),
  seat: count.optional(),
  target: count.optional(),
  locale: z.enum(["zh", "en"]).optional(),
  players: count.optional(),
  archiveId: z.string().optional(),
  split: z.enum(splits).optional(),
  seed: seed.default(42),
  limit: count.default(0),
  perGame: count.default(0),
  strata: z.enum(["none", "scenario", "role", "both"]).default("none"),
  ratios: z
    .tuple([count, count, count])
    .refine((v) => v.reduce((a, b) => a + b) === 100)
    .default([70, 15, 15]),
});
export type Filters = z.infer<typeof filters>;
export type Question = {
  id: string;
  targets: number[];
  text?: string;
  format?: "team" | "seat" | "count" | "boolean";
  size?: number;
  trigger?: string;
};
export type Evidence =
  | { votes: Record<number, boolean>; approved: boolean }
  | { failCount: number; succeeded: boolean };
export type Answer = { labels: number[]; baseline?: number };
export interface ReplaySampleV1 {
  key: string;
  archiveId: string;
  decisionId: string;
  index: number;
  time: string;
  scenario: Scenario;
  kind: AiDecisionKind;
  question: Question;
  seat: number;
  role: Role;
  players: number;
  locale: "zh" | "en";
  round: number;
  attempt: number;
  target?: number;
  private: boolean;
  split: (typeof splits)[number];
}
export interface ScanSummary {
  sources: number;
  scanned: number;
  issues: Record<string, number>;
  candidates: Record<string, number>;
  usable: Record<string, number>;
  private: Record<string, number>;
}
export interface ReplayDatasetV1 {
  id: string;
  family: string;
  version: number;
  name: string;
  frozen: number;
  hidden: number;
  created: string;
  hash: string;
  size: number;
  options: Filters;
  summary: ScanSummary;
}
const positive = z.int().positive();
export const experiment = z
  .strictObject({
    name,
    dataset: z.uuid(),
    filter: filters,
    groups: z.array(z.strictObject({ modelPresetId: z.string(), harnessPresetId: z.string() })).min(2),
    baseline: count.default(0),
    mode: z.enum(["frozen", "reconstructed"]),
    rebuildEach: z.boolean().default(false),
    repeats: z.partialRecord(scenario, positive.max(1000)).default({}),
    executionMode: z.enum(["mock", "remote"]),
    concurrency: positive.max(256),
    requestConcurrency: positive.max(256),
    maxApiCalls: positive,
    independentTest:z.boolean().optional(),
    experienceSnapshot: z.null().default(null),
  })
  .refine((e) => e.baseline < e.groups.length);
export type ReplayExperimentV1 = z.infer<typeof experiment>;
export type ExperienceSnapshotRefV1 = { version: 1; id: string; hash: string };
export interface ReplayRunSnapshotV1 {
  version: 1;
  experienceSnapshot: ExperienceSnapshotRefV1 | null;
  datasetHash: string;
  datasetVersion: number;
  experiment: ReplayExperimentV1;
  groups: ResolvedGroup[];
  keys: string[];
  build: string;
  git: string | null;
  rng: "mulberry32/replay-v1";
  protocol: "probe-v1";
  reconstruction: "fixed-action-v1";
  adapter: 1;
  evaluation: 1;
  sourceId?: string;
  exclusions: Record<string, number>;
  extraction: ScanSummary;
}
export const matches = (s: ReplaySampleV1, f: Filters) =>
  (!f.scenarios.length || f.scenarios.includes(s.scenario)) &&
  (["seat", "round", "attempt", "role", "players", "target", "locale", "archiveId", "split"] as const).every(
    (k) => f[k] === undefined || s[k] === f[k],
  );
