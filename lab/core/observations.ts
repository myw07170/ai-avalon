import type { DecisionInput, Group, RunInput } from "./research";
import { Timings } from "./statistics";
import type { Rows } from "./performance";
import { proportion } from "./evaluation";

type Counts = Record<string, number>;
const counts = (): Counts => Object.create(null);
export function increment(map: Counts, key: string, n = 1) {
  map[key] = (map[key] ?? 0) + n;
}
function trace() {
  return {
    decisions: 0,
    committed: 0,
    uncommitted: 0,
    automatic: 0,
    missingSource: 0,
    eligible: 0,
    history: counts(),
    memory: counts(),
    reflection: counts(),
    experience: counts(),
    errors: counts(),
    actions: { committed: counts(), uncommitted: counts() },
    parse: counts(),
    requests: counts(),
  };
}
function observe(t: ReturnType<typeof trace>, d: DecisionInput) {
  t.decisions++;
  const committed = d.commitIndex != null;
  if (committed) t.committed++;
  else t.uncommitted++;
  const a = t.actions[committed ? "committed" : "uncommitted"];
  if (d.fallback) increment(a, "fallback");
  if (d.rescued) increment(a, "rescue");
  if (d.errorCategory) increment(t.errors, "decision." + d.errorCategory);
  for (const c of d.calls) {
    increment(t.requests, c.status);
    if (c.errorCategory) increment(t.errors, "call." + c.errorCategory);
    if (c.status === "completed") increment(t.parse, c.parseStatus ?? "unknown");
  }
  if (d.auto || d.source === "auto") {
    t.automatic++;
    increment(a, "auto");
    return;
  }
  if (!d.source) t.missingSource++;
  t.eligible++;
  // Only count observed values. No callbacks means unknown, not a negative outcome.
  function fields(to: Counts, from: object | null | undefined) {
    if (!from) return;
    increment(to, "observed");
    for (const [key, v] of Object.entries(from)) {
      if (typeof v === "boolean" || typeof v === "number") {
        increment(to, key, Number(v));
        increment(to, key + "Known");
      } else if (typeof v === "string") increment(to, key + "." + v);
    }
  }
  fields(t.history, d.history);
  fields(t.memory, d.memory);
  fields(t.reflection, d.memory?.reflection);
  fields(t.experience, d.experience);
}

