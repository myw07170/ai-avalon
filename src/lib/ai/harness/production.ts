import { hasDefaultContext, resolveGameHarnesses, type HarnessConfig, type PlayerHarnessOverrides } from "./config";
import { MEMORY_PRESETS } from "./presets";

/** 仅新局读取此选择。发布时一起更新 id、预设与对应的配置测试。 */
export const PRODUCTION_HARNESS: Readonly<{
  id: string;
  harness: HarnessConfig;
  harnessByPlayer?: PlayerHarnessOverrides;
}> = Object.freeze({
  id: "baseline-v1",
  ...MEMORY_PRESETS.none,
});

export function resolveProductionHarnesses(playerCount: number) {
  const { harness, harnessByPlayer } = PRODUCTION_HARNESS;
  const configs = resolveGameHarnesses(playerCount, harness, harnessByPlayer);
  // v2 存档只记录 memory。禁止发布恢复时会丢失的上下文开关。
  if (!configs.every(hasDefaultContext)) throw new Error("正式预设需要使用存档支持的人设与视角设置");
  return configs;
}
