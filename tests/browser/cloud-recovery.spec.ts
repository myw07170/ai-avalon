import { test, expect, type Page } from "@playwright/test";
import { savedGame } from "../../src/lib/active-game/test-helpers";
import { newHistoryCheckpoint } from "../../src/lib/ai/harness/config";
import { resolveProductionHarnesses } from "../../src/lib/ai/harness/production";
import { newMemoryCheckpoint } from "../../src/lib/ai/harness/memory";
import { createRng } from "../../src/lib/game";
import { runGame, type DecisionRecord } from "../../src/lib/ai/orchestrator";
import { createMockAiClient } from "../../src/lib/ai/mock";
import { reviewFixture } from "./review-fixture";
import { PGlite } from "@electric-sql/pglite";
import { createServer, type Server } from "node:http";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

test.use({ locale: "zh-CN" });

// Isolated Auth/PostgREST test double backed by real Postgres. The browser and
// Next.js routes are unmodified; no real account, provider or deployment is used.
let db: PGlite;
let server: Server;
let learningCalls = 0;
const userId = "e7c4a23f-07f6-4f5c-a187-2c3321fc7f62";
const testUser = { id: userId, aud: "authenticated", role: "authenticated", email: "recovery@example.test", email_confirmed_at: new Date().toISOString(), app_metadata: { provider: "email", providers: ["email"] }, user_metadata: {}, identities: [], created_at: new Date().toISOString() };
const token = (expiresIn = 3600) => `${Buffer.from(JSON.stringify({ alg: "HS256", typ: "JWT" })).toString("base64url")}.${Buffer.from(JSON.stringify({ sub: userId, aud: "authenticated", role: "authenticated", email: testUser.email, exp: Math.floor(Date.now() / 1000) + expiresIn, iat: Math.floor(Date.now() / 1000) })).toString("base64url")}.dGVzdA`;