export const tokens = ["inputTokens", "outputTokens", "totalTokens"] as const;
export function usage() {
  return {
    reserved: 0,
    calls: 0,
    uncertain: 0,
    retries: 0,
    derived: 0,
    complete: 0,
    known: { inputTokens: 0, outputTokens: 0, totalTokens: 0 },
    sum: {
      inputTokens: null as number | null,
      outputTokens: null as number | null,
      totalTokens: null as number | null,
    },
  };
}
type Usage = ReturnType<typeof usage>;
export function recordUsage(u: Usage, c: DecisionInput["calls"][number]) {
  u.reserved++;
  if (c.uncertain || c.status === "running") {
    u.uncertain++;
    return;
  }
  u.calls++;
  if (c.attemptIndex > 0) u.retries++;
  if (c.totalDerived) u.derived++;
  if (tokens.every((k) => c[k] != null)) u.complete++;
  for (const k of tokens)
    if (c[k] != null) {
      u.sum[k] = (u.sum[k] ?? 0) + c[k];
      u.known[k]++;
    }
}
export class Observations {
  trace = trace();
  resources = {
    all: usage(),
    completed: usage(),
    cancelled: usage(),
    interrupted: usage(),
    failed: usage(),
    running: usage(),
    planned: usage(),
    replayed: usage(),
  };
  private r = { sent: 0, retried: 0, fallback: 0, known: 0, checked: 0, rescued: 0, checkKnown: 0 };
  private times = new Map<string, Timings>();
  private game = { calls: 0, knownCalls: 0, tokens: 0, complete: 0 };
  constructor(
    readonly group: Group,
    private modules: RunInput["snapshot"]["evaluation"]["modules"],
  ) {}
  private timing(kind: string, status: string, ms: number | null | undefined) {
    for (const key of [kind, kind + "." + status]) {
      if (!this.times.has(key)) this.times.set(key, new Timings());
      this.times.get(key)!.add(ms);
    }
  }
  decision(
    d: DecisionInput,
    attempt: keyof Omit<typeof this.resources, "all" | "replayed">,
    replay: boolean,
    local: Usage,
  ) {
    observe(this.trace, d);
    let sent = false,
      retried = false;
    for (const c of d.calls) {
      recordUsage(this.resources.all, c);
      recordUsage(this.resources[attempt], c);
      if (replay) recordUsage(this.resources.replayed, c);
      if (this.modules.efficiency && attempt === "completed") recordUsage(local, c);
      if (c.uncertain || c.status === "running") continue;
      sent = true;
      if (c.attemptIndex > 0) retried = true;
      if (this.modules.efficiency) this.timing("request", c.status, c.latencyMs);
    }
    if (!sent || d.auto || d.source === "auto" || d.source === "mock") return;
    if (this.modules.efficiency) this.timing("decision", d.status, d.latencyMs);
    if (!this.modules.reliability) return;
    const r = this.r;
    r.sent++;
    if (retried) r.retried++;
    if (d.fallback) r.fallback++;
    if (
      d.fallback != null ||
      (d.status !== "completed" && !d.calls.some((c) => c.status === "completed" || c.uncertain))
    )
      r.known++;
    if (d.fallback === false && d.legalityChecked) {
      r.checked++;
      if (d.rescued != null) r.checkKnown++;
      if (d.rescued) r.rescued++;
    }
  }
  finishGame(u: Usage, attributable: boolean) {
    if (!this.modules.efficiency || !attributable || u.uncertain) return;
    this.game.knownCalls++;
    this.game.calls += u.calls;
    if (u.calls && u.complete === u.calls) {
      this.game.tokens += u.sum.totalTokens!;
      this.game.complete++;
    }
  }
  emit(rows: Rows, completed: number) {
    const group = this.group,
      r = this.r,
      g = this.game,
      u = this.resources.all;
    if (this.modules.reliability) {
      rows.rate("R03", "run", group, "retried", r.retried, r.sent);
      rows.add("R03", "run", group, "retryCount", "count", u.retries, r.sent);
      rows.rate("R04", "run", group, "fallback", r.fallback, r.sent);
      const fallback = rows.items.at(-1)!;
      fallback.coverage = proportion(r.known, r.sent);
      if (!r.known && r.sent) Object.assign(fallback, { status: "unavailable", value: null, numerator: null });
      else if (r.known < r.sent) fallback.status = "partial";
      rows.rate("R05", "run", group, "rescue", r.rescued, r.checked);
      const rescue = rows.items.at(-1)!;
      rescue.coverage = proportion(r.checkKnown, r.checked);
      if (!r.checkKnown && r.checked) Object.assign(rescue, { status: "unavailable", value: null, numerator: null });
      else if (r.checkKnown < r.checked) rescue.status = "partial";
    }
    if (!this.modules.efficiency) return;
    for (const k of tokens) rows.add("E01", "run", group, k, "tokens", u.sum[k], u.known[k], u.reserved);
    rows.add(
      "E02",
      "run",
      group,
      "tokensPerGame",
      "tokens",
      g.complete ? g.tokens / g.complete : null,
      g.complete,
      completed,
      { numerator: g.tokens, denominator: g.complete },
    );
    for (const key of ["request", "decision"]) if (!this.times.has(key)) this.times.set(key, new Timings());
    for (const [key, t] of [...this.times].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) {
      const summary = t.summarize();
      for (const stat of ["mean", "p50", "p95"] as const)
        rows.add("E04", "run", group, key + "." + stat, "ms", summary[stat], summary.n, summary.eligible);
    }
    rows.add(
      "E06",
      "run",
      group,
      "callsPerGame",
      "calls",
      g.knownCalls ? g.calls / g.knownCalls : null,
      g.knownCalls,
      completed,
      { numerator: g.calls, denominator: g.knownCalls },
    );
  }
  summary() {
    const t = this.trace,
      u = this.resources.all;
    return {
      group: this.group,
      ...t,
      meanCompressionRatio: t.history.compressionRatioKnown
        ? t.history.compressionRatio! / t.history.compressionRatioKnown
        : null,
      coverage: {
        history: proportion(t.history.observed ?? 0, t.eligible),
        memory: proportion(t.memory.observed ?? 0, t.eligible),
        reflection: proportion(t.reflection.observed ?? 0, t.eligible),
        experience: proportion(t.experience.observed ?? 0, t.eligible),
        tokens: proportion(u.complete, u.reserved),
      },
      resources: this.resources,
    };
  }
}
