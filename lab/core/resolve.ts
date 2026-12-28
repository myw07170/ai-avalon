import { checkConfig, createConfig } from "@/lib/game";
import { resolveHarnessConfig } from "@/lib/ai/harness/config";
import { providers } from "../config/builtins";
import {resolvePrompt} from "./policy";
import { immutable, schemas, type Catalog, type Group, type Harness, type Model, type FrozenExperience, type Provider, type ProviderStatus } from "./presets";

export type Difference = {
  path: string; a: unknown; b: unknown; kind: "expected" | "unexpected" | "display";
};
export class InvalidConfig extends Error {}

function requireRef<T extends { id: string }>(list: readonly T[], id: string | null, path: string) {
  const found = list.find(p => p.id === id);
  if (!found) throw new InvalidConfig(path + (id ? ": referenced preset is missing." : ": select a preset."));
  return found;
}
export type ResolvedGroup = { harness: Harness; model: Model; provider: Provider; frozen?: FrozenExperience };
export function resolveGroup(catalog: Catalog, group: Group, path: string): ResolvedGroup {
  const h = schemas.harnesses.parse(requireRef(catalog.harnesses, group.harnessPresetId, path + ".harnessPresetId"));
  const model = schemas.models.parse(requireRef(catalog.models, group.modelPresetId, path + ".modelPresetId"));
  const provider = requireRef(providers, model.providerProfileId, path + ".providerProfileId");
  const resolved = resolveHarnessConfig({ context: h.context, memory: h.memory, experience: h.experience });
  const harness: Harness = { ...h, context: resolved.context,
    memory: { ...resolved.memory, reflection: resolved.memory.reflection ?? "none" } };
  return { harness: h.prompt ? schemas.harnesses.parse(harness) : harness, model, provider: { ...provider } };
}
export function settings(h: Harness) {
  return { context: h.context, memory: h.memory, experience: h.experience };
}
function parameters(m: Model) {
  const { providerProfileId, model, maxRetries, maxTokens, timeoutMs, temperature, enableThinking } = m;
  return { providerProfileId, model, maxRetries, maxTokens, timeoutMs, temperature, enableThinking,
    thinkingBudget: enableThinking ? m.thinkingBudget ?? null : null };
}
export function compare(a: ResolvedGroup, b: ResolvedGroup, expected: string[]) {
  const diff: Difference[] = [];
  function visit(left: unknown, right: unknown, path: string, display = false) {
    if (left === right) return;
    if (left && right && typeof left === "object" && typeof right === "object") {
      for (const key of new Set([...Object.keys(left), ...Object.keys(right)])) {
        visit(Reflect.get(left, key), Reflect.get(right, key), path ? path + "." + key : key, display);
      }
    } else {
      diff.push({ path, a: left, b: right, kind: display ? "display" : expected.includes(path) ? "expected" : "unexpected" });
    }
  }
  visit(a.harness.experience.use?a.harness.retrieval:null,b.harness.experience.use?b.harness.retrieval:null,"retrieval");
  visit(settings(a.harness), settings(b.harness), "");
  visit(resolvePrompt(a.harness.prompt),resolvePrompt(b.harness.prompt),"prompt");
  visit(parameters(a.model), parameters(b.model), "model");
  for (const item of ["model", "harness"] as const) {
    for (const key of ["name", "description", "id", "version"] as const)
      visit(a[item][key], b[item][key], item + "." + key, true);
  }
  return diff;
}