test.beforeAll(async () => {
  db = await PGlite.create();
  await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth; create table auth.users(id uuid primary key);
    create function auth.uid() returns uuid language sql as 'select null::uuid';
    grant usage on schema public, auth to service_role, authenticated, anon;
    grant all on auth.users to service_role;
    alter default privileges in schema public grant all on tables to service_role;`);
  const migrations = join(process.cwd(), "supabase", "migrations");
  for (const file of readdirSync(migrations).filter(f => f.endsWith(".sql")).sort()) await db.exec(readFileSync(join(migrations, file), "utf8"));
  await db.query("insert into auth.users(id) values ($1)", [userId]);
  server = createServer(async (req, res) => {
    res.setHeader("Access-Control-Allow-Origin", "*");
    res.setHeader("Access-Control-Allow-Headers", "authorization,apikey,content-type,x-client-info,x-supabase-api-version");
    res.setHeader("Access-Control-Allow-Methods", "GET,POST,OPTIONS");
    res.setHeader("Content-Type", "application/json");
    if (req.method === "OPTIONS") { res.end("{}"); return; }
    const url = new URL(req.url!, "http://127.0.0.1:54329");
    const reply = (value: unknown, status = 200) => { res.statusCode = status; res.end(JSON.stringify(value)); };
    try {
      let raw = "";
      for await (const chunk of req) raw += chunk;
      const body = raw ? JSON.parse(raw) : {};
      if(url.pathname==="/fake-provider/chat/completions"){
        const prompt = body.messages.at(-1).content;
        const data = prompt.startsWith("{") ? JSON.parse(prompt) : null;
        if (data) learningCalls++;
        const reference = prompt.match(/\["([0-9a-f-]{36})","识别换队理由"/)?.[1];
        const value={category:"MERLIN",title:"识别换队理由",content:"换队前先核对发言和票型，再用公开理由表达质疑。",actions:["VOTE"],tags:[],situation:""};
        const output=!data?{reasoning:"ok",approve:true,usedExperienceIds:reference ? [reference] : [],content:"ok",team:[1,2],statement:"ok",success:true,targetId:1}:
          data.findings || data.publicReplay ?{operations:[{op:"ADD",value,reason:"减小暴露风险"}]}:
          {analysis:"仅供本人复盘",feedback:[],proposals:data.role==="MERLIN"?[value,{...value,tags:["INVALID_TAG"]}]:[]};
        reply({choices:[{message:{content:JSON.stringify(output)}}],usage:{prompt_tokens:80,completion_tokens:20}});return;
      }
      if (url.pathname === "/auth/v1/token") { reply({ access_token: token(), refresh_token: "test-refresh-token", token_type: "bearer", expires_in: 3600, user: testUser }); return; }
      if (url.pathname === "/auth/v1/user") { reply(testUser); return; }
      if (url.pathname === "/auth/v1/logout") { reply({}); return; }
      if (url.pathname === "/rest/v1/rpc/experience_command") {
        const result=await db.query<{result:unknown}>("select public.experience_command($1,$2,$3) as result",[body.p_user_id,body.p_operation,JSON.stringify(body.p_payload)]);
        reply(result.rows[0]!.result);return;
      }
      if (url.pathname === "/rest/v1/rpc/active_game_command") {
        const value = await db.transaction(async tx => {
          await tx.exec("set local role service_role");
          const result = await tx.query<{ result: unknown }>("select public.active_game_command($1,$2,$3) as result", [body.p_user_id, body.p_operation, JSON.stringify(body.p_payload)]);
          return result.rows[0]!.result;
        });
        reply(value); return;
      }
      if (url.pathname === "/rest/v1/user_credits") {
        if (req.method === "POST") { reply({ code: "23505", message: "duplicate" }, 409); return; }
        const result = await db.query("select games_remaining from public.user_credits where user_id=$1", [userId]);
        reply(result.rows[0]); return;
      }
      if (url.pathname === "/rest/v1/game_sessions") {
        const id=url.searchParams.get("id")?.slice(3);
        if(id){
          const data=await db.query("select review_snapshot from public.game_sessions where user_id=$1 and id=$2",[userId,id]);
          reply(data.rows[0]);return;
        }
        const rows = await db.query("select id,ended_at,player_count,human_seat,winner,win_reason,good_score,evil_score,ai_calls_used from public.game_sessions where user_id=$1 and status='ended' and review_snapshot is not null order by ended_at desc",[userId]);
        reply(rows.rows);return;
      }
      reply({ message: `Unhandled test endpoint: ${url.pathname}` }, 404);
    } catch (error) { reply({ code: "P0001", message: (error as Error).message }, 400); }
  });
  await new Promise<void>(resolve => server.listen(54329, "127.0.0.1", resolve));
});
test.afterAll(async () => {
  if (server) await new Promise<void>(resolve => server.close(() => resolve()));
  await db?.close();
});

async function signIn(page: Page) {
  await page.goto("/");
  await page.locator('input[type="email"]').fill(testUser.email);
  await page.locator('input[type="password"]').fill("test-password");
  await page.locator('form button[type="submit"]').click();
  await expect(page.getByRole("button", { name: "入座", exact: true })).toBeVisible();
}

test("teaches a protected tactic and syncs its state across English and Chinese screens",async({page})=>{
  await signIn(page);
  await page.getByRole("link",{name:"经验库"}).click();
  await page.getByRole("button",{name:"教授 AI"}).click();
  await page.locator("textarea").nth(0).fill("先看票型");
  await page.locator("textarea").nth(1).fill("连续否决后，比较两次队伍变化再投票。");
  await page.getByRole("button",{name:"保存",exact:true}).click();
  await expect(page.getByRole("button",{name:"解除锁定"})).toBeVisible();
  await page.getByRole("button",{name:"必带",exact:true}).click();
  await expect(page.getByRole("button",{name:"必带",exact:true})).toHaveAttribute("aria-pressed","true");
  await expect(page.getByRole("heading",{name:/经验库/})).toBeInViewport();
  await page.evaluate(()=>localStorage.setItem("avalon.locale","en"));
  await page.setViewportSize({width:390,height:844});
  await page.reload();
  await page.getByRole("button",{name:/先看票型/}).click();
  await expect(page.getByRole("button",{name:"Always include",exact:true})).toHaveAttribute("aria-pressed","true");
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  await page.getByRole("button",{name:"Disabled",exact:true}).click();
  await expect(page.getByRole("button",{name:"Disabled",exact:true})).toHaveAttribute("aria-pressed","true");
  page.on("dialog",d=>d.accept());
  await page.getByRole("button",{name:"Delete",exact:true}).click();
  await expect.poll(async()=>(await (await page.request.get("/api/experience")).json()).entries.length).toBe(0);
});

test("a page refreshes an expiring auth cookie before the next API request", async ({ context, baseURL }) => {
  const session = {
    access_token: token(10), refresh_token: "test-refresh-token", token_type: "bearer",
    expires_at: Math.floor(Date.now() / 1000) + 10, expires_in: 10, user: testUser,
  };
  const name = "sb-127-auth-token";
  const value = `base64-${Buffer.from(JSON.stringify(session)).toString("base64url")}`;
  await context.addCookies([{ name, value, url: baseURL! }]);
  const artwork = await context.request.get("/art/round-table.png");
  expect(artwork.status()).toBe(200);
  expect(artwork.headers()["set-cookie"]).toBeUndefined();
  // Direct HTTP requests isolate the Proxy from client-side session refresh.
  const page = await context.request.get("/");
  expect(page.status()).toBe(200);
  expect(page.headers()["set-cookie"]).toContain(name);
  const updated = (await context.cookies()).find(cookie => cookie.name === name);
  expect(updated?.value).toBeTruthy();
  expect(updated?.value).not.toBe(value);
  const credits = await context.request.get("/api/credits");
  expect(credits.status()).toBe(200);
  expect(credits.headers()["set-cookie"]).toBeUndefined();
});

async function expectAccountCredits(page: Page, remaining: number) {
  const response = await page.request.get("/api/credits");
  expect(response.status()).toBe(200);
  expect(await response.json()).toEqual({ gamesRemaining: remaining });
  await page.getByRole("button", { name: "账户信息", exact: true }).click();
  const dialog = page.getByRole("dialog", { name: "账户信息", exact: true });
  await expect(dialog.getByText(`剩余额度：${remaining} 局`, { exact: true })).toBeVisible();
  await expect(dialog.getByText(/免费|购买/)).toHaveCount(0);
  await expect(dialog.getByLabel("API Key", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText("自带 LLM", { exact: true })).toHaveCount(0);
  await expect(dialog.getByText(testUser.email, { exact: true })).toBeVisible();
  await expect(dialog.getByRole("button", { name: "修改密码", exact: true })).toBeEnabled();
  await expect(dialog.getByRole("button", { name: "登出", exact: true })).toBeEnabled();
  await dialog.getByRole("button", { name: "关闭账户信息", exact: true }).click();
}

test("two browsers recover the same platform session, take over, and keep the original quota", async ({ browser }) => {
  const firstContext = await browser.newContext({ locale: "zh-CN" });
  const secondContext = await browser.newContext({ locale: "zh-CN" });
  const first = await firstContext.newPage();
  const second = await secondContext.newPage();
  try {
    await signIn(first);
    await expectAccountCredits(first, 2);
    await first.getByRole("button", { name: "入座", exact: true }).click();
    await expect(first.getByRole("button", { name: "保存并退出", exact: true })).toBeVisible();
    const stored = await db.query<{ game_session_id: string; snapshot: { gameId: string } }>("select game_session_id,snapshot from public.active_games where user_id=$1", [userId]);
    const sessionId = stored.rows[0]!.game_session_id;
    expect(sessionId).toBeTruthy();
    await signIn(second);
    await expect(second.getByRole("heading", { name: "未结束的对局" })).toBeVisible();
    second.on("dialog", dialog => dialog.accept());
    await second.getByRole("button", { name: "接管对局", exact: true }).click();
    await expect(second.getByRole("button", { name: "保存并退出", exact: true })).toBeVisible();
    await first.getByRole("button", { name: "保存并退出", exact: true }).click();
    await expect(first.getByText("当前页面已失去对局控制权，请从首页重新继续。", { exact: true })).toBeVisible();
    await second.reload();
    await second.getByRole("button", { name: /继续对局|接管对局/ }).click();
    await expect(second.getByRole("button", { name: "保存并退出", exact: true })).toBeVisible();
    await second.getByRole("button", { name: "翻开查看身份", exact: true }).click();
    await second.getByRole("button", { name: "记住了，开始", exact: true }).click();
    await expect.poll(async () => {
      const state = await db.query<{ phase: string }>("select snapshot->'checkpoint'->'state'->>'phase' as phase from public.active_games where user_id=$1", [userId]);
      return state.rows[0]?.phase;
    }).not.toBe("SETUP");
    await second.getByRole("button", { name: "保存并退出", exact: true }).click();
    await expect(second.getByRole("heading", { name: "未结束的对局" })).toBeVisible();
    const row = await db.query<{ game_session_id: string }>("select game_session_id from public.active_games where user_id=$1", [userId]);
    expect(row.rows[0]!.game_session_id).toBe(sessionId);
    const credits = await db.query<{ remaining: number }>("select games_remaining as remaining from public.user_credits where user_id=$1", [userId]);
    expect(credits.rows[0]!.remaining).toBe(1);
    await expectAccountCredits(second, 1);
    const sessions = await db.query<{ count: number }>("select count(*)::int as count from public.game_sessions where user_id=$1", [userId]);
    expect(sessions.rows[0]!.count).toBe(1);
  } finally { await firstContext.close(); await secondContext.close(); }
});

test("history opens a saved review and supports retry and deletion across viewports", async ({ page }) => {
  const snapshot = await reviewFixture("zh");
  const review = { ...snapshot.summary, id: "d6d8a139-bae0-4920-b82f-ebf0157e85d2", endedAt: "2026-02-01T12:00:00Z" };
  const reviews = [review, ...Array.from({ length: 4 }, (_, i) => ({
    ...review, id: "older-" + i, endedAt: new Date(Date.UTC(2026, 0, 31 - i, 12)).toISOString(),
    humanSeat: i % 2 ? null : i, winner: i % 2 ? "GOOD" : "EVIL", goodScore: i % 2 ? 3 : 1, evilScore: i % 2 ? 1 : 3,
  }))];
  let reads = 0;
  let deleted = false;
  let offline = false;
  await page.route("**/api/active-game", route => route.fulfill({ json: { summary: null } }));
  await page.route("**/api/game-sessions", route => {
    reads++;
    if (offline) return route.fulfill({ status: 503, json: {} });
    return route.fulfill({ json: { reviews: deleted ? reviews.slice(1) : reviews } });
  });
  await page.route("**/api/game-sessions/" + review.id + "/review", route => {
    if (route.request().method() === "GET") return route.fulfill({ json: { review: snapshot } });
    expect(route.request().method()).toBe("DELETE");
    deleted = true;
    return route.fulfill({ json: { id: review.id } });
  });
  await page.setViewportSize({ width: 1280, height: 850 });
  await signIn(page);
  expect(reads).toBe(0);
  await page.getByRole("link", { name: "历史复盘", exact: true }).click();
  const cards = page.getByRole("main").getByRole("listitem");
  await expect(cards).toHaveCount(5);
  await expect(page.getByRole("button", { name: "账户信息" })).toBeVisible();
  await page.addStyleTag({ content: "nextjs-portal { display: none !important; }" });
  for (const [width, columns] of [[1280, 3], [768, 2], [390, 1]] as const) {
    await page.setViewportSize({ width, height: 850 });
    const tops = await cards.evaluateAll(items => items.map(item => item.getBoundingClientRect().top));
    expect(tops.filter(top => top === tops[0])).toHaveLength(columns);
    expect(await page.evaluate(() => document.documentElement.scrollWidth)).toBe(width);
    await page.screenshot({ path: "test-results/ui/history-" + width + ".png", fullPage: true });
  }
  const entry = page.locator('a[href="/reviews/' + review.id + '"]');
  await entry.click();
  await expect(page.getByRole("tablist")).toBeVisible();
  await page.getByRole("link", { name: "返回历史复盘" }).click();
  await expect(entry).toBeVisible();
  await cards.first().getByRole("button", { name: /^删除复盘/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "取消", exact: true }).click();
  await expect(entry).toBeVisible();
  await cards.first().getByRole("button", { name: /^删除复盘/ }).click();
  await page.getByRole("dialog").getByRole("button", { name: "删除", exact: true }).click();
  await expect(entry).toHaveCount(0);
  await expect(cards).toHaveCount(4);
  offline = true;
  await page.reload();
  await expect(page.getByRole("main").getByRole("alert")).toBeVisible();
  offline = false;
  await page.getByRole("button", { name: "重试", exact: true }).click();
  await expect(cards).toHaveCount(4);
  await expect(entry).toHaveCount(0);
  await page.getByRole("button", { name: "Switch to English" }).click();
  await expect(page.getByRole("heading", { name: "Past games" })).toBeVisible();
  await expect(cards.first()).toContainText("Evil wins");
  await expect(cards.first()).toContainText("Seat 1");
  reviews.splice(1);
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await expect(page.getByText("Finished remote games will be saved here automatically.")).toBeVisible();
  await expect(cards).toHaveCount(0);
});

test("offers checkout from account credits and a rejected start, then refreshes on return", async ({ browser }) => {
  const context = await browser.newContext({ locale: "zh-CN" });
  const page = await context.newPage();
  let remaining = 0;
  let purchases = 0;
  const checkoutUrl = "https://pay.example.test/checkout";
  await page.route("**/api/credits", route => route.fulfill({ json: {
    gamesRemaining: remaining, watcha: { status: "available", purchaseAvailable: true },
  } }));
  await page.route("**/api/credits/purchase", route => {
    expect(route.request().method()).toBe("POST");
    purchases += 1;
    return route.fulfill({ json: { url: checkoutUrl } });
  });
  await page.route("**/api/game-sessions", route => route.request().method() === "POST"
    ? route.fulfill({ status: 402, json: { code: "NO_GAME_CREDITS" } }) : route.fallback());
  await page.route("**/api/active-game", route => route.fulfill({ json: { summary: null } }));

  try {
    await signIn(page);
    await page.getByRole("button", { name: "账户信息", exact: true }).click();
    const account = page.getByRole("dialog", { name: "账户信息", exact: true });
    await expect(account.getByText("剩余额度：0 局", { exact: true })).toBeVisible();
    expect(purchases).toBe(0);
    await account.getByRole("button", { name: "购买对局额度", exact: true }).click();
    const purchase = page.getByRole("dialog", { name: "购买对局额度", exact: true });
    await expect(purchase.getByRole("link", { name: "前往爱猹收购买" })).toHaveAttribute("href", checkoutUrl);

    remaining = 5;
    await page.evaluate(() => window.dispatchEvent(new Event("focus")));
    await expect(purchase.getByText("剩余额度：5 局", { exact: true })).toBeVisible();
    await purchase.getByRole("button", { name: "关闭额度购买" }).click();
    await expect(account.getByRole("button", { name: "购买对局额度", exact: true })).toBeVisible();
    await account.getByRole("button", { name: "关闭账户信息" }).click();

    remaining = 0;
    await page.getByRole("button", { name: "入座", exact: true }).click();
    await page.getByRole("alert").getByRole("button", { name: "购买对局额度", exact: true }).click();
    await expect(purchase.getByRole("link", { name: "前往爱猹收购买" })).toBeVisible();
    expect(purchases).toBe(2);
  } finally { await context.close(); }
});

test("platform learns after close, another Merlin cites the locked strategy and disabling it excludes it next game", async ({
  page,
  context,
}) => {
  await signIn(page);
  const api = context.request;
  const active = (await (await api.get("/api/active-game")).json()).summary;
  if (active)
    expect(
      (await api.delete("/api/active-game", { data: { gameId: active.gameId, takeover: true } })).ok(),
    ).toBeTruthy();
  await db.query("update public.user_credits set games_remaining=3 where user_id=$1", [userId]);
  async function play(seed: number, expected?: string) {
    const initial = savedGame(seed);
    for (const p of initial.checkpoint.state.players)
      if (p.persona) p.persona.name = "persona-" + seed + "-" + p.id;
    const harness = resolveProductionHarnesses(5);
    initial.aiMode = "remote";
    initial.locale = "zh";
    initial.schemaVersion = 5;
    initial.checkpoint.history = newHistoryCheckpoint(harness);
    initial.checkpoint.memory = newMemoryCheckpoint(harness);
    initial.checkpoint.experience = { ref: initial.gameId, configs: harness.map((c) => c.experience!) };
    const created = await api.post("/api/game-sessions", {
      data: { snapshot: initial, writerId: crypto.randomUUID() },
    });
    expect(created.ok()).toBeTruthy();
    const { snapshot, library, handle } = await created.json();
    expect(snapshot.checkpoint.history).toEqual(initial.checkpoint.history);
    expect(snapshot.checkpoint.memory).toEqual(initial.checkpoint.memory);
    expect(snapshot.checkpoint.experience).toEqual(initial.checkpoint.experience);
    const id = snapshot.gameSessionId;
    const rng = createRng(snapshot.rngState),
      decisions: DecisionRecord[] = [];
    const mock = createMockAiClient(rng);
    let sent = false;
    await runGame({
      state: snapshot.checkpoint.state,
      checkpoint: snapshot.checkpoint,
      rng,
      experienceSnapshot: library,
      client: {
        async decide(req) {
          const target = req.kind === "VOTE" && req.view.selfRole === "MERLIN";
          expect(req.experience?.map((e) => e.id) ?? []).toEqual(target && expected ? [expected] : []);
          if (!sent && target) {
            sent = true;
            const response = await api.post("/api/ai", {
              headers: { "X-Game-Session-Id": id, "X-Active-Game": JSON.stringify(handle) },
              data: req,
            });
            expect(response.status()).toBe(200);
            const result = await response.json();
            expect(result.fallback).toBe(false);
            expect(result.usedExperienceIds ?? []).toEqual(expected ? [expected] : []);
            return result;
          }
          return mock.decide(req);
        },
      },
      hooks: {
        async onCheckpoint(cp, record) {
          if (record) decisions.push(record);
          if ((!sent && cp.batch?.base.phase === "TEAM_VOTE") || cp.state.phase === "GAME_OVER") {
            snapshot.checkpoint = cp;
            snapshot.decisions = decisions;
            handle.revision++;
            const saved = await api.put("/api/active-game", { data: { handle, snapshot } });
            expect(saved.status()).toBe(200);
          }
        },
      },
    });
    expect((await api.post("/api/active-game/finish", { data: handle })).status()).toBe(200);
    expect(sent).toBe(true);
    const citations = decisions.flatMap((record) => record.experienceTrace?.used ?? []);
    expect([...new Set(citations)]).toEqual(expected ? [expected] : []);
    const before = learningCalls;
    if (seed === 31) await page.close();
    const status = async () => (await api.get("/api/game-sessions/" + id + "/learning")).json();
    const review = await context.newPage();
    await review.goto("/reviews/" + id);
    await expect(review.getByRole("button",{name:"从本局学习经验"})).toBeVisible();
    await review.reload();
    await review.getByRole("button",{name:"从本局学习经验"}).click();
    await expect(review.getByText(/学习不扣减游戏局数/)).toBeVisible();
    await expect(review.getByText(/预计模型调用次数.*6/)).toBeVisible();
    expect((await status()).stage).toBe("unlearned");
    expect(learningCalls).toBe(before);
    if (seed === 31) {
      await review.getByRole("button",{name:"关闭",exact:true}).click();
      await review.goto("/experience");
      await review.getByRole("link",{name:"从历史对局学习"}).click();
      await review.getByRole("checkbox").first().check();
      await review.getByRole("button",{name:/学习所选对局/}).click();
      await expect(review.getByText(/预计模型调用次数.*6/)).toBeVisible();
      expect(learningCalls).toBe(before);
    }
    await review.getByRole("button",{name:"确认学习"}).click();
    await expect.poll(async () => (await status()).stage).not.toBe("unlearned");
    await review.close();
    await expect.poll(async () => (await status())?.stage, { timeout: 20000 }).toBe("complete");
    expect((await status()).steps).toHaveLength(6);
    expect(
      (await db.query("select ai_calls_used from public.game_sessions where id=$1", [id])).rows[0],
    ).toEqual({ ai_calls_used: 1 });
    return { id, status };
  }
  const { id, status } = await play(31);
  const history = await context.newPage();
  await history.goto("/reviews/" + id);
  await expect(history.getByText("新增 · 识别换队理由")).toBeVisible();
  await expect(history.getByText(/已忽略 1 条不合规的建议或评价.*模型使用了不支持的选项/)).toBeVisible();
  await expect(history.getByText("$.proposals[1].tags[0]")).toBeVisible();
  await expect(history.getByText("步骤未完成")).toHaveCount(0);
  await history.getByRole("button", { name: "锁定经验" }).click();
  await expect.poll(async () => (await status()).summary.changes[0].current.locked).toBe(true);
  const entryId = (await status()).summary.changes[0].id;
  await play(42, entryId);
  const library = async () => (await (await api.get("/api/experience")).json()).entries;
  expect((await library())[0].stats.used).toBeGreaterThan(0);
  await history.getByRole("button", { name: "停用", exact: true }).click();
  await expect.poll(async () => (await status()).summary.changes[0].current.mode).toBe("DISABLED");
  await play(44);
  expect(await library()).toMatchObject([{ id: entryId, mode: "DISABLED", locked: true }]);
  await history.reload();
  await expect(history.getByText("新增 · 识别换队理由")).toBeVisible();
});

test("mobile English batch learns older public reviews with original BYOK only on confirmation", async ({page}) => {
  await signIn(page);
  const review = await reviewFixture("en",true,true);
  const ids = [crypto.randomUUID(), crypto.randomUUID()];
  const model = { provider:"custom",model:"local-replay",baseUrl:"http://127.0.0.1:54329/fake-provider" };
  for (const id of ids) {
    await db.query(`insert into public.game_sessions
      (id,user_id,status,ended_at,ai_call_limit,review_version,review_snapshot,
       player_count,winner,win_reason,good_score,evil_score,llm_source)
       values ($1,$2,'ended',now(),250,1,$3,9,$4,$5,$6,$7,'user')`,
       [id,userId,JSON.stringify(review),review.summary.winner,review.summary.winReason,
        review.summary.goodScore,review.summary.evilScore]);
    await db.query("insert into public.experience_sources(session_id,user_id,model) values($1,$2,$3)",
      [id,userId,JSON.stringify(model)]);
  }
  await page.evaluate(() => localStorage.setItem("avalon.locale","en"));
  await page.setViewportSize({width:390,height:844});
  const before = learningCalls;
  await page.goto("/reviews");
  await page.reload();
  for (const id of ids) await page.getByRole("listitem").filter({has:page.locator('a[href="/reviews/'+id+'"]')}).getByRole("checkbox").check();
  await page.getByRole("button",{name:/Learn from selected games/}).click();
  const dialog=page.getByRole("dialog");
  await expect(dialog.getByText(/Estimated model calls.*2/)).toBeVisible();
  await expect(dialog.getByRole("option",{name:/Public Replay Learning/})).toHaveCount(2);
  await expect(dialog.getByText(/may charge you/)).toHaveCount(2);
  await expect(dialog.getByRole("button",{name:"Confirm learning"})).toBeDisabled();
  expect(await dialog.evaluate(el=>el.scrollWidth<=el.clientWidth)).toBe(true);
  expect(learningCalls).toBe(before);
  for (const field of await dialog.locator('input[type=password]').all()) await field.fill("offline-only-key");
  await dialog.getByRole("button",{name:"Confirm learning"}).click();
  await expect.poll(async() => (await db.query("select count(*)::int as n from public.experience_learning_jobs where session_id=any($1::uuid[]) and stage='complete'",[ids])).rows[0],
    {timeout:20000}).toEqual({n:2});
  expect(learningCalls).toBe(before+2);
  await page.goto("/reviews/"+ids[0]);
  await expect(page.getByRole("button",{name:"Learn again"})).toBeVisible();
  expect(await page.evaluate(()=>document.documentElement.scrollWidth)).toBeLessThanOrEqual(390);
  expect(learningCalls).toBe(before+2);
});
