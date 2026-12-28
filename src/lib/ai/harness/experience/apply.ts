import {
  enabled,
  newEntry,
  permits,
  type Entry,
  type ExperienceConfig,
  type ExperienceSnapshot,
} from "./model";
import { capacityIssue, similar } from "./selection";
import type { LearningInput, Plan, Findings } from "./learning";

export type Change = {
  op: Plan["operations"][number]["op"];
  id: string;
  title: string;
  before?: string;
  after?: string;
  reason: string;
  version: number;
};
export interface LearningSummary {
  changes: Change[];
  skipped: string[];
  usageRecorded?: boolean;
  counterexamples?: { id: string; title: string; reason: string }[];
}

export function applyLearning(
  current: ExperienceSnapshot,
  input: LearningInput,
  reviews: Findings[],
  plan: Plan,
  partial: boolean,
  cfg: ExperienceConfig = enabled,
  previous: LearningSummary = { changes: [], skipped: [] },
  recorded: string[] = [],
) {
  const library = structuredClone(current),
    original = input.library,
    now = new Date().toISOString();
  const summary = structuredClone(previous),
    evidence = new Set(recorded);
  const skip = (code: string) => {
    summary.skipped.push(code);
  };
  const guarded = partial || cfg.curator === "conservative";
  const stale = (e: Entry) =>
    original.generations[e.category] !== library.generations[e.category] ||
    !original.entries.some((old) => old.id === e.id && old.version === e.version);
  const feedback = reviews.flatMap((r) => r.feedback);
  const proposals = reviews.flatMap((r) => r.proposals);
  const verdict = (id: string) => {
    const choices = feedback.filter((f) => f.id === id);
    const distinct = new Set(choices.map((f) => f.verdict).filter((v) => v !== "UNKNOWN"));
    return distinct.size === 1 ? [...distinct][0]! : "UNKNOWN";
  };
  const targets = plan.operations.flatMap((o) =>
    "id" in o ? [o.id, ...("removeId" in o ? [o.removeId] : [])] : [],
  );
  const conflict = (id: string) => targets.indexOf(id) !== targets.lastIndexOf(id);
  const observed = new Map<string, number>();
  const byId = new Map(library.entries.map((e) => [e.id, e]));
  if (!summary.usageRecorded) {
    for (const r of input.decisions) {
      const t = r.experienceTrace,
        role = input.view.reveal?.roles[r.playerId];
      if (!t || !role || r.auto) continue;
      for (const id of t.eligible) {
        const e = byId.get(id);
        if (!e || !permits(role, e.category) || stale(e) || e.mode === "DISABLED") continue;
        e.stats.eligible++;
        if (t.injected.includes(id)) {
          e.stats.injected++;
          e.lastUsed = now;
        }
        if (t.used.includes(id) && !r.rescued && !r.result.fallback) e.stats.used++;
      }
    }
    summary.usageRecorded = true;
  }
  for (const e of library.entries) {
    const facts = feedback.filter((f) => f.id === e.id);
    if (!facts.length || evidence.has(e.id) || stale(e)) continue;
    const result = verdict(e.id);
    e.stats[result]++;
    e.feedback.unshift({
      date: now,
      verdict: result,
      reason: result === "UNKNOWN" ? "" : facts.find((f) => f.verdict === result)!.reason,
    });
    e.feedback = e.feedback.slice(0, 12);
    if (result === "COUNTEREXAMPLE") {
      (summary.counterexamples ??= []).push({ id: e.id, title: e.title, reason: e.feedback[0]!.reason });
    }
    evidence.add(e.id);
    observed.set(e.id, result === "SUPPORTED" ? 1 : result === "COUNTEREXAMPLE" ? -1 : 0);
  }
  for (const o of [...plan.operations].sort((a, b) => Number(a.op === "ADD") - Number(b.op === "ADD"))) {
    if (o.op === "ADD") {
      const value = o.value;
      const superseded = original.entries.some(
        (old) =>
          old.category === value.category &&
          !library.entries.some((e) => e.id === old.id && e.version === old.version) &&
          similar(old, value),
      );
      if (superseded || original.generations[value.category] !== library.generations[value.category]) {
        skip("CONFLICT");
        continue;
      }
      if (
        !proposals.some(
          (p) => p.category === value.category && p.actions.some((k) => value.actions.includes(k)),
        )
      ) {
        skip("INVALID");
        continue;
      }
      if (library.entries.some((e) => e.category === value.category && similar(e, value))) {
        skip("DUPLICATE");
        continue;
      }
      const e = newEntry(value, "AI", input.locale, now);
      if (capacityIssue([...library.entries, e], cfg)) {
        skip("FULL");
        continue;
      }
      library.entries.push(e);
      summary.changes.push({
        op: o.op,
        id: e.id,
        title: e.title,
        reason: o.reason,
        after: e.content,
        version: e.version,
      });
      continue;
    }
    const e = library.entries.find((v) => v.id === o.id);
    if (!e || stale(e) || conflict(o.id)) {
      skip("CONFLICT");
      continue;
    }
    if (e.locked) {
      skip("PROTECTED");
      continue;
    }
    if (recorded.includes(e.id)) {
      skip("DUPLICATE");
      continue;
    }
    const before = e.content;
    if (o.op === "REINFORCE" || o.op === "WEAKEN") {
      const delta = observed.get(o.id);
      if (!delta || (delta === 1) !== (o.op === "REINFORCE")) {
        skip("INVALID");
        continue;
      }
      e.weight = Math.min(5, Math.max(-5, e.weight + delta));
    } else {
      if (guarded) {
        skip("PARTIAL");
        continue;
      }
      if (!feedback.some((f) => f.id === o.id) && !proposals.some((p) => p.category === e.category)) {
        skip("INVALID");
        continue;
      }
      if (o.op === "REMOVE") {
        if (e.mode !== "AUTO" || verdict(e.id) !== "COUNTEREXAMPLE") {
          skip("PROTECTED");
          continue;
        }
        library.entries = library.entries.filter((v) => v !== e);
      } else if ("value" in o) {
        if (o.value.category !== e.category) {
          skip("INVALID");
          continue;
        }
        const remove = o.op === "MERGE" ? library.entries.find((v) => v.id === o.removeId) : undefined;
        if (
          o.op === "MERGE" &&
          (!remove ||
            remove.locked ||
            remove.mode !== "AUTO" ||
            remove.category !== e.category ||
            stale(remove) ||
            conflict(remove.id) ||
            !similar(e, remove))
        ) {
          skip("PROTECTED");
          continue;
        }
        const next = library.entries.filter((v) => v !== remove);
        if (next.some((v) => v !== e && v.category === e.category && similar(v, o.value))) {
          skip("DUPLICATE");
          continue;
        }
        if (
          capacityIssue(
            next.map((v) => (v === e ? { ...v, ...o.value } : v)),
            cfg,
          )
        ) {
          skip("REQUIRED_LIMIT");
          continue;
        }
        library.entries = next;
        Object.assign(e, o.value, { language: input.locale });
      }
    }
    e.version++;
    e.updatedAt = now;
    e.updatedBy = "AI";
    summary.changes.push({
      op: o.op,
      id: e.id,
      title: e.title,
      before,
      after: o.op === "REMOVE" ? undefined : e.content,
      reason: o.reason,
      version: e.version,
    });
  }
  return { library, summary, evidence: [...evidence] };
}
