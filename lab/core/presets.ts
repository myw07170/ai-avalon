import { z } from "zod";
import {promptSchema} from "./policy";
import { checkConfig, createConfig, isPlayablePlayerCount, ROLE_ORDER } from "@/lib/game";
import { historyConfigSchema, memoryConfigSchema } from "@/lib/ai/harness/config";
import { experienceConfigSchema } from "@/lib/ai/harness/experience/model";

export const categories = ["harnesses", "models", "scenarios", "evaluations", "experiments"] as const;
export type Category = typeof categories[number];
export const idSchema = z.string().regex(/^[a-z0-9][a-z0-9_-]{0,63}$/, "Use 1–64 lowercase letters, digits, - or _.")
  .refine(id => !/^(con|prn|aux|nul|com[0-9]|lpt[0-9])$/.test(id), "Reserved file name.");
const base = {
  id: idSchema, version: z.int().positive(), name: z.string().trim().min(1).max(120),
  description: z.string().max(2000),
};
export const providerSchema = z.strictObject({ ...base, provider: z.enum(["mock", "qwen"]) });
export type Provider = z.infer<typeof providerSchema>;
export type ProviderStatus = Provider & { keyConfigured: boolean; addressConfigured: boolean };

export const retrievalSchema=z.strictObject({
 source:z.uuid(), size:z.int().min(0).max(1100).nullable(), seed:z.int().min(0).max(0xffffffff),
 strategy:z.enum(["none","random","situational","role_aware"]), unit:z.enum(["chars","tokens"])
});
export const frozenSchema=z.strictObject({
 id:z.uuid(),library:z.uuid(),revision:z.int(),hash:z.string().regex(/^[a-f0-9]{64}$/),name:z.string(),
 training:z.array(z.strictObject({phase:z.enum(["learning","curation"]),currency:z.string().nullable(),calls:z.int(),known:z.int(),tokens:z.int(),amount:z.number().nullable()})).optional(),
 games:z.int(),total:z.int(),pool:z.int(),poolHash:z.string(),unknown:z.boolean(),
 direct:z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional(), openingMatches:z.array(z.string().regex(/^[a-f0-9]{64}$/)).optional(),
 overlap:z.array(z.string().regex(/^[a-f0-9]{64}$/)),sameSeed:z.int()
});
export type FrozenExperience=z.infer<typeof frozenSchema>;
const harness = z.strictObject({
  prompt: promptSchema.optional(),
  ...base,
  context: z.strictObject({
    includePersona: z.boolean(), includePerspective: z.boolean(), history: historyConfigSchema,
  }),
  memory: memoryConfigSchema.refine(m => !!m.reflection, "Specify reflection explicitly."),
  experience: experienceConfigSchema.refine(e => !e.learn, "Learning is manual in Lab."),
  retrieval: retrievalSchema.optional(),
}).refine(h=>!h.experience.use||!!h.retrieval,"Choose an experience library or snapshot.");
const model = z.strictObject({
  rates: z.strictObject({currency:z.string().regex(/^[A-Z]{3}$/),input:z.number().nonnegative(),output:z.number().nonnegative()}).optional(),
  ...base, providerProfileId: z.enum(["mock", "qwen-plan"]),
  model: z.string().trim().min(1).max(200).regex(/^[\w./:@+-]+$/).refine(s => !s.includes("://"), "Enter a model ID, not a URL."),
  temperature: z.number().min(0).max(2).nullable(), maxTokens: z.int().positive().nullable(),
  timeoutMs: z.int().positive().max(2147483647), maxRetries: z.int().nonnegative().max(100),
  enableThinking: z.boolean().optional(),
  thinkingBudget: z.int().min(1).max(262144).nullable().optional(),
}).refine(m => m.providerProfileId !== "mock" || (m.model === "mock" && m.temperature === null &&
  m.maxTokens === null && m.maxRetries === 0 && m.timeoutMs === 30000 &&
  m.enableThinking === undefined && m.thinkingBudget === undefined), "Mock parameters are fixed.");
const scenario = z.strictObject({
  ...base, playerCount: z.int().refine(isPlayablePlayerCount, "Choose 5–9 players."),
  locale: z.enum(["zh", "en"]), roles: z.array(z.enum(ROLE_ORDER)).min(5).max(9),
  maxRejects: z.int().positive(), forcePassOnLastAttempt: z.boolean(),
  personaPolicy: z.literal("seeded_catalog"), leaderPolicy: z.literal("seeded"),
  rolePolicy: z.literal("seeded"), allAI: z.literal(true),
}).superRefine((s, ctx) => {
  if (!isPlayablePlayerCount(s.playerCount)) return;
  const issues = checkConfig({ ...createConfig(s.playerCount), roles: s.roles });
  for (const issue of issues) if (issue.severity === "error")
    ctx.addIssue({ code: "custom", path: ["roles"], message: issue.code });
});
export const modulesSchema = z.strictObject({
  gamePerformance: z.boolean(), reliability: z.boolean(), efficiency: z.boolean(),
});
const evaluation = z.strictObject({ ...base, modules: modulesSchema });
const group = z.strictObject({ harnessPresetId: idSchema, modelPresetId: idSchema.nullable() });
export const seed = z.int().min(0).max(0xffffffff);
const experiment = z.strictObject({
  ...base,
  experimentMode: z.enum(["self_play", "harness_vs_harness", "model_vs_model"]),
  scenarioPresetId: idSchema, evaluationPresetId: idSchema, groupA: group, groupB: group.optional(),
  assignmentMode: z.enum(["single", "paired_faction_swap"]),
  seedStart: seed, seedCount: z.int().positive(), executionMode: z.enum(["mock", "remote"]),
  concurrency: z.int().positive(), maxApiCalls: z.int().positive(),
  hypothesis: z.string().max(2000).optional(),
  researchQuestion: z.string().max(2000).optional(),
  expectedDifferences: z.array(z.string().max(128).regex(/^[a-zA-Z]+(?:\.[a-zA-Z_]+)*$/)).max(256).optional(),
  independentTest:z.boolean().optional(),
  traceDetailLevel: z.enum(['basic', 'detailed']).optional(),
  requestConcurrency: z.int().min(1).max(256).optional(),
}).superRefine((e, ctx) => {
  const single = e.experimentMode === "self_play";
  if (single === !!e.groupB || single !== (e.assignmentMode === "single"))
    ctx.addIssue({ code: "custom", path: ["groupB"], message: "Groups and assignment must match experiment mode." });
  if (e.seedCount > 0x100000000 - e.seedStart)
    ctx.addIssue({ code: "custom", path: ["seedCount"], message: "Last seed exceeds 32 bits." });
});

export const schemas = { harnesses: harness, models: model, scenarios: scenario, evaluations: evaluation, experiments: experiment };
export type Presets = { [K in Category]: z.infer<typeof schemas[K]> };
export type Preset = Presets[Category];
export type Catalog = { [K in Category]: Presets[K][] };
export type Experiment = Presets["experiments"];
export type Group = Experiment["groupA"];
export type Model = Presets["models"];
export type Harness = Presets["harnesses"];

export function parsePreset<K extends Category>(kind: K, input: unknown): Presets[K] {
  return schemas[kind].parse(input) as Presets[K];
}

export function immutable<T>(value: T): T {
  if (value && typeof value === "object") {
    for (const child of Object.values(value)) immutable(child);
    Object.freeze(value);
  }
  return value;
}
