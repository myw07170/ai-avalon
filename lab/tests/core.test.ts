import { describe, expect, it } from "vitest";
import { PRODUCTION_HARNESS } from "@/lib/ai/harness/production";
import { createMockAiClient } from "@/lib/ai/mock";
import { runGame } from "@/lib/ai/orchestrator";
import { buildPrompt } from "@/lib/ai/prompt";
import { builtins, providers } from "../config/builtins";
import { categories, parsePreset, schemas, type Model } from "../core/presets";
import { planGames, previewPlan } from "../core/plan";
import { resolveExperiment } from "../core/resolve";
import { enabledMetrics, metrics, proportion, usageSchema } from "../core/evaluation";
import { callSchema } from "../core/records";

function remoteCatalog() {
  const catalog = structuredClone(builtins);
  const models: Model[] = ["alpha", "beta"].map(id => ({
    ...catalog.models[0]!, id, name: id, providerProfileId: "qwen-plan", model: "test-" + id,
    maxRetries: 2, maxTokens: 2048, temperature: 0.7,
  }));
  catalog.models.push(...models);
  const e = catalog.experiments[4]!;
  e.groupA.modelPresetId = "alpha";
  e.groupB!.modelPresetId = "beta";
  return catalog;
}

describe("evaluation contracts", () => {
  it("registers exactly three independent modules and 16 metrics", () => {
    expect(metrics.map(m => m[0])).toEqual("G01 G02 G03 G06 G07 G08 G09 G10 R01 R03 R04 R05 E01 E02 E04 E06".split(" "));
    for (let mask = 0; mask < 8; mask++) {
      const modules = { gamePerformance: !!(mask & 1), reliability: !!(mask & 2), efficiency: !!(mask & 4) };
      expect(enabledMetrics(modules)).toHaveLength((mask & 1 ? 8 : 0) + (mask & 2 ? 4 : 0) + (mask & 4 ? 4 : 0));
    }
  });

  it("preserves nulls for unobserved usage and empty denominators", () => {
    expect(proportion(0, 0).value).toBeNull();
    expect(proportion(0, 1).value).toBe(0);
    expect(() => proportion(2, 1)).toThrow();
    const usage = { inputTokens: 7, outputTokens: null, totalTokens: null };
    expect(usageSchema.parse(usage)).toEqual(usage);
    expect(callSchema.parse({ ...usage, status: "failed", decisionId: "d", callId: "a", providerProfileId: "qwen-plan",
      requestedModel: "test", actualModel: null, attemptIndex: 1, latencyMs: null, errorCategory: "timeout" }).totalTokens).toBeNull();
  });

  it("does not inject evaluation, seat maps or grouping into the prompt or change actions", async () => {
    async function simulate(evaluationPresetId: string) {
      const result = resolveExperiment(builtins, { ...builtins.experiments[2], evaluationPresetId });
      const game = planGames(result).next().value!;
      const mock = createMockAiClient(game.rng);
      const prompts: string[] = [];
      const final = await runGame({
        state: game.state, rng: game.rng, locale: game.preview.locale,
        harnessByPlayer: Object.fromEntries(game.harnesses.entries()),
        client: { decide(req) {
          expect(req).not.toHaveProperty("groupId");
          expect(req).not.toHaveProperty("harnessByPlayer");
          expect(req).not.toHaveProperty("evaluation");
          prompts.push(buildPrompt(req));
          return mock.decide(req);
        } },
      });
      expect(prompts.length).toBeGreaterThan(0);
      return { prompts, actions: final.log };
    }
    expect(await simulate("core-eval-v1")).toEqual(await simulate("outcome-only-v1"));
  });
});

