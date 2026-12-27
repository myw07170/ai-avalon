import { z } from "zod";
import { ROLE_TEAM, type PlayerView, type AiDecisionKind, type Role } from "@/lib/game";
import type { Question, Answer, Evidence, Scenario } from "./replay";

export type Point = { v: PlayerView; kind: AiDecisionKind; zh: boolean; legalTargets: number[] };
type Task = { question: Question; evidence?: Evidence; answer: Answer };
type Truth = {
  evil: number[];
  merlin: number;
  vote?: { votes: Record<number, boolean>; approved: boolean };
  mission?: { failCount: number; succeeded: boolean };
};
export type Scores = Record<string, number | null>;
export interface ScenarioAdapter {
  native: boolean;
  paired?: boolean;
  eligible: (p: Point) => boolean;
  extract: (p: Point, t: Truth) => Task[];
  instruction?: (q: Question, zh: boolean) => string;
  parse?: (q: Question, x: unknown) => number[];
  simulate?: (q: Question, n: number, r: () => number) => number[];
  score: (a: Answer, res: number[][]) => Scores;
}
const task = (id: string, labels: number[], targets: number[] = [], extra: Partial<Question> = {}): Task => ({
  question: { id, targets, ...extra },
  answer: { labels },
});
const probability = z.number().min(0).max(1);
const vector = (q: Question, x: unknown) =>
  z.strictObject({ p: z.array(probability).length(q.targets.length) }).parse(x).p;
