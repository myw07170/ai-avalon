import type { ResolvedGroup } from "./resolve";
import type { Model } from "./presets";
export function cost(model: Model, input: number | null, output: number | null) {
  const r = model.rates;
  return r && input != null && output != null ? (input * r.input + output * r.output) / 1e6 : null;
}
export function experienceResult(
  group: ResolvedGroup,
  arm: string,
  counts: Record<string, number>,
  input: number | null,
  output: number | null,
  n: number,
) {
  const f = group.frozen,
    r = group.harness.retrieval;
  const used = counts.used ?? 0,
    injected = counts.injected ?? 0,
    declared = counts.declared ?? 0;
  return {
    arm,
    source: f?.name ?? "—",
    snapshot: f?.id ?? null,
    revision: f?.revision ?? null,
    games: f?.games ?? 0,
    unknown: f?.unknown ?? false,
    pool: f?.pool ?? 0,
    topK: f ? group.harness.experience.limit : 0,
    strategy: f ? r?.strategy : "none",
    overlap: f?.overlap.length ?? 0,
    eligible: counts.eligible ?? 0,
    injected,
    perDecision: n ? injected / n : null,
    declared,
    used,
    validity: declared ? used / declared : null,
    coverage: injected ? used / injected : null,
    tokens: counts.tokens ?? 0,
    systemTokens: counts.systemTokens ?? 0,
    cost: cost(group.model, input, output),
    currency: group.model.rates?.currency ?? null,
  };
}
export type ExperienceResult = ReturnType<typeof experienceResult>;
