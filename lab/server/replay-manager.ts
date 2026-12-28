import {bind,persist,replayTest} from "./frozen";
import { randomUUID } from "node:crypto";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { z } from "zod";
import { buildMemoryContext } from "@/lib/ai/harness/memory-context";
import { PROMPT_COPY } from "@/lib/ai/prompt-copy";
import { assertLegal } from "@/lib/game";
import {
  experiment,
  filters,
  matches,
  type ReplayRunSnapshotV1,
  type ReplaySampleV1,
  type ReplayExperimentV1,
  type Evidence,
} from "../core/replay";
import { adapters } from "../core/scenarios";
import {
  evaluateReplay,
  resource,
  scores,
  type ReplayEvaluationV1,
  type Study,
  type Trial,
  type Step,
} from "../core/replay-evaluation";
import { compare, resolveGroup, InvalidConfig, type ResolvedGroup } from "../core/resolve";
import { resolvePrompt } from "../core/policy";
import { forbidden } from "../core/snapshot";
import type { Catalog } from "../core/presets";
import type { LlmCall } from "../core/records";
import {
  configure,
  estimateContext,
  ReplayError,
  runReplay,
  type Context,
  type Saved,
  type Execution,
} from "../runner/replay";
import { ProviderQueue, type Connection } from "../runner/remote";
import { Datasets, observation, sampleRows, sourceHarness } from "./replay-data";
import { digest, compress, decompress } from "./snapshots";
import type { Manager } from "./manager";
import type { providerContext } from "./providers";
import { now } from "./database";

type Source = ReturnType<Datasets["source"]>;
type Run = {
  id: string;
  dataset: string;
  status: string;
  created: string;
  elapsed: number;
  reserved: number;
  revision: number;
  reason: string | null;
};
type Task = { key: string; arm: number; rep: number; status: string; data: string | null };
type Active = {
  id: string;
  pause: boolean;
  controller: AbortController;
  done: Promise<void>;
  elapsed: () => number;
};
const prepare = z.union([
  z.strictObject({ experiment }),
  z.strictObject({ operation: z.enum(["rerun", "resume"]), sourceId: z.uuid() }),
]);
const json = JSON.stringify;
function check(x: unknown, msg: string): asserts x {
  if (!x) throw new InvalidConfig(msg);
}
const counters = (s: ReplaySampleV1, e: ReplayExperimentV1) => e.repeats[s.scenario] ?? 1;
function context(
  { frames, source, inputs }: Source,
  s: ReplaySampleV1,
  g: ResolvedGroup,
  mode: ReplayExperimentV1["mode"],
): Context {
  const f = frames[s.index]!;
  check(f.decision.decisionId === s.decisionId, "Decision mismatch");
  const req = configure({ ...structuredClone(inputs[s.decisionId]!), maxRetries: 0 }, g);
  const history: Context["history"] = [];
  if (g.harness.memory.strategy !== "none") {
    if (mode === "frozen") {
      const saved = source.private[s.decisionId];
      check(
        saved && same(sourceHarness(source, s.index).memory, g.harness.memory),
        "Incompatible memory / 记忆不兼容",
      );
      const state = saved.before;
      // Automatic mission cards have a before-state but no original AI request context.
      req.memory = structuredClone(
        saved.context ??
          buildMemoryContext(
            req.view.selfId,
            g.harness.memory,
            PROMPT_COPY[req.locale],
            state.recent,
            state.beliefs,
            undefined,
            state.reflection
              ? {
                  context: state.reflection,
                  priority: req.view.proposedTeam ?? [],
                  trace: {
                    ...state.reflection,
                    missions: req.view.missionHistory.length,
                    proposals: req.view.proposalHistory.length,
                    changedPlayers: 0,
                    predictionMade: false,
                    predictionStatus: "none",
                  },
                }
              : undefined,
          ).memory,
      );
    } else
      for (const old of frames.slice(0, s.index)) {
        const d = old.decision;
        if (d.playerId !== req.view.selfId || d.auto || d.rescued || d.fallback) continue;
        history.push({
          req: configure({ ...observation(old, s.locale), maxRetries: 0 }, g),
          action: structuredClone(d.committedAction!),
        });
      }
  }
  return { req, history, scenario: s.scenario, question: structuredClone(s.question) };
}
function evidence(src: Source, s: ReplaySampleV1): Evidence {
  const f = src.frames[s.index]!,
    a = src.source.archive.review;
  if (s.kind === "VOTE") {
    const event = a.timeline.slice(f.base.log.length).find((x) => x.event.kind === "VOTE_RESOLVED")?.event;
    if (event?.kind === "VOTE_RESOLVED") return { votes: { ...event.votes }, approved: event.approved };
  } else {
    const m = a.selected?.result?.missionHistory.find((m) => m.missionIndex === f.base.missionIndex);
    if (m) return { failCount: m.failCount, succeeded: m.succeeded };
  }
  throw new ReplayError("no_evidence");
}
const defaultExperiment = (dataset: string): ReplayExperimentV1 =>
  experiment.parse({
    name: "Offline Replay",
    dataset,
    filter: { strata: "scenario", limit: 16 },
    groups: ["baseline-v1", "context-v1"].map((harnessPresetId) => ({
      harnessPresetId,
      modelPresetId: "mock-v1",
    })),
    mode: "frozen",
    executionMode: "mock",
    concurrency: 2,
    requestConcurrency: 2,
    maxApiCalls: 100,
  });
