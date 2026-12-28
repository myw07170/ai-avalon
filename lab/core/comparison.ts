import { z } from "zod";
import {resolvePrompt} from "./policy";
import {tokenDeltas} from "./token-analysis";
import type { Evaluation } from "./engine";
import type { RunInput, Row } from "./research";
export type Study = { run: RunInput; result: Evaluation & { generatedAt: string } };
const selection = z.strictObject({ runIds: z.array(z.uuid()).min(1).max(4), baselineRunId: z.uuid() });
const valid = (v: z.infer<typeof selection>) =>
  new Set(v.runIds).size === v.runIds.length && v.runIds.includes(v.baselineRunId);
export const compareSchema = selection.extend({ runIds: z.array(z.uuid()).min(2).max(4) }).refine(valid);
export const exportSchema = selection
  .extend({
    format: z.enum(["html", "markdown", "csv", "jsonl", "bundle"]),
    language: z.enum(["zh", "en"]).default("zh"),
  })
  .refine(valid);
export type ExportOptions = z.infer<typeof exportSchema>;
export type ExportFile = { fileId: string; name: string; bytes: number };
export type ExportJob = {
  exportId: string;
  status: "pending" | "running" | "ready" | "failed";
  files: ExportFile[];
  error: string | null;
};
export function differences(a: unknown, b: unknown, path = "") {
  const changes: { path: string; before: unknown; after: unknown }[] = [];
  function walk(left: unknown, right: unknown, key: string) {
    if (JSON.stringify(left) === JSON.stringify(right)) return;
    if (
      left &&
      right &&
      typeof left === "object" &&
      typeof right === "object" &&
      !Array.isArray(left) &&
      !Array.isArray(right)
    ) {
      for (const k of new Set([...Object.keys(left), ...Object.keys(right)]))
        walk(Reflect.get(left, k), Reflect.get(right, k), key ? key + "." + k : k);
    } else changes.push({ path: key, before: left ?? null, after: right ?? null });
  }
  walk(a, b, path);
  return changes;
}
const metricKey = (r: Row) => [r.id, r.scope, r.group ?? "all", r.field, r.unit].join("/");
export function compare(studies: Study[], baselineRunId: string) {
  const base = studies.find((s) => s.run.runId === baselineRunId)!;
  const config = ({ run: r, result: e }: Study) => ({
    snapshot: {...r.snapshot,...Object.fromEntries((["groupA","groupB"] as const).map(key=>{
      const g=r.snapshot[key];
      return [key,g&&{...g,harness:{...g.harness,prompt:resolvePrompt(g.harness.prompt)}}];
    }))},
    gitCommit: r.gitCommit,
    dirty: r.dirty,
    build: r.build,
    schemaVersion: r.schemaVersion,
    rng: r.rng,
    evaluationVersion: e.evaluationVersion,
  });
  const byKey = new Map(base.result.metrics.map((r) => [metricKey(r), r]));
  const comparisons = studies
    .filter((s) => s !== base)
    .map((s) => {
      const changes = differences(config(base), config(s));
      const warnings = new Set<string>();
      for (const { path } of changes) {
        if (path.includes(".model.")) warnings.add("model");
        if (/\.model\.(temperature|maxTokens|timeoutMs|maxRetries|enableThinking|thinkingBudget)$/.test(path)) warnings.add("model_parameter");
        if (path.endsWith(".executionMode")) warnings.add("execution_mode");
        if (/\.experiment\.(maxApiCalls|concurrency|requestConcurrency)$/.test(path)) warnings.add("controls");
        if (path.includes(".harness.")) warnings.add("harness");
        if (path.includes("scenario.") || path.endsWith(".missions")) warnings.add("scenario");
        if (path.includes("seed")) warnings.add("seeds");
        if (path.endsWith("Mode")) warnings.add("mode");
        if (path.includes("evaluation")) warnings.add("evaluation");
        if (!path.startsWith("snapshot.")) warnings.add("version");
      }
      const a = base.result.quality,
        b = s.result.quality;
      if (a.valid !== b.valid || a.paired !== b.paired || a.started !== b.started || base.run.status !== s.run.status)
        warnings.add("samples");
      if (a.warnings.length || b.warnings.length) warnings.add("quality");
      const deltas = s.result.metrics.flatMap((row) => {
        const key = metricKey(row),
          ref = byKey.get(key);
        if (
          !ref ||
          ref.value === null ||
          row.value === null ||
          ref.version !== row.version ||
          s.result.evaluationVersion !== base.result.evaluationVersion ||
          (row.group !== null && !!base.run.snapshot.groupB !== !!s.run.snapshot.groupB)
        )
          return [];
        return [{ key, baseline: ref.value, current: row.value, delta: row.value - ref.value, unit: row.unit }];
      });
      const left=base.result.tokenAnalysis, right=s.result.tokenAnalysis;
      const compatible=left && right && left.version===right.version && left.tokenizer===right.tokenizer &&
        base.result.evaluationVersion===s.result.evaluationVersion;
      if(!compatible)warnings.add("version");
      return { runId: s.run.runId, changes, warnings: [...warnings], deltas,
        tokenDeltas:compatible?tokenDeltas(left.rows,right.rows,!!base.run.snapshot.groupB===!!s.run.snapshot.groupB):[] };
    });
  return { baselineRunId, studies, comparisons };
}
export type Comparison = ReturnType<typeof compare>;
