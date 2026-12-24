import { z } from "zod";
import type { PlayerId } from "../../game/types";

export const strategySchema = z.enum(["none", "sliding_window", "structured", "hybrid"]);
const budget = z.int().min(1).max(16000);
export const memoryConfigSchema = z.strictObject({
  strategy: strategySchema,
  windowSize: z.int().min(1).max(100),
  maxRecentChars: budget,
  maxBeliefChars: budget,
  maxMemoryChars: budget,
});
export type MemoryConfig = Readonly<z.infer<typeof memoryConfigSchema>>;
export const usesRecent = (strategy: MemoryConfig["strategy"]) =>
  strategy === "sliding_window" || strategy === "hybrid";
export const usesBeliefs = (strategy: MemoryConfig["strategy"]) =>
  strategy === "structured" || strategy === "hybrid";

const contextSchema = z.strictObject({
  includePersona: z.boolean(),
  includePerspective: z.boolean(),
});

export const harnessOverridesSchema = z.strictObject({
  context: contextSchema.partial().optional(),
  memory: memoryConfigSchema.partial().optional(),
});
export type HarnessOverrides = z.infer<typeof harnessOverridesSchema>;
export type HarnessConfig = {
  readonly context: Readonly<z.infer<typeof contextSchema>>;
  readonly memory: MemoryConfig;
};
export type PlayerHarnessOverrides = Readonly<Record<PlayerId, HarnessOverrides>>;

export const DEFAULT_HARNESS_CONFIG: HarnessConfig = Object.freeze({
  context: Object.freeze({ includePersona: true, includePerspective: true }),
  memory: Object.freeze({
    strategy: "none", windowSize: 5, maxRecentChars: 1500, maxBeliefChars: 1500, maxMemoryChars: 3000,
  }),
});

type GameOverrides = { harness: HarnessOverrides; harnessByPlayer?: PlayerHarnessOverrides };
export const MEMORY_PRESETS = {
  none: { harness: { memory: { strategy: "none" } } },
  sliding_window: { harness: { memory: { strategy: "sliding_window" } } },
  structured: { harness: { memory: { strategy: "structured" } } },
  hybrid: { harness: { memory: { strategy: "hybrid" } } },
  mixed: {
    harness: { memory: { strategy: "hybrid", windowSize: 5 } },
    harnessByPlayer: {
      0: { memory: { strategy: "none" } },
      1: { memory: { strategy: "sliding_window" } },
      2: { memory: { strategy: "structured" } },
      3: { memory: { strategy: "hybrid" } },
      4: { memory: { windowSize: 10 } },
    },
  },
} satisfies Record<string, GameOverrides>;

/** 产品新局只切换这里。旧请求和旧存档始终沿用无记忆基线。 */
export const NEW_GAME_HARNESS: GameOverrides = MEMORY_PRESETS.none;

/** 逐字段合并，显式 false 不能被默认值覆盖。 */
export function resolveHarnessConfig(
  overrides?: HarnessOverrides,
  base: HarnessConfig = DEFAULT_HARNESS_CONFIG,
): HarnessConfig {
  const { context, memory } = overrides === undefined ? {} : harnessOverridesSchema.parse(overrides);
  return Object.freeze({
    memory: Object.freeze({
      strategy: memory?.strategy ?? base.memory.strategy,
      windowSize: memory?.windowSize ?? base.memory.windowSize,
      maxRecentChars: memory?.maxRecentChars ?? base.memory.maxRecentChars,
      maxBeliefChars: memory?.maxBeliefChars ?? base.memory.maxBeliefChars,
      maxMemoryChars: memory?.maxMemoryChars ?? base.memory.maxMemoryChars,
    }),
    context: Object.freeze({
      includePersona: context?.includePersona ?? base.context.includePersona,
      includePerspective: context?.includePerspective ?? base.context.includePerspective,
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

export function hasDefaultContext({ context }: HarnessConfig): boolean {
  const defaults = DEFAULT_HARNESS_CONFIG.context;
  return context.includePersona === defaults.includePersona &&
    context.includePerspective === defaults.includePerspective;
}

export function isDefaultHarness(config: HarnessConfig): boolean {
  const defaults = DEFAULT_HARNESS_CONFIG.memory;
  return hasDefaultContext(config) && (Object.keys(defaults) as (keyof MemoryConfig)[])
    .every(key => config.memory[key] === defaults[key]);
}
