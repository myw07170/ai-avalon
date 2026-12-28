import { cost } from "../core/experience-results";
import { randomUUID } from "node:crypto";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { z } from "zod";
import {
  applyLearning,
  defaults,
  newEntry,
  similar,
  strategy,
  capacityIssue,
  type Findings,
} from "@/lib/ai/harness/experience";
import { callProvider, extractJson, type ProviderUsage } from "@/lib/ai/client";
import type { Manager } from "./manager";
import { now } from "./database";
import { compress, decompress, digest } from "./snapshots";
import { ensure, fresh, anonymous } from "./experience";
import {
  options,
  load,
  planSteps,
  request,
  reviewInput,
  type Config,
  type Candidate,
} from "./learning-input";
import { forbidden } from "../core/snapshot";
import { InvalidConfig } from "../core/resolve";

type Job = { id: string; target: string; created: string; status: string; config: Uint8Array };
type Row = { seq: number; status: string; result: string | null; error: string | null };
type Call = {
  id: string;
  seq: number;
  status: string;
  input: number | null;
  output: number | null;
  time: string;
  elapsed: number | null;
  inputReserve: number;
  outputReserve: number;
};
type Item = { id: string; seq: number; status: string; reason: string | null; data: string };
type Active = { id: string; control: AbortController; pause: boolean; done: Promise<void> };
const submit = z.strictObject({
  token: z.uuid(),
  acceptCharges: z.boolean().default(false),
  repeat: z.boolean().default(false),
  acceptUnknown: z.boolean().default(false),
});
const decision = z.strictObject({
  ids: z.array(z.uuid()).nonempty().optional(),
  action: z.enum(["accept", "reject", "edit"]),
  value: strategy.optional(),
  revision: z.int(),
});
const continuation = z.strictObject({
  job: z.uuid(),
  operation: z.enum(["resume", "retry", "unknown"]),
  seq: z.int().nonnegative().optional(),
});
const read = (j: Job) => decompress(j.config) as Config;
function price(c: Config, i: number | null, o: number | null) {
  return cost(c.model, i, o);
}
export class Learning {
  active?: Active;
  private pending = new Map<string, { body: unknown; expires: number; hash: string }>();
  private get db() {
    return this.m.db;
  }
  constructor(private m: Manager) {
    this.db.transaction(() => {
      this.db.write(
        "UPDATE learning_jobs SET status='interrupted' WHERE status IN ('queued','running','pausing')",
      );
      this.db.write("UPDATE learning_steps SET status='unknown',error='unknown' WHERE status='sent'");
      this.db.write("UPDATE learning_calls SET status='unknown' WHERE status='sent'");
    });
  }
  private job(id: string) {
    const j = this.db.one<Job>("SELECT * FROM learning_jobs WHERE id=?", id);
    ensure(j, "Missing job");
    return j;
  }
  private rows(id: string) {
    return this.db.all<Row>("SELECT * FROM learning_steps WHERE job=? ORDER BY seq", id);
  }
  private calls(id: string) {
    return this.db.all<Call>("SELECT * FROM learning_calls WHERE job=? ORDER BY rowid", id);
  }
  private candidates(id: string) {
    return this.db
      .all<Item>("SELECT * FROM learning_candidates WHERE job=? ORDER BY seq,rowid", id)
      .map(({ data, ...r }) => ({ ...r, item: JSON.parse(data) as Candidate }));
  }
  list(archive?: string) {
    return this.db
      .all<Job>(
        "SELECT * FROM learning_jobs " +
          (archive ? "WHERE id IN (SELECT job FROM learning_sources WHERE archive=?) " : "") +
          "ORDER BY created DESC",
        ...(archive ? [archive] : []),
      )
      .map((j) => {
        const { model, options: o, steps, sources } = read(j),
          rows = this.rows(j.id);
        const learned = rows.some(
          (x) =>
            x.status === "completed" &&
            steps[x.seq]!.kind !== "review" &&
            (!archive || steps[x.seq]!.indices.some((i) => sources[i]!.archive === archive)),
        );
        return {
          id: j.id,
          status: j.status,
          learned,
          created: j.created,
          model: model.model,
          mode: o.mode,
          target: j.target,
          name: o.name,
          completed: rows.filter((x) => x.status === "completed").length,
          total: steps.length,
          games: sources.length,
          calls: this.calls(j.id).length,
        };
      });
  }
  detail(id: string) {
    const j = this.job(id),
      c = read(j),
      { base: _, ...config } = c;
    const revision =
      this.db.one<{ revision: number }>(
        "SELECT max(revision) revision FROM experience_history WHERE library=?",
        c.target,
      )?.revision ?? null;
    return {
      ...config,
      id,
      status: j.status,
      revision,
      steps: this.rows(id).map(({ seq, status, error }) => ({ ...c.steps[seq]!, seq, status, error })),
      calls: this.calls(id).map((x) => ({
        ...x,
        cost: price(c, x.input, x.output),
        phase: c.steps[x.seq]!.kind,
      })),
      candidates: this.candidates(id).map(({ item, ...r }) => ({
        ...r,
        op: item.op,
        indices: item.indices,
        partial: item.partial,
        edited: item.edited,
        feedback: item.findings
          .flatMap((f) => f.feedback)
          .filter((f) => "id" in item.op && item.op.id === f.id),
      })),
    };
  }
  private resolve(body: unknown) {
    const next = continuation.safeParse(body);
    let c: Config,
      seqs: number[] = [],
      duplicate: string | undefined,
      fingerprint = "",
      job: string | undefined;
    const excluded: { archive: string; reason: string }[] = [];
    if (next.success) {
      const q = next.data,
        j = this.job(q.job);
      job = j.id;
      c = read(j);
      this.m.libraries.get(c.target);
      ensure(
        !this.active && ["paused", "interrupted", "partial_failed", "failed"].includes(j.status),
        "Job unavailable",
      );
      const rows = this.rows(j.id);
      ensure(
        q.operation === "resume" || !rows.some((r) => r.status === "pending"),
        "Resume unfinished steps before retrying",
      );
      seqs = rows
        .filter((r) =>
          q.operation === "resume"
            ? r.status === "pending"
            : q.operation === "retry"
              ? r.status === "failed"
              : r.status === "unknown" && r.seq === q.seq,
        )
        .map((r) => r.seq);
      ensure(
        seqs.length ||
          (q.operation === "resume" && j.status === "interrupted" && rows.every((r) => r.status !== "sent")),
        "No eligible steps",
      );
      if (q.operation !== "resume")
        for (const r of rows)
          if (
            r.status === "blocked" &&
            seqs.some((i) => c.steps[i]!.indices[0] === c.steps[r.seq]!.indices[0])
          )
            seqs.push(r.seq);
    } else {
      const o = options.parse(body),
        model = this.m.catalog().models.find((m) => m.id === o.model);
      ensure(model, "Choose learning model");
      const target = o.target ? this.m.libraries.get(o.target) : undefined;
      ensure(
        target ? target.id === target.library : !o.target && o.name,
        "Select an editable library or enter a name",
      );
      const base = target
        ? { snapshot: target.snapshot, sources: target.sources, unknown: target.unknown }
        : fresh();
      const ids = this.m.library.ids(o.selection).sort(),
        gs: ReturnType<typeof load>[] = [];
      for (const id of ids) {
        try {
          gs.push(load(this.m, id, o));
        } catch (e) {
          excluded.push({
            archive: id,
            reason: e instanceof InvalidConfig ? e.message : "Invalid or incomplete archive",
          });
        }
      }
      ensure(gs.length, "No eligible games / 无可用对局。请检查解锁状态、详细记录和学习对象。");
      o.selection = { ids };
      o.name = target?.name ?? o.name;
      c = { model, options: o, target: o.target ?? "", base, sources: gs.map((g) => g.ref), steps: [] };
      try {
        planSteps(c, gs);
      } catch (e) {
        if (e instanceof InvalidConfig) throw e;
        throw new InvalidConfig("Review exceeds context or history unavailable / 复盘上下文超限或历史不完整");
      }
      seqs = c.steps.map((_, i) => i);
      fingerprint = digest([
        c.sources,
        model,
        o.mode,
        o.locale,
        o.focus,
        o.value,
        o.target ?? o.name,
        o.reference ? digest(base.snapshot) : null,
        o.context,
        o.output,
      ]);
      duplicate = this.db.one<{ id: string }>(
        "SELECT id FROM learning_jobs WHERE fingerprint=? ORDER BY created DESC",
        fingerprint,
      )?.id;
    }
    const remote = c.model.providerProfileId !== "mock";
    if (remote) this.m.provider.credentials();
    const input = seqs.reduce((n, i) => n + c.steps[i]!.tokens, 0),
      output = seqs.length * Math.min(c.options.output, c.model.maxTokens ?? Infinity);
    ensure(c.options.maxCost == null || c.model.rates, "Configure model rates");
    const prior = job ? this.calls(job) : [],
      reserved = prior.length;
    const totalInput = prior.reduce((s, r) => s + (r.input ?? r.inputReserve), input);
    const totalOutput = prior.reduce((s, r) => s + (r.output ?? r.outputReserve), output);
    const summary = {
      job,
      operation: next.success ? next.data.operation : "start",
      remote,
      model: c.model.model,
      duplicate,
      excluded,
      games: c.sources.length,
      seats: c.sources.reduce((n, s) => n + s.seats.length, 0),
      sources: c.sources,
      steps: c.steps,
      seqs,
      calls: remote ? seqs.length : 0,
      reserved,
      input,
      output,
      cost: price(c, input, output),
      currency: c.model.rates?.currency,
      overBudget:
        remote &&
        (seqs.length + reserved > c.options.maxCalls ||
          totalInput > c.options.maxInput ||
          totalOutput > c.options.maxOutput ||
          (price(c, totalInput, totalOutput) ?? 0) > (c.options.maxCost ?? Infinity)),
    };
    return { c, summary, fingerprint, hash: digest([summary, c, job && this.rows(job)]) };
  }
  estimate(body: unknown) {
    this.m.provider.assertSafe(body);
    ensure(!forbidden(body), "Unsafe input");
    const input = options.parse(body);
    return (["public", "detailed", "batch"] as const).map((mode) => {
      try {
        const { summary: s } = this.resolve({ ...input, mode });
        return {
          mode,
          games: s.games,
          seats: s.seats,
          steps: s.steps.length,
          input: s.input,
          output: s.output,
          calls: s.calls,
          cost: s.cost,
          currency: s.currency,
        };
      } catch (e) {
        return { mode, error: e instanceof InvalidConfig ? e.message : "Context limit / 上下文不足" };
      }
    });
  }
  prepare(body: unknown) {
    this.m.provider.assertSafe(body);
    ensure(!forbidden(body), "Unsafe input");
    const { summary, hash } = this.resolve(body),
      token = randomUUID();
    for (const [k, p] of this.pending)
      if (p.expires < Date.now() || this.pending.size >= 32) this.pending.delete(k);
    this.pending.set(token, { body: structuredClone(body), hash, expires: Date.now() + 600000 });
    return { token, ...summary };
  }
  launch(raw: unknown) {
    const q = submit.parse(raw),
      old = this.db.one<{ job: string }>("SELECT job FROM learning_submissions WHERE token=?", q.token);
    if (old) return { id: old.job };
    ensure(!this.active && !this.m.busy(), "Another job or run is active");
    const p = this.pending.get(q.token);
    ensure(p && p.expires > Date.now(), "Confirmation expired");
    const { summary: s, c, hash, fingerprint } = this.resolve(p.body);
    ensure(hash === p.hash, "Sources or settings changed");
    ensure(!s.remote || q.acceptCharges, "Confirm charges");
    ensure(!s.duplicate || q.repeat, "Confirm repeated learning");
    ensure(s.operation !== "unknown" || q.acceptUnknown, "Explicitly accept possible duplicate charges");
    const id = s.job ?? randomUUID();
    this.db.transaction(() => {
      if (!s.job) {
        if (!c.target) c.target = this.m.libraries.create(c.options.name!);
        this.db.write(
          "INSERT INTO learning_jobs VALUES(?,?,?,'queued',?,?)",
          id,
          fingerprint,
          now(),
          c.target,
          compress(c),
        );
        for (const src of c.sources)
          this.db.write("INSERT INTO learning_sources VALUES(?,?)", id, src.archive);
        c.steps.forEach((_, i) =>
          this.db.write("INSERT INTO learning_steps VALUES(?,?,'pending',NULL,NULL)", id, i),
        );
      } else
        for (const i of s.seqs)
          this.db.write("UPDATE learning_steps SET status='pending',error=NULL WHERE job=? AND seq=?", id, i);
      this.db.write("INSERT INTO learning_submissions VALUES(?,?)", q.token, id);
    });
    this.pending.delete(q.token);
    const a: Active = { id, control: new AbortController(), pause: false, done: Promise.resolve() };
    this.active = a;
    a.done = this.run(a, c, s.seqs)
      .catch(() => {
        this.db.write("UPDATE learning_jobs SET status='interrupted' WHERE id=?", id);
      })
      .finally(() => {
        this.active = undefined;
      });
    return { id };
  }
  control(id: string, op: "pause" | "cancel") {
    const a = this.active;
    if (a?.id === id) {
      if (op === "pause") {
        a.pause = true;
        this.db.write("UPDATE learning_jobs SET status='pausing' WHERE id=?", id);
      } else a.control.abort("cancelled");
    } else if (op === "cancel")
      this.db.write(
        "UPDATE learning_jobs SET status='cancelled' WHERE id=? AND status IN ('paused','interrupted')",
        id,
      );
    return { id };
  }
  private async run(a: Active, c: Config, seqs: number[]) {
    const {
      id,
      control: { signal },
    } = a;
    this.db.write("UPDATE learning_jobs SET status='running' WHERE id=?", id);
    // Barrier: no curator can see an incomplete set of in-flight reviewer results.
    for (const curate of [false, true]) {
      const todo = seqs.filter((i) => (c.steps[i]!.kind === "curator") === curate);
      let cursor = 0;
      const worker = async () => {
        while (cursor < todo.length) {
          await yieldTurn();
          if (signal.aborted || a.pause || cursor >= todo.length) return;
          await this.execute(id, c, todo[cursor++]!, signal);
        }
      };
      const results = await Promise.allSettled(Array.from({ length: c.options.concurrency }, worker));
      ensure(
        results.every((x) => x.status === "fulfilled"),
        "Storage error",
      );
    }
    const rows = this.rows(id),
      ok = rows.filter((x) => x.status === "completed").length;
    const status = signal.aborted
      ? String(signal.reason)
      : a.pause && rows.some((r) => r.status === "pending")
        ? "paused"
        : ok === rows.length
          ? "completed"
          : ok
            ? "partial_failed"
            : "failed";
    this.db.transaction(() => {
      this.db.write("UPDATE learning_jobs SET status=? WHERE id=?", status, id);
      if (["completed", "partial_failed"].includes(status)) {
        if (c.options.direct) this.apply(id, c, "accept");
        else this.apply(id, c, "mark", []);
      }
    });
  }
  private async execute(id: string, c: Config, i: number, signal: AbortSignal) {
    const step = c.steps[i]!,
      o = c.options,
      model = c.model,
      remote = model.providerProfileId !== "mock";
    const reviews: Findings[] = [];
    if (step.kind === "curator") {
      for (const r of this.rows(id)) {
        const s = c.steps[r.seq]!;
        if (s.kind === "review" && s.indices[0] === step.indices[0] && r.result)
          reviews.push(JSON.parse(r.result));
      }
      if (reviews.length !== c.sources[step.indices[0]!]!.seats.length) {
        this.db.write(
          "UPDATE learning_steps SET status='blocked',error='review_incomplete' WHERE job=? AND seq=?",
          id,
          i,
        );
        return;
      }
    }
    let call: string | undefined,
      received = false,
      usage: ProviderUsage | undefined;
    const started = Date.now();
    let result: Findings | Candidate[] | undefined,
      error = "invalid_source";
    try {
      const gs = step.indices.map((j) => {
        const s = c.sources[j]!,
          g = load(this.m, s.archive, o);
        ensure(g.ref.checksum === s.checksum, "Source changed");
        return g;
      });
      error = "invalid_context";
      const req = request(c, step, gs, reviews);
      this.m.provider.assertSafe(req.messages);
      ensure(!forbidden(req.messages), "Unsafe data");
      const output = Math.min(model.maxTokens ?? Infinity, o.output);
      ensure(req.tokens + output <= o.context, "Context limit");
      let raw: unknown = req.mock;
      if (remote) {
        error = "budget";
        const creds = this.m.provider.credentials();
        const callId = randomUUID();
        this.db.transaction(() => {
          const used = this.db.one<{ n: number; i: number; o: number }>(
            "SELECT count(*) n,coalesce(sum(coalesce(input,inputReserve)),0) i,coalesce(sum(coalesce(output,outputReserve)),0) o FROM learning_calls WHERE job=?",
            id,
          )!;
          const input = used.i + req.tokens,
            total = used.o + output;
          ensure(
            used.n < o.maxCalls &&
              input <= o.maxInput &&
              total <= o.maxOutput &&
              (price(c, input, total) ?? 0) <= (o.maxCost ?? Infinity),
            "Budget",
          );
          this.db.write(
            "INSERT INTO learning_calls VALUES(?,?,?,?,'sent',?,?,NULL,NULL,NULL)",
            callId,
            id,
            i,
            now(),
            req.tokens,
            output,
          );
          this.db.write("UPDATE learning_steps SET status='sent' WHERE job=? AND seq=?", id, i);
        });
        call = callId;
        error = "provider";
        const response = await callProvider(
          {
            ...creds,
            provider: "qwen",
            model: model.model,
            temperature: model.temperature,
            maxTokens: output,
            timeoutMs: model.timeoutMs,
            signal,
            extraBody: {
              enable_thinking: model.enableThinking ?? false,
              ...(model.enableThinking && model.thinkingBudget
                ? { thinking_budget: model.thinkingBudget }
                : {}),
            },
            onUsage: (u) => {
              usage = u;
            },
            fetchFn: async (url, init) => {
              const r = await (this.m.transport ?? fetch)(url, { ...init, redirect: "error" });
              const bytes = await r.arrayBuffer();
              received = true;
              return new Response(bytes.byteLength ? bytes : null, { status: r.status });
            },
          },
          req.messages,
        );
        raw = extractJson(response);
      }
      error = "invalid_output";
      this.m.provider.assertSafe(raw);
      ensure(!forbidden(raw), "Unsafe response");
      result = req.parse(raw);
    } catch {
      /* Store only categorical errors, never provider text. */
    }
    const status = result ? "completed" : call && !received ? "unknown" : "failed";
    this.db.transaction(() => {
      if (call)
        this.db.write(
          "UPDATE learning_calls SET status=?,input=?,output=?,elapsed=? WHERE id=?",
          status,
          usage?.input ?? null,
          usage?.output ?? null,
          Date.now() - started,
          call,
        );
      this.db.write(
        "UPDATE learning_steps SET status=?,error=?,result=? WHERE job=? AND seq=?",
        status,
        result ? null : status === "unknown" ? status : error,
        result && !Array.isArray(result) ? JSON.stringify(result) : null,
        id,
        i,
      );
      if (Array.isArray(result))
        for (const candidate of result)
          this.db.write(
            "INSERT INTO learning_candidates VALUES(?,?,?,'pending',?,NULL)",
            randomUUID(),
            id,
            i,
            JSON.stringify(candidate),
          );
    });
  }
  review(id: string, body: unknown) {
    const q = decision.parse(body),
      job = this.job(id),
      c = read(job);
    ensure(["completed", "partial_failed"].includes(job.status), "Job unavailable");
    this.m.provider.assertSafe(q);
    return this.db.transaction(() => {
      const pending = this.candidates(id).filter(
        (r) => r.status === "pending" && (!q.ids || q.ids.includes(r.id)),
      );
      if (!pending.length) return { id };
      ensure(this.m.libraries.get(c.target).snapshot.revision === q.revision, "Library changed");
      if (q.action === "edit") {
        const row = pending[0]!;
        ensure(
          pending.length === 1 &&
            q.value &&
            "value" in row.item.op &&
            q.value.category === row.item.op.value.category,
          "Invalid edit",
        );
        anonymous(q.value);
        row.item.op.value = q.value;
        row.item.edited = true;
        this.db.write("UPDATE learning_candidates SET data=? WHERE id=?", JSON.stringify(row.item), row.id);
      } else this.apply(id, c, q.action, q.ids);
      return { id };
    });
  }
  private apply(id: string, c: Config, action: "accept" | "reject" | "mark", ids?: string[]) {
    const lib = this.m.libraries.get(c.target);
    ensure(lib.id === lib.library, "Read only");
    const items = this.candidates(id);
    let changed = false;
    let cached: { id: string; input: ReturnType<typeof reviewInput> } | undefined;
    for (const r of items) {
      if (r.status !== "pending" || (ids && !ids.includes(r.id))) continue;
      const { op, findings, indices, partial } = r.item;
      let reason: string | null = null,
        entryId: string | undefined;
      if (action === "accept") {
        if (c.options.mode === "detailed") {
          const src = c.sources[indices[0]!]!;
          if (cached?.id !== src.archive) {
            const g = load(this.m, src.archive, c.options);
            ensure(src.checksum === g.ref.checksum, "Source changed");
            cached = { id: src.archive, input: reviewInput(g, c) };
          }
          const input = cached.input;
          const filtered = findings.map((f) => ({
            ...f,
            feedback: f.feedback.filter((x) => "id" in op && op.id === x.id),
          }));
          const recorded = lib.sources.filter((x) => x.archive === src.archive).flatMap((x) => x.entries);
          const change = applyLearning(
            lib.snapshot,
            input,
            filtered,
            { operations: op.op === "EVIDENCE" ? [] : [op] },
            partial,
            defaults,
            { changes: [], skipped: [] },
            recorded,
          );
          entryId =
            op.op === "EVIDENCE" && !recorded.includes(op.id) && change.evidence.includes(op.id)
              ? op.id
              : change.summary.changes[0]?.id;
          if (entryId && op.op === "MERGE")
            for (const x of lib.sources)
              if (x.entries.includes(op.removeId) && !x.entries.includes(entryId)) x.entries.push(entryId);
          if (entryId) lib.snapshot = change.library;
          else reason = change.summary.skipped[0] ?? "CONFLICT";
        } else if (op.op === "ADD") {
          const e = newEntry(op.value, "AI", c.options.locale);
          if (lib.snapshot.entries.some((x) => x.category === e.category && similar(e, x)))
            reason = "DUPLICATE";
          else if (capacityIssue([...lib.snapshot.entries, e])) reason = "FULL";
          else {
            lib.snapshot.entries.push(e);
            entryId = e.id;
          }
        }
      }
      r.status = action === "reject" ? "rejected" : reason ? "skipped" : "accepted";
      this.db.write("UPDATE learning_candidates SET status=?,reason=? WHERE id=?", r.status, reason, r.id);
      if (entryId) {
        if (r.item.edited) {
          const e = lib.snapshot.entries.find((x) => x.id === entryId);
          if (e) {
            e.locked = true;
            e.updatedBy = "USER";
          }
        }
        changed = true;
        for (const j of indices) {
          const src = c.sources[j]!;
          let link = lib.sources.find((x) => x.archive === src.archive && x.job === id);
          if (!link) {
            link = { ...this.link(src, id, c), pending: true };
            lib.sources.push(link);
          }
          link.entries.push(entryId);
        }
      }
    }
    for (const r of this.rows(id)) {
      const step = c.steps[r.seq]!;
      if (
        step.kind === "review" ||
        r.status !== "completed" ||
        items.some((x) => x.seq === r.seq && x.status === "pending")
      )
        continue;
      for (const j of step.indices) {
        const src = c.sources[j]!;
        const linked = lib.sources.find((x) => x.archive === src.archive && x.job === id);
        if (linked?.pending) {
          delete linked.pending;
          changed = true;
        } else if (!linked) {
          changed = true;
          lib.sources.push(this.link(src, id, c));
        }
      }
    }
    if (changed) this.m.libraries.save(c.target, lib, "learning " + id);
  }
  private link(s: Config["sources"][number], job: string, c: Config) {
    const { archive, run, game, seed, opening } = s;
    return {
      archive,
      run,
      game,
      seed,
      opening,
      job,
      model: c.model.model,
      mode: c.options.mode,
      entries: [] as string[],
    };
  }
}
