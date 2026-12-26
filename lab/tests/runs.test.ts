import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtins } from "../config/builtins";
import { Manager } from "../server/manager";
import { providerContext } from "../server/providers";
import { Telemetry } from "../server/telemetry";
import type { FetchFn } from "@/lib/ai/client";
import { resolveExperiment } from "../core/resolve";
import { previewPlan } from "../core/plan";
import type { Experiment } from "../core/presets";

let root:string, manager:Manager;
let catalog = structuredClone(builtins);
const secret = "virtual-private-test-credential";
const provider = () => providerContext(join(root,"test.env"));
function open(transport?:FetchFn) {
  return new Manager(root,() => catalog,provider(),transport ?? (() => { throw new Error("No network"); }));
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(),"lab-runs-"));
  catalog = structuredClone(builtins);
  manager = open();
});
afterEach(async () => {
  vi.restoreAllMocks();
  await manager.close();
  rmSync(root,{recursive:true,force:true});
});
const prepare = (experiment:Experiment) => manager.prepare({operation:"start",experiment});
function launch(e:Experiment) {
  const confirmation = prepare(e);
  return manager.launch({token:confirmation.token,acceptCharges:true},"start").runId;
}
const comparison = () => ({...catalog.experiments[3]!,seedCount:2,concurrency:2});
const mock = () => ({...catalog.experiments[0]!,seedCount:1});
const scalar = (sql:string,...params:string[]) => manager.db.one<{n:number}>(sql,...params)!.n;
it("runs reproducible Mock self-play with non-default switches, English and seven seats",async () => {
  const h = catalog.harnesses[0]!;
  h.context.includePersona = h.context.includePerspective = false;
  const e = {...mock(),scenarioPresetId:"standard-7p-en-v1",id:""};
  const replay = async () => {
    const id = launch(e);
    await manager.idle();
    expect(manager.progress(id)).toMatchObject({status:"completed",completed:1,completedPairs:0,calls:0,total:null});
    expect(manager.results(id).paired).toBeNull();
    return manager.db.all(`SELECT json_extract(data,'$.committedAction') AS action FROM decisions
      JOIN game_attempts USING(gameAttemptId) WHERE runId=? ORDER BY commitIndex`,id);
  };
  const first = await replay();
  expect(first.length).toBeGreaterThan(10);
  expect(await replay()).toEqual(first);
});
it("checks paired openings, game concurrency, idempotency and rerun after deleting presets",async () => {
  const e = comparison();
  const preview = previewPlan(resolveExperiment(catalog,e));
  const token = prepare(e).token;
  const input = {token,acceptCharges:false};
  const id = manager.launch(input,"start").runId;
  expect(manager.launch(input,"start").runId).toBe(id);
  expect(() => launch(e)).toThrow("active");
  let peak = 0;
  while (manager.get(id).status === "running") {
    peak = Math.max(peak,manager.progress(id).active.length);
    await new Promise(resolve=>setImmediate(resolve));
  }
  expect(peak).toBe(2);
  expect(manager.get(id)).toMatchObject({status:"completed",completed:4,completedPairs:2});
  for (const p of preview) {
    const seats = manager.db.all("SELECT * FROM players WHERE runId=? AND gameId=? ORDER BY playerId",id,p.gameId);
    expect(seats).toMatchObject(p.seats.map(s => ({role:s.role,playerId:s.playerId,personaId:s.personaId,
      groupId:s.groupId,harnessPresetId:s.harnessPresetId,modelPresetId:s.modelPresetId})));
  }
  const results = manager.results(id);
  expect(results.paired?.games).toBe(4);
  expect(results.decisions).toBe(scalar("SELECT count(commitIndex) AS n FROM decisions"));
  expect(results.auto).toBeGreaterThan(0);
  catalog.harnesses = [];
  await manager.close();
  manager = open();
  expect(manager.results(id)).toEqual(results);
  expect(manager.launch(input,"start").runId).toBe(id);
  const rerun = manager.prepare({operation:"rerun",sourceId:id});
  const newId = manager.launch({token:rerun.token,acceptCharges:false},"rerun",id).runId;
  expect(newId).not.toBe(id);
  await manager.idle();
  expect(manager.results(newId).all).toEqual(results.all);
});
it("rejects a stale confirmation and concurrent database owner",() => {
  const token = prepare(mock()).token;
  catalog.harnesses[0]!.version++;
  expect(()=>manager.launch({token,acceptCharges:false},"start")).toThrow("changed");
  expect(()=>open()).toThrow("Cannot open");
});
it("resumes only interrupted and unstarted games, preserving prior attempts", async () => {
  const id = launch({...comparison(),concurrency:1});
  while (manager.get(id).completed < 1 && manager.get(id).status === "running") await new Promise(r=>setImmediate(r));
  await manager.close();
  manager = open();
  expect(manager.get(id)).toMatchObject({status:"interrupted",completed:1});
  const token = manager.prepare({operation:"resume",sourceId:id}).token;
  manager.launch({token,acceptCharges:false},"resume",id);
  await manager.idle();
  expect(manager.get(id)).toMatchObject({status:"completed",completedPairs:2});
  expect(scalar("SELECT count(*) AS n FROM game_attempts WHERE status='completed'")).toBe(4);
});