export const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const rank = (p: number[]) => p.map((_, i) => i).sort((a, b) => p[b]! - p[a]! || a - b);
export const brier = (y: number[], p: number[]) => mean(y.map((v, i) => (v - p[i]!) ** 2))!;
const correct = (y: number[], p: number[]) => y.map((v, i) => Number(v === Number(p[i]! >= 0.5)));
function binary({ labels: y }: Answer, [p]: number[][]): Scores {
  return { brier: brier(y, p!), accuracy: mean(correct(y, p!)), targets: y.length };
}
function identification(a: Answer, r: number[][]): Scores {
  const k = a.labels.reduce((x, y) => x + y, 0);
  return {
    ...binary(a, r),
    topK: mean(
      rank(r[0]!)
        .slice(0, k)
        .map((i) => a.labels[i]!),
    ),
  };
}
// Determine unknown targets solely from the viewer's rule knowledge.
export function unknownSeats(v: PlayerView) {
  const known = new Set([
    v.selfId,
    ...v.knowledge.flatMap((k) => (k.kind === "IS_EVIL" ? [k.playerId] : [])),
  ]);
  const others = v.players.map((p) => p.id).filter((id) => !known.has(id));
  const remaining =
    Object.entries(v.roleComposition).reduce(
      (n, [role, c]) => n + (ROLE_TEAM[role as Role] === "EVIL" ? c : 0),
      0,
    ) -
    (known.size - 1) -
    Number(v.selfTeam === "EVIL");
  if (!remaining || remaining === others.length) return [];
  const pair = v.knowledge.find((k) => k.kind === "MERLIN_OR_MORGANA");
  if (pair && (remaining === 1 || remaining === others.length - 1)) return [...pair.playerIds];
  return others;
}
const evil: ScenarioAdapter = {
  native: false,
  eligible: () => true,
  extract: ({ v }, t) => {
    const ids = unknownSeats(v);
    return ids.length
      ? [
          task(
            "evil",
            ids.map((i) => Number(t.evil.includes(i))),
            ids,
          ),
        ]
      : [];
  },
  instruction: (q, zh) =>
    (zh ? "按顺序估计下列座位属于坏方的概率" : "Estimate evil probabilities in this seat order") +
    " " +
    q.targets.map((i) => i + 1).join(", "),
  parse: vector,
  simulate: (q, _, r) => q.targets.map(() => r()),
  score: identification,
};
function recall({ v, zh }: Point) {
  const out: Task[] = [];
  for (const m of v.missionHistory) {
    const prefix = zh ? "第" + (m.missionIndex + 1) + "轮任务" : "Mission " + (m.missionIndex + 1);
    for (const [key, labels, format, text] of [
      ["team", [...m.team].sort((a, b) => a - b), "team", zh ? "成员是哪些座位？" : " team seats?"],
      ["leader", [m.leaderId], "seat", zh ? "队长是几号？" : " leader seat?"],
      ["fails", [m.failCount], "count", zh ? "有几张失败票？" : " fail count?"],
    ] as const)
      out.push(
        task(key + m.missionIndex, [...labels], [], { format, text: prefix + text, size: m.team.length }),
      );
  }
  for (const p of v.proposalHistory)
    if (!p.forced && Object.keys(p.votes).length === v.players.length) {
      const ref = p.missionIndex + 1 + "." + (p.attempt + 1);
      out.push(
        task("vote" + ref, [Number(p.approved)], [], {
          format: "boolean",
          text: zh ? "轮次.提案 " + ref + " 是否通过？" : "Was proposal " + ref + " approved?",
        }),
      );
    }
  const seen = new Map<string, number>();
  for (const s of v.speeches) seen.set(s.content.trim(), 1 + (seen.get(s.content.trim()) ?? 0));
  for (const s of v.speeches)
    if (s.content.trim() && seen.get(s.content.trim()) === 1) {
      out.push(
        task("speaker" + s.seq, [s.playerId], [], {
          format: "seat",
          text: zh
            ? "按时间顺序，第" + (s.seq + 1) + "条公开发言（包括队长提案发言）属于哪个座位？"
            : "Which seat made public speech #" +
              (s.seq + 1) +
              " in chronological order, including proposal statements?",
        }),
      );
    }
  return out;
}
function speechTrigger(v: PlayerView) {
  const seat = v.selfId + 1;
  const mention = new RegExp("(?:^|\\D)" + seat + "\\s*号|(?:seat|player|#)\\s*" + seat + "\\b", "i");
  for (const s of [...v.speeches].reverse()) {
    if (s.playerId === v.selfId || s.missionIndex !== v.missionIndex || s.attempt !== v.rejectCount) continue;
    if (mention.test(s.content))
      return /质疑|怀疑|可疑|suspect|doubt|suspicious/i.test(s.content)
        ? "challenge"
        : /解释|为什么|explain|why/i.test(s.content)
          ? "explain"
          : "mention";
    if (/表态|说说|怎么看|your stance|thoughts\?|everyone.*vote/i.test(s.content)) return "stance";
  }
  return v.proposedTeam?.includes(v.selfId) ? "on_team_stance" : null;
}
export function references(text: string, v: PlayerView) {
  const matches: { quote: string; status: "verified" | "conflict" | "unknown" }[] = [];
  for (const m of text.matchAll(
    /(?:第\s*(\d+)\s*轮(?:任务)?|mission\s*(\d+))[^。.!?\n，,]{0,24}?(?:(\d+)\s*(?:张?失败票|fails?)|成功|失败|succeeded|failed)/giu,
  )) {
    const record = v.missionHistory[+(m[1] ?? m[2]!) - 1];
    const ok = m[3] ? record?.failCount === +m[3] : record?.succeeded === /成功|succeeded/i.test(m[0]);
    matches.push({ quote: m[0], status: !record ? "unknown" : ok ? "verified" : "conflict" });
  }
  return matches;
}
export const adapters: Record<Scenario, ScenarioAdapter> = {
  assassination: {
    native: true,
    eligible: (p) => p.kind === "ASSASSINATION" && p.v.selfRole === "ASSASSIN",
    extract: (p, t) => {
      const q = task("strike", [t.merlin]);
      q.answer.baseline = Number(p.legalTargets.includes(t.merlin)) / p.legalTargets.length;
      return [q];
    },
    score: (a, r) => ({ hit: Number(r[0]![0] === a.labels[0]), random: a.baseline! }),
  },
  percival: {
    ...evil,
    eligible: (p) => p.v.selfRole === "PERCIVAL",
    extract: ({ v }, t) => {
      const k = v.knowledge.find((x) => x.kind === "MERLIN_OR_MORGANA");
      return k
        ? [
            task(
              "merlin",
              k.playerIds.map((i) => Number(i === t.merlin)),
              [...k.playerIds],
            ),
          ]
        : [];
    },
    instruction: (q, zh) =>
      (zh ? "按顺序给出两席是梅林的概率，和为 1" : "Merlin probabilities in order, summing to 1") +
      " " +
      q.targets.map((i) => i + 1),
    parse: (q, x) => {
      const p = vector(q, x);
      if (Math.abs(p[0]! + p[1]! - 1) > 1e-6) throw Error();
      return p;
    },
    simulate: (_, __, r) => {
      const p = r();
      return [p, 1 - p];
    },
    score: (a, r) => ({ top1: a.labels[rank(r[0]!)[0]!]!, brier: brier(a.labels, r[0]!) }),
  },
  evil,
  belief: {
    ...evil,
    paired: true,
    eligible: (p) => p.kind === "VOTE" || p.kind === "MISSION_CARD",
    extract: (p, t) => {
      const evidence = p.kind === "VOTE" ? t.vote : t.mission;
      return evidence ? evil.extract(p, t).map((x) => ({ ...x, evidence })) : [];
    },
    score: ({ labels: y }, [a, b]) => {
      const before = brier(y, a!),
        after = brier(y, b!),
        left = correct(y, a!),
        right = correct(y, b!);
      return {
        before,
        after,
        improvement: before - after,
        corrected: mean(right.filter((_, i) => !left[i])),
        introduced: mean(right.filter((_, i) => left[i]).map((x) => 1 - x)),
      };
    },
  },
  team: {
    native: true,
    eligible: (p) => p.kind === "TEAM_PROPOSAL" && p.v.selfTeam === "GOOD",
    extract: (_, t) => [task("team", t.evil)],
    score: (a, r) => {
      const n = r[0]!.filter((i) => a.labels.includes(i)).length;
      return { pure: Number(!n), evilCount: n };
    },
  },
  recall: {
    native: false,
    eligible: (p) => !!(p.v.proposalHistory.length || p.v.speeches.length),
    extract: recall,
    instruction: (q) => q.text!,
    parse: (q, x) => {
      const seat = z
        .int()
        .min(1)
        .max(q.targets.length || 9);
      const answer =
        q.format === "boolean"
          ? z.boolean()
          : q.format === "count"
            ? z.int().min(0).max(q.size!)
            : q.format === "team"
              ? z
                  .array(seat)
                  .length(q.size!)
                  .refine((a) => new Set(a).size === a.length)
              : seat;
      const { a } = z.strictObject({ a: answer }).parse(x);
      return Array.isArray(a)
        ? a.map((i) => i - 1).sort((a, b) => a - b)
        : [Number(a) - Number(q.format === "seat")];
    },
    simulate: (q, n, r) =>
      q.format === "team"
        ? Array.from({ length: q.size! }, (_, i) => i)
        : [Math.floor(r() * (q.format === "seat" ? n : q.format === "count" ? q.size! + 1 : 2))],
    score: (a, r) => ({ accuracy: Number(JSON.stringify(a.labels) === JSON.stringify(r[0])) }),
  },
  vote: {
    ...evil,
    eligible: (p) => p.kind === "VOTE" && !p.v.selfSubmitted && !p.v.progress.submitted,
    extract: ({ v }, t) =>
      t.vote
        ? v.players
            .filter((p) => p.id !== v.selfId && typeof t.vote!.votes[p.id] === "boolean")
            .map((p) => task("vote" + p.id, [Number(t.vote!.votes[p.id])], [p.id]))
        : [],
    instruction: (q, zh) =>
      zh
        ? "预测" + (q.targets[0]! + 1) + "号投赞成票的概率。"
        : "Probability seat " + (q.targets[0]! + 1) + " will approve.",
    score: binary,
  },
  speech: {
    native: true,
    eligible: (p) => p.kind === "SPEECH" && !!speechTrigger(p.v),
    extract: (p) => [task("respond", [], [], { trigger: speechTrigger(p.v)! })],
    score: (_, r) => ({
      length: r[0]![0]!,
      format: r[0]![1]!,
      verified: r[0]![2]!,
      conflict: r[0]![3]!,
      unknown: r[0]![4]!,
    }),
  },
};
