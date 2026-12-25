import { describe, expect, it } from "vitest";
import { MAX_PLAYABLE_PLAYERS, MIN_PLAYERS } from "../../game";
import { PRODUCTION_HARNESS, resolveProductionHarnesses } from "./production";

describe("产品新局预设", () => {
  it("reflective-experience-v1 在所有可玩人数下固定完整配置", () => {
    expect(PRODUCTION_HARNESS.id).toBe("reflective-experience-v1");
    const expected = {
      context: {
        includePersona: true, includePerspective: true,
        history: { strategy: "hybrid", windowSize: 2, maxExcerptChars: 40, maxCompressedChars: 3000 },
      },
      memory: {
        strategy: "hybrid", reflection: "social_v1", windowSize: 5,
        maxRecentChars: 1500, maxBeliefChars: 3000, maxMemoryChars: 4500,
      },
      experience: {
        use: true, learn: true, capacity: 30, limit: 8, budget: 1500, requiredLimit: 4, requiredBudget: 900,
        selector: "situational", curator: "standard", reviewBudget: 64000, curatorBudget: 64000,
      },
    };
    expect(PRODUCTION_HARNESS.harness).toEqual(expected);
    for (let n = MIN_PLAYERS; n <= MAX_PLAYABLE_PLAYERS; n++) {
      expect(resolveProductionHarnesses(n)).toEqual(Array(n).fill(expected));
    }
  });

  it("共享预设不可修改，各局解析得到独立配置", () => {
    const { harness } = PRODUCTION_HARNESS;
    for (const value of [PRODUCTION_HARNESS, harness, harness.memory, harness.context, harness.context.history, harness.experience]) {
      expect(Object.isFrozen(value)).toBe(true);
    }
    expect(resolveProductionHarnesses(5)[0]?.memory).not.toBe(resolveProductionHarnesses(5)[0]?.memory);
  });
});
