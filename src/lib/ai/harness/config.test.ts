import { describe, expect, it } from "vitest";
import {
  DEFAULT_HARNESS_CONFIG,
  resolveGameHarnesses,
  resolveHarnessConfig,
  resolvePlayerHarnessConfig,
  type HarnessOverrides,
} from "./config";

describe("Harness 配置", () => {
  it("默认开启两个模块，配置与内部对象都不可变", () => {
    const config = resolveHarnessConfig();
    expect(config.context).toEqual({ includePersona: true, includePerspective: true,
      history: { strategy: "full", windowSize: 2, maxExcerptChars: 40, maxCompressedChars: 3000 } });
    expect(config.memory).toEqual({ strategy: "none", windowSize: 5, maxRecentChars: 1500, maxBeliefChars: 1500, maxMemoryChars: 3000 });
    expect(config).toEqual(DEFAULT_HARNESS_CONFIG);
    for (const value of [config, DEFAULT_HARNESS_CONFIG]) {
      expect(Object.isFrozen(value)).toBe(true);
      expect(Object.isFrozen(value.context)).toBe(true);
      expect(Object.isFrozen(value.context.history)).toBe(true);
      expect(Object.isFrozen(value.memory)).toBe(true);
    }
    expect(config.context).not.toBe(resolveHarnessConfig().context);
  });

  it("座位覆盖优先，未指定字段沿用本局配置，不改变输入或其他玩家", () => {
    const base = resolveHarnessConfig({ context: { includePerspective: false } });
    const overrides = {
      0: { context: { includePersona: false } },
      1: { context: { includePerspective: true } },
    };
    const first = resolvePlayerHarnessConfig(0, base, overrides);
    overrides[0].context.includePersona = true;
    expect(first.context).toEqual({ ...base.context, includePersona: false });
    expect(resolvePlayerHarnessConfig(1, base, overrides)).toEqual(DEFAULT_HARNESS_CONFIG);
    expect(resolvePlayerHarnessConfig(2, base, overrides)).toEqual(base);
    expect(base.context).toEqual({ ...DEFAULT_HARNESS_CONFIG.context, includePerspective: false });
  });

  it.each([null, false, [], { prompt: "override" }, { context: null },
    { context: { includePersona: "false" } }, { context: { includePerspective: 0 } },
    { context: { model: "custom" } },
  ])("拒绝非法配置 %j", input => {
    expect(() => resolveHarnessConfig(input as HarnessOverrides)).toThrow();
  });

  it("开局即拒绝越界、非整数或不存在的座位配置", () => {
    for (const seat of ["-1", "1.5", "01", "5", "role"]) {
      expect(() => resolveGameHarnesses(5, {}, { [seat]: {} })).toThrow();
    }
  });
});
