import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";

const cwd = mkdtempSync(join(tmpdir(), "avalon-vercel-"));
const script = resolve("scripts/vercel-ignore.mjs");
const env: NodeJS.ProcessEnv = { ...process.env, GIT_CONFIG_NOSYSTEM: "1", GIT_CONFIG_GLOBAL: join(cwd, "no-config") };
// Never use the caller's worktree, index, or Git object store for fixtures.
for (const key of ["GIT_DIR", "GIT_WORK_TREE", "GIT_INDEX_FILE", "GIT_OBJECT_DIRECTORY", "GIT_COMMON_DIR"]) {
  delete env[key];
}

function git(...args: string[]) {
  return execFileSync("git", args, { cwd, env, encoding: "utf8", windowsHide: true }).trim();
}

function write(path: string) {
  mkdirSync(dirname(join(cwd, path)), { recursive: true });
  writeFileSync(join(cwd, path), path);
}

function revision(...parents: string[]) {
  git("add", "-A");
  const id = git("commit-tree", git("write-tree"), ...parents.flatMap(p => ["-p", p]), "-m", "fixture");
  git("update-ref", "HEAD", id);
  return id;
}

function status(previous: string, current: string, directory = cwd) {
  const result = spawnSync(process.execPath, [script], {
    cwd: directory, windowsHide: true,
    env: { ...env, VERCEL_GIT_PREVIOUS_SHA: previous, VERCEL_GIT_COMMIT_SHA: current },
  });
  if (result.error) throw result.error;
  expect(result.stderr.toString()).toBe("");
  return result.status;
}

let base: string;
let lab: string;
let docs: string;
let shared: string;
let mixed: string;
let merged: string;
let deletion: string;
let unchanged: string;
let config: string;

beforeAll(() => {
  git("init", "-q");
  git("config", "user.name", "Fixture");
  git("config", "user.email", "fixture@example.invalid");
  write("src/lib/game/core.ts");
  base = revision();
  write("lab/space 中文.ts");
  lab = revision(base);
  write("docs/lab/design.md");
  docs = revision(lab);
  write("src/lib/ai/shared.ts");
  shared = revision(docs);
  write("lab/test.ts");
  mixed = revision(shared);
  renameSync(join(cwd, "src/lib/game/core.ts"), join(cwd, "lab/core.ts"));
  const moved = revision(docs);
  merged = revision(mixed, moved);
  rmSync(join(cwd, "lab/test.ts"));
  deletion = revision(merged);
  unchanged = revision(deletion);
  write("next.config.ts");
  config = revision(unchanged);
}, 20000);

afterAll(() => rmSync(cwd, { recursive: true, force: true }));

it("skips only full Lab paths across multiple commits, including deletions", () => {
  git("update-ref", "HEAD", lab);
  expect(status(base, lab)).toBe(0);
  git("update-ref", "HEAD", docs);
  expect(status(lab, docs)).toBe(0);
  expect(status(base, docs)).toBe(0);
  git("update-ref", "HEAD", deletion);
  expect(status(merged, deletion)).toBe(0);
});

it("builds shared, mixed and cross-boundary merge changes since the last success", () => {
  git("update-ref", "HEAD", shared);
  expect(status(docs, shared)).toBe(1);
  git("update-ref", "HEAD", mixed);
  expect(status(shared, mixed)).toBe(0);
  expect(status(docs, mixed)).toBe(1);
  git("update-ref", "HEAD", merged);
  expect(status(mixed, merged)).toBe(1);
  expect(status(base, merged)).toBe(1);
  git("update-ref", "HEAD", config);
  expect(status(unchanged, config)).toBe(1);
});

it("builds on first deployment, invalid SHA or empty diff", () => {
  git("update-ref", "HEAD", unchanged);
  expect(status(deletion, unchanged)).toBe(1);
  git("update-ref", "HEAD", docs);
  for (const previous of ["", "--help", "e".repeat(40), docs, mixed]) {
    expect(status(previous, docs)).toBe(1);
  }
  expect(status(base, "")).toBe(1);
});

it("builds on HEAD mismatch, wrong directory or incomplete shallow history", () => {
  git("update-ref", "HEAD", docs);
  expect(status(base, lab)).toBe(1);
  expect(status(base, docs, join(cwd, "lab"))).toBe(1);
  writeFileSync(join(cwd, ".git/shallow"), docs + "\n");
  try {
    expect(status(base, docs)).toBe(1);
  } finally {
    rmSync(join(cwd, ".git/shallow"));
  }
});
