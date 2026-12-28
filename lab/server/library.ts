import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { Manager } from "./manager";
import { InvalidConfig } from "../core/resolve";
import { annotationSchema } from "../core/archive";
import { access, entry, materialize } from "./archives";
import { collectBlobs } from "./snapshots";
import { libraryPage, facets } from "./library-index";
import { forbidden } from "../core/snapshot";

const id = z.string().regex(/^[a-f0-9]{64}$/);
export const selection = z.union([
  z.strictObject({ ids: z.array(id).nonempty() }),
  z.strictObject({ token: z.uuid(), exclude: z.array(id) }),
]);
export type Selection = z.infer<typeof selection>;
const operations = z.strictObject({
  selection,
  op: z.enum(["archive", "remove", "restore", "deleteArchive", "edit"]),
  confirm: z.boolean().optional(),
  annotations: annotationSchema.partial().optional(),
  addTag: annotationSchema.shape.tags.element.optional(),
  removeTag: annotationSchema.shape.tags.element.optional(),
});
const exportOptions = z.strictObject({ selection, detailed: z.boolean(), confirm: z.boolean() });

export class LibraryService {
  private sets = new Map<string, { ids: string[]; expires: number }>();
  constructor(private m: Manager) {}
  list(raw: unknown) {
    const page = libraryPage(this.m.db, raw);
    return {
      total: page.total,
      filters: facets(this.m.db),
      items: page.items.map((g) => ({ ...g, locked: !access(this.m, g), learning:this.m.learning.list(g.archiveId) })),
    };
  }
  select(raw: unknown) {
    const ids = libraryPage(this.m.db, raw, true).items.map((g) => g.archiveId);
    for (const [k, set] of this.sets)
      if (set.expires < Date.now() || this.sets.size >= 24) this.sets.delete(k);
    const token = randomUUID();
    this.sets.set(token, { ids, expires: Date.now() + 1800000 });
    return { token, total: ids.length, ids };
  }
  ids(input: Selection) {
    if ("ids" in input) return Array.from(new Set(input.ids));
    const set = this.sets.get(input.token);
    if (!set || set.expires < Date.now()) throw new InvalidConfig("Selection expired.");
    const except = new Set(input.exclude);
    return set.ids.filter((id) => !except.has(id));
  }
  export(raw: unknown) {
    const q = exportOptions.parse(raw);
    if (q.detailed && !q.confirm) throw new InvalidConfig("Confirm private export.");
    const ids = this.ids(q.selection);
    if (!ids.length || ids.some((id) => !access(this.m, entry(this.m.db, id))))
      throw new InvalidConfig("Protected game.");
    return { ids, detailed: q.detailed };
  }
  update(raw: unknown) {
    const q = operations.parse(raw),
      db = this.m.db;
    if (forbidden(q) || (["remove", "deleteArchive"].includes(q.op) && !q.confirm))
      throw new InvalidConfig("Review your selection.");
    const ids = this.ids(q.selection);
    return db.transaction(() => {
      for (const id of ids) {
        const g = entry(db, id);
        switch (q.op) {
          case "archive":
            materialize(this.m, id);
            break;
          case "remove":
            db.write("INSERT OR IGNORE INTO library_exclusions VALUES(?)", id);
            break;
          case "restore":
            db.write("DELETE FROM library_exclusions WHERE archiveId=?", id);
            break;
          case "deleteArchive":
            db.write("DELETE FROM game_archives WHERE archiveId=?", id);
            if (!g.source) {
              db.write("DELETE FROM decision_snapshots WHERE runId=? AND gameId=?", g.runId, g.gameId);
              db.write("DELETE FROM game_library WHERE archiveId=?", id);
            }
            break;
          case "edit": {
            const a = q.annotations;
            db.write("INSERT OR IGNORE INTO game_annotations(archiveId) VALUES(?)", id);
            if (a?.favorite != null)
              db.write("UPDATE game_annotations SET favorite=? WHERE archiveId=?", Number(a.favorite), id);
            if (a?.note != null) db.write("UPDATE game_annotations SET note=? WHERE archiveId=?", a.note, id);
            if (a?.tags) db.write("DELETE FROM game_tags WHERE archiveId=?", id);
            for (const tag of [...(a?.tags ?? []), ...(q.addTag ? [q.addTag] : [])])
              db.write("INSERT OR IGNORE INTO game_tags VALUES(?,?)", id, tag);
            if (q.removeTag) db.write("DELETE FROM game_tags WHERE archiveId=? AND tag=?", id, q.removeTag);
            if (db.one<{ n: number }>("SELECT count(*) n FROM game_tags WHERE archiveId=?", id)!.n > 100)
              throw new InvalidConfig("Too many tags.");
          }
        }
      }
      if (q.op === "deleteArchive") collectBlobs(db);
      return { updated: ids.length };
    });
  }
}
export type LibraryPage = ReturnType<LibraryService["list"]>;