describe("presets and effective differences", () => {
  it("loads every preset, flags the deliberately incomplete model template", () => {
    const ids = new Set(providers.map(p => p.id));
    for (const kind of categories) for (const p of builtins[kind]) {
      expect(parsePreset(kind, p)).toEqual(p);
      expect(ids.has(p.id)).toBe(false);
      ids.add(p.id);
    }
    for (const e of builtins.experiments.slice(0, 4)) expect(resolveExperiment(builtins, e.id).errors).toEqual([]);
    expect(() => resolveExperiment(builtins, "model-comparison-v1")).toThrow("select a preset");
  });

  it("resolves H0–H3 without production inheritance or mutation", () => {
    const original = structuredClone(PRODUCTION_HARNESS);
    for (const [i, h] of builtins.harnesses.entries()) {
      const { snapshot } = resolveExperiment(builtins, { ...builtins.experiments[0],
        groupA: { harnessPresetId: h.id, modelPresetId: "mock-v1" } });
      expect(snapshot.groupA.harness).toMatchObject({
        context: { includePersona: true, includePerspective: true, history: { strategy: i ? "hybrid" : "full" } },
        memory: { strategy: i > 1 ? "hybrid" : "none", reflection: i === 3 ? "social_v1" : "none",
          windowSize: 5, maxRecentChars: 1500, maxBeliefChars: 3000, maxMemoryChars: 4500 },
        experience: { use: false, learn: false },
      });
      expect(Object.isFrozen(snapshot.groupA.harness.memory)).toBe(true);
      expect(snapshot.groupA.harness.context).not.toBe(h.context);
    }
    expect(PRODUCTION_HARNESS).toEqual(original);
    expect(PRODUCTION_HARNESS.harness.experience?.use).toBe(true);
  });

  it("identifies hidden budgets separately from display-only changes", () => {
    const catalog = structuredClone(builtins);
    const r = resolveExperiment(catalog, "reflection-comparison-v1");
    expect(r.diff.filter(d => d.kind !== "display")).toEqual([
      { path: "memory.reflection", a: "none", b: "social_v1", kind: "expected" },
    ]);
    catalog.harnesses[2]!.memory.maxMemoryChars = 3000;
    expect(r.snapshot.groupA.harness.memory.maxMemoryChars).toBe(4500);
    const changed = resolveExperiment(catalog, "reflection-comparison-v1");
    expect(changed.diff).toContainEqual({ path: "memory.maxMemoryChars", a: 3000, b: 4500, kind: "unexpected" });
    expect(changed.warnings.length).toBeGreaterThan(0);
  });

  it("rejects invalid roles, nonplayable counts, reflection, experience, numeric ranges and unknown fields", () => {
    const h = builtins.harnesses[0]!;
    const s = builtins.scenarios[0]!;
    expect(() => schemas.harnesses.parse({ ...h, memory: { ...h.memory, reflection: "social_v1" } })).toThrow();
    expect(() => schemas.harnesses.parse({ ...h, experience: { ...h.experience, learn: true } })).toThrow();
    expect(() => schemas.scenarios.parse({ ...s, playerCount: 10 })).toThrow();
    expect(() => schemas.scenarios.parse({ ...s, roles: Array(5).fill("MERLIN") })).toThrow();
    for (const delta of [{ seedCount: 0 }, { extra: true }, { seedStart: 4294967295 }, { concurrency: -1 }, { maxApiCalls: 0 }])
      expect(() => parsePreset("experiments", { ...builtins.experiments[0], ...delta })).toThrow();
    expect(() => resolveExperiment(builtins, { ...builtins.experiments[0], scenarioPresetId: "gone" })).toThrow("missing");
  });

  it("resolves automatic request limits and compares effective thinking settings", () => {
    const c = remoteCatalog();
    const e = c.experiments[4]!;
    const a = c.models[1]!, b = c.models[2]!;
    const first = resolveExperiment(c, e).snapshot;
    expect(first.experiment.requestConcurrency).toBe(first.scenario.playerCount);
    expect(first.groupA.model).toMatchObject({ enableThinking: false, thinkingBudget: null });
    expect(resolveExperiment(c,{...e,scenarioPresetId:"standard-7p-en-v1"}).snapshot.experiment.requestConcurrency).toBe(7);
    expect(resolveExperiment(c,{...e,requestConcurrency:1}).snapshot.experiment.requestConcurrency).toBe(1);
    expect(e.requestConcurrency).toBeUndefined();
    expect(a.enableThinking).toBeUndefined();
    for (const v of [0, -1, 1.5, 262145])
      expect(() => schemas.models.parse({...a,enableThinking:true,thinkingBudget:v})).toThrow();
    for (const v of [0, -1, 1.5, 257])
      expect(() => schemas.experiments.parse({...e,requestConcurrency:v})).toThrow();
    expect(() => schemas.models.parse({...c.models[0],enableThinking:true})).toThrow();
    const harness = c.experiments[2]!;
    harness.groupA.modelPresetId = a.id;
    harness.groupB!.modelPresetId = b.id;
    b.model = a.model;
    a.thinkingBudget = 1;
    b.thinkingBudget = 262144;
    expect(resolveExperiment(c,harness).errors).toEqual([]);
    const frozen = resolveExperiment(c, e).snapshot;
    expect(JSON.stringify(schemas.models.parse(frozen.groupA.model))).toBe(JSON.stringify(frozen.groupA.model));
    a.enableThinking = true;
    expect(resolveExperiment(c,harness).errors.join()).toMatch(/identical model/);
    b.enableThinking = true;
    expect(resolveExperiment(c,harness).diff).toContainEqual(expect.objectContaining({path:"model.thinkingBudget"}));
    expect(resolveExperiment(c,harness).errors.join()).toMatch(/identical model/);
    b.thinkingBudget = 1;
    expect(resolveExperiment(c,harness).errors).toEqual([]);
  });

  it("blocks mismatched controls and comparisons with identical treatments", () => {
    const c = remoteCatalog();
    const model = c.experiments[4]!;
    model.groupB!.harnessPresetId = "memory-v1";
    expect(resolveExperiment(c, model).errors.join()).toMatch(/identical harness/);
    model.groupB!.harnessPresetId = model.groupA.harnessPresetId;
    c.models[2]!.model = c.models[1]!.model;
    c.models[2]!.timeoutMs++;
    expect(resolveExperiment(c, model).errors.join()).toMatch(/distinct/);
    const experiment = c.experiments[2]!;
    experiment.groupA.modelPresetId = "alpha";
    experiment.groupB!.modelPresetId = "beta";
    expect(resolveExperiment(c, experiment).errors.join()).toMatch(/identical model/);
    c.models[2]!.timeoutMs--;
    expect(resolveExperiment(c, experiment).errors).toEqual([]);
    experiment.groupB!.harnessPresetId = experiment.groupA.harnessPresetId;
    expect(resolveExperiment(c, experiment).errors.join()).toMatch(/different harness/);
  });
});

