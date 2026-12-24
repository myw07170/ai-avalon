import { resolveHarnessConfig, type HarnessConfig, type MemoryConfig } from "./config";

/** 发布预设列出所有字段，避免新增或修改兼容默认值时悄悄改变产品。 */
function preset(strategy: MemoryConfig["strategy"]) {
  const config: HarnessConfig = {
    context: { includePersona: true, includePerspective: true },
    memory: { strategy, windowSize: 5, maxRecentChars: 1500, maxBeliefChars: 1500, maxMemoryChars: 3000 },
  };
  return Object.freeze({ harness: resolveHarnessConfig(config) });
}

// 混合预设只覆盖指定的记忆字段，保留调用方对整局上下文和预算的调整。
function seat(memory: Partial<MemoryConfig>) {
  return Object.freeze({ memory: Object.freeze(memory) });
}

const hybrid = preset("hybrid");

export const MEMORY_PRESETS = Object.freeze({
  none: preset("none"),
  sliding_window: preset("sliding_window"),
  structured: preset("structured"),
  hybrid,
  mixed: Object.freeze({
    ...hybrid,
    harnessByPlayer: Object.freeze({
      0: seat({ strategy: "none" }),
      1: seat({ strategy: "sliding_window" }),
      2: seat({ strategy: "structured" }),
      3: seat({ strategy: "hybrid" }),
      4: seat({ windowSize: 10 }),
    }),
  }),
});
