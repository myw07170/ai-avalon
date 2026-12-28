import { z } from "zod";
import { tokenizer } from "../web/prompt-defaults";
import type { DecisionInput, GameInput } from "./research";

const count = z.int().nonnegative(),
  value = count.nullable(),
  mean = z.number().nonnegative().nullable();
const usageFields = [
  "inputTokens",
  "outputTokens",
  "totalTokens",
  "cachedTokens",
  "reasoningTokens",
  "estimatedInput",
  "retryTokens",
] as const;
const rowSchema = z.strictObject({
  dimension: z.enum([
    "all",
    "action",
    "round",
    "phase",
    "group",
    "harness",
    "model",
    "actualModel",
    "role",
    "status",
    "retry",
    "parse",
    "outcome",
  ]),
  key: z.string(),
  decisions: count,
  profiles: count,
  calls: count,
  reserved: count,
  uncertain: count,
  derived: count,
  inputTokens: value,
  outputTokens: value,
  totalTokens: value,
  cachedTokens: value,
  reasoningTokens: value,
  estimatedInput: value,
  retryTokens: value,
  known: z.record(z.enum(usageFields), count),
  completeDecisions: count,
  perDecision: mean,
  completeGames: count,
  perGame: mean,
  baseTokens: value,
  meanBase: mean,
  overBudget: count,
  excessTokens: count,
  modules: z.record(z.string(), count),
  joinDelta: z.int().nullable(),
  moduleTotal: count,
});
export const analysisSchema = z.object({
  version: z.literal(1),
  tokenizer: z.literal(tokenizer),
  rows: z.array(rowSchema),
});
export type TokenRow = z.infer<typeof rowSchema>;
type Dim = TokenRow["dimension"];
type Call = DecisionInput["calls"][number];
const phases: Record<string, string> = {
  TEAM_PROPOSAL: "TEAM_BUILDING",
  SPEECH: "PROPOSAL_DISCUSSION",
  VOTE: "TEAM_VOTE",
  MISSION_CARD: "MISSION_EXECUTION",
  ASSASSINATION: "ASSASSINATION",
};

function bucket(dimension: Dim, key: string) {
  const r: TokenRow = {
    dimension,
    key,
    decisions: 0,
    profiles: 0,
    calls: 0,
    reserved: 0,
    uncertain: 0,
    derived: 0,
    inputTokens: null,
    outputTokens: null,
    totalTokens: null,
    cachedTokens: null,
    reasoningTokens: null,
    estimatedInput: null,
    retryTokens: null,
    known: {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
      cachedTokens: 0,
      reasoningTokens: 0,
      estimatedInput: 0,
      retryTokens: 0,
    },
    completeDecisions: 0,
    perDecision: null,
    completeGames: 0,
    perGame: null,
    baseTokens: null,
    meanBase: null,
    overBudget: 0,
    excessTokens: 0,
    modules: {},
    joinDelta: null,
    moduleTotal: 0,
  };
  let decisionTokens = 0,
    gameTokens = 0,
    local = 0,
    eligible = true,
    seen = false;
  return {
    r,
    add(d: DecisionInput, calls: Call[], completed: boolean, whole: boolean) {
      r.decisions++;
      if (whole && d.profile) {
        const p = d.profile;
        r.profiles++;
        r.baseTokens = (r.baseTokens ?? 0) + p.estimatedInput;
        r.overBudget += Number(p.overBudget);
        r.excessTokens += p.excessTokens;
        for (const [k, n] of Object.entries(p.modules)) {
          r.modules[k] = (r.modules[k] ?? 0) + n;
          r.moduleTotal += n;
        }
      }
      let total = 0,
        ok = calls.length > 0;
      for (const c of calls) {
        r.reserved++;
        if (c.uncertain || c.status === "running") {
          r.uncertain++;
          ok = false;
          continue;
        }
        r.calls++;
        if (c.totalDerived) r.derived++;
        for (const f of usageFields)
          if (c[f] != null) {
            r.known[f]++;
            r[f] = (r[f] ?? 0) + c[f];
          }
        if (c.totalTokens == null || c.inputTokens == null || c.outputTokens == null) ok = false;
        else total += c.totalTokens;
      }
      if (whole && ok) {
        decisionTokens += total;
        r.completeDecisions++;
      }
      if (whole && completed && calls.length) {
        seen = true;
        eligible &&= ok;
        local += total;
      }
    },
    finish() {
      if (seen && eligible) {
        gameTokens += local;
        r.completeGames++;
      }
      eligible = true;
      seen = false;
      local = 0;
    },
    result() {
      r.perDecision = r.completeDecisions ? decisionTokens / r.completeDecisions : null;
      r.perGame = r.completeGames ? gameTokens / r.completeGames : null;
      r.meanBase = r.profiles ? r.baseTokens! / r.profiles : null;
      r.joinDelta = r.profiles ? r.baseTokens! - r.moduleTotal : null;
      return r;
    },
  };
}

