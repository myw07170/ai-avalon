import { describe, expect, it } from "vitest";
import { savedGame } from "../../active-game/test-helpers";
import { toPlayerView } from "../../game";
import { PROMPT_COPY } from "../prompt-copy";
import { buildPrompt } from "../prompt";
import { applyMemoryUpdate, chars, validateMemoryUpdate, type BeliefState } from "./belief";
import { resolveGameHarnesses, resolveHarnessConfig } from "./config";
import { MEMORY_PRESETS } from "./presets";
import { buildMemoryContext, renderMemory } from "./memory-context";

const view = toPlayerView(savedGame().checkpoint.state, 0);
const empty: BeliefState = { playerBeliefs: [] };
const hybrid = resolveHarnessConfig(MEMORY_PRESETS.hybrid.harness).memory;
const update = (state: BeliefState, raw: unknown) =>
  applyMemoryUpdate(state, validateMemoryUpdate(raw, view)!);

describe("私人认知增量", () => {
  it("转换展示座位，保留未知，跨座位更新、去重、修正和清空", () => {
    const initial = validateMemoryUpdate({
      playerBeliefs: [
        { playerId: 2, roleHypotheses: [{ role: "MERLIN", probability: 0.2 }] },
        { playerId: 3, evilProbability: 0.8, confidence: 0.6, evidence: [" a ", "a", "b"] },
      ],
      currentStrategy: "hide", openQuestions: ["ask"], roleNotes: ["watch"],
    }, view, true)!;
    const first = applyMemoryUpdate(empty, initial);
    expect(first.playerBeliefs[0]).toEqual({ playerId: 1, roleHypotheses: [{ role: "MERLIN", probability: 0.2 }] });
    expect(first.playerBeliefs[1]!.evidence).toEqual(["a", "b"]);
    const delta = { playerBeliefs: [{ playerId: 2, evilProbability: 0.1, evidence: ["c"] }] };
    const second = update(first, delta);
    expect(second.playerBeliefs[1]).toEqual({ playerId: 2, evilProbability: 0.1, confidence: 0.6, evidence: ["c"] });
    expect(second.playerBeliefs[0]).toEqual(first.playerBeliefs[0]);
    expect(update(second, {})).toEqual(second);
    expect(update(second, delta)).toEqual(second);
    expect(first.playerBeliefs[1]!.evilProbability).toBe(0.8);
    const cleared = update(second, {
      playerBeliefs: [{ playerId: 1, remove: true }, { playerId: 2, confidence: null, evidence: [] }],
      currentStrategy: null, openQuestions: [], roleNotes: null,
    });
    expect(cleared).toEqual({ playerBeliefs: [{ playerId: 2, evilProbability: 0.1 }] });
    expect(update(cleared, { playerBeliefs: [] })).toEqual(empty);
  });

  it.each([
    { playerId: 0, confidence: 1 }, { playerId: -1, remove: true }, { playerId: 5, confidence: 0 },
    { playerId: 1, confidence: 1.1 }, { playerId: 1, evilProbability: -0.1 },
    { playerId: 1, evidence: ["😀".repeat(81)] }, { playerId: 1, evidence: ["a","b","c","d"] },
    { playerId: 1, remove: true, confidence: 0.5 },
    { playerId: 1, roleHypotheses: [{ role: "OBERON", probability: 1 }] },
    { playerId: 1, roleHypotheses: [{ role: "MERLIN", probability: 2 }] },
  ])("拒绝非法目标或字段 %j", bad => {
    expect(validateMemoryUpdate({ currentStrategy: "ignored", playerBeliefs: [bad] }, view)).toBeUndefined();
  });

  it.each([null, [], { owner: 2 }, { currentStrategy: "a".repeat(241) },
    { playerBeliefs: [{ playerId: 1, confidence: 0 }, { playerId: 1, remove: true }] },
    { openQuestions: Array(5).fill("q") }, { roleNotes: [" "] }])("拒绝整个无效更新 %j", bad => {
    expect(validateMemoryUpdate(bad, view)).toBeUndefined();
  });
});

