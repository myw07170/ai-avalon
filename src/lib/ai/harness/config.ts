import { z } from "zod";
import type { PlayerId } from "../../game/types";

const contextSchema = z.strictObject({
  includePersona: z.boolean(),
  includePerspective: z.boolean(),
});

export const harnessOverridesSchema = z.strictObject({
  context: contextSchema.partial().optional(),
});
export type HarnessOverrides = z.infer<typeof harnessOverridesSchema>;
export type HarnessConfig = {
  readonly context: Readonly<z.infer<typeof contextSchema>>;
};
export type PlayerHarnessOverrides = Readonly<Record<PlayerId, HarnessOverrides>>;

export const DEFAULT_HARNESS_CONFIG: HarnessConfig = Object.freeze({
  context: Object.freeze({ includePersona: true, includePerspective: true }),
});

/** 逐字段合并，显式 false 不能被默认值覆盖。 */
export function resolveHarnessConfig(
  overrides?: HarnessOverrides,
  base: HarnessConfig = DEFAULT_HARNESS_CONFIG,
): HarnessConfig {
  const context = overrides === undefined ? undefined : harnessOverridesSchema.parse(overrides).context;
  return Object.freeze({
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

export function isDefaultHarness({ context }: HarnessConfig): boolean {
  const defaults = DEFAULT_HARNESS_CONFIG.context;
  return context.includePersona === defaults.includePersona &&
    context.includePerspective === defaults.includePerspective;
}