export function resolveExperiment(catalog: Catalog, input: unknown, statuses: ProviderStatus[] = [],
  source: "preset" | "snapshot" = "preset") {
  const experiment = schemas.experiments.parse(typeof input === "string"
    ? requireRef(catalog.experiments, input, "experiment") : input);
  const scenario = schemas.scenarios.parse(requireRef(catalog.scenarios, experiment.scenarioPresetId, "scenarioPresetId"));
  const evaluation = schemas.evaluations.parse(requireRef(catalog.evaluations, experiment.evaluationPresetId, "evaluationPresetId"));
  const rules = createConfig(scenario.playerCount, scenario);
  const warnings = checkConfig(rules).filter(i => i.severity === "warning").map(i => i.code as string);
  const groupA = resolveGroup(catalog, experiment.groupA, "groupA");
  const groupB = experiment.groupB ? resolveGroup(catalog, experiment.groupB, "groupB") : null;
  // Missing fields in a frozen run mean provider defaults and the original shared concurrency.
  // Apply today's defaults only to new runs, including starts from older saved presets.
  if (source === "preset") {
    // Insert the default before requestConcurrency to preserve resume fingerprint ordering.
    const concurrency = experiment.requestConcurrency;
    delete experiment.requestConcurrency;
    experiment.traceDetailLevel ??= "basic";
    for(const group of [groupA,groupB]) if(group){
      group.harness=schemas.harnesses.parse({...group.harness,prompt:resolvePrompt(group.harness.prompt)});
    }
    if (experiment.executionMode === "remote") experiment.requestConcurrency = concurrency ?? scenario.playerCount;
    for (const group of [groupA, groupB]) {
      if (group?.provider.provider !== "qwen") continue;
      // Keep schema field order stable for the serialized resume fingerprint, even
      // when an imported preset contains a dormant budget without a switch.
      const { enableThinking = false, thinkingBudget, ...rest } = group.model;
      group.model = { ...rest, enableThinking, thinkingBudget: enableThinking ? thinkingBudget ?? null : null };
    }
  }
  const expected = experiment.expectedDifferences ?? [];
  const diff = groupB ? compare(groupA, groupB, expected) : [];
  const behavior = diff.filter(d => d.kind !== "display");
  const errors: string[] = [];
  if (groupB) {
    const models = behavior.filter(d => d.path.startsWith("model."));
    const harnesses = behavior.filter(d => !d.path.startsWith("model."));
    if (experiment.experimentMode === "harness_vs_harness") {
      if (models.length) errors.push("Both groups must use identical model settings.");
      if (!harnesses.length) errors.push("Choose two different harness configurations.");
    } else {
      if (harnesses.length) errors.push("Both groups must use identical harness settings.");
      if (!models.some(d => ["model.model", "model.providerProfileId"].includes(d.path)))
        errors.push("Choose two distinct provider/model IDs.");
    }
    if (behavior.some(d => d.kind === "unexpected")) warnings.push("Review unexpected variables before comparing groups.");
    for (const path of expected) if (!behavior.some(d => d.path === path))
      warnings.push("Expected difference absent: " + path);
  }
  const remote = experiment.executionMode === "remote";
  const missing = new Set<string>();
  for (const g of [groupA, groupB]) {
    if (!g) continue;
    if (remote && g.provider.provider === "mock") errors.push("Remote mode requires remote models.");
    if (g.provider.provider !== "mock") {
      const status = statuses.find(p => p.id === g.provider.id);
      if (!status?.keyConfigured || !status.addressConfigured) missing.add(g.provider.name);
    }
  }
  if (remote && missing.size) warnings.push([...missing].join(", ") + " is not configured. Remote execution is blocked.");
  if (!remote && [groupA,groupB].some(g=>g && g.provider.provider !== "mock")) warnings.push("Mock simulates decisions offline. Selected models will not be called.");
  const snapshot = immutable({ schemaVersion: 1 as const, experiment, scenario, missions: rules.missions, evaluation, groupA, groupB });
  return { snapshot, diff, errors, warnings, credentialsReady: remote && !missing.size && !errors.length,
    gameCount: experiment.seedCount * (groupB ? 2 : 1), pairCount: groupB ? experiment.seedCount : 0 };
}
export type Resolution = ReturnType<typeof resolveExperiment>;
export type Snapshot = Resolution["snapshot"];
