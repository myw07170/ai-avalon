import { defaults, experienceConfigSchema, type ExperienceConfig } from "./experience/model";
import { z } from "zod";
import type { PlayerId } from "../../game/types";

export const strategySchema = z.enum(["none", "sliding_window", "structured", "hybrid"]);
const budget = z.int().min(1).max(16000);
const memoryFields = z.strictObject({
  strategy: strategySchema,
  reflection: z.enum(["none", "social_v1"]).optional(),
  windowSize: z.int().min(1).max(100),
  maxRecentChars: budget,
  maxBeliefChars: budget,
  maxMemoryChars: budget,
});
export type MemoryConfig = Readonly<z.infer<typeof memoryFields>>;
export const usesRecent = (strategy: MemoryConfig["strategy"]) =>
  strategy === "sliding_window" || strategy === "hybrid";
export const usesBeliefs = (strategy: MemoryConfig["strategy"]) =>
  strategy === "structured" || strategy === "hybrid";
export const memoryConfigSchema = memoryFields.refine(
  c => c.reflection !== "social_v1" || usesBeliefs(c.strategy),
  "Social reflection requires structured or hybrid memory",
);

export const historyConfigSchema = z.strictObject({
  strategy: z.enum(["full", "sliding_window", "structured", "hybrid"]),
  windowSize: z.int().min(1).max(100),
  maxExcerptChars: budget,
  maxCompressedChars: budget,
});
export type HistoryConfig = Readonly<z.infer<typeof historyConfigSchema>>;
export const historyCheckpointSchema = z.strictObject({ configs: z.array(historyConfigSchema) });
export type HistoryCheckpoint = z.infer<typeof historyCheckpointSchema>;

const contextSchema = z.strictObject({
  includePersona: z.boolean(),
  includePerspective: z.boolean(),
});

export const harnessOverridesSchema = z.strictObject({
  context: contextSchema.partial().extend({ history: historyConfigSchema.partial().optional() }).optional(),
  experience: experienceConfigSchema.partial().optional(),
  memory: memoryFields.partial().optional(),
});
export type HarnessOverrides = z.infer<typeof harnessOverridesSchema>;
export type HarnessConfig = {
  readonly context: Readonly<z.infer<typeof contextSchema> & { history: HistoryConfig }>;
  readonly experience?: ExperienceConfig;
  readonly memory: MemoryConfig;
};
export type PlayerHarnessOverrides = Readonly<Record<PlayerId, HarnessOverrides>>;

/** 省略字段及旧协议的兼容基线。发布选择在 production.ts。 */
export const DEFAULT_HARNESS_CONFIG: HarnessConfig = Object.freeze({
  context: Object.freeze({
    includePersona: true, includePerspective: true,
    history: Object.freeze({ strategy: "full", windowSize: 2, maxExcerptChars: 40, maxCompressedChars: 3000 }),
  }),
  memory: Object.freeze({
    strategy: "none", windowSize: 5, maxRecentChars: 1500, maxBeliefChars: 1500, maxMemoryChars: 3000,
  }),
});

/** 逐字段合并，显式 false 不能被默认值覆盖。 */
export function resolveHarnessConfig(
  overrides?: HarnessOverrides,
  base: HarnessConfig = DEFAULT_HARNESS_CONFIG,
): HarnessConfig {
  const { context, memory, experience } = overrides === undefined ? {} : harnessOverridesSchema.parse(overrides);
  const history = context?.history;
  const reflection = memory?.reflection ?? base.memory.reflection;
  return Object.freeze({
    ...((experience || base.experience) && { experience: Object.freeze(experienceConfigSchema.parse({ ...defaults, ...base.experience, ...experience })) }),
    memory: Object.freeze(memoryConfigSchema.parse({
      strategy: memory?.strategy ?? base.memory.strategy,
      // Omission is the legacy wire representation of "none".
      ...(reflection === "social_v1" ? { reflection } : {}),
      windowSize: memory?.windowSize ?? base.memory.windowSize,
      maxRecentChars: memory?.maxRecentChars ?? base.memory.maxRecentChars,
      maxBeliefChars: memory?.maxBeliefChars ?? base.memory.maxBeliefChars,
      maxMemoryChars: memory?.maxMemoryChars ?? base.memory.maxMemoryChars,
    })),
    context: Object.freeze({
      includePersona: context?.includePersona ?? base.context.includePersona,
      includePerspective: context?.includePerspective ?? base.context.includePerspective,
      history: Object.freeze({
        strategy: history?.strategy ?? base.context.history.strategy,
        windowSize: history?.windowSize ?? base.context.history.windowSize,
        maxExcerptChars: history?.maxExcerptChars ?? base.context.history.maxExcerptChars,
        maxCompressedChars: history?.maxCompressedChars ?? base.context.history.maxCompressedChars,
      }),
    }),
  });
}

export function resolvePlayerHarnessConfig(
  playerId: PlayerId,
  base: HarnessConfig,
  byPlayer: PlayerHarnessOverrides,
): HarnessConfig {
  return resolveHarnessConfig(byPlayer[playerId], base);
}

/** 只用座位数量和编号，在第一批动作开始前固定全局及各座位配置。 */
export function resolveGameHarnesses(
  playerCount: number,
  overrides?: HarnessOverrides,
  byPlayer: PlayerHarnessOverrides = {},
): HarnessConfig[] {
  const base = resolveHarnessConfig(overrides);
  const seat = z.string().regex(/^(0|[1-9]\d*)$/).refine(id => Number(id) < playerCount);
  const players = z.record(seat, harnessOverridesSchema).parse(byPlayer);
  return Array.from({ length: playerCount }, (_, id) => resolvePlayerHarnessConfig(id, base, players));
}

export function hasDefaultContextSwitches({ context }: HarnessConfig): boolean {
  const defaults = DEFAULT_HARNESS_CONFIG.context;
  return context.includePersona === defaults.includePersona &&
    context.includePerspective === defaults.includePerspective;
}

export function hasDefaultHistory({ context }: HarnessConfig): boolean {
  const defaults = DEFAULT_HARNESS_CONFIG.context.history;
  return (Object.keys(defaults) as (keyof HistoryConfig)[]).every(key => context.history[key] === defaults[key]);
}

export function isDefaultHarness(config: HarnessConfig): boolean {
  const defaults = DEFAULT_HARNESS_CONFIG.memory;
  return !config.experience?.use && !config.experience?.learn && hasDefaultContextSwitches(config) && hasDefaultHistory(config) && (Object.keys(defaults) as (keyof MemoryConfig)[])
    .every(key => config.memory[key] === defaults[key]);
}

/** 只有兼容基线才能省略历史配置，保持 v2 可读。 */
export function newHistoryCheckpoint(configs: readonly HarnessConfig[]): HistoryCheckpoint | undefined {
  return configs.every(hasDefaultHistory) ? undefined : { configs: configs.map(c => c.context.history) };
}

export function requestHarness(config: HarnessConfig): HarnessOverrides {
  const { includePersona, includePerspective } = config.context;
  return {
    ...(config.experience?.use && { experience: config.experience }),
    context: hasDefaultHistory(config) ? { includePersona, includePerspective } : config.context,
    ...(config.memory.strategy === "none" ? {} : { memory: config.memory }),
  };
}