describe("四种策略共用同一场景", () => {
  const beliefs = update(empty, { playerBeliefs: [{ playerId: 2, evilProbability: 0.8, confidence: 0.7,
    evidence: ["此前支持失败队伍"] }], currentStrategy: "谨慎对待包含3号的队伍" });
  const lines = [1, 2, 3].map(n => JSON.stringify({ mission: n, attempt: 1, kind: "VOTE",
    reasoning: "3号此前支持了失败队伍。", action: { approve: false } }));
  it.each(["zh", "en"] as const)("分段、预算、输出和座位隔离 %s", locale => {
    const copy = PROMPT_COPY[locale];
    const req = { view, persona: savedGame().checkpoint.state.players[0]!.persona!, kind: "VOTE" as const,
      locale, maxRetries: 0, legalActions: [{ type: "CAST_VOTE" as const, approve: true, playerId: 0 }] };
    for (const strategy of ["none", "sliding_window", "structured", "hybrid"] as const) {
      const config = { ...hybrid, strategy, windowSize: 1 };
      const { memory } = buildMemoryContext(0, config, copy, lines.slice(0, 2), beliefs);
      const prompt = buildPrompt({ ...req, harness: { memory: config }, memory });
      const recent = strategy === "sliding_window" || strategy === "hybrid";
      const structured = strategy === "structured" || strategy === "hybrid";
      expect(prompt.includes(copy.memory.recent)).toBe(recent);
      expect(prompt.includes(lines[1]!)).toBe(recent);
      expect(prompt).not.toContain(lines[0]!);
      expect(prompt.includes(copy.memory.belief)).toBe(structured);
      expect(prompt.includes('"playerId":3,"evilProbability":0.8')).toBe(structured);
      expect(prompt.includes('"memoryUpdate":{}')).toBe(structured);
      if (strategy === "none") expect(prompt).toBe(buildPrompt(req));
      if (memory) expect(renderMemory(memory, config, 1, copy)).toBeNull();
    }
  });

  it("预算优先保留认知，再按时间顺序选最新完整条目", () => {
    const config = { ...hybrid, maxMemoryChars: 400, maxRecentChars: 240 };
    const { memory, metrics } = buildMemoryContext(0, config, PROMPT_COPY.zh, lines, beliefs);
    expect(memory!.recent).toEqual(lines.slice(-2));
    expect(JSON.parse(memory!.belief!).currentStrategy).toBe(beliefs.currentStrategy);
    expect(metrics.memoryTruncated).toBe(true);
    expect(metrics.memoryContextChars).toBeLessThanOrEqual(400);
    expect(chars("😀")).toBe(1);
    expect(buildMemoryContext(0, { ...hybrid, maxMemoryChars: 5 }, PROMPT_COPY.en, lines, beliefs).memory).toBeUndefined();
    expect(buildMemoryContext(0, hybrid, PROMPT_COPY.zh, [], empty).memory).toBeUndefined();
  });

  it("配置按座位冻结、逐项继承并校验参数", () => {
    const { harnessByPlayer } = MEMORY_PRESETS.mixed;
    const harness = { memory: { ...MEMORY_PRESETS.hybrid.harness.memory } };
    const configs = resolveGameHarnesses(6, harness, harnessByPlayer);
    harness.memory.windowSize = 50;
    expect(configs.map(c => c.memory.strategy)).toEqual(["none","sliding_window","structured","hybrid","hybrid","hybrid"]);
    expect(configs.map(c => c.memory.windowSize)).toEqual([5,5,5,5,10,5]);
    for (const value of [0, -1, 1.1, 101]) expect(() => resolveHarnessConfig({ memory: { windowSize: value } })).toThrow();
  });
});
