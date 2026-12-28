import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import * as fs from "node:fs";
import { PresetStore } from "../server/store";
import { createApi } from "../server/api";
import { providerContext } from "../server/providers";
import { builtins } from "../config/builtins";
import { resolveExperiment } from "../core/resolve";

vi.mock("node:fs", async importOriginal => {
  const actual = await importOriginal<typeof import("node:fs")>();
  return { ...actual, renameSync: vi.fn(actual.renameSync) };
});

let root: string;
let store: PresetStore;
let server: Server | undefined;
const preset = { ...builtins.harnesses[1]!, id: "custom" };
const marker = "virtual-credential-456789";
beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "avalon-test-"));
  store = new PresetStore(root);
});
afterEach(async () => {
  if (server) {
    server.closeAllConnections();
    await new Promise<void>(resolve => server!.close(() => resolve()));
    server = undefined;
  }
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  fs.rmSync(root, { recursive: true, force: true });
});

it("persists validated copies, versions edits and protects references", () => {
  const saved = store.save("harnesses", preset);
  const file = join(root, "presets/harnesses/custom.json");
  expect(JSON.parse(fs.readFileSync(file, "utf8"))).toEqual(preset);
  expect(new PresetStore(root).read().catalog.harnesses.at(-1)).toEqual(saved);
  expect(() => store.save("harnesses", preset)).toThrow("already exists");
  expect(() => store.save("evaluations", { ...builtins.evaluations[0], id: "custom" })).toThrow();
  expect(() => store.save("harnesses", builtins.harnesses[0], "baseline-v1")).toThrow();
  expect(() => store.remove("models", "mock-v1", 1)).toThrow();
  expect(() => store.save("harnesses", { ...preset, id: "qwen-plan" })).toThrow();
  const updated = store.save("harnesses", { ...saved, name: "Updated" }, saved.id);
  expect(updated.version).toBe(2);
  expect(() => store.save("harnesses", saved, saved.id)).toThrow("Version conflict");
  expect(builtins.harnesses[1]!.name).not.toBe("Updated");
  store.save("experiments", { ...builtins.experiments[0], id: "experiment", groupA: { harnessPresetId: "custom", modelPresetId: "mock-v1" } });
  expect(() => store.remove("harnesses", "custom", 2)).toThrow("Referenced by");
  store.remove("experiments", "experiment", 1);
  store.remove("harnesses", "custom", 2);
  expect(fs.existsSync(file)).toBe(false);
  expect(store.save("harnesses", JSON.parse(JSON.stringify(updated)), undefined, true)).toEqual(updated);
});

it("retains the previous file when validation or atomic replacement fails", () => {
  store.save("harnesses", preset);
  const dir = join(root, "presets/harnesses");
  const path = join(dir, "custom.json");
  const before = fs.readFileSync(path, "utf8");
  expect(() => store.save("harnesses", { ...preset, name: "" }, preset.id)).toThrow();
  vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error("simulated interruption"); });
  expect(() => store.save("harnesses", { ...preset, name: "Changed" }, preset.id)).toThrow("simulated interruption");
  expect(fs.readFileSync(path, "utf8")).toBe(before);
  expect(fs.readdirSync(dir)).toEqual(["custom.json"]);
  fs.writeFileSync(join(dir, "broken.json"), "{");
  expect(store.read().issues).toHaveLength(1);
  expect(store.read().catalog.harnesses.at(-1)).toEqual(preset);
});

it("refuses unsafe identifiers and untrusted configuration fields", () => {
  for (const id of ["../other", "C:\\file", "/file", "con", "a.json", "a/b", "a%2fb", "__proto__"])
    expect(() => store.save("harnesses", { ...preset, id })).toThrow();
  for (const field of ["apiKey", "baseUrl", "env", "extraBody", "url", "apiKeyEnv"])
    expect(() => store.save("models", { ...builtins.models[0], id: "new", [field]: "test" })).toThrow();
  expect(() => store.save("experiments", { ...builtins.experiments[0], id: "invalid", evaluationPresetId: "missing" })).toThrow();
  expect(() => store.save("experiments", { ...builtins.experiments[4], id: "unfinished" })).toThrow();
});

