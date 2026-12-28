import { decompress } from "./snapshots";
import { cost } from "../core/experience-results";
import type { Config } from "./learning-input";
import type { FrozenExperience } from "../core/presets";
import { planGames } from "../core/plan";
import type { Resolution, ResolvedGroup, Snapshot } from "../core/resolve";
import { sample } from "../runner/experience";
import { ensure, opening, archiveOpening, type Libraries } from "./experience";
import { digest } from "./snapshots";
import type { GameArchiveV1 } from "../core/archive";
type Test = { archive?: string; run?: string; game?: string; opening: string | null; seed: number };
export function replayTest(a: GameArchiveV1): Test {
  return {
    archive: a.archiveId,
    run: a.source.runId,
    game: a.source.gameId,
    opening: archiveOpening(a),
    seed: a.review.game.seed,
  };
}
// Include each contributing job once. Costs are descriptive, never charged to test runs.
function trainingCosts(l: Libraries, jobs: Set<string>) {
  const totals: NonNullable<FrozenExperience["training"]> = [];
  for (const job of jobs) {
    const row = l.db.one<{ config: Uint8Array }>("SELECT config FROM learning_jobs WHERE id=?", job);
    if (!row) continue;
    const { model, steps } = decompress(row.config) as Config;
    const currency = model.rates?.currency ?? null;
    for (const call of l.db.all<{ seq: number; input: number | null; output: number | null }>(
      "SELECT seq,input,output FROM learning_calls WHERE job=?",
      job,
    )) {
      const phase = steps[call.seq]!.kind === "curator" ? "curation" : "learning";
      let total = totals.find((t) => t.phase === phase && t.currency === currency);
      if (!total) {
        total = { phase, currency, calls: 0, known: 0, tokens: 0, amount: null };
        totals.push(total);
      }
      total.calls++;
      if (call.input != null && call.output != null) {
        total.known++;
        total.tokens += call.input + call.output;
        const amount = cost(model, call.input, call.output);
        if (amount != null) total.amount = (total.amount ?? 0) + amount;
      }
    }
  }
  for (const t of totals) if (t.known !== t.calls) t.amount = null;
  return totals;
}
export function bind(l: Libraries, g: ResolvedGroup, tests: Iterable<Test>, strict = false) {
  const h = g.harness;
  if (!h.experience.use) return;
  const d = l.get(g.frozen?.id ?? h.retrieval!.source);
  const pool = sample(d.snapshot, g),
    poolHash = digest(pool.entries.map((e) => e.id));
  if (g.frozen) {
    ensure(g.frozen.hash === d.hash && poolHash === g.frozen.poolHash, "Invalid frozen experience");
    return pool;
  }
  const overlap = new Set<string>(),
    sameSeed = new Set<number>();
  const direct = new Set<string>(),
    matchingOpening = new Set<string>();
  const byOrigin = new Map<string, string[]>();
  const byOpening = new Map<string, string[]>(),
    seeds = new Set<number>(),
    archives = new Set<string>();
  for (const src of d.sources) {
    seeds.add(src.seed);
    archives.add(src.archive);
    const key = src.run + "/" + src.game;
    byOrigin.set(key, [...(byOrigin.get(key) ?? []), src.archive]);
    if (src.opening) byOpening.set(src.opening, [...(byOpening.get(src.opening) ?? []), src.archive]);
  }
  if (archives.size && h.retrieval!.strategy !== "none")
    for (const t of tests) {
      if (t.archive && archives.has(t.archive)) direct.add(t.archive);
      if (t.run && t.game) byOrigin.get(t.run + "/" + t.game)?.forEach((k) => direct.add(k));
      const matched = t.opening ? byOpening.get(t.opening) : undefined;
      if (matched) matched.forEach((k) => matchingOpening.add(k));
      else if (seeds.has(t.seed)) sameSeed.add(t.seed);
    }
  for (const id of [...direct, ...matchingOpening]) overlap.add(id);
  ensure(
    !strict || !overlap.size,
    "Independent test overlap / 训练与测试重叠 " + [...overlap].slice(0, 3).join(", "),
  );
  const hex = digest([d.id, d.hash]);
  const id =
    d.id !== d.library
      ? d.id
      : [
          hex.slice(0, 8),
          hex.slice(8, 12),
          "4" + hex.slice(13, 16),
          "b" + hex.slice(17, 20),
          hex.slice(20, 32),
        ].join("-");
  g.frozen = {
    training: trainingCosts(l, new Set(d.sources.map((x) => x.job))),
    id,
    library: d.library,
    revision: d.snapshot.revision,
    name: d.name,
    hash: d.hash,
    games: new Set(d.sources.filter((x) => !x.pending).map((x) => x.archive)).size,
    total: d.snapshot.entries.length,
    pool: pool.entries.length,
    poolHash,
    unknown: d.unknown || d.sources.some((x) => !x.opening),
    overlap: [...overlap],
    direct: [...direct],
    openingMatches: [...matchingOpening],
    sameSeed: sameSeed.size,
  };
  return pool;
}
export function persist(l: Libraries, groups: (ResolvedGroup | null)[]) {
  for (const g of groups)
    if (g?.frozen) {
      const f = g.frozen;
      if (!l.db.one("SELECT id FROM experience_snapshots WHERE id=?", f.id))
        l.freeze(f.id, f.library, f.name, f.hash);
    }
}
export function bindGame(l: Libraries, r: Resolution, old?: Snapshot) {
  if (r.errors.length || ![r.snapshot.groupA, r.snapshot.groupB].some((g) => g?.harness.experience.use))
    return r;
  const out = structuredClone(r),
    s = out.snapshot;
  function* tests() {
    for (const game of planGames(out)) {
      const p = game.preview;
      if (p.gameId.endsWith("-1"))
        yield { opening: opening(s.scenario, p.initialLeader - 1, p.seats), seed: p.seed };
    }
  }
  for (const key of ["groupA", "groupB"] as const) {
    const g = s[key];
    if (!g) continue;
    if (old?.[key]?.frozen) g.frozen = old[key].frozen;
    bind(l, g, tests(), s.experiment.independentTest);
    const f = g.frozen;
    if (f && (f.unknown || f.sameSeed || f.overlap.length))
      out.warnings.push(
        key +
          " · Training overlap / 训练重叠 " +
          f.overlap.length +
          " · Same seed / 同种子 " +
          f.sameSeed +
          (f.unknown ? " · Unknown provenance / 部分来源未知" : ""),
      );
  }
  return out;
}
