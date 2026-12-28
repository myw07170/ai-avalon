import { useState } from "react";
import type { ExperienceResult } from "../core/experience-results";
import type { Evaluation } from "../core/engine";
import type { ReplayEvaluationV1 } from "../core/replay-evaluation";
import { l } from "./i18n";
import { Table } from "./ui";
import { Select } from "./shared";
type Point = ExperienceResult & { run?: string; outcomes: Record<string, number | null> };
export function points(e: Evaluation, run?: string): Point[] {
  return (e.experience ?? []).map((row) => {
    const outcomes: Point["outcomes"] = {};
    for (const x of e.metrics)
      if (
        x.group === row.arm &&
        ["G01", "G02", "G03", "G06", "G07", "G08"].includes(x.id) &&
        x.scope === (e.effect ? "complete_pairs" : "all_valid_games")
      )
        outcomes[x.id + " " + x.field] = x.value;
    return { ...row, run, outcomes };
  });
}
export function replayPoints(e: ReplayEvaluationV1): Point[] {
  return (e.experience ?? []).map((row, i) => {
    const outcomes: Point["outcomes"] = {};
    for (const x of e.rows)
      if (x.arm === i)
        for (const [metric, m] of Object.entries(x.metrics)) outcomes[x.scenario + " · " + metric] = m.value;
    return { ...row, outcomes };
  });
}
const fmt = (n: number | null | undefined) => (n == null ? "—" : +n.toFixed(4));
export function Curve({ rows }: { rows: Point[] }) {
  const [key, choose] = useState(""),
    [axis, sort] = useState("games");
  if (!rows.length) return null;
  const metrics = [
    ...new Set([
      ...rows.flatMap((x) => Object.keys(x.outcomes)),
      "perDecision",
      "validity",
      "coverage",
      "tokens",
      "cost",
    ]),
  ];
  const metric = metrics.includes(key) ? key : metrics[0]!;
  const read = (p: Point) =>
    Object.hasOwn(p.outcomes, metric)
      ? p.outcomes[metric]
      : ["perDecision", "validity", "coverage", "tokens", "cost"].includes(metric)
        ? p[metric as "perDecision" | "validity" | "coverage" | "tokens" | "cost"]
        : null;
  const max = Math.max(0.001, ...rows.map((x) => Math.abs(read(x) ?? 0)));
  const field = axis as "games" | "pool" | "topK" | "perDecision";
  const sorted = [...rows].sort((a, b) => (a[field] ?? -1) - (b[field] ?? -1));
  return (
    <section className="xpSummary">
      <div className="bar">
        <h3>{l("Experience learning curve", "经验学习曲线")}</h3>
        <Select label={l("Sort by", "横向对照变量")} value={axis} onChange={sort}>
          {["games", "pool", "topK", "perDecision"].map((x, i) => (
            <option value={x} key={x}>
              {l(x, ["训练局数", "候选池", "Top-K", "平均注入数"][i]!)}
            </option>
          ))}
        </Select>
        <Select label={l("Outcome", "比较指标")} value={metric} onChange={choose}>
          {metrics.map((x) => (
            <option key={x}>{x}</option>
          ))}
        </Select>
      </div>
      <Table
        heads={[
          l("Group · version", "实验组 · 版本"),
          l("Games / pool / K", "训练局 / 候选池 / K"),
          metric,
          l("Eligible / injected", "符合 / 注入"),
          l("Mean injected", "平均注入"),
          l("Valid / declared", "有效 / 声明"),
          l("Validity", "有效率"),
          l("Coverage", "覆盖率"),
          "Token + System",
          l("Run cost", "实验费用"),
        ]}
        rows={sorted.map((x) => [
          <>
            {x.run?.slice(0, 8)} {x.arm} · {x.source} {x.revision == null ? "" : "v" + x.revision}
            <small>
              {x.strategy} {x.overlap ? "⚠ " + x.overlap : ""}
            </small>
          </>,
          (x.unknown ? "≥" : "") + [x.games, x.pool, x.topK].join(" / "),
          <>
            {fmt(read(x))}
            {read(x) != null && <meter min={0} max={max} value={Math.abs(read(x)!)} />}
          </>,
          x.eligible + " / " + x.injected,
          fmt(x.perDecision),
          x.used + " / " + x.declared,
          fmt(x.validity),
          fmt(x.coverage),
          x.tokens + " + " + x.systemTokens,
          x.cost == null ? "N/A" : +x.cost.toFixed(8) + " " + x.currency,
        ])}
      />
      <small>
        {l(
          "Reference rates are self-reported. Missing usage or prices yield N/A. Compare matched settings only.",
          "引用来自模型自报。缺用量或费率时费用显示 N/A。请核对其他变量和样本的一致性。",
        )}
      </small>
    </section>
  );
}
