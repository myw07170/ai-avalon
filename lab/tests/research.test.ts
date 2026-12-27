import { it, expect, afterEach, vi } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Manager } from "../server/manager";
import { providerContext } from "../server/providers";
import { builtins } from "../config/builtins";
import { compareSchema } from "../core/comparison";
import { report } from "../server/report";
import { csvCell } from "../server/export-data";
import { recordSchema } from "../core/research";
import { evaluate } from "../core/engine";

let root: string, manager: Manager;
function open() {
  root = mkdtempSync(join(tmpdir(), "lab-study-"));
  const env = join(root, "fake.env");
  writeFileSync(env, "LAB_QWEN_API_KEY=secret-marker-key-921");
  manager = new Manager(root, () => builtins, providerContext(env));
}
async function launch(index: number, seedStart = 1000) {
  const experiment = {
    ...builtins.experiments[index]!,
    name: "=HYPERLINK(1)",
    hypothesis: "<script>alert(1)</script>",
    researchQuestion: "Why | [link](javascript:bad)?",
    seedStart,
    seedCount: 1,
  };
  const { token } = manager.prepare({ operation: "start", experiment });
  const { runId } = manager.launch({ token, acceptCharges: false }, "start");
  await manager.idle();
  return runId;
}
afterEach(async () => {
  vi.restoreAllMocks();
  await manager.close();
  rmSync(root, { force: true, recursive: true });
});
it("compares frozen snapshots, protects files and escapes both report languages", async () => {
  open();
  const a = await launch(0),
    b = await launch(2, 29);
  const runIds = [a, b],
    baselineRunId = a;
  const r = manager.research.ready(a);
  expect(r.effect).toBeNull();
  expect(r.metrics.filter((m) => m.id === "G01" || m.id === "G10").every((m) => m.status === "not_applicable")).toBe(
    true,
  );
  expect(r.metrics.find((m) => m.id === "E06")?.value).toBe(0);
  expect(r.metrics.find((m) => m.id === "E04")?.value).toBeNull();
  expect(r.metrics.some((m) => m.group === "B")).toBe(false);
  for (const ids of [[a], [a, a], [b, b], [a, b, a, b, a]])
    expect(() => compareSchema.parse({ runIds: ids, baselineRunId })).toThrow();
  const data = manager.exports.compare(runIds, a);
  expect(data.comparisons[0]!.warnings).toEqual(expect.arrayContaining(["seeds", "mode", "samples"]));
  expect(data.comparisons[0]!.deltas.some((d) => d.key.startsWith("G01"))).toBe(false);
  for (const lang of ["zh", "en"] as const)
    for (const html of [true, false]) {
      const text = report(data, lang, html);
      expect(text).toContain(lang === "en" ? "Research question" : "研究问题");
      expect(text).toContain("&lt;script&gt;");
      expect(text).not.toContain("<script>");
      expect(text).not.toContain("secret-marker-key");
      if (!html) expect(text).not.toContain("](javascript:");
    }
  for (const cell of ["=cmd", " +formula", "@one", "-two", "\tbad", "\rtext"]) expect(csvCell(cell)[1]).toBe("'");
  const opts = { runIds, baselineRunId, format: "csv" };
  expect(() => manager.exports.create({ ...opts, path: "../x" })).toThrow();
  const job = manager.exports.create(opts);
  await manager.exports.idle();
  const output = manager.exports.get(job.exportId);
  expect(output.status).toBe("ready");
  const dir = join(root, "exports", job.exportId);
  const read = (name: string) => readFileSync(join(dir, name), "utf8");
  expect(read("runs.csv")).toContain("'=HYPERLINK");
  expect(read("comparison.csv")).toContain(b);
  expect(read("token_analysis.csv")).toContain("o200k_base");
  expect(read("token_modules.csv")).toContain("identity");
  expect(read("token_comparison.csv")).toContain("all/all/meanBase");
  expect(read("decisions.csv")).not.toContain("committedAction");
  expect(read("metrics.csv")).toContain("G10");
  await expect(manager.exports.file(job.exportId, "../x")).rejects.toThrow();
  const file = output.files.find((f) => f.name === "runs.csv")!;
  writeFileSync(join(dir, file.name), "replaced");
  await expect(manager.exports.file(job.exportId, file.fileId)).rejects.toThrow();
}, 30000);
it("retries evaluation without writes to raw data, strips action and private fields and blocks leaked credentials", async () => {
  open();
  const id = await launch(1);
  const original = manager.research.ready(id);
  const row = manager.db.one<{ decisionId: string }>("SELECT decisionId FROM decisions LIMIT 1")!;
  manager.db.write(
    `UPDATE decisions SET data=json_set(data,'$.committedAction','vote-marker','$.debug','debug-marker',
    '$.reasoning','private-marker','$.memory','memory-marker') WHERE decisionId=?`,
    row.decisionId,
  );
  const before = manager.db.all("SELECT * FROM decisions");
  vi.spyOn(manager.research, "records").mockImplementationOnce(async function* () {
    throw Error("debug-marker");
  });
  manager.research.schedule(id);
  await manager.idle();
  expect(manager.research.job(id)).toMatchObject({ status: "failed", error: "evaluation_failed" });
  expect(manager.get(id).status).toBe("completed");
  manager.research.schedule(id);
  await manager.idle();
  expect(manager.research.ready(id)).toEqual({ ...original, generatedAt: expect.any(String) });
  expect(manager.db.all("SELECT * FROM decisions")).toEqual(before);
  const input = [];
  for await (const item of manager.research.records(id, original.revision)) {
    const raw = JSON.stringify(item);
    expect(raw).not.toContain("-marker");
    input.push(recordSchema.parse(JSON.parse(raw)));
  }
  expect(await evaluate(input)).toEqual((({ generatedAt: _, ...r }) => r)(original));
  await expect(evaluate(input.slice(0, -1))).rejects.toThrow("Incomplete");
  manager.db.write(
    "UPDATE runs SET snapshot=json_set(snapshot,'$.experiment.description','secret-marker-key-921') WHERE runId=?",
    id,
  );
  expect(() => manager.exports.create({ format: "html", runIds: [id], baselineRunId: id })).toThrow("credentials");
  expect(existsSync(join(root, "exports"))).toBe(false);
});
it("invalidates queued exports, evaluation and pair data when resuming", async () => {
  open();
  const { token } = manager.prepare({ operation: "start", experiment: { ...builtins.experiments[3], seedCount: 60 } });
  const id = manager.launch({ token, acceptCharges: false }, "start").runId;
  manager.pause(id);
  await manager.idle();
  expect(manager.research.ready(id).quality.notStarted).toBe(120);
  expect(manager.research.pairs(id, { cursor: 59 }).items[0]?.reasons).toEqual(["not_generated"]);
  const job = manager.exports.create({ format: "csv", runIds: [id], baselineRunId: id });
  const pre = manager.prepare({ operation: "resume", sourceId: id });
  manager.launch({ token: pre.token, acceptCharges: false }, "resume", id);
  expect(manager.research.job(id).status).toBe("inactive");
  manager.cancel(id);
  await manager.idle();
  await manager.exports.idle();
  expect(manager.exports.get(job.exportId).status).toBe("failed");
  expect(manager.research.ready(id).quality.notStarted).toBe(120);
});
