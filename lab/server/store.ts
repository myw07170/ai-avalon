import { randomUUID } from "node:crypto";
import { closeSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync,
  renameSync, unlinkSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { builtins, providers } from "../config/builtins";
import { categories, idSchema, parsePreset, type Catalog, type Category, type Experiment, type Preset } from "../core/presets";
import { InvalidConfig, resolveExperiment } from "../core/resolve";

export const maxBytes = 65536;
export type Library = {
  catalog: Catalog; modified: Record<string, number>; issues: string[];
};
export function checkDir(path: string) {
  const info = lstatSync(path, { throwIfNoEntry: false });
  if (!info) mkdirSync(path);
  else if (info.isSymbolicLink() || !info.isDirectory()) throw new InvalidConfig("Unsafe preset directory.");
}
function references(e: Experiment, id: string) {
  return [e.scenarioPresetId, e.evaluationPresetId, e.groupA.harnessPresetId, e.groupA.modelPresetId,
    e.groupB?.harnessPresetId, e.groupB?.modelPresetId].includes(id);
}
function validateExperiment(catalog: Catalog, e: Experiment) {
  const result = resolveExperiment(catalog, e);
  if (result.errors.length) throw new InvalidConfig(result.errors.join(" "));
}
function atomicWrite(path: string, text: string) {
  const tmp = path + "." + randomUUID() + ".tmp";
  const fd = openSync(tmp, "wx", 0o600);
  try {
    try {
      writeFileSync(fd, text, "utf8");
      fsyncSync(fd);
    } finally { closeSync(fd); }
    renameSync(tmp, path);
  } catch (error) {
    try { unlinkSync(tmp); } catch { /* Never touch the original file on failure. */ }
    throw error;
  }
}

// All read/check/write sequences are synchronous within the single local server.
export class PresetStore {
  constructor(private root: string, private assertSafe: (value: unknown) => void = () => {}) {}

  private directory(category: Category) {
    const presets = join(this.root, "presets");
    const dir = join(presets, category);
    for (const path of [this.root, presets, dir]) checkDir(path);
    return dir;
  }

  read(): Library {
    const catalog = structuredClone(builtins);
    const ids = new Set([...providers, ...Object.values(builtins).flat()].map(p => p.id));
    const modified: Record<string, number> = Object.create(null);
    const issues: string[] = [];
    for (const category of categories) {
      const dir = this.directory(category);
      for (const name of readdirSync(dir).sort()) {
        if (!name.endsWith(".json")) continue;
        const id = name.slice(0, -5);
        try {
          idSchema.parse(id);
          const path = join(dir, name);
          const stat = lstatSync(path);
          if (!stat.isFile() || stat.isSymbolicLink() || stat.nlink !== 1 || stat.size > maxBytes || ids.has(id))
            throw new InvalidConfig("Unsafe or duplicate file.");
          const data: unknown = JSON.parse(readFileSync(path, "utf8"));
          this.assertSafe(data);
          const preset = parsePreset(category, data);
          if (preset.id !== id) throw new InvalidConfig("Filename mismatch.");
          (catalog[category] as Preset[]).push(preset);
          ids.add(id);
          modified[id] = stat.mtimeMs;
        } catch {
          let label = "";
          try {
            this.assertSafe(id);
            if (idSchema.safeParse(id).success) label = " (" + id + ")";
          } catch { /* Never echo a credential from a filename. */ }
          issues.push("Skipped invalid or duplicate file in " + category + label + ".");
        }
      }
    }
    for (const e of catalog.experiments) {
      if (Object.hasOwn(modified, e.id)) {
        try { validateExperiment(catalog, e); }
        catch { issues.push(e.id + " has invalid settings or missing references."); }
      }
    }
    return { catalog, modified, issues };
  }

  save(category: Category, input: unknown, updateId?: string, importing = false) {
    this.assertSafe(input);
    const next = parsePreset(category, input);
    const { catalog, modified } = this.read();
    const list: Preset[] = catalog[category];
    const path = join(this.directory(category), next.id + ".json");
    if (updateId !== undefined) {
      const index = list.findIndex(p => p.id === updateId);
      if (next.id !== updateId || index < 0 || !Object.hasOwn(modified, next.id))
        throw new InvalidConfig("Only existing user presets can be edited. Use Save As for a new ID.");
      if (next.version !== list[index]!.version) throw new InvalidConfig("Version conflict. Reload the preset.");
      if (!Number.isSafeInteger(next.version + 1)) throw new InvalidConfig("Version limit reached.");
      next.version++;
      list[index] = next;
    } else {
      if ([...providers, ...Object.values(catalog).flat()].some(p => p.id === next.id) ||
        lstatSync(path, { throwIfNoEntry: false })) throw new InvalidConfig("Preset ID already exists.");
      if (!importing) next.version = 1;
      list.push(next);
    }
    for (const e of catalog.experiments) {
      if (e.id === next.id || references(e, next.id)) validateExperiment(catalog, e);
    }
    const json = JSON.stringify(next, null, 2) + "\n";
    if (Buffer.byteLength(json) > maxBytes) throw new InvalidConfig("Preset is too large.");
    atomicWrite(path, json);
    return next;
  }

  remove(category: Category, id: string, version: number) {
    idSchema.parse(id);
    const { catalog, modified } = this.read();
    const current = catalog[category].find(p => p.id === id);
    if (!current || !Object.hasOwn(modified, id)) throw new InvalidConfig("Only user presets can be deleted.");
    if (current.version !== version) throw new InvalidConfig("Version conflict. Reload the preset.");
    const used = catalog.experiments.filter(e => references(e, id));
    if (used.length) throw new InvalidConfig("Referenced by " + used.map(e => e.name).join(", ") + ".");
    unlinkSync(join(this.directory(category), id + ".json"));
  }
}