it("never falls back to a process or product credential", () => {
  for (const key of ["LLM_API_KEY", "LAB_LLM_API_KEY", "LAB_QWEN_API_KEY"]) vi.stubEnv(key, marker);
  const file = join(root, ".env.local");
  expect(providerContext(file).statuses[1]?.keyConfigured).toBe(false);
  fs.writeFileSync(file, "LAB_QWEN_API_KEY=" + marker + "\nLAB_QWEN_BASE_URL=http://insecure.invalid");
  const context = providerContext(file);
  expect(context.statuses[1]).toMatchObject({ keyConfigured: true, addressConfigured: false });
  expect(() => context.assertSafe({ description: marker })).toThrow();
});

it("restricts origins, protects stored models and excludes secrets from API, export, plan and snapshot", async () => {
  const envFile = join(root, ".env.local");
  fs.writeFileSync(envFile, "LAB_QWEN_API_KEY=" + marker + "\nLAB_QWEN_BASE_URL=https://example.invalid/v1");
  server = createServer();
  await new Promise<void>(resolve => server!.listen(0, "127.0.0.1", resolve));
  const addr = server.address();
  if (!addr || typeof addr === "string") throw new Error("Missing address");
  const api=createApi({ root, envFile, port: addr.port }); server.on("request",api);
  try {
  const origin = "http://127.0.0.1:" + addr.port;
  async function request(path: string, data?: unknown, source = origin, header = "1") {
    const response = await fetch(origin + path, { method: data ? "POST" : "GET",
      headers: { origin: source, "x-avalon-lab": header, "content-type": "application/json" }, body: JSON.stringify(data) });
    const body = await response.text();
    expect(body).not.toContain(marker);
    expect(body).not.toContain("example.invalid");
    return { status: response.status, body };
  }
  expect((await request("/catalog", undefined, origin, "")).status).toBe(403);
  expect((await request("/runs", undefined, origin, "")).status).toBe(403);
  expect((await request("/usage",undefined,"https://other.invalid")).status).toBe(403);
  expect((await request("/runs/abc/telemetry",undefined,origin,"")).status).toBe(403);
  expect((await request("/runs/prepare", {operation:"start",experiment:"self-play-v1"}, "https://other.invalid")).status).toBe(403);
  expect((await request("/presets/harnesses", preset, "https://other.invalid")).status).toBe(403);
  expect((await request("/presets/harnesses", { ...preset, description: marker })).status).toBe(400);
  expect((await request("/presets/harnesses", { ...preset, apiKey: marker })).status).toBe(400);
  expect((await request("/presets/harnesses", { ...preset, description: "a".repeat(66000) })).status).toBe(400);
  expect((await request("/catalog")).status).toBe(200);
  for (const id of ["alpha", "beta"]) {
    const model = { ...builtins.models[0], id, model: "test-" + id, providerProfileId: "qwen-plan" };
    expect((await request("/presets/models", model)).status).toBe(200);
    expect(JSON.parse((await request("/presets/models/" + id)).body)).toEqual(model);
  }
  const experiment = structuredClone(builtins.experiments[4]!);
  experiment.groupA.modelPresetId = "alpha";
  experiment.groupB!.modelPresetId = "beta";
  const { body } = await request("/preview", experiment);
  expect(JSON.parse(body).credentialsReady).toBe(true);
  const r = resolveExperiment(store.read().catalog, experiment);
  expect(JSON.stringify(r.snapshot)).not.toContain(marker);
  expect(JSON.parse(body).snapshot).toEqual(r.snapshot); }finally{await api.close()}
});
