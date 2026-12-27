import { replayFiles } from "./replay-export";
import { randomUUID } from "node:crypto";
import { createWriteStream, lstatSync, renameSync } from "node:fs";
import { copyFile, lstat, mkdir, open, readdir, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { pipeline } from "node:stream/promises";
import { ZipFile } from "yazl";
import {
  compare,
  exportSchema,
  type ExportJob,
  type ExportOptions,
  type Comparison,
} from "../core/comparison";
import { registry, version } from "../core/research";
import { InvalidConfig } from "../core/resolve";
import { checkDir } from "./store";
import type { Research } from "./research";
import { exportData } from "./export-data";
import { report } from "./report";

const dictionary = `AI Avalon Lab · research data / 研究数据 v1

Node.js 24: node recalculate.mjs records.jsonl
The CLI reads only the JSONL input, then verifies against evaluations.json when present.
脚本仅用 JSONL 复算，旁有 evaluations.json 时自动核对。退出码 0 为成功。
Every line has schemaVersion, evaluationVersion, type, data.
每行含版本、记录类型及 data。Runs are consecutive. Each run uses this order:
run: runId, revision, code, status, frozen snapshot with experiment, groups, scenario, evaluation modules.
game: runId + gameId, seed, pairId, pair and opening, players indexed by playerId, attempts indexed by gameAttemptId.
  missionResults contains settled counts only. Legal targets and strikes use zero-based player IDs.
decision: runId + gameId + gameAttemptId + decisionId, playerId, kind, commitIndex (null = uncommitted),
  profile contains o200k_base estimates for the base prompt. estimatedInput on calls includes retryTokens.
  cachedTokens and reasoningTokens are provider subsets. token_modules shares exclude joinDelta.
  profile 记录基础提示词估算，请求估算含重试增量。缓存、推理是子项。模块占比不含拼接差异。
  history, memory, experience and calls ordered by attemptIndex. No action text or votes.
  callId identifies a reservation. uncertain is excluded from confirmed sends. totalDerived marks inferred usage.
end: runId, games, decisions, calls (reservations). Required count check.
座位 seat 从 1 开始，playerId、尝试及提交序号从 0 开始。时间为 UTC，耗时单位毫秒。
Missing = null or absent, never impute zero. Percentages are fractions. Ratios with zero denominator are null.
未观测字段为空，空分母无值。CSV 的危险文本带单引号，JSONL 用于复算。
Complete pairs only for A−B. All valid games are descriptive. E02/E06 count final attempts only.
完整配对用于主效应。全部有效局另报。资源全程累计，每局指标取完成尝试。
Local research only. Contains role assignments. 仅供本地研究，包含身份真值。
`;
const invalid = () => new InvalidConfig("Export file unavailable.");
function checkFile(path: string) {
  const stat = lstatSync(path);
  if (!stat.isFile() || stat.nlink !== 1 || stat.isSymbolicLink()) throw invalid();
  return stat;
}
async function zip(dir: string, names: string[]) {
  const archive = new ZipFile();
  const output = createWriteStream(join(dir, "research.zip"), { flags: "wx", mode: 0o600 });
  archive.on("error", (error) => output.destroy(error));
  for (const name of names) {
    const file = join(dir, name);
    checkFile(file);
    archive.addFile(file, name);
  }
  const done = pipeline(archive.outputStream, output);
  archive.end();
  await done;
}
export class Exports {
  private tail = Promise.resolve();
  private base: string;
  constructor(
    private root: string,
    private research: Research,
    private safe: (v: unknown) => void,
  ) {
    this.base = join(root, "exports");
    research.db.write("UPDATE exports SET status='failed' WHERE status IN ('pending','running')");
  }
  compare(ids: string[], baseline: string) {
    const studies = ids.map((id) => ({ run: this.research.input(id), result: this.research.ready(id) }));
    const data = compare(studies, baseline);
    this.safe(data);
    return data;
  }
  get(exportId: string): ExportJob {
    const row = this.research.db.one<{ status: ExportJob["status"]; data: string }>(
      "SELECT * FROM exports WHERE exportId=?",
      exportId,
    );
    if (!row) throw invalid();
    return {
      exportId,
      status: row.status,
      error: row.status === "failed" ? "export_failed" : null,
      files: JSON.parse(row.data),
    };
  }
  private async openChecked(path: string, size: number) {
    const before = checkFile(path);
    const handle = await open(path, "r");
    try {
      const stat = await handle.stat();
      if (stat.ino !== before.ino || stat.dev !== before.dev || stat.size !== size || stat.nlink !== 1)
        throw invalid();
      return handle;
    } catch (e) {
      await handle.close();
      throw e;
    }
  }
  async file(id: string, fileId: string) {
    const job = this.get(id);
    const file = job.files.find((f) => f.fileId === fileId);
    if (job.status !== "ready" || !file || !/^[-a-z0-9_]+\.[a-z0-9]+$/.test(file.name)) throw invalid();
    const dir = join(this.base, id);
    for (const path of [this.root, this.base, dir]) {
      const info = await lstat(path);
      if (!info.isDirectory() || info.isSymbolicLink()) throw invalid();
    }
    // A bookmarked file ID may predate both the latest evaluation and the export policy.
    const manifest = job.files.find((f) => f.name === "manifest.json");
    if (!manifest) throw invalid();
    const meta = await this.openChecked(join(dir, manifest.name), manifest.bytes);
    const handle = await this.openChecked(join(dir, file.name), file.bytes).catch(async (e) => {
      await meta.close();
      throw e;
    });
    try {
      const { runs, scope, options } = JSON.parse(await meta.readFile("utf8"));
      const { runIds } = exportSchema.parse(options);
      if (runs.length !== runIds.length) throw invalid();
      for (const runId of runIds) {
        const source = runs.find((r: { runId: string }) => r.runId === runId);
        const current = this.research.ready(runId);
        if (current.revision !== source?.revision || current.generatedAt !== source.generatedAt)
          throw invalid();
        if (
          scope !== "statistics" &&
          !["completed", "failed", "cancelled"].includes(this.research.input(runId).status)
        )
          throw invalid();
      }
      return { file, stream: handle.createReadStream() };
    } catch (e) {
      await handle.close();
      throw e;
    } finally {
      await meta.close();
    }
  }
  create(raw: unknown) {
    const options = exportSchema.parse(raw);
    const comparison = this.compare(options.runIds, options.baselineRunId);
    const limited = comparison.studies.some(
      (s) => s.run.status === "paused" || s.run.status === "interrupted",
    );
    if (limited && (options.format === "jsonl" || options.format === "bundle"))
      throw new InvalidConfig("Finish or cancel the run before exporting raw records.");
    const id = randomUUID();
    this.research.db.transaction(() => {
      this.research.db.write("INSERT INTO exports VALUES(?,'pending','[]')", id);
      for (const run of options.runIds)
        this.research.db.write("INSERT INTO export_runs VALUES(?,?)", id, run);
    });
    this.tail = this.tail
      .then(() => this.build(id, options, comparison, limited))
      .catch(() => {
        this.research.db.write("UPDATE exports SET status='failed' WHERE exportId=?", id);
      });
    return this.get(id);
  }
  replay(study: import("../core/replay-evaluation").Study, detailed: boolean) {
    const job = this.tail.then(async () => {
      const files = replayFiles(study, detailed);
      this.safe(files);
      checkDir(this.root);
      checkDir(this.base);
      const id = randomUUID(),
        dir = join(this.base, ".tmp-" + id),
        target = join(this.base, id);
      await mkdir(dir, { mode: 0o700 });
      for (const [name, value] of Object.entries(files))
        await writeFile(join(dir, name), value, { flag: "wx", mode: 0o600 });
      const offline = import.meta.url.endsWith(".ts")
        ? new URL("../.cache/offline/recalculate.mjs", import.meta.url)
        : new URL("../offline/recalculate.mjs", import.meta.url);
      await copyFile(offline, join(dir, "recalculate.mjs"));
      const names = [...Object.keys(files), "recalculate.mjs", "manifest.json"];
      await writeFile(
        join(dir, "manifest.json"),
        JSON.stringify({
          schemaVersion: 1,
          format: "replay-study-v1",
          run: study.run,
          detailed,
          files: names,
        }),
      );
      await zip(dir, names);
      checkDir(this.base);
      checkDir(dir);
      renameSync(dir, target);
      const file = join(target, "research.zip");
      return { file, bytes: checkFile(file).size };
    });
    this.tail = job.then(
      () => {},
      () => {},
    );
    return job;
  }
  idle() {
    return this.tail;
  }
  private async build(id: string, options: ExportOptions, data: Comparison, limited: boolean) {
    this.research.db.write("UPDATE exports SET status='running' WHERE exportId=?", id);
    checkDir(this.root);
    checkDir(this.base);
    const dir = join(this.base, ".tmp-" + id),
      target = join(this.base, id);
    await mkdir(dir, { mode: 0o700 });
    const write = (name: string, value: string) =>
      writeFile(join(dir, name), value, { flag: "wx", mode: 0o600 });
    const json = (value: unknown) => JSON.stringify(value, null, 2) + "\n";
    const { format, language } = options,
      bundle = format === "bundle";
    try {
      for (const lang of bundle ? (["zh", "en"] as const) : [language]) {
        if (bundle || format === "html") await write("report-" + lang + ".html", report(data, lang, true));
        if (bundle || format === "markdown") await write("report-" + lang + ".md", report(data, lang, false));
      }
      if (bundle || format === "csv" || format === "jsonl") {
        await exportData(dir, format, data, this.research, this.safe, limited);
        await write(
          "dictionary.md",
          limited
            ? "Statistics only · 仅统计数据。No per-seat or raw records. 不含逐座位及原始记录。"
            : dictionary,
        );
        await write("metrics.json", json(registry));
      }
      if (bundle || format === "jsonl") {
        await write("evaluations.json", json(data.studies.map(({ result: { generatedAt: _, ...r } }) => r)));
        const offline = import.meta.url.endsWith(".ts")
          ? new URL("../.cache/offline/recalculate.mjs", import.meta.url)
          : new URL("../offline/recalculate.mjs", import.meta.url);
        await copyFile(offline, join(dir, "recalculate.mjs"));
      }
      const names = (await readdir(dir)).sort();
      await write(
        "manifest.json",
        json({
          schemaVersion: 1,
          scope: limited ? "statistics" : "full",
          evaluationVersion: version,
          options,
          runs: data.studies.map(({ result: r }) => ({
            runId: r.runId,
            revision: r.revision,
            generatedAt: r.generatedAt,
          })),
          files: [...names, "manifest.json"],
        }),
      );
      names.push("manifest.json");
      if (bundle) {
        await zip(dir, names);
        names.unshift("research.zip");
      }
      const files = names.map((name) => ({
        fileId: randomUUID(),
        name,
        bytes: checkFile(join(dir, name)).size,
      }));
      for (const { run } of data.studies)
        if (
          this.research.revision(run.runId) !== run.revision ||
          this.research.ready(run.runId).generatedAt !==
            data.studies.find((s) => s.run.runId === run.runId)!.result.generatedAt
        )
          throw invalid();
      checkDir(this.root);
      checkDir(this.base);
      checkDir(dir);
      renameSync(dir, target);
      this.research.db.write("UPDATE exports SET status='ready',data=? WHERE exportId=?", json(files), id);
    } catch (e) {
      checkDir(this.root);
      checkDir(this.base);
      await rm(dir, { recursive: true, force: true });
      throw e;
    }
  }
}
