import { createHash } from "node:crypto";
import {
  capacityIssue,
  chars,
  permits,
  renderExperience,
  selectExperience,
  type ExperienceSnapshot,
  type ExperienceTrace,
  type Item,
} from "@/lib/ai/harness/experience";
import { ROLE_ORDER } from "@/lib/game";
import type { AiDecisionRequest } from "@/lib/ai/decision";
import type { AiDecisionKind } from "@/lib/game";
import { requestHarness, resolveHarnessConfig } from "@/lib/ai/harness/config";
import { resolvePrompt } from "../core/policy";
import { InvalidConfig, type ResolvedGroup } from "../core/resolve";
import { estimate } from "./prompt";

function rank(seed: number, key: string, id: string) {
  return createHash("sha256")
    .update(JSON.stringify([seed, key, id]))
    .digest("hex");
}
export function sample(snapshot: ExperienceSnapshot, { harness: h }: ResolvedGroup) {
  const r = h.retrieval!,
    cfg = h.experience;
  const pins = snapshot.entries.filter((e) => e.mode === "REQUIRED"),
    automatic = snapshot.entries.filter((e) => e.mode === "AUTO");
  const size = r.size ?? pins.length + automatic.length;
  if (size < pins.length || size > pins.length + automatic.length)
    throw new InvalidConfig(
      "Library sample size must be " + pins.length + "–" + (pins.length + automatic.length),
    );
  const scores = new Map(automatic.map((x) => [x.id, rank(r.seed, "pool", x.id)]));
  automatic.sort((a, b) => scores.get(a.id)!.localeCompare(scores.get(b.id)!));
  const entries = [...pins, ...automatic.slice(0, size - pins.length)];
  if (r.strategy !== "none") {
    const issue = capacityIssue(entries, { ...cfg, budget: r.unit === "tokens" ? 16000 : cfg.budget });
    if (issue?.code === "FULL") throw new InvalidConfig("Category capacity exceeded: " + issue.key);
    const prompt = resolvePrompt(h.prompt);
    for (const role of ROLE_ORDER) {
      const items = pins.filter((e) => permits(role, e.category));
      if (!items.length) continue;
      const text = (["zh", "en"] as const).map((l) => renderExperience(items, l));
      const tokens = Math.max(...text.map(estimate)),
        n = Math.max(...text.map(chars));
      if (
        issue?.key === role ||
        cfg.budget < (r.unit === "tokens" ? tokens : n) ||
        (prompt.contextStrategy === "action_aware" &&
          Object.values(prompt.actionPolicies).some(
            (p) =>
              !p.modules.experience.enabled ||
              p.modules.experience.maxTokens < tokens ||
              p.targetTokens < tokens,
          ))
      )
        throw new InvalidConfig(
          "Required hints / 必带经验 " +
            role +
            " ≥ " +
            items.length +
            " items, " +
            n +
            " chars, " +
            tokens +
            " tokens. Check action budgets.",
        );
    }
  }
  return { ...snapshot, entries };
}
export type Use = ExperienceTrace & {
  snapshot: string;
  declared: number;
  tokens: number;
  systemTokens: number;
  pool: number;
};
type Request = AiDecisionRequest<AiDecisionKind>;
export function retrieve<K extends AiDecisionKind>(
  req: AiDecisionRequest<K>,
  g: ResolvedGroup,
  pool: ExperienceSnapshot | undefined,
  key: string,
) {
  const h = g.harness,
    r = h.retrieval;
  if (!h.experience.use) return { req, required: 0 };
  if (!r || !pool || !g.frozen) throw new InvalidConfig("Missing frozen experience");
  const cfg = {
    ...h.experience,
    learn: false,
    use: r.strategy !== "none",
    budget: r.unit === "tokens" ? 16000 : h.experience.budget,
  };
  const chosen = selectExperience(
    pool,
    req.view,
    req.kind,
    cfg,
    req.locale,
    r.strategy === "random"
      ? (items) =>
          items
            .map((x) => ({ id: x.id, score: rank(r.seed, key, x.id) }))
            .sort((a, b) => a.score.localeCompare(b.score))
            .map((x) => x.id)
      : r.strategy === "role_aware"
        ? (items) => {
            const score = (k: string) => (k === req.view.selfRole ? 2 : k === "GENERAL" ? 0 : 1);
            return [...items].sort((a, b) => score(b.category) - score(a.category)).map((x) => x.id);
          }
        : undefined,
  );
  const items: Item[] = [];
  for (const x of chosen.items) {
    if (r.unit === "chars" || estimate(renderExperience([...items, x], req.locale)) <= h.experience.budget)
      items.push(x);
  }
  const required = items.filter((x) => pool.entries.find((e) => e.id === x.id)?.mode === "REQUIRED").length;
  const use: Use = {
    snapshot: g.frozen.id,
    pool: pool.entries.length,
    eligible: chosen.eligible,
    injected: items.map((x) => x.id),
    used: [],
    declared: 0,
    invalid: false,
    chars: 0,
    tokens: 0,
    systemTokens: 0,
  };
  const harness = requestHarness(
    resolveHarnessConfig({ context: h.context, memory: h.memory, experience: cfg }),
  );
  const next = { ...req, harness, ...(items.length ? { experience: items } : {}) };
  return { req: next, use, required };
}
export function visible(req: Request, use: Use | undefined, block: string | null) {
  if (!use) return;
  const items = req.experience?.filter((x) => block?.includes(x.id)) ?? [];
  if (items.length) req.experience = items;
  else delete req.experience;
  use.injected = items.map((x) => x.id);
  use.chars = chars(block ?? "");
  use.tokens = block ? estimate(block) : 0;
}
export function counts(u: Use) {
  return {
    pool: u.pool,
    eligible: u.eligible.length,
    injected: u.injected.length,
    used: u.used.length,
    declared: u.declared,
    invalid: u.invalid,
    chars: u.chars,
    tokens: u.tokens,
    systemTokens: u.systemTokens,
  };
}
