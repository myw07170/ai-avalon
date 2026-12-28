import { createHash } from "node:crypto";
import { evaluateReplay, scores, resource, type Study } from "../core/replay-evaluation";
import { scenarios } from "../core/replay";
import { callSchema } from "../core/records";
import { z } from "zod";
function csv(rows: object[], keys: string[]) {
  const all = new Set([...keys, ...rows.flatMap((r) => Object.keys(r))]);
  const line = (values: unknown[]) =>
    values
      .map((x) => {
        const text = x == null ? "" : typeof x === "object" ? JSON.stringify(x) : String(x);
        return (
          '"' +
          (typeof x === "string" && /^\s*[=+\-@\t\r]/.test(text) ? "'" : "") +
          text.replaceAll('"', '""') +
          '"'
        );
      })
      .join(",");
  return (
    [line([...all]), ...rows.map((r) => line([...all].map((k) => Reflect.get(r, k))))].join("\r\n") + "\r\n"
  );
}
const hash = (s: string) => createHash("sha256").update(s).digest("hex");
export function decodeReplay(lines: string[]) {
  const end = JSON.parse(lines.pop()!);
  if (end.hash !== hash(lines.join("\n"))) throw Error("Invalid checksum");
  const { format, run, status, snapshot } = JSON.parse(lines.shift()!);
  if (format !== "replay-study-v1" || snapshot.evaluation !== 1 || snapshot.adapter !== 1)
    throw Error("Unsupported version");
  const study: Study = { run, status, snapshot, trials: [], steps: [] };
  for (const raw of lines) {
    const x = JSON.parse(raw);
    if (x.type === "trial") {
      z.enum(scenarios).parse(x.data.scenario);
      z.array(z.number()).parse(x.data.answer.labels);
      if (x.data.result) z.array(z.array(z.number())).parse(x.data.result.values);
      study.trials.push(x.data);
    } else if (x.type === "step") {
      z.array(callSchema).parse(x.data.calls);
      study.steps.push(x.data);
    } else throw Error("Unexpected replay record");
  }
  if (study.steps.length !== end.steps || study.trials.length !== end.trials) throw Error("Truncated");
  return evaluateReplay(study);
}
export function replayFiles(study: Study, detailed: boolean) {
  const { run, status, snapshot, steps, trials } = study;
  if (!detailed)
    for (const t of trials)
      if (t.result) {
        delete t.result.speech;
        delete t.result.citations;
      }
  const lines = [
    JSON.stringify({ format: "replay-study-v1", run, status, snapshot }),
    ...trials.map((data) => JSON.stringify({ type: "trial", data })),
    ...steps.map((data) => JSON.stringify({ type: "step", data })),
  ];
  lines.push(JSON.stringify({ hash: hash(lines.join("\n")), steps: steps.length, trials: trials.length }));
  const result = evaluateReplay(study);
  const index = new Map<string, Study["steps"]>();
  for (const step of steps) {
    const id = [step.key, step.arm, step.rep].join();
    if (!index.has(id)) index.set(id, []);
    index.get(id)!.push(step);
  }
  const report = (zh: boolean) =>
    [
      "# Decision Replay · " + snapshot.experiment.name,
      (zh ? "运行与数据集" : "Run and dataset") + " · " + run + " · " + snapshot.datasetHash,
      [
        status,
        snapshot.experiment.mode,
        snapshot.experiment.executionMode,
        "seed " + snapshot.experiment.filter.seed,
      ].join(" · "),
      ...snapshot.groups.map(
        (g, i) =>
          "- " +
          (i + 1) +
          " · " +
          g.harness.name +
          " / " +
          g.model.name + (g.frozen?" · "+JSON.stringify({experience:g.frozen,retrieval:g.harness.retrieval,topK:g.harness.experience.limit,rates:g.model.rates}):"")+
          (i === snapshot.experiment.baseline ? " ★" : ""),
      ),
      zh
        ? "按样本汇总有效重复，再对来源游戏等权。局部结果不能推导整局胜率或最优策略。"
        : "Average valid repeats per sample, then weight games equally. Local results do not establish game win rates or optimal play.",
      ...(result.experience?[zh?"## 冻结经验与引用":"## Frozen experience and references",...result.experience.map(row=>"- "+JSON.stringify(row))]:[]),
      zh ? "## 场景与有效覆盖" : "## Scenarios and coverage",
      ...result.rows.map(
        (x) =>
          "- " +
          x.scenario +
          " · G" +
          (x.arm + 1) +
          " · " +
          x.valid +
          "/" +
          x.planned +
          " · " +
          Object.entries(x.metrics)
            .map(([k, v]) => k + " " + (v.value?.toFixed(4) ?? "—"))
            .join(" / "),
      ),
      zh ? "## 配对差异与按局重采样 95% 区间" : "## Paired differences and 95% game bootstrap intervals",
      ...result.paired.map(
        (p) =>
          "- " +
          p.scenario +
          " · G" +
          (p.arm + 1) +
          " − ★ · " +
          p.metric +
          " · " +
          (p.delta?.toFixed(4) ?? "—") +
          " [" +
          (p.interval?.map((x) => x.toFixed(4)).join(", ") ?? "—") +
          "] · n=" +
          p.games +
          (p.games < 30 ? " ⚠" : ""),
      ),
      zh ? "## 资源消耗（已知小计）" : "## Resources (known totals)",
      ...result.resources.map(
        (r) =>
          "- G" +
          (r.arm + 1) +
          " · " +
          r.phase +
          " · " +
          r.calls +
          " calls · " +
          (r.total.value ?? "—") +
          " tokens · " +
          r.ms.toFixed(1) +
          " ms",
      ),
      "Node.js 24 · node recalculate.mjs records.jsonl",
    ].join("\n\n");
  return {
    ...(result.experience&&{"experience.csv":csv(result.experience,["arm","source"])}),
    "records.jsonl": lines.join("\n") + "\n",
    "evaluations.json": JSON.stringify(result),
    "report-en.md": report(false),
    "report-zh.md": report(true),
    "samples.csv": csv(
      trials.map(({ source, ...t }) => {
        const cost = resource(index.get([t.key, t.arm, t.rep].join()) ?? []);
        return {
          ...source,
          ...t,
          ...scores({ source, ...t }),
          calls: cost.calls,
          ms: cost.ms,
          estimatedInput: cost.estimated,
          knownTokens: cost.total.value,
          tokenCoverage: cost.total.known,
          failureRate: cost.failureRate,
        };
      }),
      ["key", "arm", "rep"],
    ),
    "metrics.csv": csv(result.rows, ["scenario", "arm"]),
    "pairs.csv": csv(result.paired, ["scenario", "metric"]),
    "steps.csv": csv(
      steps.map(({ calls, ...s }) => ({ ...s, calls: calls.length })),
      ["key", "arm", "rep", "phase"],
    ),
    "calls.csv": csv(
      steps.flatMap((s) =>
        s.calls.map((c) => ({ ...c, key: s.key, arm: s.arm, rep: s.rep, phase: s.phase })),
      ),
      ["callId", "key", "arm", "rep"],
    ),
    "resources.csv": csv(result.resources, ["arm", "phase"]),
  };
}
