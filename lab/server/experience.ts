import { randomUUID } from "node:crypto";
import { z } from "zod";
import { PERSONA_CATALOG } from "@/lib/persona-catalog";
import {
  emptyLibrary,
  snapshotSchema,
  newEntry,
  strategy,
  controls,
  capacityIssue,
  similar,
  language,
} from "@/lib/ai/harness/experience";
import type { GameArchiveV1 } from "../core/archive";
import { forbidden } from "../core/snapshot";
import { InvalidConfig } from "../core/resolve";
import { compress, decompress, digest } from "./snapshots";
import { now, type Database } from "./database";

const name = z.string().trim().min(1).max(120),
  description = z.string().max(2000);
const hash = z.string().regex(/^[a-f0-9]{64}$/);
const origin = z.strictObject({
  archive: hash,
  run: z.uuid(),
  game: z.string().regex(/^game-\d+-[12]$/),
  seed: z.int(),
  opening: hash.nullable(),
  job: z.uuid(),
  model: z.string().max(200),
  mode: z.enum(["public", "detailed", "batch"]),
  entries: z.array(z.uuid()),
  pending: z.literal(true).optional(),
});
export type Origin = z.infer<typeof origin>;
const contents = z.strictObject({ snapshot: snapshotSchema, sources: z.array(origin), unknown: z.boolean() });
export type Contents = z.infer<typeof contents>;
export function fresh(): Contents {
  return { snapshot: emptyLibrary(), sources: [], unknown: false };
}
const pack = z.strictObject({ format: z.literal("avalon-experience-v1"), name, description, contents, hash });
const uuid = z.uuid();
const command = z.discriminatedUnion("op", [
  z.strictObject({ op: z.literal("create"), name, description: description.default("") }),
  z.strictObject({ op: z.literal("import"), name, file: z.union([pack, snapshotSchema]) }),
  z.strictObject({ op: z.literal("copy"), id: uuid, name }),
  z.strictObject({ op: z.literal("snapshot"), id: uuid, revision: z.int(), name }),
  z.strictObject({ op: z.literal("rename"), id: uuid, revision: z.int(), name, description }),
  z.strictObject({ op: z.literal("delete"), id: uuid, revision: z.int(), confirm: z.literal(true) }),
  z.strictObject({
    op: z.literal("entry"),
    id: uuid,
    revision: z.int(),
    entryId: uuid.optional(),
    value: strategy.optional(),
    language: language.optional(),
    ...controls.partial().shape,
  }),
  z.strictObject({
    op: z.literal("remove"),
    id: uuid,
    revision: z.int(),
    entryId: uuid,
    confirm: z.literal(true),
  }),
  z.strictObject({
    op: z.literal("merge"),
    id: uuid,
    revision: z.int(),
    entryId: uuid,
    removeId: uuid,
    value: strategy.optional(),
  }),
]);
const names = PERSONA_CATALOG.flatMap((p) => [p.en.name, p.zh.name]).map((n) => n.toLowerCase());
export function ensure(ok: unknown, msg: string): asserts ok {
  if (!ok) throw new InvalidConfig(msg);
}
export function anonymous(value: unknown, extra: string[] = []) {
  const s = JSON.stringify(value).normalize("NFKC").toLowerCase();
  ensure(
    !forbidden(value) && ![...names, ...extra].some((n) => n.length > 1 && s.includes(n.toLowerCase())),
    "Unsafe text or player name / 内容含敏感信息或人名",
  );
}
export function opening(
  s: GameArchiveV1["source"]["snapshot"]["scenario"],
  leader: number,
  seats: { role: string; personaId: string }[],
) {
  return digest([
    s.playerCount,
    s.locale,
    [...s.roles].sort(),
    s.maxRejects,
    s.forcePassOnLastAttempt,
    leader,
    seats.map((p) => [p.role, p.personaId]),
  ]);
}
export function archiveOpening(a: GameArchiveV1) {
  const leader = a.review.game.initialLeaderId;
  return leader == null || !a.groundTruth.players.length
    ? null
    : opening(a.source.snapshot.scenario, leader, a.groundTruth.players);
}
type Row = {
  id: string;
  name: string;
  description: string;
  updated: string;
  data: Uint8Array;
  library: string;
  hash: string;
};
export class Libraries {
  constructor(
    readonly db: Database,
    private safe: (x: unknown) => void,
  ) {}
  check(c: Contents) {
    this.safe(c);
    contents.parse(c);
    for (const e of c.snapshot.entries)
      anonymous([e.title, e.content, e.situation, ...e.feedback.map((f) => f.reason)]);
    const issue = capacityIssue(c.snapshot.entries);
    ensure(!issue, issue?.code + " " + issue?.key);
  }
  get(id: string) {
    const row =
      this.db.one<Row>("SELECT *,id library FROM experience_libraries WHERE id=?", id) ??
      this.db.one<Row>("SELECT *,created updated,'' description FROM experience_snapshots WHERE id=?", id);
    ensure(row, "Missing experience library / 经验来源已删除");
    const c = contents.parse(decompress(row.data)),
      h = digest(c);
    ensure(!row.hash || row.hash === h, "Snapshot checksum mismatch");
    return {
      id,
      name: row.name,
      description: row.description,
      updated: row.updated,
      library: row.library,
      hash: h,
      ...c,
    };
  }
  list() {
    const snapshotUses = new Map(
      this.db
        .all<{
          id: string;
          n: number;
        }>("SELECT snapshot id,count(DISTINCT run) n FROM experience_uses GROUP BY snapshot")
        .map((x) => [x.id, x.n]),
    );
    const uses = new Map(
      this.db
        .all<{
          id: string;
          n: number;
        }>(
          "SELECT s.library id,count(DISTINCT u.run) n FROM experience_uses u JOIN experience_snapshots s ON u.snapshot=s.id GROUP BY s.library",
        )
        .map((r) => [r.id, r.n]),
    );
    return this.db
      .all<{
        id: string;
      }>(
        "SELECT id,updated FROM experience_libraries UNION ALL SELECT id,created FROM experience_snapshots ORDER BY updated DESC",
      )
      .map(({ id }) => {
        const { snapshot, sources, ...meta } = this.get(id),
          ids = new Set(snapshot.entries.map((x) => x.id));
        return {
          ...meta,
          revision: snapshot.revision,
          total: ids.size,
          enabled: snapshot.entries.filter((e) => e.mode !== "DISABLED").length,
          games: new Set(sources.filter((x) => !x.pending).map((x) => x.archive)).size,
          contributed: new Set(sources.filter((x) => x.entries.some((i) => ids.has(i))).map((x) => x.archive))
            .size,
          uses: (meta.library === id ? uses : snapshotUses).get(id) ?? 0,
        };
      });
  }
  detail(id: string) {
    const item = this.get(id);
    const versions = this.db.all<{ revision: number; time: string; reason: string }>(
      "SELECT revision,time,reason FROM experience_history WHERE library=? AND revision<=? ORDER BY revision DESC",
      item.library,
      item.snapshot.revision,
    );
    const missing = [...new Set(item.sources.map((x) => x.archive))].filter(
      (a) => !this.db.one("SELECT 1 FROM game_library WHERE archiveId=?", a),
    );
    const similarIds: Record<string, string[]> = {};
    for (const e of item.snapshot.entries)
      similarIds[e.id] = item.snapshot.entries
        .filter((x) => x !== e && x.category === e.category && similar(x, e))
        .map((x) => x.id);
    return { ...item, versions, missing, similar: similarIds };
  }
  history(id: string, revision: number) {
    const row = this.db.one<Row>(
      "SELECT data FROM experience_history WHERE library=? AND revision=?",
      id,
      revision,
    );
    ensure(row, "Unknown revision");
    return contents.parse(decompress(row.data));
  }
  export(id: string, product = false) {
    const { snapshot, sources, unknown, name, description, hash } = this.get(id);
    if (product)
      return snapshotSchema.parse({
        ...snapshot,
        entries: snapshot.entries.map((e) => ({ ...e, id: randomUUID(), feedback: [], lastUsed: null })),
      });
    return {
      format: "avalon-experience-v1",
      name,
      description,
      contents: { snapshot, sources, unknown },
      hash,
    };
  }
  create(title: string, desc = "", c = fresh()) {
    const id = randomUUID();
    c.snapshot.revision = 0;
    this.safe([title, desc]);
    this.check(c);
    this.db.write(
      "INSERT INTO experience_libraries VALUES(?,?,?,?,?)",
      id,
      name.parse(title),
      desc,
      now(),
      compress(c),
    );
    this.db.write("INSERT INTO experience_history VALUES(?,?,?,?,?)", id, 0, now(), "create", compress(c));
    return id;
  }
  save(id: string, c: Contents, reason: string) {
    const data = { snapshot: c.snapshot, sources: c.sources, unknown: c.unknown };
    this.check(data);
    const rev = data.snapshot.revision++;
    ensure(
      this.db.write(
        "UPDATE experience_libraries SET updated=?,data=? WHERE id=? AND data=(SELECT data FROM experience_history WHERE library=? AND revision=?)",
        now(),
        compress(data),
        id,
        id,
        rev,
      ) === 1,
      "Library changed / 请刷新经验库",
    );
    this.db.write(
      "INSERT INTO experience_history VALUES(?,?,?,?,?)",
      id,
      rev + 1,
      now(),
      reason,
      compress(data),
    );
  }
  freeze(id: string, source: string, title: string, expected: string) {
    const { snapshot, sources, unknown, hash, library } = this.get(source);
    ensure(expected === hash, "Experience source changed");
    this.db.write(
      "INSERT OR IGNORE INTO experience_snapshots VALUES(?,?,?,?,?,?)",
      id,
      library,
      title,
      now(),
      hash,
      compress({ snapshot, sources, unknown }),
    );
  }
  change(raw: unknown) {
    this.safe(raw);
    ensure(!forbidden(raw), "Unsafe content");
    const q = command.parse(raw);
    return this.db.transaction(() => {
      if (q.op === "create") return this.create(q.name, q.description);
      if (q.op === "import") {
        if ("format" in q.file) {
          ensure(q.file.hash === digest(q.file.contents), "Checksum mismatch");
          return this.create(q.name, q.file.description, q.file.contents);
        }
        return this.create(q.name, "", { snapshot: q.file, sources: [], unknown: true });
      }
      const d = this.get(q.id),
        s = d.snapshot;
      if (q.op === "copy")
        return this.create(q.name, d.description, { snapshot: s, sources: d.sources, unknown: d.unknown });
      ensure(d.library === q.id && q.revision === s.revision, "Read-only or stale version / 版本冲突");
      if (q.op === "snapshot") {
        const id = randomUUID();
        this.freeze(id, q.id, q.name, d.hash);
        return id;
      }
      if (q.op === "delete") {
        ensure(
          !this.db.one(
            "SELECT 1 FROM learning_jobs WHERE target=? AND status IN ('queued','running','pausing','paused','interrupted')",
            q.id,
          ),
          "Cancel active learning first",
        );
        this.db.write("DELETE FROM experience_libraries WHERE id=?", q.id);
        this.db.write("DELETE FROM experience_history WHERE library=?", q.id);
        return null;
      }
      if (q.op === "rename")
        this.db.write(
          "UPDATE experience_libraries SET name=?,description=? WHERE id=?",
          q.name,
          q.description,
          q.id,
        );
      else {
        let e = s.entries.find((x) => x.id === q.entryId);
        if (!e && q.op === "entry" && !q.entryId) {
          e = newEntry(strategy.parse(q.value), "USER", q.language ?? "zh");
          s.entries.push(e);
        }
        ensure(e, "Unknown entry");
        if (q.op === "remove") {
          s.entries = s.entries.filter((x) => x !== e);
        } else {
          if (q.op === "merge") {
            const r = s.entries.find((x) => x.id === q.removeId);
            ensure(
              r &&
                e !== r &&
                !e.locked &&
                !r.locked &&
                r.mode === "AUTO" &&
                r.category === e.category &&
                similar(e, r) &&
                (!q.value || q.value.category === e.category),
              "Unlock similar entries of the same category first",
            );
            s.entries = s.entries.filter((x) => x !== r);
            for (const src of d.sources)
              if (src.entries.includes(r.id) && !src.entries.includes(e.id)) src.entries.push(e.id);
            e.feedback = [...e.feedback, ...r.feedback].slice(0, 12);
          }
          if (q.entryId) {
            e.version++;
            e.updatedAt = now();
            e.updatedBy = "USER";
          }
          if (q.value) Object.assign(e, q.value, { locked: true });
          if (q.op === "entry") {
            if (q.mode) e.mode = q.mode;
            if (q.locked != null) e.locked = q.locked;
            if (q.language) e.language = q.language;
          }
        }
      }
      this.save(d.id, d, q.op);
      return d.id;
    });
  }
}