function remote() {
  const e = {...catalog.experiments[4]!,seedCount:1,concurrency:2};
  for (const [index,group] of [e.groupA,e.groupB!].entries()) {
    const id = "test-" + index;
    group.modelPresetId = id;
    catalog.models.push({...catalog.models[0]!,id,model:id,providerProfileId:"qwen-plan",
      maxRetries:1,maxTokens:100+index,temperature:index,timeoutMs:3000});
  }
  return e;
}
async function configure(transport:FetchFn) {
  await manager.close();
  writeFileSync(join(root,"test.env"),"LAB_QWEN_API_KEY="+secret+"\nLAB_QWEN_BASE_URL=https://example.invalid/v1");
  manager = open(transport);
}
it("requires Lab credentials and a separate explicit confirmation",async () => {
  const e = remote();
  expect(()=>prepare(e)).toThrow("LAB_QWEN_API_KEY");
  await configure(vi.fn());
  const token = prepare(e).token;
  expect(()=>manager.launch({token,acceptCharges:false},"start")).toThrow("charges");
  expect(manager.list(0).runs).toHaveLength(0);
});
it("counts retries and concurrent calls at a loopback provider without leaking errors",async () => {
  const requests: {model:string;temperature:number;max_tokens:number}[] = [];
  const server = createServer(async (req,res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    requests.push(JSON.parse(Buffer.concat(data).toString()));
    if (requests.length < 3) res.writeHead(requests.length===1?429:503).end(JSON.stringify({error:{message:secret}}));
    else res.end(JSON.stringify({model:"actual-model",choices:[{message:{content:"invalid-"+secret}}],
      usage:{prompt_tokens:3,completion_tokens:2}}));
  });
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const addr = server.address();
  if (!addr || typeof addr==="string") throw new Error();
  try {
    await configure((url,init) => fetch("http://127.0.0.1:"+addr.port+new URL(url).pathname,init));
    const id = launch({...remote(),maxApiCalls:7});
    await manager.idle();
    expect(requests).toHaveLength(7);
    expect(new Set(requests.map(r=>r.model)).size).toBe(2);
    for (const r of requests) {
      const i = Number(r.model.slice(-1));
      expect(r).toMatchObject({temperature:i,max_tokens:100+i});
    }
    const p = manager.progress(id);
    expect(p).toMatchObject({calls:7,reserved:7,reason:"budget_exhausted",status:"failed",completedPairs:0});
    expect(p.retries).toBeGreaterThan(0);
    expect(p.total).toBe(5*p.totalKnown);
    expect(manager.results(id).uncommitted).toBeGreaterThan(0);
    expect(JSON.stringify([p,manager.details(id),manager.results(id)])).not.toContain(secret);
    await manager.close();
    expect(readFileSync(join(root,"runs","lab.sqlite")).includes(secret)).toBe(false);
  } finally { server.closeAllConnections(); server.close(); }
});
it("keeps a valid unpaired game after a single failure, records fallback and partial usage",async () => {
  const e = remote();
  for (const m of catalog.models) m.maxRetries=0;
  let first = true;
  await configure(async () => {
    if (first) { first=false; return new Response("{}",{status:401}); }
    return Response.json({choices:[{message:{content:"invalid"}}],usage:{prompt_tokens:4}});
  });
  const id = launch(e);
  await manager.idle();
  const p = manager.progress(id);
  expect(p).toMatchObject({status:"failed",completed:1,failed:1,output:null,total:null});
  const r = manager.results(id);
  expect(r.all.games).toBe(1);
  expect(r.paired?.games).toBe(0);
  expect(r.fallback).toBeGreaterThan(0);
  expect(r.pairs?.incomplete).toBe(1);
  expect(r.issues.some(i => i.reason==="http_401")).toBe(true);
},30000);
it("cancels pending requests without dispatching further calls",async () => {
  const fetch = vi.fn<FetchFn>((_,init)=>new Promise((_,reject)=>init.signal!.addEventListener("abort",()=>reject(new Error(secret)))));
  await configure(fetch);
  const id = launch(remote());
  await vi.waitFor(()=>expect(fetch).toHaveBeenCalledTimes(2));
  manager.cancel(id);
  await manager.idle();
  expect(fetch).toHaveBeenCalledTimes(2);
  expect(manager.progress(id)).toMatchObject({status:"cancelled",calls:2,cancelled:2});
});
it("routes every paid decision by seat, rescues invalid teams, and excludes echoed private data",async () => {
  const e = remote();
  const content = JSON.stringify({team:[1],statement:secret,content:secret,reasoning:"private-chain-marker",
    approve:true,success:true,targetId:1});
  let inFlight = 0, peak = 0;
  await configure(async (_,init) => {
    peak = Math.max(peak,++inFlight);
    await new Promise(resolve=>setImmediate(resolve));
    inFlight--;
    const body = JSON.parse(String(init.body));
    expect(init.redirect).toBe("error");
    expect(body).not.toHaveProperty("groupId");
    expect(body.messages[0].content).not.toContain("paired_faction_swap");
    return Response.json({model:secret,choices:[{message:{content}}],usage:{total_tokens:20}});
  });
  const id = launch(e);
  await manager.idle();
  expect(peak).toBe(2);
  const r = manager.results(id);
  expect(r.all.games).toBe(2);
  expect(r.rescue).toBeGreaterThan(0);
  expect(r.resources.total).toBe(20*r.resources.calls);
  expect(scalar(`SELECT count(*) AS n FROM llm_calls c JOIN decisions d USING(decisionId)
    JOIN game_attempts a USING(gameAttemptId) JOIN players p ON p.runId=a.runId
    AND p.gameId=a.gameId AND p.playerId=d.playerId WHERE c.requestedModel=p.modelPresetId
    AND json_extract(d.data,'$.legalityChecked')=1 AND c.actualModel IS NULL`)).toBe(r.resources.calls);
  expect(scalar("SELECT count(*) AS n FROM games WHERE json_array_length(legalAssassinationTargets)=5")).toBe(2);
  await manager.close();
  const bytes = readFileSync(join(root,"runs","lab.sqlite"));
  expect(bytes.includes(secret)).toBe(false);
  expect(bytes.includes("private-chain-marker")).toBe(false);
},30000);
it("runs Model vs Model in offline mode without resolving provider credentials",async () => {
  const id = launch({...remote(), executionMode:"mock"});
  await manager.idle();
  expect(manager.progress(id)).toMatchObject({completed:2,completedPairs:1,calls:0,status:"completed"});
});
it("records timeouts and never retries beyond the model setting",async () => {
  const e = remote();
  for (const m of catalog.models) m.timeoutMs=15;
  await configure((_,init)=>new Promise((_,reject)=>init.signal!.addEventListener("abort",()=>reject(new Error()))));
  const id = launch(e);
  await manager.idle();
  expect(manager.progress(id)).toMatchObject({failed:2,calls:4,retries:2});
  expect(scalar("SELECT count(*) AS n FROM llm_calls WHERE errorCategory='timeout'")).toBe(4);
});
it("prevents a storage failure from dispatching a request",async () => {
  const send = vi.fn();
  await configure(send);
  vi.spyOn(Telemetry.prototype,"reserve").mockImplementation(()=>{throw new Error("disk full");});
  const id = launch(remote());
  await manager.idle();
  expect(send).not.toHaveBeenCalled();
  expect(manager.progress(id).reason).toBe("storage_error");
});