// One rolling accumulator per dimension value. Never retain decision or message objects.
export class TokenAnalysis {
  private rows = new Map<string, ReturnType<typeof bucket>>();
  private active = new Set<ReturnType<typeof bucket>>();
  private get(dim: Dim, key: string) {
    const id = dim + "/" + key;
    if (!this.rows.has(id)) this.rows.set(id, bucket(dim, key));
    return this.rows.get(id)!;
  }
  constructor() {
    this.get("all", "all");
  }
  decision(g: GameInput, d: DecisionInput, completed: boolean) {
    if (d.auto || d.source === "auto") return;
    const p = g.players.find((x) => x.playerId === d.playerId);
    const add = (dim: Dim, key: string, calls?: Call[]) => {
      const b = this.get(dim, key);
      this.active.add(b);
      b.add(d, calls ?? d.calls, completed, !calls);
    };
    add("all", "all");
    add("action", d.kind);
    add("phase", phases[d.kind] ?? "unknown");
    add("round", d.missionIndex == null ? "unknown" : String(d.missionIndex + 1));
    add(
      "outcome",
      d.fallback
        ? "fallback"
        : d.rescued
          ? "rescue"
          : d.status !== "completed"
            ? d.status
            : d.fallback === false
              ? "normal"
              : "unknown",
    );
    if (p) {
      add("group", p.groupId);
      add("harness", p.harnessPresetId + "@" + p.harnessVersion);
      if (g.rolesUnlocked && g.status === "completed") add("role", p.role);
    }
    if (d.source === "mock") add("model", "mock");
    else add("model", d.calls[0]?.requestedModel ?? "unknown");
    const split = (dim: Dim, key: (c: Call) => string) => {
      const groups = new Map<string, Call[]>();
      for (const c of d.calls) {
        const k = key(c);
        if (!groups.has(k)) groups.set(k, []);
        groups.get(k)!.push(c);
      }
      for (const [k, c] of groups) add(dim, k, c);
    };
    split("status", (c) => (c.uncertain ? "unknown" : c.status));
    split("actualModel", (c) => c.actualModel ?? "unknown");
    split("parse", (c) => c.parseStatus ?? "unknown");
    split("retry", (c) => {
      if (!c.attemptIndex) return "initial";
      const previous = d.calls[c.attemptIndex - 1]?.retryTokens;
      if (c.retryTokens == null || previous == null) return "retry";
      return c.retryTokens > previous ? "retry_extended" : "retry_unchanged";
    });
  }
  finishGame() {
    for (const b of this.active) b.finish();
    this.active.clear();
  }
  result() {
    return { version: 1 as const, tokenizer, rows: Array.from(this.rows.values(), (b) => b.result()) };
  }
}

export function tokenDeltas(a: TokenRow[], b: TokenRow[], sameMode: boolean) {
  const values = (rows: TokenRow[]) => {
    const out = new Map<string, number>();
    for (const r of rows) {
      if (!sameMode && r.dimension === "group") continue;
      const put = (k: string, n: number | null) => {
        if (n !== null) out.set([r.dimension, r.key, k].join("/"), n);
      };
      put("perGame", r.perGame);
      put("perDecision", r.perDecision);
      if (r.profiles === r.decisions) {
        put("meanBase", r.meanBase);
        put("baseTokens", r.baseTokens);
        for (const [k, v] of Object.entries(r.modules)) put("module/" + k, v);
      }
      for (const f of usageFields) if (r.known[f] === r.reserved) put(f, r[f]);
    }
    return out;
  };
  const ref = values(a);
  return Array.from(values(b)).flatMap(([key, current]) => {
    const baseline = ref.get(key);
    return baseline == null
      ? []
      : [
          {
            key,
            baseline,
            current,
            delta: current - baseline,
            saving: baseline ? (baseline - current) / baseline : null,
          },
        ];
  });
}
