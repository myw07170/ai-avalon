import { createConfig } from "@/lib/game";
import { HISTORY_PRESETS, MEMORY_PRESETS } from "@/lib/ai/harness/presets";
import { defaults } from "@/lib/ai/harness/experience/model";
import { immutable, providerSchema, type Catalog, type Experiment, type Harness } from "../core/presets";

function meta(id: string, name: string, description = "") {
  return { id, name, description, version: 1 };
}

export const providers = immutable([
  providerSchema.parse({ ...meta("mock", "Mock", "Offline simulator"), provider: "mock" }),
  providerSchema.parse({ ...meta("qwen-plan", "Qwen Plan", "Shared model credentials"), provider: "qwen" }),
]);

function harness(id: string, name: string, history: "full" | "hybrid", memory: "none" | "hybrid", reflect = false): Harness {
  return {
    ...meta(id, name, history + " history · " + memory + " memory" + (reflect ? " · social reflection" : "")),
    context: structuredClone(HISTORY_PRESETS[history].harness.context),
    memory: { ...MEMORY_PRESETS[memory].harness.memory, strategy: memory, reflection: reflect ? "social_v1" : "none",
      windowSize: 5, maxRecentChars: 1500, maxBeliefChars: 3000, maxMemoryChars: 4500 },
    experience: { ...defaults, use: false, learn: false },
  };
}

function experiment(id: string, name: string, a: string, b?: string, difference?: string): Experiment {
  const template = difference === "model.model";
  const group = (harnessPresetId: string) => ({ harnessPresetId, modelPresetId: template ? null : "mock-v1" });
  return {
    ...meta(id, name, template ? "Select two remote models to complete this template." : "Standard five-player Chinese table."),
    experimentMode: template ? "model_vs_model" : b ? "harness_vs_harness" : "self_play",
    scenarioPresetId: "standard-5p-zh-v1", evaluationPresetId: "core-eval-v1",
    groupA: group(a), ...(b && { groupB: group(b) }), seedStart: 1000, seedCount: 10,
    assignmentMode: b ? "paired_faction_swap" : "single", executionMode: template ? "remote" : "mock",
    concurrency: 1, maxApiCalls: 1000, expectedDifferences: difference ? [difference] : [],
  };
}

export const builtins = immutable<Catalog>({
  harnesses: [
    harness("baseline-v1", "H0 · Baseline", "full", "none"),
    harness("context-v1", "H1 · Context", "hybrid", "none"),
    harness("memory-v1", "H2 · Memory", "hybrid", "hybrid"),
    harness("reflective-v1", "H3 · Reflective", "hybrid", "hybrid", true),
  ],
  models: [{ ...meta("mock-v1", "Offline Mock", "No remote calls"), providerProfileId: "mock", model: "mock",
    temperature: null, maxTokens: null, timeoutMs: 30000, maxRetries: 0 }],
  scenarios: [5, 7, 9].flatMap(playerCount => (["zh", "en"] as const).map(locale => {
    const { roles, maxRejects, forcePassOnLastAttempt } = createConfig(playerCount);
    return { ...meta("standard-" + playerCount + "p-" + locale + "-v1",
      "Standard · " + playerCount + " players · " + (locale === "zh" ? "Chinese" : "English")),
      playerCount, locale, roles, maxRejects, forcePassOnLastAttempt,
      personaPolicy: "seeded_catalog" as const, leaderPolicy: "seeded" as const, rolePolicy: "seeded" as const, allAI: true as const };
  })),
  evaluations: [
    { ...meta("core-eval-v1", "Core evaluation"), modules: { gamePerformance: true, reliability: true, efficiency: true } },
    { ...meta("outcome-only-v1", "Outcome only"), modules: { gamePerformance: true, reliability: false, efficiency: false } },
  ],
  experiments: [
    experiment("self-play-v1", "Self-play Baseline", "baseline-v1"),
    experiment("context-comparison-v1", "Context Comparison", "baseline-v1", "context-v1", "context.history.strategy"),
    experiment("memory-comparison-v1", "Memory Comparison", "context-v1", "memory-v1", "memory.strategy"),
    experiment("reflection-comparison-v1", "Reflection Comparison", "memory-v1", "reflective-v1", "memory.reflection"),
    experiment("model-comparison-v1", "Model Comparison Template", "baseline-v1", "baseline-v1", "model.model"),
  ],
});
