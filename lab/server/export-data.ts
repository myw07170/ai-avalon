import { open, type FileHandle } from "node:fs/promises";
import { join } from "node:path";
import { setImmediate as yieldTurn } from "node:timers/promises";
import type { Research } from "./research";
import { version } from "../core/research";
import type { Comparison, ExportOptions } from "../core/comparison";

const columns = {
  experience:"runId arm source snapshot revision games unknown pool topK strategy overlap eligible injected perDecision declared used validity coverage tokens systemTokens cost currency",
  runs: "runId experimentId name status executionMode experimentMode seedStart seedCount planned completed valid paired gitCommit build evaluationVersion revision",
  metrics:
    "runId id version scope group field unit status value numerator denominator sampleSize coverageNumerator coverageDenominator method confidence95",
  games:
    "runId gameId pairId seed status startedAt finishedAt cancelledByUser failureReason winner winReason groupAssignment locale initialLeaderId missionResults assassination legalAssassinationTargets",
  pairs: "runId pairId seed gameIds reasons outcome",
  attempts:
    "runId gameId gameAttemptId attemptIndex status startedAt finishedAt errorCategory missionResults winner winReason",
  players:
    "runId gameId playerId seat faction role groupId personaId modelPresetId modelVersion harnessPresetId harnessVersion",
  decisions:
    "runId gameId gameAttemptId decisionId playerId groupId kind missionIndex proposalAttempt batchIndex commitIndex source auto status startedAt preparedAt finishedAt latencyMs fallback rescued legalityChecked errorCategory",
  calls:
    "runId gameId gameAttemptId decisionId playerId groupId callId attemptIndex providerProfileId requestedModel actualModel startedAt finishedAt status parseStatus errorCategory uncertain latencyMs inputTokens outputTokens totalTokens totalDerived usageComplete cachedTokens reasoningTokens estimatedInput retryTokens",
  resources:
    "runId group scope reserved calls uncertain retries derived complete inputTokens outputTokens totalTokens inputKnown outputKnown totalKnown",
  observations:
    "runId group decisions committed uncommitted automatic eligible meanCompressionRatio history memory reflection experience actions requests parse errors coverage",
  telemetry: "runId gameId gameAttemptId decisionId playerId groupId history memory experience profile",
  token_analysis:"runId tokenizer dimension key decisions profiles reserved calls uncertain derived inputTokens outputTokens totalTokens cachedTokens reasoningTokens known estimatedInput retryTokens baseTokens meanBase completeDecisions perDecision completeGames perGame overBudget excessTokens joinDelta",
  token_modules:"runId dimension key module estimatedTokens share",
  token_comparison:"runId baselineRunId key baseline current delta saving",
  comparison: "runId baselineRunId key unit baseline current delta",
};
export function csvCell(value: unknown) {
  let raw = value == null ? "" : typeof value === "object" ? JSON.stringify(value) : String(value);
  if (typeof value === "string" && /^(?:[\t\n\r]|[\s\u0000-\u001f]*[=+@\-＝＋－＠])/u.test(raw)) raw = "'" + raw;
  return '"' + raw.replaceAll('"', '""') + '"';
}
class Output {
  private buffer = "";
  constructor(private file: FileHandle) {}
  async write(line: string) {
    this.buffer += line;
    if (this.buffer.length >= 65536) await this.flush();
  }
  private async flush() {
    if (this.buffer) await this.file.writeFile(this.buffer, "utf8");
    this.buffer = "";
  }
  async close() {
    try {
      await this.flush();
    } finally {
      await this.file.close();
    }
  }
}