describe("seeded driver", () => {
  it("builds single-group games and caps only the preview", () => {
    const r = resolveExperiment(builtins, "self-play-v1");
    expect(r).toMatchObject({ gameCount: 10, pairCount: 0 });
    expect(previewPlan(r)).toHaveLength(3);
    const games = Array.from(planGames(r));
    expect(games).toHaveLength(10);
    expect(games.every(g => !g.preview.pairId && g.preview.seats.every(s => s.groupId === "A"))).toBe(true);
  });

  it.each(builtins.scenarios)("rebuilds both games independently for $id", s => {
    const r = resolveExperiment(builtins, { ...builtins.experiments[3], scenarioPresetId: s.id });
    const games = Array.from(planGames(r));
    expect(games).toHaveLength(20);
    expect(previewPlan(r)).toHaveLength(6);
    expect(previewPlan(r)).toEqual(previewPlan(resolveExperiment(builtins, r.snapshot.experiment)));
    for (let i = 0; i < games.length; i += 2) {
      const first = games[i]!, second = games[i + 1]!;
      expect(first.preview.pairId).toBe(second.preview.pairId);
      expect(first.state).toEqual(second.state);
      expect(first.state.pending).not.toBe(second.state.pending);
      expect(first.state.players[0]!.persona).not.toBe(second.state.players[0]!.persona);
      expect(first.rng.getState()).toBe(second.rng.getState());
      for (const seat of first.preview.seats) {
        expect(seat.personaId).toBeTruthy();
        expect(seat.groupId).toBe(seat.faction === "GOOD" ? "A" : "B");
        expect(second.preview.seats[seat.playerId]!.groupId).not.toBe(seat.groupId);
        expect(first.harnesses[seat.playerId]!.memory.reflection ?? "none").toBe(seat.groupId === "A" ? "none" : "social_v1");
      }
    }
  });

  it("routes distinct models sharing one unconfigured provider without invoking a client", () => {
    const r = resolveExperiment(remoteCatalog(), "model-comparison-v1");
    expect(r.errors).toEqual([]);
    expect(r.credentialsReady).toBe(false);
    expect(r.warnings.join()).toContain("blocked");
    const [a, b] = Array.from(planGames(r, 1));
    for (const seat of a!.preview.seats) {
      expect(a!.modelFor(seat.playerId).providerProfileId).toBe("qwen-plan");
      expect(a!.modelFor(seat.playerId).id).not.toBe(b!.modelFor(seat.playerId).id);
    }
    expect(() => a!.modelFor(99)).toThrow();
  });
});
