import { PGlite } from "@electric-sql/pglite";
import { readFileSync, readdirSync } from "node:fs";
import { beforeAll, afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { savedGame } from "../active-game/test-helpers";
import type { ActiveGameEnvelope, ActiveGameSnapshot } from "../active-game/snapshot";
import { runGame, type DecisionRecord } from "../ai/orchestrator";
import { createMockAiClient } from "../ai/mock";
import { newHistoryCheckpoint, resolveGameHarnesses } from "../ai/harness/config";
import { MEMORY_PRESETS } from "../ai/harness/presets";
import { resolveProductionHarnesses } from "../ai/harness/production";
import { newMemoryCheckpoint } from "../ai/harness/memory";
import { createSavedReviewSnapshot, isSavedReviewSnapshot } from "../reviews";
import { createRng, toPlayerView, toSpectatorView } from "../game";

const mocked = vi.hoisted(() => ({ user: "", rpc: vi.fn(), synthesize: vi.fn() }));
vi.mock("./route", () => ({ createSupabaseAdminClient: () => ({ rpc: mocked.rpc }) }));
vi.mock("@/lib/tts/dashscope", () => ({
  readTtsConfig: () => ({ apiKey: "test-key", endpoint: "wss://example.test" }),
  synthesizeSpeech: mocked.synthesize,
}));
vi.mock("./auth", () => ({
  AuthError: class extends Error {},
  requireAuthenticatedUser: async () => {
    if (!mocked.user) { const { AuthError } = await import("./auth"); throw new AuthError(); }
    return { userId: mocked.user, responseHeaders: new Headers() };
  },
}));
import { GET, PUT, DELETE } from "@/app/api/active-game/route";
import { POST as resumeRoute } from "@/app/api/active-game/resume/route";
import { PUT as heartbeatRoute } from "@/app/api/active-game/lease/route";
import { POST as finishRoute } from "@/app/api/active-game/finish/route";
import { POST as voiceRoute } from "@/app/api/tts/route";
import { POST as startRoute } from "@/app/api/game-sessions/route";
import { enabled, type Entry, type Strategy } from "../ai/harness/experience/model";
import { command as exp, libraryRepository, manage } from "./experience";
import { loadSource } from "./learning-source";
import { batchRoute, learningRoute, confirmLearning, runBatch, runDue } from "./learning";
import {
  startActiveGame, verifyActiveGameRequest, authorizeActiveGameAiCall,
  finishActiveGameFromReviewRequest, finishActiveGame, saveActiveGame,
} from "./active-games";

let db: PGlite;
let user: string;
const legacyOwner = crypto.randomUUID();
const legacyIds = Array.from({length:5},() => crypto.randomUUID());
async function seedLegacyJobs() {
  await db.query("insert into auth.users(id) values ($1)",[legacyOwner]);
  const initial = savedGame(45);
  const rng = createRng(initial.rngState);
  const final = await runGame({state:initial.checkpoint.state,client:createMockAiClient(rng),rng});
  const review = createSavedReviewSnapshot({view:toSpectatorView(final),decisions:[],avatarSeed:3})!;
  for (const [i,id] of legacyIds.entries()) {
    await db.query(`insert into public.game_sessions(id,user_id,status,ended_at,ai_call_limit,review_version,
      review_snapshot,player_count,winner,win_reason,good_score,evil_score,llm_source)
      values ($1,$2,'ended',now(),250,1,$3,5,$4,$5,$6,$7,$8)`,
      [id,legacyOwner,JSON.stringify(review),final.winner,final.winReason,final.goodScore,final.evilScore,i===4?"user":"platform"]);
    if (i===0 || i===4) continue;
    await db.query(`insert into public.experience_learning_jobs(session_id,user_id,game_id,source,total,stage,summary)
      values ($1,$2,$3,'platform',5,$4,'{"changes":[],"skipped":["FULL"]}')`,
      [id,legacyOwner,crypto.randomUUID(),i===3?"complete":"reviewing"]);
    await db.query(`insert into public.experience_learning_steps(session_id,seat,attempt,state,claim,until_at)
      values($1,0,0,$2,gen_random_uuid(),now()+interval '5 minutes')`,[id,i===1?"pending":i===2?"sent":"ok"]);
  }
}
const migrationGames = [9, 10].map(count => ({
  count, userId: crypto.randomUUID(), writerId: crypto.randomUUID(),
  snapshot: { ...savedGame(7, 0, count), aiMode: "remote" as const },
}));
const request = (method: string, body?: unknown) => new Request("http://localhost/api/active-game", { method, ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
async function command(operation: string, payload: unknown = {}, owner = user) {
  return db.transaction(async tx => {
    await tx.exec("set local role service_role");
    const result = await tx.query<{ result: ActiveGameEnvelope & { occupied: boolean } }>("select public.active_game_command($1::uuid, $2::text, $3::jsonb) as result", [owner, operation, JSON.stringify(payload)]);
    return result.rows[0]!.result;
  });
}
beforeAll(async () => {
  db = await PGlite.create();
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as 'select null::uuid';
    grant usage on schema public, auth to service_role, authenticated, anon;
    grant all on auth.users to service_role;
    alter default privileges in schema public grant all on tables to service_role;
  `);
  const migrations = new URL("../../../supabase/migrations/", import.meta.url);
  for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()) {
    if (file.endsWith("_retire_ten_player_games.sql")) {
      for (const { count, userId, snapshot, writerId } of migrationGames) {
        await db.query("insert into auth.users(id) values ($1)", [userId]);
        await command("start", { snapshot, writerId, aiCallLimit: 100 }, userId);
        const review = { summary: { playerCount: count }, view: { players: snapshot.checkpoint.state.players } };
        await db.query(`insert into public.game_sessions
          (user_id, status, ended_at, ai_call_limit, player_count, review_version, review_snapshot)
          values ($1, 'ended', now(), 100, $2, 1, $3)`, [userId, count, JSON.stringify(review)]);
      }
    }
    if (file.endsWith("_manual_experience_learning.sql")) await seedLegacyJobs();
    await db.exec(readFileSync(new URL(file, migrations), "utf8"));
  }
  mocked.rpc.mockImplementation(async (_name, args) => {
    try {
      if(_name==="experience_command"){
        const {rows}=await db.transaction(async tx=>{
          await tx.exec("set local role service_role");
          return tx.query<{result:unknown}>("select public.experience_command($1,$2,$3) as result",[args.p_user_id,args.p_operation,JSON.stringify(args.p_payload)]);
        });
        return {data:rows[0]!.result,error:null};
      }
      const data = _name === "reserve_tts_quota"
        ? await reserveVoice(args.p_user_id, args.p_characters)
        : await command(args.p_operation, args.p_payload, args.p_user_id);
      return { data, error: null };
    }
    catch (error) { return { data: null, error: { message: (error as Error).message, code: "P0001" } }; }
  });
}, 30000);
afterAll(async () => { await db?.close(); });
beforeEach(async () => {
  user = crypto.randomUUID(); mocked.user = user;
  await db.query("insert into auth.users(id) values ($1)", [user]);
});

const tactic: Strategy = {
  category: "MERLIN",
  title: "Explain a veto",
  content: "Use public voting patterns to explain a veto.",
  situation: "",
  actions: ["SPEECH"],
  tags: [],
};
async function play(seed: number, onEntry?: (e: Entry | undefined, role: string) => void, source: "user" | "platform" = "user", humanSeat: number | null = null) {
  const initial = savedGame(seed, humanSeat);
  if (humanSeat !== null) initial.locale = "zh";
  for (const p of initial.checkpoint.state.players)
    if (p.persona) p.persona.name = "persona-" + seed + "-" + p.id;
  initial.aiMode = "remote";
  initial.schemaVersion = 5;
  initial.model = source === "user" ? { model: "offline", provider: "custom", baseUrl: "https://offline.invalid" } : null;
  const configs = source === "platform" ? resolveProductionHarnesses(5) : resolveGameHarnesses(5);
  initial.checkpoint.memory = newMemoryCheckpoint(configs);
  if (source === "platform") initial.checkpoint.history = newHistoryCheckpoint(configs);
  initial.checkpoint.experience = { ref: initial.gameId, configs: Array(5).fill(enabled) };
  const input = { snapshot: initial, writerId: crypto.randomUUID() };
  const game = (await startActiveGame(user, input))!;
  if (source === "platform") {
    expect(game.library).toEqual({ revision: 0, entries: [], generations: {} });
    expect((await startActiveGame(user, input))?.snapshot.gameSessionId).toBe(game.snapshot.gameSessionId);
  }
  const { snapshot, library } = game;
  expect(library).toBeDefined();
  const rng = createRng(snapshot.rngState);
  const mock = createMockAiClient(rng);
  const decisions: DecisionRecord[] = [];
  let tested = false;
  await runGame({
    state: snapshot.checkpoint.state,
    checkpoint: snapshot.checkpoint,
    experienceSnapshot: library,
    rng,
    locale: initial.locale,
    onHumanAction: async ({ legalActions }) => legalActions[0]!,
    client: {
      async decide(req) {
        if (!tested) {
          tested = true;
          await authorizeActiveGameAiCall(
            user,
            snapshot.gameSessionId!,
            JSON.stringify(game.handle),
            source,
            initial.model ? { ...req, userLlmConfig: { ...initial.model, apiKey: "offline-only" } } : req,
          );
          await expect(
            authorizeActiveGameAiCall(user, snapshot.gameSessionId!, JSON.stringify(game.handle), source, {
              ...req,
              experience: [{ ...tactic, id: crypto.randomUUID() }],
            }),
          ).rejects.toThrow("GAME_CONFLICT");
          await expect(
            authorizeActiveGameAiCall(user, snapshot.gameSessionId!, JSON.stringify(game.handle), source, {
              ...req,
              view: { ...req.view, selfId: 100 },
            }),
          ).rejects.toThrow("GAME_CONFLICT");
        }
        if (req.kind === "SPEECH")
          onEntry?.(
            library!.entries.find((e) => e.id === req.experience?.[0]?.id),
            req.view.selfRole,
          );
        return mock.decide(req);
      },
    },
    hooks: {
      async onCheckpoint(checkpoint, record) {
        if (record) decisions.push(record);
        if ((!tested && checkpoint.batch) || checkpoint.state.phase === "GAME_OVER") {
          snapshot.checkpoint = checkpoint;
          snapshot.decisions = decisions;
          game.handle.revision++;
          await saveActiveGame(user, { handle: game.handle, snapshot });
        }
      },
    },
  });
  expect(toPlayerView(snapshot.checkpoint.state, 0).reveal).toBeTruthy();
  await finishActiveGame(user, game.handle);
  await finishActiveGame(user, game.handle);
  return snapshot.gameSessionId!;
}
async function manual(id: string, retry = false, method = "detailed", again = false) {
  const {info} = await loadSource(user,id);
  const response = await confirmLearning(user,{
    requestId:crypto.randomUUID(), confirm:true,locale:"en",
    items:[{id,source:info.source,previous:info.previous,method,again}],
  },retry);
  return response.jobs[0]!.runId;
}
it("diagnoses a four-seat failure and learns only safe findings after explicit retry", async () => {
  await db.query("update public.user_credits set games_remaining=1 where user_id=$1", [user]);
  vi.stubEnv("LLM_PROVIDER", "qwen");
  vi.stubEnv("LLM_MODEL", "auto");
  vi.stubEnv("LLM_BASE_URL", "https://offline.invalid");
  vi.stubEnv("LLM_API_KEY", "offline-only");
  vi.stubEnv("EXPERIENCE_PLATFORM_DAILY_USER_CALLS", "9");
  const valid = { ...tactic, category: "GENERAL" };
  const invalid = { ...valid, tags: ["private-tag"] };
  const privateText = { ...valid, content: "林默提出的队伍" };
  const review = { analysis: "private-analysis", feedback: [], proposals: [] };
  let retry = false;
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const { messages } = JSON.parse(String(init.body));
    const data = JSON.parse(messages[1].content);
    const respond = (raw: unknown) => Response.json({
      choices: [{ message: { content: typeof raw === "string" ? raw : JSON.stringify(raw) } }],
    });
    if (data.findings) {
      expect(data.findings).toHaveLength(4);
      expect(JSON.stringify(data)).not.toMatch(/private-|林默/);
      return respond({ operations: [{ op: "ADD", value: valid, reason: "Public evidence" }] });
    }
    expect(messages[0].content).toContain('必须返回 "feedback":[]');
    if (retry) return respond({ ...review, proposals: [invalid, valid, privateText] });
    switch (data.seat) {
      case 0: return respond('{"analysis":"private-truncated');
      case 2: return respond({ ...review, proposals: [invalid] });
      case 3: return respond({ ...review, proposals: [privateText] });
      default: return respond({ ...review, feedback: [{ id: crypto.randomUUID(), verdict: "UNKNOWN", reason: "Unknown" }] });
    }
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    const id = await play(42, undefined, "platform", 1);
    await manual(id);
    await runDue();
    await runDue();
    expect(fetcher).toHaveBeenCalledTimes(4);
    const status = async () => (await learningRoute(request("GET"), id, "status")).json();
    const failed = await status();
    expect(failed).toMatchObject({ stage: "failed", retryable: true, total: 4 });
    expect(failed.steps.slice(1)).toMatchObject([
      { seat: 0, metrics: { error: "INVALID_JSON", issue: { path: "$" } } },
      { seat: 2, metrics: { error: "INVALID_ENUM", rejected: 1, issue: { path: "$.proposals[0].tags[0]" } } },
      { seat: 3, metrics: { error: "PRIVACY", issue: { path: "$.proposals[0].content" } } },
      { seat: 4, metrics: { error: "INVALID_SCOPE", issue: { path: "$.feedback[0].id" } } },
    ]);
    expect(JSON.stringify(failed)).not.toMatch(/private-|林默/);
    retry = true;
    await manual(id, true);
    await runDue();
    const complete = await status();
    expect(complete).toMatchObject({ stage: "complete", retryable: false });
    expect(complete.steps.slice(-4)).toMatchObject(Array(4).fill({
      state: "ok", metrics: { rejected: 2, issue: { code: "INVALID_ENUM", path: "$.proposals[0].tags[0]" } },
    }));
    expect(JSON.stringify(complete)).not.toMatch(/private-|林默/);
    expect((await libraryRepository(user).read()).entries).toMatchObject([valid]);
    await expect(manual(id, true)).rejects.toThrow("CONFLICT");
    await expect(manual(id, false, "detailed", true)).rejects.toThrow("BUDGET");
    expect(fetcher).toHaveBeenCalledTimes(9);
    vi.stubEnv("EXPERIENCE_PLATFORM_DAILY_USER_CALLS", "14");
    await manual(id, false, "detailed", true);
    await runDue();
    expect(fetcher).toHaveBeenCalledTimes(14);
    expect((await status()).reports).toHaveLength(1);
    expect((await libraryRepository(user).read()).entries).toMatchObject([valid]);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
}, 30000);
it("separates provider refusals from malformed fields without storing provider text", async () => {
  const id = await play(54);
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const { seat } = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
    if (seat === 0) return Response.json({ error: { message: "private-response" } }, { status: 403 });
    const content = JSON.stringify({ analysis: "private-analysis", proposals: [], feedback: "private-value" });
    return Response.json({ choices: [{ message: { content } }] });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    await manual(id);
    for (let i = 0; i < 5; i++) await runBatch(user, id, "offline-only");
    const { status } = await loadSource(user, id);
    expect(status?.stage).toBe("failed");
    expect(status?.steps.find((s) => s.seat === 0)?.metrics).toMatchObject({
      error: "PROVIDER_REJECTED", httpStatus: 403,
    });
    expect(status?.steps.find((s) => s.seat === 1)?.metrics).toMatchObject({
      error: "INVALID_FORMAT", issue: { path: "$.feedback" },
    });
    expect(JSON.stringify(status)).not.toContain("private-");
    expect(fetcher).toHaveBeenCalledTimes(5);
  } finally {
    vi.unstubAllGlobals();
  }
}, 20000);
it("starts a production v5 game once and runs platform learning without charging again", async () => {
  await db.query("update public.user_credits set games_remaining=1 where user_id=$1", [user]);
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const data = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
    const result = data.findings ? { operations: [] } : { analysis: "offline", feedback: [], proposals: [] };
    return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
  });
  vi.stubEnv("LLM_PROVIDER", "openai");
  vi.stubEnv("LLM_BASE_URL", "https://offline.invalid");
  vi.stubEnv("LLM_MODEL", "offline");
  vi.stubEnv("LLM_API_KEY", "offline-only");
  vi.stubGlobal("fetch", fetcher);
  try {
    const id = await play(42, undefined, "platform");
    await runDue();
    expect(fetcher).not.toHaveBeenCalled();
    expect(await exp(user, "status", { id })).toBeNull();
    expect((await loadSource(user,id)).info).toMatchObject({stage:"unlearned",detailedCalls:6});
    await manual(id);
    expect(await exp(user,"claim",{id,source:"platform"})).toBeNull();
    await runDue();
    await runDue();
    expect(await exp(user, "status", { id })).toMatchObject({ stage: "complete" });
    expect(fetcher).toHaveBeenCalledTimes(6);
    const { rows } = await db.query(`select games_remaining, ai_calls_used from public.user_credits
      join public.game_sessions using (user_id) where user_id=$1`, [user]);
    expect(rows).toEqual([{ games_remaining: 0, ai_calls_used: 1 }]);
  } finally {
    vi.unstubAllGlobals();
    vi.unstubAllEnvs();
  }
}, 30000);
it("learns once, locks, transfers Merlin strategy and disables across three v5 games", async () => {
  const key = "temporary-key-only";
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const { messages } = JSON.parse(String(init.body));
    const data = JSON.parse(messages[1].content);
    expect(messages[1].content).not.toContain(key);
    const result = data.findings
      ? { operations: [{ op: "ADD", value: tactic, reason: "Conceal knowledge" }] }
      : { analysis: "personal evaluation", feedback: [], proposals: data.role === "MERLIN" ? [tactic] : [] };
    return Response.json({
      choices: [{ message: { content: JSON.stringify(result) } }],
      usage: { prompt_tokens: 85, completion_tokens: 30 },
    });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    const id = await play(42);
    await manual(id);
    await Promise.all([runBatch(user, id, key), runBatch(user, id, key)]);
    for (let n = 0; n < 6; n++) await runBatch(user, id, key);
    const status = await exp<{ stage: string; summary: unknown }>(user, "status", { id });
    expect(status.stage).toBe("complete");
    expect(fetcher).toHaveBeenCalledTimes(6);
    expect(JSON.stringify(status)).not.toContain(key);
    expect(await exp(crypto.randomUUID(), "status", { id })).toBeNull();
    const repo = libraryRepository(user);
    const first = await repo.read();
    expect(first.entries).toHaveLength(1);
    const entry = first.entries[0]!;
    manage(first, "edit", { revision: first.revision, locked: true }, entry.id);
    expect(await repo.write(first)).toBe(true);
    expect(await repo.write(first)).toBe(false);
    let found = false;
    await play(31, (e, role) => {
      if (role === "MERLIN") {
        found = true;
        expect(e?.id).toBe(entry.id);
      } else expect(e).toBeUndefined();
    });
    expect(found).toBe(true);
    const second = await repo.read();
    manage(second, "edit", { revision: second.revision, mode: "DISABLED" }, entry.id);
    await repo.write(second);
    await play(44, (e) => expect(e).toBeUndefined());
    expect(await exp(user, "status", { id })).toMatchObject({ stage: "complete", summary: status.summary });
    await db.query("update public.game_sessions set review_snapshot=null where id=$1", [id]);
    expect(await exp(user, "status", { id })).toBeNull();
    expect((await repo.read()).entries[0]?.mode).toBe("DISABLED");
  } finally {
    vi.unstubAllGlobals();
  }
}, 30000);
it("does not automatically resend unknown charges and grants one supplemental pass", async () => {
  const id = await play(33);
  const runId=await manual(id);
  const payload = { id, runId, source: "user" };
  const batch = await exp<{ steps: { claim: string; seat: number }[] }>(user, "manual_claim", payload);
  const one = batch.steps.find((s) => s.seat === 0)!;
  const step = { id, runId, seat: 0, claim: one.claim };
  expect(await exp(user, "manual_sent", step)).toBe(true);
  expect(await exp(user, "manual_sent", step)).toBe(false);
  await db.query(
    "update public.experience_learning_steps set until_at=now()-interval '1 minute' where session_id=$1",
    [id],
  );
  const resumed = await exp<{ steps: { state: string; seat: number }[] }>(user, "manual_claim", payload);
  expect(resumed.steps.find((s) => s.seat === 0)?.state).toBe("unknown");
  await db.query(
    "update public.experience_learning_steps set state='failed' where session_id=$1 and seat>=0",
    [id],
  );
  await exp(user, "manual_claim", payload);
  await manual(id,true);
  expect(await exp(user, "retry", { id })).toBeNull();
  await db.query("update public.game_sessions set review_snapshot=null where id=$1", [id]);
  expect(await exp(user, "manual_claim", payload)).toBeNull();
}, 20000);

it("settles partial learning, retries only the failed reviewer and curator, and expires secrets", async () => {
  const id = await play(54);
  let bad = true;
  const fetcher = vi.fn(async (_url: string, init: RequestInit) => {
    const data = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
    const result = data.findings
      ? { operations: [] }
      : bad && data.seat === 2
        ? { invalid: true }
        : { analysis: "analysis", feedback: [], proposals: [] };
    return Response.json({ choices: [{ message: { content: JSON.stringify(result) } }] });
  });
  vi.stubGlobal("fetch", fetcher);
  try {
    await manual(id);
    expect(await exp(null, "manual_due")).toEqual([]);
    expect(await runBatch(user, id)).toBe(false);
    for (let n = 0; n < 5; n++) await runBatch(user, id, "offline-only");
    expect(fetcher).toHaveBeenCalledTimes(6);
    expect(await exp(user, "status", { id })).toMatchObject({ stage: "partial", retryable: true });
    await manual(id,true);
    bad = false;
    for (let n = 0; n < 5; n++) await runBatch(user, id, "offline-only");
    expect(fetcher).toHaveBeenCalledTimes(8);
    expect(await exp(user, "status", { id })).toMatchObject({
      stage: "complete",
      retryable: false,
      attempt: 1,
    });
    const another = await play(52);
    await manual(another);
    await db.query(
      "update public.experience_learning_jobs set expires_at=now()-interval '1 second' where session_id=$1",
      [another],
    );
    await exp(null, "manual_due");
    expect(await exp(user, "status", { id: another })).toMatchObject({ stage: "expired", retryable: false });
    expect(await exp(user, "claim", { id: another, source: "user" })).toBeNull();
  } finally {
    vi.unstubAllGlobals();
  }
}, 20000);

it("migrates old pending, in-flight and completed records, learns from a real v1 public replay only",async () => {
  user = mocked.user = legacyOwner;
  const [id,pending,sent,complete,missingModel] = legacyIds as [string,string,string,string,string];
  expect((await loadSource(user,pending)).info.stage).toBe("unlearned");
  expect((await loadSource(user,sent)).info.unknown).toBe(true);
  expect((await loadSource(user,complete)).status?.summary.skipped).toEqual(["FULL"]);
  expect((await loadSource(user,missingModel)).info.unavailable).toBe("MODEL");
  expect(await exp(null,"manual_due")).toEqual([]);
  await expect(manual(sent,false,"public",true)).rejects.toThrow("CONFLICT");
  expect(await exp(user,"sent",{id:pending})).toBeNull();
  const provider = vi.fn(async (_url:string,init:RequestInit) => {
    const data = JSON.parse(JSON.parse(String(init.body)).messages[1].content);
    expect(data.publicReplay.phase).toBe("GAME_OVER");
    expect(data.publicReplay.reveal.roles).toBeTruthy();
    expect(JSON.stringify(data)).not.toMatch(/cards|reasoning|memory|knowledge|decisions|selfRole|feedback|persona|library/);
    const reply = {operations:[{op:"ADD",value:tactic,reason:"Use public clues"}]};
    return Response.json({choices:[{message:{content:JSON.stringify(reply)}}]});
  });
  vi.stubEnv("LLM_PROVIDER","openai"); vi.stubEnv("LLM_API_KEY","test-only"); vi.stubEnv("LLM_MODEL","offline");
  vi.stubGlobal("fetch",provider);
  try {
    const info=(await loadSource(user,id)).info;
    expect(info).toMatchObject({stage:"unlearned",detailedCalls:null});
    const body = { requestId:crypto.randomUUID(),confirm:true,locale:"zh",
      items:[{id,method:"public",previous:null,source:"platform",again:false}] };
    const preview=await batchRoute(request("POST",{ids:[id]}),"preview");
    expect(preview.status).toBe(200);
    expect((await batchRoute(request("POST",{...body,review:{}}),"start")).status).toBe(400);
    expect((await batchRoute(request("POST",{...body,confirm:false}),"start")).status).toBe(400);
    expect(provider).not.toHaveBeenCalled();
    vi.stubEnv("EXPERIENCE_PLATFORM_DAILY_USER_CALLS","0");
    await expect(confirmLearning(user,body)).rejects.toThrow("BUDGET");
    vi.stubEnv("EXPERIENCE_PLATFORM_DAILY_USER_CALLS","1");
    const first=await confirmLearning(user,body);
    expect(first.duplicate).toBe(false);
    expect((await confirmLearning(user,body)).duplicate).toBe(true);
    await expect(manual(pending,false,"public")).rejects.toThrow("BUDGET");
    await runDue();
    expect(provider).not.toHaveBeenCalled(); // old sent request still holds the account lease
    await db.query("update public.experience_learning_steps set until_at=now()-interval '1 second' where session_id=$1",[sent]);
    await runDue(); await runDue();
    expect((await loadSource(user,sent)).status?.steps[0]?.state).toBe("unknown");
    expect(provider).toHaveBeenCalledTimes(1);
    expect((await loadSource(user,id)).info.stage).toBe("complete");
    const entry=(await libraryRepository(user).read()).entries[0]!;
    expect(entry.stats.used).toBe(0);
    vi.stubEnv("EXPERIENCE_PLATFORM_DAILY_USER_CALLS","2");
    await expect(manual(id,false,"public")).rejects.toThrow("CONFLICT");
    await manual(id,false,"public",true);
    await runDue();
    expect(provider).toHaveBeenCalledTimes(2);
    expect((await libraryRepository(user).read()).entries).toEqual([entry]);
    expect((await loadSource(user,id)).reports).toHaveLength(1);
    expect((await db.query("select calls from public.experience_usage where user_id=$1",[user])).rows).toEqual([{calls:2}]);
    mocked.user=crypto.randomUUID();
    expect((await learningRoute(request("GET"),id,"status")).status).toBe(404);
    expect((await batchRoute(request("POST",body),"start")).status).toBe(404);
    await db.query("update public.game_sessions set review_snapshot=null where id=$1",[id]);
    expect((await db.query("select * from public.experience_reports where session_id=$1",[id])).rows).toEqual([]);
    expect((await db.query("select * from public.experience_sources where session_id=$1",[id])).rows).toEqual([]);
  } finally {vi.unstubAllEnvs();vi.unstubAllGlobals();}
},30000);

it("rejects implicit BYOK continuation, forged source, invalid game and stale claim after deletion",async () => {
  const id = await play(31);
  const step = () => learningRoute(request("POST",{apiKey:"old-client-key"}),id,"continue");
  expect((await step()).ok).toBe(false);
  const body = { requestId:crypto.randomUUID(),confirm:true,locale:"en",
    items:[{id,method:"detailed",previous:null,source:"platform",again:false}] };
  expect((await batchRoute(request("POST",body),"start")).ok).toBe(false);
  const runId = await manual(id);
  expect((await step()).status).toBe(400);
  const batch = await exp<{steps:{claim:string;seat:number}[]}>(user,"manual_claim",{id,runId,source:"user"});
  const {claim,seat} = batch.steps.find(s => s.claim)!;
  await db.query("update public.game_sessions set review_snapshot=null where id=$1",[id]);
  expect(await exp(user,"manual_sent",{id,runId,claim,seat})).toBeNull();
  const bad = await play(42);
  await db.query("update public.game_sessions set review_snapshot=jsonb_set(review_snapshot,'{view,phase}','\"TEAM_VOTE\"') where id=$1",[bad]);
  expect((await loadSource(user,bad)).info.unavailable).toBe("DATA");
  await expect(manual(bad,false,"public")).rejects.toThrow("UNAVAILABLE");
},30000);

it("reserves a platform batch atomically, enforces global limits, and leaves payment records unchanged", async () => {
  await db.query("update public.user_credits set games_remaining=2 where user_id=$1",[user]);
  const ids = [await play(31,undefined,"platform"), await play(42,undefined,"platform")];
  const balances = async () => (await db.query(`
    select games_remaining,
      (select jsonb_agg(to_jsonb(g)-'review_snapshot' order by id) from public.game_sessions g where user_id=$1) games,
      (select jsonb_agg(to_jsonb(r) order by request_id) from public.game_start_requests r where user_id=$1) starts
    from public.user_credits where user_id=$1`,[user])).rows;
  const before = await balances();
  const payload = {
    requestId:crypto.randomUUID(), confirm:true, locale:"en",
    items:ids.map(id => ({id,method:"public",previous:null,source:"platform",again:false})),
  };
  try {
    vi.stubEnv("EXPERIENCE_PLATFORM_DAILY_GLOBAL_CALLS","0");
    await expect(confirmLearning(user,payload)).rejects.toThrow("BUDGET");
    vi.stubEnv("EXPERIENCE_PLATFORM_DAILY_GLOBAL_CALLS","1000");
    vi.stubEnv("EXPERIENCE_PLATFORM_DAILY_USER_CALLS","1");
    await expect(confirmLearning(user,payload)).rejects.toThrow("BUDGET");
    expect(await exp(user,"status",{id:ids[0]})).toBeNull();
    vi.stubEnv("EXPERIENCE_PLATFORM_DAILY_USER_CALLS","2");
    vi.stubEnv("EXPERIENCE_LEARNING_ENABLED","false");
    await expect(confirmLearning(user,payload)).rejects.toThrow("PAUSED");
    vi.stubEnv("EXPERIENCE_LEARNING_ENABLED","true");
    const jobs = await confirmLearning(user,payload);
    expect(jobs.jobs).toHaveLength(2);
    expect((await db.query("select reserved from public.experience_learning_jobs where user_id=$1",[user])).rows)
      .toEqual([{reserved:1},{reserved:1}]);
    const fake = vi.fn(async() => Response.json({choices:[{message:{content:'{"operations":[]}'}}]}));
    vi.stubGlobal("fetch",fake);
    vi.stubEnv("LLM_PROVIDER","openai");
    vi.stubEnv("LLM_API_KEY","test-only");
    vi.stubEnv("LLM_MODEL","offline");
    await Promise.all([runDue(),runDue()]);
    await runDue();
    expect(fake).toHaveBeenCalledTimes(2);
    expect(await balances()).toEqual(before);
    expect((await db.query("select calls from public.experience_usage where user_id=$1",[user])).rows).toEqual([{calls:2}]);
    for (const role of ["anon","authenticated"]) {
      await expect(db.transaction(async tx => {
        await tx.exec("set local role "+role);
        await tx.query("select * from public.experience_sources");
      })).rejects.toThrow("permission denied");
    }
  } finally {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  }
},30000);

function reserveVoice(owner: string, characters: number) {
  return db.transaction(async (tx) => {
    await tx.exec("set local role service_role");
    const response = await tx.query<{ allowed: boolean }>(
      "select public.reserve_tts_quota($1, $2) as allowed",
      [owner, characters],
    );
    return response.rows[0]!.allowed;
  });
}

describe("retiring ten-player games", () => {
  it.each(migrationGames)("cleans only the retired size and preserves billing ($count seats)", async ({ count, userId, snapshot, writerId }) => {
    const { rows } = await db.query(`select
      (select count(*)::int from public.active_games where user_id=$1) as saves,
      count(review_snapshot)::int as reviews, count(player_count)::int as summaries,
      count(*) filter (where status='active')::int as active_sessions, count(*)::int as sessions
      from public.game_sessions where user_id=$1`, [userId]);
    const retained = count === 9 ? 1 : 0;
    expect(rows[0]).toEqual({ saves: retained, reviews: retained, summaries: retained, active_sessions: retained, sessions: 2 });
    const resume = command("resume", { gameId: snapshot.gameId, writerId }, userId);
    if (retained) expect((await resume).snapshot.checkpoint.state.config.playerCount).toBe(9);
    else await expect(resume).rejects.toThrow("GAME_GONE");
  });

  it("rejects a ten-player start before charging and prevents old database clients from restoring a review", async () => {
    const snapshot = { ...savedGame(7, 0, 10), aiMode: "remote" };
    const payload = { snapshot, writerId: crypto.randomUUID(), aiCallLimit: 100 };
    const balance = () => db.query("select games_remaining from public.user_credits where user_id=$1", [user]);
    const before = (await balance()).rows;
    expect((await startRoute(request("POST", payload))).status).toBe(400);
    await expect(command("start", payload)).rejects.toThrow(/player_count/);
    expect((await balance()).rows).toEqual(before);
    expect((await command("read"))).toBeNull();
    const retired = migrationGames.find(game => game.count === 10)!;
    await expect(db.query("update public.game_sessions set player_count=10, review_snapshot=$2 where user_id=$1",
      [retired.userId, JSON.stringify({ summary: { playerCount: 10 }, view: { players: snapshot.checkpoint.state.players } })])).rejects.toThrow(/player_count/);
  });
});

describe("Watcha paid game starts", () => {
  const makeStart = () => ({ snapshot: { ...savedGame(), aiMode: "remote" as const }, writerId: crypto.randomUUID() });
  const successfulCharge = () => Response.json({ consumed: 1, entitlement: { type: "quota", remaining: 4 } });
  const sessionCount = async () => (await db.query<{ count: number }>(
    "select count(*)::int as count from public.game_sessions where user_id=$1", [user],
  )).rows[0]!.count;

  beforeEach(async () => {
    vi.stubEnv("WATCHA_PAY_API_KEY", "test-key");
    vi.stubEnv("WATCHA_PAY_ENTITLEMENT_ID", "ent_test");
    await db.query("update public.user_credits set games_remaining=0 where user_id=$1", [user]);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it("uses local credits first and leaves mock and BYOK games outside paid quota", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    await db.query("update public.user_credits set games_remaining=1 where user_id=$1", [user]);
    const start = makeStart();
    const first = await startActiveGame(user, start);
    expect(first?.snapshot.gameSessionId).toBeTruthy();
    await command("abandon", { gameId: start.snapshot.gameId, takeover: true });
    const byok = makeStart();
    const custom = await startActiveGame(user, { ...byok, snapshot: { ...byok.snapshot, model: { provider: "openai", model: "my-model" } } });
    expect(custom?.snapshot.gameSessionId).toBeTruthy();
    await command("abandon", { gameId: byok.snapshot.gameId, takeover: true });
    const mock = await startActiveGame(user, { snapshot: savedGame(), writerId: crypto.randomUUID() });
    expect(mock?.snapshot.gameSessionId).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("serializes new starts and retries across tabs, then resumes the paid session", async () => {
    const started = Promise.withResolvers<void>();
    const provider = Promise.withResolvers<Response>();
    const fetchMock = vi.fn(() => { started.resolve(); return provider.promise; });
    vi.stubGlobal("fetch", fetchMock);
    const start = makeStart();
    const gameId = start.snapshot.gameId;
    const inFlight = startRoute(request("POST", start));
    await Promise.race([started.promise, inFlight.then(() => { throw new Error("Start returned before contacting Watcha"); })]);
    try {
      const [duplicate, otherGame, otherTab, abandon, summary] = await Promise.all([
        startRoute(request("POST", start)),
        startRoute(request("POST", makeStart())),
        resumeRoute(request("POST", { gameId, writerId: crypto.randomUUID() })),
        DELETE(request("DELETE", { gameId, takeover: true })),
        GET(request("GET")),
      ]);
      expect(duplicate.status).toBe(503);
      expect(duplicate.headers.has("retry-after")).toBe(true);
      expect(otherGame.status).toBe(409);
      expect(otherTab.status).toBe(503);
      expect(abandon.status).toBe(409);
      const status = await summary.json();
      expect(status).toMatchObject({ summary: { gameId, chargePending: true, occupied: false } });
      expect(JSON.stringify(status)).not.toMatch(/idempotencyKey|entitlementId|rngState/);
      expect(await sessionCount()).toBe(0);
    } finally {
      provider.resolve(successfulCharge());
    }
    const first = await inFlight;
    expect(first.status).toBe(200);
    const envelope = await first.json();
    const duplicate = await startRoute(request("POST", start));
    expect((await duplicate.json()).snapshot.gameSessionId).toBe(envelope.snapshot.gameSessionId);
    const resumed = await resumeRoute(request("POST", { gameId, writerId: crypto.randomUUID(), takeover: true }));
    expect((await resumed.json()).snapshot.gameSessionId).toBe(envelope.snapshot.gameSessionId);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(await sessionCount()).toBe(1);
  });

  it("clears an unpaid start after definitive quota exhaustion", async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(Response.json({ error: { code: "insufficient_quota" } }, { status: 409 }));
    vi.stubGlobal("fetch", fetchMock);
    const start = makeStart();
    const result = await startRoute(request("POST", start));
    expect(result.status).toBe(402);
    expect(await result.json()).toEqual({ code: "NO_GAME_CREDITS" });
    expect(await (await GET(request("GET"))).json()).toEqual({ summary: null });
    expect(await sessionCount()).toBe(0);
    expect((await startRoute(request("POST", start))).status).toBe(402);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fetchMock.mockResolvedValueOnce(successfulCharge());
    expect((await startRoute(request("POST", makeStart()))).status).toBe(200);
    expect(JSON.parse(fetchMock.mock.calls[0]![1].body).idempotency_key).not.toBe(JSON.parse(fetchMock.mock.calls[1]![1].body).idempotency_key);
  });

  it.each(["uncertain provider result", "database failure after consume"])("retries the original key after %s", async failure => {
    const start = makeStart();
    const gameId = start.snapshot.gameId;
    const chargedKeys = new Set<string>();
    let remaining = 5;
    const fetchMock = vi.fn(async (_url: string, options: RequestInit) => {
      const sent = JSON.parse(String(options.body));
      expect(sent).toMatchObject({ amount: 1, user_id: user, entitlement_id: "ent_test", idempotency_key: expect.any(String) });
      const first = chargedKeys.size === 0;
      if (!chargedKeys.has(sent.idempotency_key)) {
        chargedKeys.add(sent.idempotency_key);
        remaining -= sent.amount;
      }
      if (first && failure === "uncertain provider result") throw new Error("request timed out");
      if (first && failure === "database failure after consume") {
        await db.query("update public.game_start_requests set watcha_ai_call_limit=0 where user_id=$1", [user]);
      }
      return Response.json({ consumed: 1, entitlement: { type: "quota", remaining } });
    });
    vi.stubGlobal("fetch", fetchMock);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect((await startRoute(request("POST", start))).status).toBe(503);
    expect(remaining).toBe(4);
    expect(await sessionCount()).toBe(0);
    const state = await (await GET(request("GET"))).json();
    expect(state.summary).toMatchObject({ gameId, chargePending: true });
    await db.query("update public.game_start_requests set watcha_claim_until=now()-interval '1 second', watcha_ai_call_limit=250 where user_id=$1", [user]);
    const retried = await resumeRoute(request("POST", { gameId, writerId: crypto.randomUUID() }));
    expect(retried.status).toBe(200);
    expect((await retried.json()).snapshot.gameId).toBe(gameId);
    expect(await sessionCount()).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(remaining).toBe(4);
  });
});

describe("speech synthesis", () => {
  it("requires a public portrait seed for local speech", async () => {
    vi.stubEnv("NEXT_PUBLIC_REQUIRE_AUTH", "false");
    mocked.synthesize.mockReset().mockResolvedValue(new Uint8Array([1, 2]));
    try {
      const speech = { text: "Hello", playerId: 2 };
      for (const avatarSeed of [undefined, -1, 1.5, 0x100000000]) {
        expect((await voiceRoute(request("POST", { ...speech, avatarSeed }))).status).toBe(400);
      }
      const local = { ...speech, avatarSeed: 0xffffffff };
      expect((await voiceRoute(request("POST", local))).status).toBe(200);
      expect(mocked.synthesize).toHaveBeenCalledExactlyOnceWith(expect.anything(), local, expect.any(AbortSignal));
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reads only the latest saved public AI speech and leaves game credits alone", async () => {
    vi.stubEnv("NEXT_PUBLIC_REQUIRE_AUTH", "true");
    mocked.synthesize.mockReset().mockResolvedValue(new Uint8Array([1, 2]));
    try {
      const first = (await startActiveGame(user, { snapshot: savedGame(42, 0), writerId: crypto.randomUUID() }))!;
      const handle = { ...first.handle, revision: 1 };
      const publicText = "I'd put Seats 2 and 4 on this team.";
      const aiSpeech = { seq: 0, playerId: 1, phase: "TEAM_BUILDING" as const, missionIndex: 0, attempt: 0, content: publicText };
      const privateReasoning = "Private plan for the next round";
      const snapshot = {
        ...first.snapshot,
        checkpoint: { state: { ...first.snapshot.checkpoint.state, speeches: [aiSpeech] }, batch: null },
        decisions: [{
          playerId: 1, kind: "TEAM_PROPOSAL", phase: "TEAM_BUILDING", missionIndex: 0,
          action: { type: "PROPOSE_TEAM", playerId: 1, team: [1, 3], statement: publicText },
          result: { fallback: false, payload: { reasoning: privateReasoning, team: [1, 3], statement: publicText } },
          rescued: false, auto: false, latencyMs: 0,
        }],
      };
      expect((await PUT(request("PUT", { handle, snapshot }))).status).toBe(200);
      expect((await voiceRoute(request("POST", { handle, seq: 0, text: privateReasoning }))).status).toBe(400);
      expect((await voiceRoute(request("POST", { handle, seq: 0, avatarSeed: 123 }))).status).toBe(400);
      const response = await voiceRoute(request("POST", { handle, seq: 0 }));
      expect(response.status).toBe(200);
      expect(response.headers.get("content-type")).toBe("audio/mpeg");
      expect(mocked.synthesize.mock.calls[0]?.[1]).toEqual({ text: publicText, playerId: 1, avatarSeed: snapshot.avatarSeed });
      expect((await db.query("select games_remaining from public.user_credits where user_id=$1", [user])).rows).toEqual([{ games_remaining: 2 }]);

      const nextHandle = { ...handle, revision: 2 };
      const humanSpeech = { ...aiSpeech, seq: 1, playerId: 0, content: "Human turn" };
      snapshot.checkpoint.state.speeches.push(humanSpeech);
      expect((await PUT(request("PUT", { handle: nextHandle, snapshot }))).status).toBe(200);
      for (const seq of [0, 1]) expect((await voiceRoute(request("POST", { handle: nextHandle, seq }))).status).toBe(409);
      await command("resume", { gameId: handle.gameId, writerId: crypto.randomUUID(), takeover: true });
      expect((await voiceRoute(request("POST", { handle, seq: 0 }))).status).toBe(409);
      expect(mocked.synthesize).toHaveBeenCalledTimes(1);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("synthesizes the presented speech while the engine has another speech queued", async () => {
    vi.stubEnv("NEXT_PUBLIC_REQUIRE_AUTH", "true");
    mocked.synthesize.mockReset().mockResolvedValue(new Uint8Array([1, 2]));
    try {
      const first = (await startActiveGame(user, { snapshot: savedGame(), writerId: crypto.randomUUID() }))!;
      const rng = createRng(first.snapshot.rngState);
      const controller = new AbortController();
      const decisions: DecisionRecord[] = [];
      const states = [] as ActiveGameSnapshot["checkpoint"]["state"][];
      const state = first.snapshot.checkpoint.state;
      await expect(runGame({ state, rng, client: createMockAiClient(rng), signal: controller.signal, hooks: {
        onCheckpoint: ({ state }, record) => {
          if (record) {
            states.push(state);
            decisions.push(record);
          }
        },
        onState: (state) => { if (state.speeches.length === 2) controller.abort(); },
      } })).rejects.toMatchObject({ name: "AbortError" });
      const handle = { ...first.handle, revision: 1 };
      const [presentedState, generatedState] = states;
      const snapshot = { ...first.snapshot, presentedState, checkpoint: { state: generatedState, batch: null }, decisions };
      expect((await PUT(request("PUT", { handle, snapshot }))).status).toBe(200);
      expect((await voiceRoute(request("POST", { handle, seq: 1 }))).status).toBe(409);
      expect((await voiceRoute(request("POST", { handle, seq: 0 }))).status).toBe(200);
      expect(mocked.synthesize.mock.calls[0]?.[1]).toEqual({
        text: presentedState!.speeches[0]!.content, playerId: presentedState!.speeches[0]!.playerId, avatarSeed: snapshot.avatarSeed,
      });

      const nextHandle = { ...handle, revision: 2 };
      expect((await PUT(request("PUT", { handle: nextHandle, snapshot: { ...snapshot, presentedState: undefined } }))).status).toBe(200);
      expect((await voiceRoute(request("POST", { handle: nextHandle, seq: 0 }))).status).toBe(409);
      expect((await voiceRoute(request("POST", { handle: nextHandle, seq: 1 }))).status).toBe(200);
      expect(mocked.synthesize).toHaveBeenCalledTimes(2);
    } finally {
      vi.unstubAllEnvs();
    }
  });

  it("reserves the call and character budgets atomically, and resets on a new UTC day", async () => {
    await db.query(`insert into public.tts_usage values ($1, (now() at time zone 'UTC')::date, 199, 49990)`, [user]);
    const competing = await Promise.all([reserveVoice(user, 10), reserveVoice(user, 10), reserveVoice(user, 10)]);
    expect(competing.filter(Boolean)).toHaveLength(1);
    expect(await reserveVoice(user, 1)).toBe(false);

    await db.query("update public.tts_usage set calls=1 where user_id=$1", [user]);
    expect(await reserveVoice(user, 1)).toBe(false);
    await db.query("update public.tts_usage set usage_day=usage_day-1 where user_id=$1", [user]);
    expect(await reserveVoice(user, 10)).toBe(true);
    expect((await db.query("select calls,characters from public.tts_usage where user_id=$1", [user])).rows)
      .toEqual([{ calls: 1, characters: 10 }]);
    await expect(db.transaction(async (tx) => {
      await tx.exec("set local role authenticated");
      await tx.query("select public.reserve_tts_quota($1, 10)", [user]);
    })).rejects.toThrow("permission denied");
  });
});

describe("active game SQL and authenticated routes", () => {
  it("atomically charges once, enforces a single slot and resumes without credits", async () => {
    await db.query("update public.user_credits set games_remaining=1 where user_id=$1", [user]);
    const snapshot = { ...savedGame(), aiMode: "remote" as const };
    const payload = { snapshot, writerId: crypto.randomUUID() };
    const first = await startActiveGame(user, payload);
    const duplicate = await startActiveGame(user, payload);
    expect(duplicate).toEqual(first);
    const credits = await db.query<{ remaining: number }>("select games_remaining as remaining from public.user_credits where user_id=$1", [user]);
    expect(credits.rows[0]!.remaining).toBe(0);
    await expect(startActiveGame(user, { ...payload, snapshot: savedGame() })).rejects.toMatchObject({ code: "GAME_EXISTS" });
    const resumed = await resumeRoute(request("POST", { gameId: snapshot.gameId, writerId: crypto.randomUUID(), takeover: true }));
    expect(resumed.status).toBe(200);
    expect((await resumed.json()).snapshot.gameSessionId).toBe(first!.snapshot.gameSessionId);
  });
  it("rejects stale epochs and AI requests, but accepts repeated writes", async () => {
    const first = await startActiveGame(user, { snapshot: savedGame(), writerId: crypto.randomUUID() });
    const handle = { ...first!.handle, revision: 1 };
    const snapshot = { ...first!.snapshot, paused: true };
    expect((await PUT(request("PUT", { handle, snapshot }))).status).toBe(200);
    expect((await PUT(request("PUT", { handle, snapshot }))).status).toBe(200);
    expect((await resumeRoute(request("POST", { gameId: handle.gameId, writerId: crypto.randomUUID() }))).status).toBe(409);
    await resumeRoute(request("POST", { gameId: handle.gameId, writerId: crypto.randomUUID(), takeover: true }));
    expect((await PUT(request("PUT", { handle: { ...handle, revision: 2 }, snapshot }))).status).toBe(409);
    await expect(command("heartbeat", handle)).rejects.toThrow("GAME_CONFLICT");
  });
  it("requires the active writer header before an AI call", async () => {
    const first = await startActiveGame(user, { snapshot: { ...savedGame(), aiMode: "remote" }, writerId: crypto.randomUUID() });
    const session = first!.snapshot.gameSessionId!;
    await expect(verifyActiveGameRequest(user, session, null)).rejects.toMatchObject({ code: "GAME_CONFLICT" });
    await expect(verifyActiveGameRequest(user, session, JSON.stringify(first!.handle))).resolves.toBeUndefined();
    await expect(authorizeActiveGameAiCall(user, session, JSON.stringify(first!.handle), "platform")).resolves.toBe(true);
    const usage = await db.query<{ ai_calls_used: number }>("select ai_calls_used from public.game_sessions where id=$1", [session]);
    expect(usage.rows[0]!.ai_calls_used).toBe(1);
    await expect(finishActiveGameFromReviewRequest(user, session, null)).rejects.toMatchObject({ code: "GAME_CONFLICT" });
    await command("resume", { gameId: first!.handle.gameId, writerId: crypto.randomUUID(), takeover: true });
    await expect(verifyActiveGameRequest(user, session, JSON.stringify(first!.handle))).rejects.toMatchObject({ code: "GAME_CONFLICT" });
    await expect(authorizeActiveGameAiCall(user, session, JSON.stringify(first!.handle), "platform")).rejects.toMatchObject({ code: "GAME_CONFLICT" });
    expect((await db.query<{ ai_calls_used: number }>("select ai_calls_used from public.game_sessions where id=$1", [session])).rows[0]!.ai_calls_used).toBe(1);
  });
  it("custom-model sessions preserve game credits and never store an API key", async () => {
    const snapshot = { ...savedGame(), aiMode: "remote" as const, model: { provider: "openai" as const, model: "test-model" } };
    const first = (await startActiveGame(user, { snapshot, writerId: crypto.randomUUID() }))!;
    const credits = await db.query<{ remaining: number }>("select games_remaining as remaining from public.user_credits where user_id=$1", [user]);
    expect(credits.rows[0]!.remaining).toBe(2);
    expect(JSON.stringify(first.snapshot)).not.toContain("apiKey");
    await expect(authorizeActiveGameAiCall(user, first.snapshot.gameSessionId!, JSON.stringify(first.handle), "platform")).rejects.toThrow();
    await expect(authorizeActiveGameAiCall(user, first.snapshot.gameSessionId!, JSON.stringify(first.handle), "user")).resolves.toBe(true);
  });
  it("only merges backups from the current generation, never another device's stale backup", async () => {
    const first = (await startActiveGame(user, { snapshot: savedGame(), writerId: crypto.randomUUID() }))!;
    const backup = { snapshot: { ...first.snapshot, paused: true }, handle: { ...first.handle, revision: 3 } };
    const second = await command("resume", { gameId: first.handle.gameId, writerId: crypto.randomUUID(), takeover: true, backup });
    expect(second.snapshot.paused).toBe(true);
    const third = await command("resume", { gameId: first.handle.gameId, writerId: crypto.randomUUID(), takeover: true, backup: { ...backup, handle: { ...backup.handle, revision: 99 }, snapshot: { ...backup.snapshot, paused: false } } });
    expect(third.snapshot.paused).toBe(true);
  });
  it("does not disclose a different user's game and does not permit browser database access", async () => {
    const first = (await startActiveGame(user, { snapshot: savedGame(), writerId: crypto.randomUUID() }))!;
    mocked.user = crypto.randomUUID();
    await db.query("insert into auth.users(id) values ($1)", [mocked.user]);
    expect(await (await GET(request("GET"))).json()).toEqual({ summary: null });
    expect((await DELETE(request("DELETE", { gameId: first.handle.gameId, takeover: true }))).status).toBe(404);
    mocked.user = "";
    expect((await GET(request("GET"))).status).toBe(401);
    for (const role of ["anon", "authenticated"]) {
      await expect(db.transaction(async tx => { await tx.exec(`set local role ${role}`); await tx.query("select * from public.active_games"); })).rejects.toThrow("permission denied");
      await expect(db.transaction(async tx => { await tx.exec(`set local role ${role}`); await tx.query("select public.active_game_command($1,'read','{}')", [user]); })).rejects.toThrow("permission denied");
    }
  });
  it("rejects invalid checkpoints before storing and never returns hidden roles in summaries", async () => {
    const first = (await startActiveGame(user, { snapshot: savedGame(), writerId: crypto.randomUUID() }))!;
    const summary = await (await GET(request("GET"))).json();
    expect(JSON.stringify(summary)).not.toMatch(/MERLIN|MORGANA|reasoning|rngState/);
    const invalid = { ...first.snapshot, schemaVersion: 99 };
    expect((await PUT(request("PUT", { handle: first.handle, snapshot: invalid }))).status).toBe(400);
  });
  it.each([2, 3, 4, 5] as const)("round trips v%i strategies and pending deltas through JSONB and authenticated takeover", async version => {
    const snapshot = savedGame();
    const { harness, harnessByPlayer } = MEMORY_PRESETS.mixed;
    snapshot.schemaVersion = version;
    if (version === 5) {
      const configs = resolveProductionHarnesses(5);
      snapshot.aiMode = "remote";
      snapshot.checkpoint.history = newHistoryCheckpoint(configs);
      snapshot.checkpoint.memory = newMemoryCheckpoint(configs);
      snapshot.checkpoint.experience = { ref: snapshot.gameId, configs: configs.map(c => c.experience!) };
    } else {
      if (version === 3) snapshot.checkpoint.history = newHistoryCheckpoint(resolveGameHarnesses(5,
        { context: { history: { strategy: "hybrid" } } }, { 1: { context: { history: { strategy: "full" } } } }));
      snapshot.checkpoint.memory = newMemoryCheckpoint(resolveGameHarnesses(5, harness, version === 4 ?
        { ...harnessByPlayer, 3: MEMORY_PRESETS.reflective_hybrid.harness } : harnessByPlayer));
    }
    const first = (await startActiveGame(user, { snapshot, writerId: crypto.randomUUID() }))!;
    const rng = createRng(snapshot.rngState);
    const controller = new AbortController();
    const decisions: DecisionRecord[] = [];
    let saved: ActiveGameSnapshot | undefined;
    await expect(runGame({ state: snapshot.checkpoint.state, checkpoint: snapshot.checkpoint,
      rng, client: createMockAiClient(rng), signal: controller.signal, experienceSnapshot: first.library,
      hooks: { onCheckpoint(checkpoint, record) {
        if (record) decisions.push(record);
        if (checkpoint.batch?.base.phase !== "TEAM_VOTE" || checkpoint.batch.cursor !== 1) return;
        saved = { ...first.snapshot, checkpoint, decisions, rngState: rng.getState() };
        controller.abort();
      } },
    })).rejects.toThrow();
    expect(saved!.checkpoint.memory!.deltas.length).toBeGreaterThan(0);
    expect(saved!.checkpoint.batch!.turns.some(t => t?.pendingUpdate)).toBe(true);
    const handle = { ...first.handle, revision: 1 };
    expect((await PUT(request("PUT", { handle, snapshot: saved }))).status).toBe(200);
    expect(await (await GET(request("GET"))).text()).not.toMatch(/roleNotes|memoryTrace|deltas|pendingUpdate/);
    const resumed = await resumeRoute(request("POST", { gameId: handle.gameId, writerId: crypto.randomUUID(), takeover: true }));
    expect(resumed.status).toBe(200);
    const restored: ActiveGameEnvelope = await resumed.json();
    expect(restored.snapshot.schemaVersion).toBe(version);
    expect(restored.snapshot.checkpoint.experience).toEqual(snapshot.checkpoint.experience);
    expect(restored.snapshot.checkpoint.memory).toEqual(saved!.checkpoint.memory);
    expect(restored.snapshot.checkpoint.history).toEqual(snapshot.checkpoint.history);
    expect(restored.snapshot.checkpoint.batch!.turns.map(t => t?.pendingUpdate))
      .toEqual(saved!.checkpoint.batch!.turns.map(t => t?.pendingUpdate));
  });
  it("lease expiry allows recovery and abandon permanently invalidates old writes", async () => {
    const first = (await startActiveGame(user, { snapshot: savedGame(), writerId: crypto.randomUUID() }))!;
    await db.query("update public.active_games set lease_expires_at=now()-interval '1 second' where user_id=$1", [user]);
    expect((await resumeRoute(request("POST", { gameId: first.handle.gameId, writerId: crypto.randomUUID() }))).status).toBe(200);
    expect((await DELETE(request("DELETE", { gameId: first.handle.gameId, takeover: true }))).status).toBe(200);
    await expect(command("save", { ...first.handle, revision: 1, snapshot: first.snapshot })).rejects.toThrow("GAME_GONE");
    await expect(startActiveGame(user, { snapshot: first.snapshot, writerId: first.handle.writerId })).rejects.toMatchObject({ code: "GAME_GONE" });
  });
  it("projects a v4 checkpoint to a private v2 review during cloud completion", async () => {
    const snapshot = savedGame(42);
    snapshot.schemaVersion = 4;
    snapshot.checkpoint.memory = newMemoryCheckpoint(resolveGameHarnesses(5, MEMORY_PRESETS.reflective_structured.harness));
    const first = (await startActiveGame(user, { snapshot: { ...snapshot, aiMode: "remote" }, writerId: crypto.randomUUID() }))!;
    const rng = createRng(snapshot.rngState);
    const decisions: DecisionRecord[] = [];
    let final: ActiveGameSnapshot | undefined;
    await runGame({ state: snapshot.checkpoint.state, checkpoint: snapshot.checkpoint, rng, client: createMockAiClient(rng),
      hooks: { onCheckpoint(checkpoint, record) {
        if (record) decisions.push(record);
        if (checkpoint.state.phase === "GAME_OVER") final = { ...first.snapshot, checkpoint, decisions, rngState: rng.getState() };
      } },
    });
    const handle = { ...first.handle, revision: 1 };
    expect((await PUT(request("PUT", { handle, snapshot: final }))).status).toBe(200);
    expect((await finishRoute(request("POST", handle))).status).toBe(200);
    const row = await db.query<{ review_snapshot: unknown }>("select review_snapshot from public.game_sessions where id=$1",
      [first.snapshot.gameSessionId]);
    const review = row.rows[0]!.review_snapshot;
    expect(isSavedReviewSnapshot(review)).toBe(true);
    expect(review).toMatchObject({ schemaVersion: 2, reflection: expect.any(Array) });
    expect(JSON.stringify(review)).not.toMatch(/memoryUpdate|roleNotes|memoryTrace|currentStrategy/);
  });

  it("finishes and removes the slot atomically; lost completion responses can be retried", async () => {
    const snapshot: ActiveGameSnapshot = { ...savedGame(), aiMode: "remote" };
    const first = (await startActiveGame(user, { snapshot, writerId: crypto.randomUUID() }))!;
    const rng = createRng(snapshot.rngState);
    const final = await runGame({ state: snapshot.checkpoint.state, rng, client: createMockAiClient(rng) });
    await command("save", { ...first.handle, revision: 1, snapshot: { ...first.snapshot, checkpoint: { state: final, batch: null }, rngState: rng.getState() } });
    const handle = { ...first.handle, revision: 1 };
    await expect(command("finish", { ...handle, review: { schemaVersion: 1, summary: { playerCount: 100 } } })).rejects.toThrow();
    expect((await command("read")).handle.gameId).toBe(handle.gameId);
    expect((await db.query<{ status: string }>("select status from public.game_sessions where id=$1", [first.snapshot.gameSessionId])).rows[0]!.status).toBe("active");
    expect((await finishRoute(request("POST", handle))).status).toBe(200);
    expect((await finishRoute(request("POST", handle))).status).toBe(200);
    expect(await command("read")).toBeNull();
    const row = await db.query<{ status: string; review_snapshot: unknown }>("select status, review_snapshot from public.game_sessions where id=$1", [first.snapshot.gameSessionId]);
    expect(row.rows[0]!.status).toBe("ended");
    expect(row.rows[0]!.review_snapshot).toBeTruthy();
  });
  it("negotiates empty save and heartbeat responses while preserving recovery and conflicts", async () => {
    const first = (await startActiveGame(user, { snapshot: savedGame(), writerId: crypto.randomUUID() }))!;
    const rng = createRng(first.snapshot.rngState);
    const final = await runGame({ state: first.snapshot.checkpoint.state, rng, client: createMockAiClient(rng) });
    const snapshot = { ...first.snapshot, checkpoint: { state: final, batch: null }, rngState: rng.getState() };
    const handle = { ...first.handle, revision: 1 };
    const save = { handle, snapshot };
    for (const [put, body] of [[PUT, save], [heartbeatRoute, handle]] as const) {
      const legacy = await put(request("PUT", body));
      expect(legacy.status).toBe(200);
      expect(await legacy.json()).toMatchObject({ snapshot, handle });
      const minimal = request("PUT", body);
      minimal.headers.set("Prefer", "return=minimal");
      const response = await put(minimal);
      expect(response.status).toBe(204);
      expect(response.headers.get("Preference-Applied")).toBe("return=minimal");
      expect((await response.arrayBuffer()).byteLength).toBe(0);
    }
    const resumed = await resumeRoute(request("POST", { gameId: handle.gameId, writerId: crypto.randomUUID(), takeover: true }));
    expect((await resumed.json()).snapshot).toEqual(snapshot);
    for (const [put, body] of [[PUT, save], [heartbeatRoute, handle]] as const) {
      const stale = request("PUT", body);
      stale.headers.set("Prefer", "return=minimal");
      const response = await put(stale);
      expect(response.status).toBe(409);
      expect(await response.json()).toEqual({ code: "GAME_CONFLICT" });
    }
  });
});