export async function exportData(
  dir: string,
  format: ExportOptions["format"],
  comparison: Comparison,
  research: Research,
  safe: (value: unknown) => void,
  limited: boolean,
) {
  const files = new Map<string, Output>();
  const csv = format === "csv" || format === "bundle";
  const json = format === "jsonl" || format === "bundle";
  async function create(name: string) {
    const file = new Output(await open(join(dir, name), "wx", 0o600));
    files.set(name, file);
    return file;
  }
  async function emit(kind: keyof typeof columns, row: Record<string, unknown>) {
    const line =
      columns[kind]
        .split(" ")
        .map((k) => csvCell(row[k]))
        .join(",") + "\r\n";
    await files.get(kind + ".csv")!.write(line);
  }
  try {
    if (csv)
      for (const [name, keys] of Object.entries(columns))
        if ((name!=="experience"||comparison.studies.some(s=>s.result.experience))&&(!limited || ["experience","runs", "metrics", "pairs", "resources", "observations", "comparison","token_analysis","token_modules","token_comparison"].includes(name)))
          await (await create(name + ".csv")).write(keys.split(" ").join(",") + "\r\n");
    const stream = json ? await create("records.jsonl") : null;
    for (const { run, result } of comparison.studies) {
      const { runId } = run;
      if (csv) {
        await emit("runs", {
          ...run,
          ...run.snapshot.experiment,
          ...result.quality,
          evaluationVersion: result.evaluationVersion,
        });
        for(const row of result.experience??[])await emit("experience",{runId,...row});
        for (const m of result.metrics)
          if (m.status !== "disabled")
            await emit("metrics", {
              runId,
              ...m,
              coverageNumerator: m.coverage.numerator,
              coverageDenominator: m.coverage.denominator,
            });
        for(const row of result.tokenAnalysis.rows){
          await emit("token_analysis",{runId,tokenizer:result.tokenAnalysis.tokenizer,...row});
          for(const [module,estimatedTokens] of Object.entries(row.modules))
            await emit("token_modules",{runId,dimension:row.dimension,key:row.key,module,estimatedTokens,share:row.moduleTotal?estimatedTokens/row.moduleTotal:null});
        }
        for (const obs of result.observations) {
          await emit("observations", { runId, ...obs });
          for (const [scope, u] of Object.entries(obs.resources))
            await emit("resources", {
              runId,
              group: obs.group,
              scope,
              ...u,
              ...u.sum,
              inputKnown: u.known.inputTokens,
              outputKnown: u.known.outputTokens,
              totalKnown: u.known.totalTokens,
            });
        }
        let cursor: number | null = 0;
        while (cursor !== null) {
          const page = research.pairs(runId, { cursor, limit: 250 });
          for (const p of page.items) await emit("pairs", { runId, ...p });
          cursor = page.nextCursor;
          await yieldTurn();
        }
      }
      if (limited) continue;
      let groups = new Map<number, string>();
      for await (const record of research.records(runId, result.revision)) {
        safe(record);
        if (stream)
          await stream.write(JSON.stringify({ schemaVersion: 1, evaluationVersion: version, ...record }) + "\n");
        if (!csv) continue;
        if (record.type === "game") {
          const g = record.data;
          await emit("games", g);
          groups = new Map(g.players.map((p) => [p.playerId, p.groupId]));
          for (const p of g.players) await emit("players", { runId, gameId: g.gameId, ...p });
          for (const a of g.attempts) await emit("attempts", { runId, gameId: g.gameId, ...a });
        }
        if (record.type === "decision") {
          const d = record.data;
          const info = { ...d, groupId: groups.get(d.playerId) };
          await emit("decisions", info);
          await emit("telemetry", info);
          for (const c of d.calls) await emit("calls", { ...info, ...c });
        }
      }
    }
    if(csv)for(const c of comparison.comparisons)for(const delta of c.tokenDeltas)
      await emit("token_comparison",{runId:c.runId,baselineRunId:comparison.baselineRunId,...delta});
    if (csv)
      for (const c of comparison.comparisons)
        for (const delta of c.deltas)
          await emit("comparison", { runId: c.runId, baselineRunId: comparison.baselineRunId, ...delta });
  } finally {
    await Promise.all([...files.values()].map((f) => f.close()));
  }
}
