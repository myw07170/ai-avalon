import { hasDefaultContextSwitches, resolveGameHarnesses, type HarnessConfig, type PlayerHarnessOverrides } from "./config";
import { enabled } from "./experience/model";
import { HISTORY_PRESETS, MEMORY_PRESETS } from "./presets";

/** 仅新局读取此选择。发布时一起更新 id、预设与对应的配置测试。 */
export const PRODUCTION_HARNESS: Readonly<{
  id: string;
  harness: HarnessConfig;
  harnessByPlayer?: PlayerHarnessOverrides;
}> = Object.freeze({
  id: "reflective-experience-v1",
  harness: Object.freeze({
    context: HISTORY_PRESETS.hybrid.harness.context,
    memory: MEMORY_PRESETS.reflective_hybrid.harness.memory,
    experience: enabled,
  }),
});

export function resolveProductionHarnesses(playerCount: number) {
  const { harness, harnessByPlayer } = PRODUCTION_HARNESS;
  const configs = resolveGameHarnesses(playerCount, harness, harnessByPlayer);
  if (!configs.every(hasDefaultContextSwitches)) throw new Error("正式预设需要使用存档支持的人设与视角设置");
  return configs;
}
