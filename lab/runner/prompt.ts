import { countTokens } from "gpt-tokenizer/encoding/o200k_base";
import type { AiDecisionRequest } from "@/lib/ai/decision";
import type { AiDecisionKind } from "@/lib/game";
import { buildPromptParts, joinPrompt } from "@/lib/ai/prompt";
import { PROMPT_COPY } from "@/lib/ai/prompt-copy";
import { resolveHarnessConfig } from "@/lib/ai/harness/config";
import { buildHistoryContext } from "@/lib/ai/harness/history";
import { compactFacts } from "@/lib/ai/harness/history-render";
import { canReview } from "@/lib/ai/harness/reflection";
import { resolvePrompt, type LabPromptConfig, type PromptProfile } from "../core/policy";
import { optionalModules, promptVersion, tokenizer, type OptionalModule } from "../web/prompt-defaults";
import { compactCopy } from "./compact";

const ordinary = { disallowedSpecial: new Set<string>() };
export const estimate = (text: string) => countTokens(text, ordinary);
type Request = AiDecisionRequest<AiDecisionKind>;

// Intermediate strings are scoped to this seat's decision.
export function preparePrompt(
  req: Request,
  input?: LabPromptConfig,
  task?: { decision: string; output: string; pairedEvidence?: string },
  required=0,
) {
  const config = resolvePrompt(input),
    compact = config.expression === "compact";
  const policy = config.contextStrategy === "action_aware" ? config.actionPolicies[req.kind] : null;
  const { view } = req,
    base = resolveHarnessConfig(req.harness);
  const copy = compact ? compactCopy(req.locale) : PROMPT_COPY[req.locale];
  const cuts: PromptProfile["cuts"] = {};
  const omitted = new Set<OptionalModule>();
  const priority = [...optionalModules];
  if (policy) {
    priority.sort((a, b) => policy.modules[a].priority - policy.modules[b].priority);
    for (const k of priority)
      if (!policy.modules[k].enabled) {
        omitted.add(k);
        cuts[k] = "disabled";
      }
  }
  const limit = policy ? { ...policy.history, lines: view.speeches.length } : undefined;
  let hints=req.experience;
  let memory = req.memory;
  const factCount = view.proposalHistory.length + view.missionHistory.length;
  let facts = factCount;
  const counts = new Map<string, number>();
  function measure(s: string) {
    let n = counts.get(s);
    if (n === undefined) {
      n = estimate(s);
      counts.set(s, n);
    }
    return n;
  }
  function render() {
    const proposals = Math.max(0, facts - view.missionHistory.length);
    const allowed = omitted.has("facts")
      ? { ...view, proposalHistory: [], missionHistory: [] }
      : facts < factCount
        ? {
            ...view,
            proposalHistory: view.proposalHistory.slice(view.proposalHistory.length - proposals),
            missionHistory: view.missionHistory.slice(Math.max(0, view.missionHistory.length - facts)),
          }
        : view;
    const history = buildHistoryContext(
      allowed,
      base.context.history,
      copy,
      limit && (omitted.has("speeches") ? { ...limit, lines: 0 } : limit),
    );
    if (compact) history.facts = compactFacts(allowed, copy);
    const personal = omitted.has("memory")
      ? undefined
      : omitted.has("reflection") && memory
        ? { ...memory, reflection: undefined }
        : memory;
    const parts = buildPromptParts(
      {
        ...req,
        experience:hints,
        memory: personal,
        harness: {
          ...req.harness,
          context: {
            ...base.context,
            includePersona: base.context.includePersona && !omitted.has("persona"),
          },
        },
      },
      { copy, history },
    );
    if (facts < factCount) parts.facts += req.locale === "zh" ? "\n记录有省略。" : "\nPartial records.";
    if (task) {
      parts.decision = task.decision;
      parts.output = task.output;
      // Keep reflection evidence, remove instructions to submit a game move or update.
      if (parts.reflection) {
        parts.reflection = parts.reflection
          .split("\n")
          .filter(
            (line) =>
              line !== copy.reflection.fields &&
              line !== copy.reflection.forecast &&
              line !== copy.reflection.stage[req.kind],
          )
          .join("\n");
      }
    }
    if (omitted.has("facts") || facts < factCount) parts.perspective = null;
    for (const k of omitted) Object.assign(parts, { [k]: null });
    const modules: PromptProfile["modules"] = {};
    for (const [k, v] of Object.entries(parts))
      if (v !== null) modules[k as keyof typeof modules] = measure(v);
    const text = joinPrompt(parts);
    const injectedHistoryChars = Array.from(
      [parts.facts, parts.speeches].filter(Boolean).join("\n\n"),
    ).length;
    const memoryStats = {
      injectedMemoryEntries: parts.memory ? (personal?.recent?.length ?? 0) : 0,
      memoryContextChars: parts.memory
        ? Array.from(parts.memory.slice(copy.memory.guide.length + 2)).length
        : 0,
    };
    const prior = personal?.reflection?.prior;
    const reviewable = !!parts.reflection && !!prior && canReview(prior, view, history.visible);
    return {
      text,
      parts,
      modules,
      history,
      reviewable,
      estimatedInput: measure(text),
      injectedHistoryChars,
      memoryStats,
    };
  }
  let current = render();
  if (policy && limit) {
    if (current.history.verbatim.length < view.speeches.length && !omitted.has("speeches"))
      cuts.speeches = "window";
    function trim(k: OptionalModule, mode: string, ratio: number) {
      if(k==="experience"&&hints&&hints.length>1){hints=hints.slice(0,-1);return}
      if (mode !== "drop_module") {
        if (k === "facts" && facts > 1) {
          facts = Math.max(1, Math.floor(facts * ratio));
          return;
        }
        if (k === "speeches") {
          if (
            mode === "excerpt" &&
            limit!.windowSize &&
            limit!.maxExcerptChars &&
            current.history.verbatim.length
          ) {
            limit!.windowSize--;
            return;
          }
          if (current.history.visible.length > 1) {
            limit!.lines = Math.max(1, Math.floor(current.history.visible.length * ratio));
            return;
          }
        }
        if (k === "memory" && memory) {
          if (memory.recent?.length) {
            memory = { ...memory, recent: memory.recent.length === 1 ? undefined : memory.recent.slice(1) };
            return;
          }
          if (memory.belief) {
            const b = JSON.parse(memory.belief);
            if (b.currentStrategy && Object.keys(b).length > 1) {
              memory = { ...memory, belief: JSON.stringify({ currentStrategy: b.currentStrategy }) };
              return;
            }
          }
        }
      }
      omitted.add(k);
    }
    // Each pass reduces a finite window, a record count or the active module set.
    for (const reason of ["module", "total"] as const) {
      for (const k of priority) {
        const rule = policy.modules[k];
        while (current.modules[k]) {
          const cost = current.modules[k]!;
          const excess =
            reason === "module"
              ? cost - rule.maxTokens
              : current.estimatedInput + (task?.pairedEvidence !== undefined ? 160 : 0) - policy.targetTokens;
          if (excess <= 0 || (k==="experience"&&required&&(hints?.length??0)<=required)) break;
          cuts[k] = reason;
          trim(k, rule.overflow, Math.max(0, 1 - excess / cost));
          current = render();
        }
      }
    }
  }
  // Reserve the same space on both sides. A result can never evict pre-test evidence.
  if (task?.pairedEvidence) {
    current.parts.decision = task.pairedEvidence + "\n" + current.parts.decision;
    current.modules.decision = measure(current.parts.decision);
    current.text = joinPrompt(current.parts);
    current.estimatedInput = measure(current.text);
  }
  const { text, modules, estimatedInput, history, reviewable } = current;
  const excessTokens = policy ? Math.max(0, estimatedInput - policy.targetTokens) : 0;
  const profile: PromptProfile = {
    version: promptVersion,
    tokenizer,
    estimatedInput,
    modules,
    cuts,
    targetTokens: policy?.targetTokens ?? null,
    overBudget: excessTokens > 0,
    excessTokens,
  };
  return {
    text,
    profile,
    parts: current.parts,
    reviewable,
    history,
    injectedHistoryChars: current.injectedHistoryChars,
    memoryStats: current.memoryStats,
  };
}