export class ReplayManager {
  readonly sets: Datasets;
  active?: Active;
  private pending = new Map<string, { input: z.infer<typeof prepare>; hash: string; expires: number }>();
  private get db() {
    return this.m.db;
  }
  constructor(
    private m: Manager,
    private build: string,
    private git: () => string | null,
    private catalog: () => Catalog,
    private provider: ReturnType<typeof providerContext>,
    private transport: Connection["transport"],
    private busy: () => boolean,
  ) {
    this.sets = new Datasets(m, provider.assertSafe);
    this.db.transaction(() => {
      this.db.write(
        "UPDATE replay_runs SET status=CASE WHEN reason='user_cancelled' THEN 'cancelled' ELSE 'interrupted' END,revision=revision+1 WHERE status IN ('pausing','running')",
      );
      this.db.write("UPDATE replay_steps SET status='interrupted' WHERE status='running'");
      this.db.write(
        "UPDATE replay_calls SET data=json_set(data,'$.status','interrupted','$.uncertain',json('true')) WHERE json_extract(data,'$.status')='running'",
      );
    });
  }
  close() {
    this.sets.close();
    this.active?.controller.abort("interrupted");
  }
  presets() {
    const list = this.db
      .all<{ id: string; version: number; data: string }>("SELECT * FROM replay_presets")
      .map(({ id, version, data }) => ({ id, version, experiment: experiment.parse(JSON.parse(data)) }));
    return {
      list,
      defaults: defaultExperiment(
        this.sets.list().find((x) => x.frozen && !x.hidden)?.id ?? "00000000-0000-0000-0000-000000000000",
      ),
    };
  }
  preset(raw: unknown) {
    const q = z.strictObject({ experiment, id: z.uuid().optional(), version: z.int().optional() }).parse(raw);
    const id = q.id ?? randomUUID(),
      data = json(q.experiment);
    if (q.id)
      check(
        this.db.write(
          "UPDATE replay_presets SET data=?,version=version+1 WHERE id=? AND version=?",
          data,
          id,
          q.version ?? 0,
        ),
        "Preset changed / 预设已更改",
      );
    else this.db.write("INSERT INTO replay_presets VALUES(?,1,?)", id, data);
    return { id };
  }
  list() {
    return this.db.all<Run & { name: string }>(
      "SELECT r.id,r.dataset,r.status,r.created,r.elapsed,r.reserved,r.revision,r.reason,d.name FROM replay_runs r JOIN replay_sets d ON d.id=r.dataset ORDER BY r.created DESC",
    );
  }
  private row(id: string) {
    const row = this.db.one<Run & { snapshot: Uint8Array }>(
      "SELECT id,status,dataset,created,elapsed,reserved,revision,reason,snapshot FROM replay_runs WHERE id=?",
      id,
    );
    check(row, "Unknown replay / 未找到回放");
    return { ...row, snapshot: decompress(row.snapshot) as ReplayRunSnapshotV1 };
  }
  private resolve(input: z.infer<typeof prepare>) {
    const old = "operation" in input ? this.row(input.sourceId) : undefined;
    const resume = "operation" in input && input.operation === "resume";
    const e = "experiment" in input ? input.experiment : old!.snapshot.experiment;
    const d = this.sets.get(e.dataset),
      remote = e.executionMode === "remote";
    check(d.frozen && (!old || old.snapshot.datasetHash === d.hash), "Freeze a dataset / 请先冻结数据集");
    if (resume)
      check(
        ["paused", "interrupted"].includes(old!.status) && old!.snapshot.build === this.build,
        "Resume unavailable. Run again / 无法续跑，请重新运行",
      );
    const groups =
      old?.snapshot.groups ??
      e.groups.map((g, i) => {
        const group = resolveGroup(this.catalog(), g, "Group " + (i + 1));
        group.harness.prompt = resolvePrompt(group.harness.prompt);
        const model = group.model;
        if (model.providerProfileId === "qwen-plan") {
          model.enableThinking ??= false;
          if (!model.enableThinking) model.thinkingBudget = null;
        }
        return group;
      });
    if (remote) {
      check(
        groups.every((g) => g.provider.provider === "qwen"),
        "Select remote models / 请使用远程模型",
      );
      this.provider.credentials();
    }
    if (e.mode === "frozen")
      check(
        groups.every(
          (g) =>
            (g.harness.memory.strategy === "none" && groups[0]!.harness.memory.strategy === "none") ||
            same(g.harness.memory, groups[0]!.harness.memory),
        ),
        "Incompatible memory. Choose Reconstructed / 记忆不兼容，请选择重建模式",
      );
    const all = this.sets.rows(d.id);
    const cache = this.cache(d.id);
    const exclusions: Record<string, number> = {};
    const previous = new Map(all.map((s) => [s.key, s]));
    const eligible = old
      ? old.snapshot.keys.map((k) => previous.get(k)!)
      : all
          .filter((s) => matches(s, e.filter))
          .sort((a, b) => a.archiveId.localeCompare(b.archiveId))
          .filter((s) => {
            const needs = e.mode === "frozen" && groups[0]!.harness.memory.strategy !== "none";
            if (!needs) return true;
            const { source } = cache(s.archiveId);
            const why =
              needs && !s.private
                ? "no_private"
                : needs && !same(sourceHarness(source, s.index).memory, groups[0]!.harness.memory)
                  ? "incompatible"
                  : null;
            if (why) exclusions[why] = (exclusions[why] ?? 0) + 1;
            return !why;
          });
    const selected = old
      ? eligible
      : sampleRows(
          eligible.map((sample) => ({ sample })),
          e.filter,
        ).map((x) => x.sample);
    check(
      selected.length,
      "No compatible samples. Check filters and private state / 无兼容样本，请检查筛选与私人状态",
    );
    const testing=groups.some(g=>g.harness.experience.use)?[...new Set(selected.map(s=>s.archiveId))].map(k=>replayTest(cache(k).source.archive)):[];
    const pools=groups.map(g=>bind(this.m.libraries,g,testing,e.independentTest));
    const snapshot: ReplayRunSnapshotV1 = resume
      ? old!.snapshot
      : {
          version: 1,
          experienceSnapshot: null,
          experiment: e,
          groups,
          datasetHash: d.hash,
          datasetVersion: d.version,
          keys: selected.map((x) => x.key),
          build: this.build,
          git: this.git(),
          rng: "mulberry32/replay-v1",
          protocol: "probe-v1",
          reconstruction: "fixed-action-v1",
          adapter: 1,
          evaluation: 1,
          sourceId: old?.id,
          exclusions: old?.snapshot.exclusions ?? exclusions,
          extraction: d.summary,
        };
    check(!forbidden(snapshot), "Unsafe settings");
    this.provider.assertSafe(snapshot);
    const stats = {
      samples: selected.length,
      tasks: 0,
      expectedCalls: 0,
      tests: 0,
      beliefPairs: 0,
      deterministic: 0,
      rebuild: 0,
      estimatedInput: 0,
      maxCalls: 0,
      reserved: resume ? old!.reserved : 0,
      uncertain: 0,
    };
    const done = new Set<string>();
    if (resume) {
      for (const t of this.db.all<Task>(
        "SELECT * FROM replay_tasks WHERE run=? AND status!='planned'",
        old!.id,
      ))
        done.add([t.key, t.arm, t.rep].join());
      stats.uncertain = this.steps(old!.id)
        .flatMap((s) => s.calls)
        .filter((c) => c.uncertain).length;
    }
    // Estimate over a bounded deterministic subset per scenario; count actual requests for every sample.
    const estimateGroups = new Map<string, { n: number; observed: number; tokens: number }>();
    for (const s of [...selected].sort((a, b) => a.archiveId.localeCompare(b.archiveId)))
      groups.forEach((g, arm) => {
        const src = cache(s.archiveId),
          c = context(src, s, g, e.mode);
        const belief = adapters[s.scenario].paired;
        const stratum = s.scenario + "." + arm;
        const summary = estimateGroups.get(stratum) ?? { n: 0, observed: 0, tokens: 0 };
        estimateGroups.set(stratum, summary);
        const tokens =
          summary.observed < 12 ? estimateContext(c, g, belief ? evidence(src, s) : undefined,pools[arm],s.key) : undefined;
        let built = false;
        for (let i = 0; i < counters(s, e); i++) {
          if (done.has([s.key, arm, i].join())) continue;
          const state = resume ? this.saved(old!.id, s.key, arm, i, e.rebuildEach) : undefined;
          const n =
            e.mode === "reconstructed" && (!built || e.rebuildEach)
              ? Math.max(0, c.history.length - (state?.entries.length ?? 0))
              : 0;
          if (!c.history.length && e.mode === "reconstructed" && (!built || e.rebuildEach))
            stats.deterministic++;
          built = true;
          const tests = belief && !state?.pre ? 2 : 1;
          stats.tasks++;
          stats.tests += tests;
          stats.rebuild += n;
          if (belief) stats.beliefPairs++;
          summary.n++;
          if (tokens) {
            summary.observed++;
            summary.tokens += tokens.test + (n ? tokens.history : 0);
          }
          if (remote) {
            stats.expectedCalls += tests + n;
            stats.maxCalls += (tests + n) * (g.model.maxRetries + 1);
          }
        }
      });
    for (const { n, observed, tokens } of estimateGroups.values())
      if (observed) stats.estimatedInput += Math.round((tokens * n) / observed);
    check(!remote || stats.reserved < e.maxApiCalls, "Budget exhausted / 请求预算已耗尽");
    return {
      snapshot,
      stats,
      selected,
      revision: resume ? old!.revision : 0,
      diffs: groups.map((g) => compare(groups[e.baseline]!, g, [])),
    };
  }
  private cache(dataset: string) {
    const sources = new Map<string, Source>();
    return (a: string) => {
      if (!sources.has(a)) {
        if (sources.size >= 16) sources.delete(sources.keys().next().value!);
        sources.set(a, this.sets.source(dataset, a));
      }
      return sources.get(a)!;
    };
  }
  prepare(raw: unknown) {
    const input = prepare.parse(raw);
    const { selected: _, ...summary } = this.resolve(input);
    const token = randomUUID();
    for (const [k, p] of this.pending)
      if (p.expires < Date.now() || this.pending.size >= 32) this.pending.delete(k);
    this.pending.set(token, { input, expires: Date.now() + 600000, hash: digest(summary) });
    return { token, ...summary };
  }
  launch(raw: unknown) {
    const { token, acceptCharges } = z
      .strictObject({ token: z.uuid(), acceptCharges: z.boolean() })
      .parse(raw);
    const previous = this.db.one<{ run: string }>("SELECT run FROM replay_submissions WHERE token=?", token);
    if (previous) return { id: previous.run };
    check(!this.active && !this.busy(), "Another run is active / 已有实验运行中");
    const p = this.pending.get(token);
    check(p && p.expires > Date.now(), "Confirmation expired / 确认已过期");
    const { selected, ...summary } = this.resolve(p.input);
    check(p.hash === digest(summary), "Configuration changed / 配置已变化");
    const { snapshot: s } = summary,
      e = s.experiment;
    const remote = e.executionMode === "remote";
    check(!remote || acceptCharges, "Confirm charges / 请确认费用");
    const connection = remote
      ? { ...this.provider.credentials(), transport: this.transport, assertSafe: this.provider.assertSafe }
      : undefined;
    const resume = "operation" in p.input && p.input.operation === "resume";
    const id = resume && "sourceId" in p.input ? p.input.sourceId : randomUUID();
    this.db.transaction(() => {
      persist(this.m.libraries,s.groups);
      if (!resume) {
        this.db.write(
          "INSERT INTO replay_runs(id,dataset,status,created,snapshot) VALUES(?,?,'running',?,?)",
          id,
          e.dataset,
          now(),
          compress(s),
        );
        for (const x of selected)
          for (let i = 0; i < counters(x, e); i++)
            s.groups.forEach((_, arm) =>
              this.db.write("INSERT INTO replay_tasks VALUES(?,?,?,?,'planned',NULL)", id, x.key, arm, i),
            );
      } else
        this.db.write(
          "UPDATE replay_runs SET status='running',reason=NULL,revision=revision+1,evaluation=NULL WHERE id=?",
          id,
        );
      this.db.write("INSERT INTO replay_submissions VALUES(?,?)", token, id);
      this.event(id, resume ? "resumed" : "started");
    });
    this.pending.delete(token);
    const start = performance.now(),
      base = this.row(id).elapsed;
    const a: Active = {
      id,
      controller: new AbortController(),
      pause: false,
      done: Promise.resolve(),
      elapsed: () => base + Math.round(performance.now() - start),
    };
    this.active = a;
    a.done = this.execute(a, s, selected, connection).finally(() => {
      this.active = undefined;
    });
    return { id };
  }
  private event(id: string, msg: string) {
    this.db.write("INSERT INTO replay_events VALUES(?,?,?)", id, now(), msg);
  }
  private saved(id: string, key: string, arm: number, rep: number, each: boolean): Saved {
    const read = (i: number) =>
      this.db.one<{ data: Uint8Array }>(
        "SELECT data FROM replay_checkpoints WHERE run=? AND key=? AND arm=? AND rep=?",
        id,
        key,
        arm,
        i,
      );
    const row = read(rep);
    if (row) return decompress(row.data) as Saved;
    const first = rep && !each ? read(0) : null;
    if (!first) return { entries: [] };
    const { entries, failed } = decompress(first.data) as Saved;
    return { entries, failed };
  }
  private async execute(
    a: Active,
    s: ReplayRunSnapshotV1,
    selected: ReplaySampleV1[],
    connection?: Connection,
  ) {
    const db = this.db,
      { id, controller } = a,
      { signal } = controller;
    const cfg = s.experiment,
      queue = new ProviderQueue(cfg.requestConcurrency),
      cache = this.cache(cfg.dataset);
    const stop = (reason: string) => controller.abort(reason);
    const sink: Execution["sink"] = {
      reserve: (d, c) =>
        db.transaction(() => {
          if (
            signal.aborted ||
            !db.write(
              "UPDATE replay_runs SET reserved=reserved+1,elapsed=? WHERE id=? AND status IN ('running','pausing') AND reserved<?",
              a.elapsed(),
              id,
              cfg.maxApiCalls,
            )
          )
            return false;
          db.write("INSERT INTO replay_calls VALUES(?,?,?)", c.callId, d.decisionId, json(c));
          return true;
        }),
      finish: (c) => {
        db.write("UPDATE replay_calls SET data=? WHERE id=?", json(c), c.callId);
      },
      parsed: (step, i, status) => {
        db.write(
          "UPDATE replay_calls SET data=json_set(data,'$.parseStatus',?) WHERE step=? AND json_extract(data,'$.attemptIndex')=?",
          status,
          step,
          i,
        );
      },
    };
    const pools=s.groups.map(g=>bind(this.m.libraries,g,[]));
    const jobs = selected.flatMap((x) => s.groups.map((group, arm) => ({ x, arm, group }))).values();
    async function idle() {
      await yieldTurn();
      return signal.aborted || a.pause;
    }
    const worker = async () => {
      for (const { x, arm, group } of jobs) {
        const key = x.key;
        for (let rep = 0; rep < counters(x, cfg); rep++) {
          if (await idle()) return;
          const ref = [id, key, arm, rep];
          if (
            !db.one(
              "SELECT 1 FROM replay_tasks WHERE run=? AND key=? AND arm=? AND rep=? AND status='planned'",
              ...ref,
            )
          )
            continue;
          const src = cache(x.archiveId);
          const state = this.saved(id, key, arm, rep, cfg.rebuildEach);
          const seed = (phase: string, n: number) =>
            parseInt(digest([cfg.filter.seed, key, phase, n]).slice(0, 8), 16);
          const env: Execution = {
            group,pool:pools[arm],key,
            observe:(step,u)=>db.write("INSERT OR REPLACE INTO experience_uses VALUES(?,?,?,?)",step,id,u.snapshot,json(u)),
            queue,
            signal,
            connection,
            sink,
            stop,
            seed: seed("memory", cfg.rebuildEach ? rep : 0),
            save: (saved) => {
              db.write(
                "INSERT OR REPLACE INTO replay_checkpoints VALUES(?,?,?,?,?)",
                ...ref,
                compress(saved),
              );
            },
            step: (step, phase, profile) => {
              db.write(
                "INSERT INTO replay_steps VALUES(?,?,?,?,?,?,?,NULL,'running')",
                step,
                ...ref,
                phase,
                json(profile),
              );
            },
            finish: (step, status, ms) => {
              db.write("UPDATE replay_steps SET elapsed=?,status=? WHERE id=?", ms, status, step);
            },
          };
          let data: Pick<Trial, "result" | "error">;
          try {
            const result = await runReplay(
              env,
              context(src, x, group, cfg.mode),
              state,
              cfg.mode === "reconstructed",
              seed("test", rep),
              () => evidence(src, x),
              (action) => assertLegal(src.frames[x.index]!.base, action),
            );
            data = { result: { ...result, ...(result.speech ? { speechHash: digest(result.speech) } : {}) } };
          } catch (err) {
            if (signal.aborted) return;
            if (!(err instanceof ReplayError)) throw err;
            data = { error: err.message };
          }
          db.transaction(() => {
            db.write(
              "UPDATE replay_tasks SET status=?,data=? WHERE run=? AND key=? AND arm=? AND rep=?",
              data.error ? "failed" : "completed",
              json(data),
              ...ref,
            );
            db.write("UPDATE replay_runs SET elapsed=? WHERE id=?", a.elapsed(), id);
            if (data.error) this.event(id, data.error);
            if (rep || cfg.rebuildEach || counters(x, cfg) === 1)
              db.write("DELETE FROM replay_checkpoints WHERE run=? AND key=? AND arm=? AND rep=?", ...ref);
          });
        }
      }
    };
    await Promise.allSettled(
      Array.from({ length: cfg.concurrency }, () => worker().catch(() => stop("execution_error"))),
    );
    const pending = db.one("SELECT 1 FROM replay_tasks WHERE run=? AND status='planned'", id);
    const status = signal.aborted
      ? signal.reason === "interrupted"
        ? "interrupted"
        : signal.reason === "user_cancelled"
          ? "cancelled"
          : "failed"
      : pending
        ? "paused"
        : "completed";
    db.transaction(() => {
      db.write(
        "UPDATE replay_runs SET status=?,reason=?,elapsed=?,revision=revision+1 WHERE id=?",
        status,
        signal.reason ?? null,
        a.elapsed(),
        id,
      );
      this.event(id, status);
      if (!["paused", "interrupted"].includes(status))
        db.write("DELETE FROM replay_checkpoints WHERE run=?", id);
    });
  }
  control(id: string, op: "pause" | "cancel") {
    const a = this.active;
    if (a?.id === id) {
      if (op === "pause") {
        a.pause = true;
        this.db.write("UPDATE replay_runs SET status='pausing' WHERE id=?", id);
      } else {
        this.db.write("UPDATE replay_runs SET reason='user_cancelled' WHERE id=?", id);
        a.controller.abort("user_cancelled");
      }
    } else if (
      op === "cancel" &&
      this.db.write(
        "UPDATE replay_runs SET status='cancelled',revision=revision+1,reason='user_cancelled' WHERE id=? AND status IN ('interrupted','paused')",
        id,
      )
    )
      this.db.write("DELETE FROM replay_checkpoints WHERE run=?", id);
    return { id };
  }
  progress(id: string) {
    const row = this.row(id);
    const { snapshot, ...run } = row;
    const elapsed = this.active?.id === id ? this.active.elapsed() : row.elapsed;
    const counts = this.db.one<{ total: number; finished: number; failed: number }>(
      "SELECT count(*) total,sum(status!='planned') finished,sum(status='failed') failed FROM replay_tasks WHERE run=?",
      id,
    )!;
    const phases = this.db.all<{ phase: string; n: number }>(
      "SELECT phase,count(*) n FROM replay_steps WHERE run=? GROUP BY phase",
      id,
    );
    const events = this.db.all<{ time: string; message: string }>(
      "SELECT time,message FROM replay_events WHERE run=? ORDER BY rowid DESC LIMIT 10",
      id,
    );
    return {
      ...run,
      elapsed,
      ...counts,
      phases,
      events,
      name: snapshot.experiment.name,
      budget: snapshot.experiment.maxApiCalls,
    };
  }
  private steps(id: string): Step[] {
    const calls = new Map<string, LlmCall[]>();
    for (const r of this.db.all<{ step: string; data: string }>(
      "SELECT c.* FROM replay_calls c JOIN replay_steps s ON s.id=c.step WHERE s.run=? ORDER BY c.rowid",
      id,
    )) {
      if (!calls.has(r.step)) calls.set(r.step, []);
      calls.get(r.step)!.push(JSON.parse(r.data));
    }
    return this.db
      .all<
        Omit<Step, "profile"> & { profile: string }
      >("SELECT id,key,arm,rep,phase,elapsed,status,profile FROM replay_steps WHERE run=? ORDER BY rowid", id)
      .map((r) => {
        const data=this.db.one<{data:string}>("SELECT data FROM experience_uses WHERE id=?",r.id)?.data;
        const u=data?JSON.parse(data):undefined;
        return { ...r, profile: JSON.parse(r.profile), calls: calls.get(r.id) ?? [],...(u&&{experience:{eligible:u.eligible.length,injected:u.injected.length,used:u.used.length,declared:u.declared,tokens:u.tokens,systemTokens:u.systemTokens}}) }
      });
  }
  study(id: string): Study {
    const { snapshot, status } = this.row(id);
    check(!["running", "pausing"].includes(status), "Run still active / 运行中");
    const meta = new Map(this.sets.rows(snapshot.experiment.dataset).map((s) => [s.key, s]));
    const trials = this.db
      .all<Task>("SELECT * FROM replay_tasks WHERE run=? ORDER BY rowid", id)
      .map(({ key, arm, rep, status, data }) => {
        const { archiveId, scenario, key: _key, private: _hasPrivate, ...source } = meta.get(key)!;
        return {
          key,
          arm,
          rep,
          status,
          scenario,
          archiveId,
          source,
          answer: this.sets.answer(snapshot.experiment.dataset, key),
          ...JSON.parse(data ?? "{}"),
        } as Trial;
      });
    return { run: id, snapshot, status, trials, steps: this.steps(id) };
  }
  results(id: string) {
    const { snapshot } = this.row(id);
    const cached = this.db.one<{ evaluation: Uint8Array | null }>(
      "SELECT evaluation FROM replay_runs WHERE id=?",
      id,
    )!.evaluation;
    const evaluation = cached ? (decompress(cached) as ReplayEvaluationV1) : evaluateReplay(this.study(id));
    if (!cached) this.db.write("UPDATE replay_runs SET evaluation=? WHERE id=?", compress(evaluation), id);
    return { evaluation, snapshot };
  }
  inspect(id: string, raw: unknown) {
    const q = z
      .strictObject({ filter: filters, page: z.int().nonnegative(), error: z.boolean().default(false) })
      .parse(raw);
    const { snapshot, trials, steps } = this.study(id);
    const meta = new Map(this.sets.rows(snapshot.experiment.dataset).map((x) => [x.key, x]));
    const failed = new Set(trials.filter((t) => !t.result).map((t) => t.key));
    const selected = sampleRows(
      snapshot.keys.filter((k) => !q.error || failed.has(k)).map((k) => ({ sample: meta.get(k)! })),
      q.filter,
    );
    return {
      total: selected.length,
      items: selected.slice(q.page * 5, q.page * 5 + 5).map(({ sample }) => {
        const linked = !!this.db.one("SELECT 1 FROM game_library WHERE archiveId=?", sample.archiveId);
        const rows = trials
          .filter((t) => t.key === sample.key)
          .map((t) => {
            const own = steps.filter((s) => s.key === t.key && s.arm === t.arm && s.rep === t.rep);
            return { ...t, scores: scores(t), steps: own.map(x=>({...x,use:JSON.parse(this.db.one<{data:string}>("SELECT data FROM experience_uses WHERE id=?",x.id)?.data??"null")})), resource: resource(own) };
          });
        return { sample, linked, rows };
      }),
    };
  }
}
