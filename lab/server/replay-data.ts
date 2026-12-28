import { randomUUID } from "node:crypto";
import { setImmediate as yieldTurn } from "node:timers/promises";
import { isDeepStrictEqual as same } from "node:util";
import { z } from "zod";
import { getLegalActions, toPlayerView, type AiDecisionKind } from "@/lib/game";
import { decisionKindOf } from "@/lib/ai/orchestrator";
import { gameArchiveSchema } from "../core/archive";
import { snapshotSchema, forbidden } from "../core/snapshot";
import { adapters } from "../core/scenarios";
import {
  filters,
  matches,
  scenarios,
  splits,
  type Filters,
  type ReplayDatasetV1,
  type ReplaySampleV1,
  type ScanSummary,
  type Answer,
} from "../core/replay";
import { InvalidConfig } from "../core/resolve";
import { access, entry, readDecisionSnapshot, readGameArchive } from "./archives";
import { verify, type Frame } from "./exchange";
import { compress, decompress, digest } from "./snapshots";
import { selection } from "./library";
import { now } from "./database";
import type { Manager } from "./manager";

const sourceSchema = z.strictObject({
  archive: gameArchiveSchema,
  private: z.record(
    z.string(),
    snapshotSchema.shape.privateState.unwrap().pick({ before: true, context: true }),
  ),
});
type Source = z.infer<typeof sourceSchema>;
type Candidate = { sample: ReplaySampleV1; answer: Answer };
type Pool = {
  base?: string;
  seen?: Set<string>;
  sources: Map<string, Source>;
  items: Candidate[];
  summary: ScanSummary;
  cancel?: boolean;
  done?: boolean;
};
type Row = Omit<ReplayDatasetV1, "summary" | "options"> & { summary: string; options: string };
const name = z.string().trim().min(1).max(120);
const empty = (): Pool => ({
  sources: new Map(),
  items: [],
  summary: { sources: 0, scanned: 0, candidates: {}, usable: {}, private: {}, issues: {} },
});
const add = (x: Record<string, number>, k: string, n = 1) => (x[k] = (x[k] ?? 0) + n);
function check(x: unknown, msg = "Invalid replay data / 无效回放数据"): asserts x {
  if (!x) throw new InvalidConfig(msg);
}
export function observation({ base, decision: d }: Frame, locale: "zh" | "en") {
  const id = d.playerId;
  return {
    view: toPlayerView(base, id),
    kind: decisionKindOf(d.committedAction!)!,
    legalActions: getLegalActions(base, id),
    persona: structuredClone(base.players[id]!.persona!),
    locale,
  };
}
export function sourceHarness(s: Source, i: number) {
  const a = s.archive,
    d = a.review.decisions[i]!,
    snap = a.source.snapshot;
  return (a.groundTruth.players[d.playerId]!.groupId === "A" ? snap.groupA : snap.groupB!).harness;
}
function framesOf(s: Source) {
  const frames: Frame[] = [];
  verify(s.archive, [], frames);
  check(
    frames.length && s.archive.source.gameAttemptId && s.archive.groundTruth.players.length,
    "Incomplete history / 历史记录不完整",
  );
  return frames;
}
function extract(pool: Pool, s: Source, frames: Frame[], only?: string, keys?: Set<string>) {
  const { archive: a } = s,
    locale = a.source.snapshot.scenario.locale;
  const final = a.review.selected!.result;
  check(final);
  const evil = a.groundTruth.players.filter((p) => p.faction === "EVIL").map((p) => p.playerId);
  const merlin = a.groundTruth.players.find((p) => p.role === "MERLIN")?.playerId ?? -1;
  const proposals = frames.at(-1)!.base.proposalHistory;
  const used = new Set<string>();
  for (const [index, frame] of frames.entries()) {
    const { decision: d } = frame;
    if (only && d.decisionId !== only) continue;
    const { view: v, kind, legalActions } = observation(frame, locale);
    const p = {
      v,
      kind,
      zh: locale === "zh",
      legalTargets: legalActions.flatMap((x) => (x.type === "ASSASSINATE" ? [x.targetId] : [])),
    };
    const proposal = proposals.find((x) => x.missionIndex === v.missionIndex && x.attempt === v.rejectCount);
    const settledVote =
      kind === "VOTE"
        ? a.review.timeline.slice(frame.base.log.length).find((x) => x.event.kind === "VOTE_RESOLVED")?.event
        : undefined;
    const vote =
      settledVote?.kind === "VOTE_RESOLVED" &&
      !proposal?.forced &&
      Object.keys(settledVote.votes).length === v.players.length
        ? { votes: settledVote.votes, approved: settledVote.approved }
        : undefined;
    const m = final.missionHistory.find((x) => x.missionIndex === v.missionIndex);
    const mission = m ? { succeeded: m.succeeded, failCount: m.failCount } : undefined;
    for (const scenario of scenarios) {
      const adapter = adapters[scenario];
      if (!adapter.eligible(p)) continue;
      const tasks = adapter.extract(p, { merlin, evil, vote, mission });
      if (!tasks.length && !keys) {
        add(pool.summary.candidates, scenario);
        add(pool.summary.issues, scenario + ".ineligible");
      }
      for (const { question, answer } of tasks) {
        const key = digest([1, a.archiveId, d.decisionId, v.selfId, scenario, question.id]);
        if (keys && !keys.has(key)) continue;
        if ((pool.seen ??= new Set()).has(key)) continue;
        pool.seen.add(key);
        const hasPrivate = !!s.private[d.decisionId];
        const sample: ReplaySampleV1 = {
          key,
          archiveId: a.archiveId,
          index,
          decisionId: d.decisionId,
          time: d.startedAt ?? "",
          scenario,
          kind: kind as AiDecisionKind,
          question,
          seat: v.selfId + 1,
          role: v.selfRole,
          players: v.players.length,
          locale,
          round: v.missionIndex + 1,
          attempt: (kind === "MISSION_CARD" ? v.proposalHistory.at(-1)!.attempt : v.rejectCount) + 1,
          ...(scenario === "vote" ? { target: question.targets[0]! + 1 } : {}),
          private: hasPrivate,
          split: "train",
        };
        pool.items.push({ sample, answer });
        used.add(key);
        add(pool.summary.candidates, scenario);
        add(pool.summary.usable, scenario);
        if (hasPrivate) add(pool.summary.private, scenario);
      }
    }
  }
  if (keys) check(used.size === keys.size);
  pool.sources.set(a.archiveId, s);
}
export function sampleRows<T extends { sample: ReplaySampleV1 }>(items: T[], f: Filters) {
  const unique = new Map(items.filter((x) => matches(x.sample, f)).map((x) => [x.sample.key, x]));
  const shuffled = Array.from(unique.values(), (item) => ({
    item,
    order: digest([f.seed, item.sample.key]),
  })).sort((x, y) => x.order.localeCompare(y.order));
  const strata = new Map<string, T[]>();
  for (const { item } of shuffled) {
    const s = item.sample,
      k = f.strata === "none" ? "all" : f.strata === "both" ? s.scenario + s.role : s[f.strata];
    if (!strata.has(k)) strata.set(k, []);
    strata.get(k)!.push(item);
  }
  const out: T[] = [],
    counts: Record<string, number> = {};
  for (let i = 0; strata.size; i++)
    for (const [k, arr] of strata) {
      const row = arr[i];
      if (!row) {
        strata.delete(k);
        continue;
      }
      if (f.perGame && add(counts, row.sample.archiveId) > f.perGame) continue;
      out.push(row);
      if (f.limit && out.length === f.limit) return out;
    }
  return out;
}
function divide(items: Candidate[], f: Filters) {
  const games = [...new Set(items.map((x) => x.sample.archiveId))].sort((a, b) =>
    digest([f.seed, a]).localeCompare(digest([f.seed, b])),
  );
  const counts = f.ratios.map((n) => Math.floor((n * games.length) / 100));
  for (let i = counts.reduce((a, b) => a + b, 0); i < games.length; i++) {
    const remaining = f.ratios.map((n, k) => (n * games.length) / 100 - counts[k]!);
    counts[remaining.indexOf(Math.max(...remaining))]!++;
  }
  if (games.length >= f.ratios.filter(Boolean).length)
    counts.forEach((n, i) => {
      if (!n && f.ratios[i]) {
        counts[counts.indexOf(Math.max(...counts))]!--;
        counts[i]!++;
      }
    });
  const labels = splits.flatMap((x, i) => Array<string>(counts[i]!).fill(x));
  const split = new Map(games.map((g, i) => [g, labels[i] as ReplaySampleV1["split"]]));
  return items.map((x) => ({ ...x, sample: { ...x.sample, split: split.get(x.sample.archiveId)! } }));
}
function info(r: Row) {
  return { ...r, options: JSON.parse(r.options) as Filters, summary: JSON.parse(r.summary) as ScanSummary };
}
export class Datasets {
  private scans = new Map<string, Pool>();
  private get db() {
    return this.m.db;
  }
  constructor(
    private m: Manager,
    private safe: (x: unknown) => void,
  ) {}
  close() {
    for (const p of this.scans.values()) p.cancel = true;
  }
  list() {
    return this.db
      .all<Row>(
        "SELECT *, (SELECT count(*) FROM replay_samples WHERE dataset=id) size FROM replay_sets ORDER BY created DESC",
      )
      .map(info);
  }
  get(id: string) {
    const d = this.list().find((x) => x.id === id);
    check(d, "Unknown dataset / 数据集不存在");
    return d;
  }
  scan(raw: unknown) {
    const q = z
      .strictObject({
        selection: selection.optional(),
        decision: z.string().optional(),
        run: z.string().optional(),
        game: z.string().optional(),
        attempt: z.string().optional(),
        base: z.uuid().optional(),
      })
      .parse(raw);
    const p = q.base ? this.load(q.base) : empty();
    p.base = q.base;
    let ids = q.selection ? this.m.library.ids(q.selection) : [];
    if (q.run && q.game && q.attempt && q.decision) {
      const g = this.db.one<{ archiveId: string }>(
        "SELECT archiveId FROM game_library WHERE runId=? AND gameId=? AND gameAttemptId=?",
        q.run,
        q.game,
        q.attempt,
      );
      check(g, "No completed archive / 尚无可用归档");
      ids = [g.archiveId];
    }
    check(ids.length || q.base);
    const id = randomUUID();
    if (this.scans.size >= 8) this.cancel(this.scans.keys().next().value!);
    this.scans.set(id, p);
    p.summary.sources += ids.length;
    const work = async () => {
      for (const archiveId of ids) {
        await yieldTurn();
        if (p.cancel) return;
        try {
          const g = entry(this.db, archiveId);
          if (!access(this.m, g)) {
            add(p.summary.issues, "protected");
            continue;
          }
          const archive = readGameArchive(this.m, archiveId);
          this.safe(archive);
          check(!forbidden(archive));
          const s: Source = { archive, private: Object.create(null) };
          const frames = framesOf(s);
          if (q.decision && !frames.some((x) => x.decision.decisionId === q.decision)) {
            add(p.summary.issues, "missing_decision");
            continue;
          }
          if (g.level === "detailed") {
            const traces = frames.map((f) => readDecisionSnapshot(this.m, archiveId, f.decision.decisionId));
            if (traces.every((t) => !!t)) {
              verify(archive, traces);
              for (const t of traces) {
                if (t.redacted || !t.privateState) {
                  add(p.summary.issues, "redacted");
                  continue;
                }
                const { before, context } = t.privateState;
                s.private[t.decisionId] = { before, context };
              }
            } else add(p.summary.issues, "missing_snapshot");
          }
          if (!Object.keys(s.private).length) add(p.summary.issues, "no_private");
          this.safe(s);
          check(!forbidden(s));
          for (const d of archive.review.decisions) {
            d.calls = [];
            delete d.profile;
            delete d.history;
            delete d.experience;
          }
          const old = p.sources.get(archiveId);
          if (old) {
            check(same(old.archive, archive));
            Object.assign(s.private, old.private);
          }
          extract(p, s, frames, q.decision);
        } catch {
          add(p.summary.issues, "invalid_history");
        } finally {
          p.summary.scanned++;
        }
      }
      p.done = true;
    };
    void work();
    return { id };
  }
  cancel(id: string) {
    const p = this.scans.get(id);
    if (p) p.cancel = true;
    this.scans.delete(id);
    return { ok: true };
  }
  pool(id: string) {
    const p = this.scans.get(id);
    check(p, "Scan expired / 扫描已过期");
    return p;
  }
  preview(id: string, f: Filters, page: number) {
    const p = this.pool(id);
    if (!p.done) return { summary: p.summary, done: false };
    const rows = divide(sampleRows(p.items, f), f);
    const distribution: Record<string, number> = {};
    for (const { sample: s } of rows) {
      add(distribution, s.split);
      add(distribution, s.scenario);
    }
    return {
      done: true,
      summary: p.summary,
      total: rows.length,
      distribution,
      items: rows.slice(page * 20, page * 20 + 20).map((x) => x.sample),
      sources: Array.from(p.sources, ([archiveId, s]) => ({
        archiveId,
        experiment: s.archive.source.experimentId,
        level: Object.keys(s.private).length ? "detailed" : "basic",
      })),
    };
  }
  freeze(raw: unknown) {
    const q = z
      .strictObject({ scan: z.uuid(), name, filter: filters, base: z.uuid().optional(), frozen: z.boolean() })
      .parse(raw);
    const p = this.pool(q.scan);
    check(p.done && p.base === q.base);
    const selected = divide(sampleRows(p.items, q.filter), q.filter);
    const d = this.save(p, selected, q.name, q.filter, q.frozen, q.base);
    this.cancel(q.scan);
    return d;
  }
  private save(
    p: Pool,
    rows: Candidate[],
    title: string,
    f: Filters,
    frozen: boolean,
    base?: string,
    expectedHash?: string,
  ) {
    check(rows.length, "No samples / 无可用样本");
    const parent = base ? this.get(base) : undefined;
    const id = randomUUID(),
      family = parent?.family ?? id;
    const version =
      Math.max(
        0,
        ...this.list()
          .filter((x) => x.family === family)
          .map((x) => x.version),
      ) + 1;
    const groups = new Map<string, Set<string>>();
    for (const { sample: s } of rows) {
      if (!groups.has(s.archiveId)) groups.set(s.archiveId, new Set());
      groups.get(s.archiveId)!.add(s.decisionId);
    }
    return this.db.transaction(() => {
      this.db.write(
        "INSERT INTO replay_sets(id,family,version,name,frozen,created,options,summary) VALUES(?,?,?,?,?,?,?,?)",
        id,
        family,
        version,
        title,
        Number(frozen),
        now(),
        JSON.stringify(f),
        JSON.stringify(p.summary),
      );
      const hashes: string[] = [];
      for (const [a, set] of groups) {
        const s = p.sources.get(a)!;
        const frames = framesOf(s);
        const inputs = Object.fromEntries(
          frames
            .filter((f) => set.has(f.decision.decisionId))
            .map((f) => [f.decision.decisionId, observation(f, s.archive.source.snapshot.scenario.locale)]),
        );
        const src = {
          inputs,
          archive: s.archive,
          private: Object.fromEntries(Object.entries(s.private).filter(([k]) => set.has(k))),
        };
        const hash = digest(src);
        hashes.push(hash);
        this.db.write(
          "INSERT INTO replay_sources VALUES(?,?,?,?,?)",
          id,
          a,
          s.archive.source.runId,
          hash,
          compress(src),
        );
      }
      for (const x of rows) {
        const { sample: s } = x;
        this.db.write(
          "INSERT INTO replay_samples VALUES(?,?,?,?)",
          id,
          s.key,
          s.archiveId,
          JSON.stringify(s),
        );
        this.db.write("INSERT INTO replay_answers VALUES(?,?,?)", id, s.key, JSON.stringify(x.answer));
      }
      const hash = digest([hashes, rows.map((x) => x.sample)]);
      check(!expectedHash || expectedHash === hash, "Changed replay inputs / 回放输入已变更");
      this.db.write("UPDATE replay_sets SET hash=? WHERE id=?", hash, id);
      if (parent && !parent.frozen) this.db.write("DELETE FROM replay_sets WHERE id=?", parent.id);
      return this.get(id);
    });
  }
  update(raw: unknown) {
    const q = z
      .strictObject({
        id: z.uuid(),
        op: z.enum(["delete", "rename", "hide", "show", "copy"]),
        name: name.optional(),
      })
      .parse(raw);
    const d = this.get(q.id);
    if (q.op === "delete") {
      check(
        !this.db.one("SELECT 1 FROM replay_runs WHERE dataset=?", q.id),
        "Used by Replay. Hide instead / 已被运行引用，请隐藏",
      );
      this.db.write("DELETE FROM replay_sets WHERE id=?", q.id);
    } else if (q.op === "rename")
      this.db.write("UPDATE replay_sets SET name=? WHERE id=?", name.parse(q.name), q.id);
    else if (q.op === "copy") {
      const p = this.load(q.id);
      return this.save(p, p.items, q.name ?? d.name.slice(0, 114) + " copy", d.options, false);
    } else this.db.write("UPDATE replay_sets SET hidden=? WHERE id=?", Number(q.op === "hide"), q.id);
    return d;
  }
  rows(id: string) {
    return this.db
      .all<{ meta: string }>("SELECT meta FROM replay_samples WHERE dataset=? ORDER BY rowid", id)
      .map((x) => JSON.parse(x.meta) as ReplaySampleV1);
  }
  source(id: string, a: string) {
    const row = this.db.one<{ data: Uint8Array; hash: string }>(
      "SELECT data,hash FROM replay_sources WHERE dataset=? AND archiveId=?",
      id,
      a,
    );
    check(row);
    const source = decompress(row.data) as Source;
    check(row.hash === digest(source));
    const inputs = (source as Source & { inputs: Record<string, ReturnType<typeof observation>> }).inputs;
    const frames = framesOf(source);
    for (const f of frames)
      if (inputs[f.decision.decisionId])
        check(
          same(inputs[f.decision.decisionId], observation(f, source.archive.source.snapshot.scenario.locale)),
          "Observation mismatch / 视图不一致",
        );
    return { source, frames, inputs };
  }
  details(id: string, key: string, scan = false) {
    const p = scan ? this.pool(id) : undefined;
    const s = p
      ? p.items.find((x) => x.sample.key === key)?.sample
      : this.rows(id).find((x) => x.key === key);
    check(s);
    const src = p?.sources.get(s.archiveId);
    const frame = (src ? framesOf(src) : this.source(id, s.archiveId).frames)[s.index]!;
    return {
      sample: s,
      observation: observation(frame, s.locale),
      linked: !!this.db.one("SELECT 1 FROM game_library WHERE archiveId=?", s.archiveId),
    };
  }
  answer(id: string, key: string): Answer {
    return JSON.parse(
      this.db.one<{ data: string }>("SELECT data FROM replay_answers WHERE dataset=? AND key=?", id, key)!
        .data,
    );
  }
  pack(id: string) {
    const d = this.get(id);
    const rows = this.rows(id);
    const lines = [
      JSON.stringify({
        format: "avalon-replay-v1",
        name: d.name,
        options: d.options,
        frozen: !!d.frozen,
        order: rows.map((x) => x.key),
        hash: d.hash,
      }),
    ];
    for (const { archiveId: a } of this.db.all<{ archiveId: string }>(
      "SELECT archiveId FROM replay_sources WHERE dataset=? ORDER BY rowid",
      id,
    )) {
      const { source } = this.source(id, a);
      const { archive, private: personal } = source;
      lines.push(
        JSON.stringify({
          source: { archive, private: personal },
          keys: rows.filter((s) => s.archiveId === a).map((s) => s.key),
        }),
      );
    }
    return lines.join("\n") + "\n" + JSON.stringify({ digest: digest(lines) }) + "\n";
  }
  private decode(data: string) {
    this.safe(data);
    const lines = data.trim().split(/\r?\n/);
    check(lines.length >= 3 && JSON.parse(lines.pop()!).digest === digest(lines));
    const header = z
      .strictObject({
        format: z.literal("avalon-replay-v1"),
        name,
        options: filters,
        frozen: z.boolean(),
        order: z.array(z.string()).optional(),
        hash: z.string().optional(),
      })
      .parse(JSON.parse(lines.shift()!));
    check(!forbidden(header));
    const p = empty();
    for (const line of lines) {
      const raw = JSON.parse(line);
      this.safe(raw);
      check(!forbidden(raw));
      const { source: s, keys } = z
        .strictObject({ source: sourceSchema, keys: z.array(z.string()).nonempty() })
        .parse(raw);
      check(same(raw.source, s) && !p.sources.has(s.archive.archiveId) && new Set(keys).size === keys.length);
      const frames = framesOf(s);
      for (const [key, value] of Object.entries(s.private)) {
        const frame = frames.find((f) => f.decision.decisionId === key);
        check(
          frame &&
            s.archive.source.snapshot.experiment.traceDetailLevel === "detailed" &&
            (!value.context || value.context.selfId === frame.decision.playerId),
        );
      }
      extract(p, s, frames, undefined, new Set(keys));
    }
    p.summary.sources = p.summary.scanned = p.sources.size;
    p.items = divide(p.items, header.options);
    if (header.order) {
      const order = new Map(header.order.map((k, i) => [k, i]));
      check(order.size === p.items.length && p.items.every((x) => order.has(x.sample.key)));
      p.items.sort((a, b) => order.get(a.sample.key)! - order.get(b.sample.key)!);
    }
    return { header, p };
  }
  import(data: string) {
    const { p, header: h } = this.decode(data);
    return this.save(p, p.items, h.name, h.options, h.frozen, undefined, h.hash);
  }
  load(id: string) {
    return this.decode(this.pack(id)).p;
  }
}
