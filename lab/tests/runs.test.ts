import {trend} from "../server/usage";
import {inspect,recordsView} from "../server/inspect";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { createServer } from "node:http";
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { builtins } from "../config/builtins";
import { Manager } from "../server/manager";
import { providerContext } from "../server/providers";
import { Telemetry } from "../server/telemetry";
import { report } from "../server/report";
import type { FetchFn } from "@/lib/ai/client";
import { resolveExperiment } from "../core/resolve";
import { previewPlan } from "../core/plan";
import type { Experiment } from "../core/presets";
import * as orchestrator from "@/lib/ai/orchestrator";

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
    const analysis=manager.research.ready(id).tokenAnalysis;
    expect(analysis.rows[0]).toMatchObject({calls:0,totalTokens:null,perGame:null});
    expect(analysis.rows[0]!.profiles).toBeGreaterThan(0);
    expect(analysis.rows[0]!.modules.persona).toBeUndefined();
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
  await manager.idle();
  expect(manager.research.job(id).status).toBe("ready");
  const firstEval=manager.research.ready(id);
  expect(firstEval.quality).toMatchObject({paired:2,valid:4});
  manager.research.schedule(id);
  await manager.idle();
  expect(manager.research.ready(id)).toEqual({...firstEval,generatedAt:expect.any(String)});
  expect(manager.research.pairs(id,{limit:1}).nextCursor).toBe(1);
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
},15000);
it("routes only the assigned prompt policy and persists numeric traces for both sides",async()=>{
 const e={...comparison(),seedCount:1};
 catalog.harnesses[3]!.prompt={expression:"compact",contextStrategy:"action_aware"};
 const id=launch(e);
 await manager.idle();
 const r=manager.research.ready(id).tokenAnalysis;
 expect(r.rows.filter(row=>row.dimension==="role").length).toBe(5);
 const samples=manager.db.all<{groupId:string;kind:string;profile:string;history:string}>(`
   SELECT p.groupId,d.kind,h.profile,h.history FROM decisions d JOIN harness_observations h USING(decisionId)
   JOIN game_attempts a ON d.gameAttemptId=a.gameAttemptId
   JOIN players p ON p.runId=a.runId AND p.gameId=a.gameId AND p.playerId=d.playerId
   WHERE p.runId=? AND h.profile IS NOT NULL`,id);
 expect(samples.length).toBe(r.rows[0]!.profiles);
 for(const sample of samples){
   const profile=JSON.parse(sample.profile);
   expect(profile.targetTokens===null).toBe(sample.groupId==="A");
   if(sample.groupId==="B"&&sample.kind==="MISSION_CARD"){
     expect(profile.modules.speeches).toBeUndefined();
     expect(JSON.parse(sample.history).injectedHistoryChars).toBe(0);
   }
 }
 expect(manager.prepare({operation:"rerun",sourceId:id}).snapshot).toEqual(manager.details(id).snapshot);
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
  expect(manager.research.ready(id).quality).toMatchObject({valid:1,paired:0});
  expect(manager.library.list({runId:id,execution:"mock"}).total).toBe(1);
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
  const experiment = remote();
  catalog.harnesses[0]!.prompt={expression:"compact",contextStrategy:"action_aware"};
  Object.assign(catalog.models[1]!, {enableThinking:true,thinkingBudget:1024});
  Object.assign(catalog.models[2]!, {enableThinking:false,thinkingBudget:456});
  const server = createServer(async (req,res) => {
    const data = [];
    for await (const chunk of req) data.push(chunk);
    requests.push(JSON.parse(Buffer.concat(data).toString()));
    if (requests.length < 3) res.writeHead(requests.length===1?429:503).end(JSON.stringify({error:{message:secret}}));
    else res.end(JSON.stringify({model:"actual-model",choices:[{message:{content:"invalid-"+secret}}],
      usage:{prompt_tokens:3,completion_tokens:2,prompt_tokens_details:{cached_tokens:1},completion_tokens_details:{reasoning_tokens:2}}}));
  });
  await new Promise<void>(r=>server.listen(0,"127.0.0.1",r));
  const addr = server.address();
  if (!addr || typeof addr==="string") throw new Error();
  try {
    await configure((url,init) => fetch("http://127.0.0.1:"+addr.port+new URL(url).pathname,init));
    const id = launch({...experiment,maxApiCalls:7});
    await manager.idle();
    expect(requests).toHaveLength(7);
    const rows=manager.research.ready(id).tokenAnalysis.rows;
    expect(rows[0]).toMatchObject({calls:7,totalTokens:25,cachedTokens:5,reasoningTokens:10,derived:5});
    expect(rows[0]!.retryTokens).toBeGreaterThan(0);
    for(const sent of requests){
      expect(JSON.stringify(sent)).toContain("按配置组队");
      expect(JSON.stringify(sent)).not.toContain("actionPolicies");
    }
    expect(rows.some(r=>r.dimension==="role")).toBe(false);
    expect(JSON.stringify(rows)).not.toContain(secret);
    expect(new Set(requests.map(r=>r.model)).size).toBe(2);
    for (const r of requests) {
      const i = Number(r.model.slice(-1));
      expect(r).toMatchObject({temperature:i,max_tokens:100+i});
      expect(r).toMatchObject({enable_thinking:i===0});
      if (i===0) expect(r).toHaveProperty("thinking_budget",1024);
      else expect(r).not.toHaveProperty("thinking_budget");
      expect(r).not.toHaveProperty("reasoning_effort");
    }
    const p = manager.progress(id);
    expect(p).toMatchObject({calls:7,reserved:7,reason:"budget_exhausted",status:"failed",completedPairs:0});
    expect(p.retries).toBeGreaterThan(0);
    expect(p.total).toBe(5*p.totalKnown);
    const parsed=manager.records(id,"calls").items;
    expect(parsed.filter(c=>c.status==="failed").map(c=>c.parseStatus)).toEqual([null,null]);
    // Budget cancellation can arrive between consuming the body and parsing the action.
    expect(parsed.filter(c=>c.parseStatus==="invalid_json").length).toBeGreaterThan(0);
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
  expect(manager.records(id,"calls").items.filter(c=>c.status==="completed").every(c=>c.parseStatus==="invalid_json")).toBe(true);
  expect(r.pairs?.incomplete).toBe(1);
  expect(manager.research.ready(id).quality).toMatchObject({valid:1,paired:0});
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
  expect(manager.research.ready(id).observations[0]!.resources.cancelled.calls).toBe(2);
});
it("routes every paid decision by seat, rescues invalid teams, and excludes echoed private data",async () => {
  const e = {...remote(),concurrency:2,requestConcurrency:3};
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
  expect(peak).toBe(3);
  const r = manager.results(id);
  expect(r.all.games).toBe(2);
  expect(r.rescue).toBeGreaterThan(0);
  expect(manager.research.ready(id).metrics.find(m=>m.id==="R05")?.value).toBeGreaterThan(0);
  const job=manager.exports.create({format:"csv",runIds:[id],baselineRunId:id});
  await manager.exports.idle();
  const exported=manager.exports.get(job.exportId);
  expect(exported.status).toBe("ready");
  for(const file of exported.files){
    const content=readFileSync(join(root,"exports",job.exportId,file.name),"utf8");
    expect(content).not.toContain(secret);
    expect(content).not.toContain("private-chain-marker");
    expect(content).not.toContain("committedAction");
  }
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
  expect(manager.research.ready(id).effect).toMatchObject({sampleSize:1,confidence95:null});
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

async function waitActive(id:string,n:number) {
  while (manager.get(id).status==="running" && manager.progress(id).running<n)
    await new Promise(resolve=>setImmediate(resolve));
  expect(manager.progress(id).running).toBe(n);
}
function resume(id:string,acceptCharges=false) {
  const {token}=manager.prepare({operation:"resume",sourceId:id});
  return manager.launch({token,acceptCharges},"resume",id);
}

it("drains concurrent games, releases ownership, reopens paused and resumes exactly once",async()=>{
  const id=launch({...comparison(),seedCount:4});
  await waitActive(id,2);
  expect(manager.pause(id).status).toBe("pausing");
  expect(manager.pause(id).status).toBe("pausing");
  expect(()=>launch(mock())).toThrow("active");
  await manager.idle();
  const p=manager.progress(id);
  expect(p).toMatchObject({status:"paused",prepared:8,running:0,completed:2,waiting:6,etaMs:null,completedPairs:1});
  expect(manager.library.list({runId:id}).total).toBe(2);
  expect(manager.research.ready(id).quality).toMatchObject({started:2,paired:1,notStarted:6});
  expect(manager.records(id,"attempts").items).toHaveLength(2);
  launch(mock());
  await manager.idle();
  await manager.close();
  manager=open();
  expect(manager.progress(id)).toEqual(p);
  const resumed=resume(id);
  expect(resumed.runId).toBe(id);
  await manager.idle();
  expect(manager.progress(id)).toMatchObject({status:"completed",completed:8,completedPairs:4});
  expect(manager.records(id,"attempts").items).toHaveLength(8);
  const segments=manager.records(id,"segments").items;
  expect(segments.map(s=>s.status)).toEqual(["paused","completed"]);
  expect(segments[1]!.baseMs).toBe(p.elapsedMs);
  expect(manager.get(id).elapsedMs).toBe(segments.reduce((sum,s)=>sum+s.elapsedMs!,0));
  expect(manager.records(id,"events").items.map(e=>e.status).filter(Boolean))
    .toEqual(["planned","running","pausing","paused","planned","running","completed"]);
  expect(()=>resume(id)).toThrow("paused");
},30000);

it("pauses during plan preparation and can cancel without affecting another active run",async()=>{
  const id=launch({...comparison(),seedCount:150});
  manager.pause(id);
  await manager.idle();
  expect(manager.progress(id)).toMatchObject({status:"paused",prepared:100,waiting:300,completed:0});
  const next=launch(mock());
  expect(manager.cancel(id)).toMatchObject({status:"cancelled",cancelled:300});
  expect(manager.cancel(id).cancelled).toBe(300);
  expect(manager.pair(id,"pair-1000").reason).toBe("user_cancelled");
  expect(manager.results(id).issues[0]?.reason).toBe("user_cancelled");
  await waitActive(next,1);
  manager.pause(next);
  await manager.idle();
  expect(manager.get(next).status).toBe("completed");
});
it("cancels while draining and never resumes cancelled games",async()=>{
  const id=launch(comparison());
  await waitActive(id,2);
  manager.pause(id);
  manager.cancel(id);
  await manager.idle();
  expect(manager.progress(id)).toMatchObject({status:"cancelled",cancelled:4,waiting:0});
  expect(()=>resume(id)).toThrow();
});
it("captures ordered Mock decisions and safe per-seat traces through paged readers",async()=>{
  const id=launch(comparison());
  await manager.idle();
  const games=Array.from(manager.batches(id,"games",{limit:1})).flat();
  expect(games.map(g=>g.seed)).toEqual([1000,1000,1001,1001]);
  const details=games.map(g=>manager.game(id,g.gameId));
  expect(details[0]).toMatchObject({winReason:"REJECT_LIMIT",missionHistory:[]});
  const game=details.find(g=>(g.missionHistory?.length ?? 0)>=3)!;
  expect(game.players).toHaveLength(5);
  expect(game.missionHistory?.length).toBeGreaterThan(0);
  expect(manager.pair(id,game.pairId!)).toMatchObject({status:"completed",openingValid:true});
  const q={gameId:game.gameId,limit:11};
  const decisions=Array.from(manager.batches(id,"decisions",q)).flat();
  expect(decisions.map(d=>d.commitIndex).sort((a,b)=>a!-b!)).toEqual(decisions.map((_,i)=>i));
  const observations=Array.from(manager.batches(id,"telemetry",q)).flat();
  expect(observations.length).toBe(decisions.length);
  expect(observations.some(o=>o.memory?.reflection?.afterMission)).toBe(true);
  expect(observations.some(o=>o.memory?.reflection===undefined && o.memory)).toBe(true);
  for(const [i,o] of observations.entries()){
    const d=decisions[i]!;
    expect(o).toMatchObject({decisionId:d.decisionId,commitIndex:d.commitIndex,playerId:d.playerId,
      experience:{use:false,learn:false,eligible:null}});
    expect(d.preparedAt).toBeTruthy();
    expect(d.batchIndex).not.toBeNull();
    if(d.auto) expect(o).toMatchObject({history:null,memory:null});
    else {
      const h=o.history!;
      expect(h.originalSpeechCount).toBe(h.droppedSpeechCount+h.fullSpeechCount+h.compressedSpeechCount);
      expect(o.memory?.memoryUpdateStatus).not.toBe("pending");
    }
  }
  expect(manager.records(id,"gameEvents",q).items[0]!.event.kind).toBe("GAME_STARTED");
  expect(manager.records(id,"calls").items).toEqual([]);
  expect(()=>manager.records(id,"decisions",{limit:251})).toThrow();
  expect(manager.usage().rows[0]).toMatchObject({runs:1,seeds:2,completed:4,calls:0,total:null});
});

it("continues real retries during pause, requires new approval, and accounts across runs",async()=>{
  const e={...remote(),seedCount:2,concurrency:1,maxApiCalls:2000};
  let sends=0;
  const transport:FetchFn=async()=>{
    sends++;
    await new Promise(resolve=>setImmediate(resolve));
    if (sends===1) return new Response("{}",{status:503});
    return Response.json({model:"reported",choices:[{message:{content:JSON.stringify({
      team:[1],statement:"ok",content:"ok",approve:true,success:true,targetId:1,reasoning:"test-private-reason",
      memoryUpdate:{currentStrategy:"test-private-memory"}
    })}}],usage:{prompt_tokens:4,completion_tokens:6}});
  };
  await configure(transport);
  const id=launch(e);
  while(!sends && manager.get(id).status==="running") await new Promise(resolve=>setImmediate(resolve));
  manager.pause(id);
  await manager.idle();
  const p=manager.progress(id);
  expect(p).toMatchObject({status:"paused",completed:1,waiting:3,reserved:sends});
  expect(p.retries).toBeGreaterThan(0);
  const calls=Array.from(manager.batches(id,"calls",{limit:9})).flat();
  expect(calls.length).toBe(sends);
  expect(calls[0]).toMatchObject({status:"failed",usageComplete:false,errorCategory:"http_503"});
  expect(calls[1]).toMatchObject({decisionId:calls[0]!.decisionId,attemptIndex:1,totalDerived:true,
    usageComplete:true,budgetReserved:true,actualModel:"reported"});
  expect(manager.records(id,"telemetry",{decisionId:calls[0]!.decisionId}).items).toHaveLength(1);
  await manager.close();
  manager=open(transport);
  expect(()=>resume(id)).toThrow("charges");
  expect(sends).toBe(p.reserved);
  expect(inspect(manager,id,"game-1000-1",{}).game.visible).toBe(false);
  expect(JSON.stringify(recordsView(manager,id,"calls",{}))).not.toContain("reported");
  resume(id,true);
  await manager.idle();
  expect(manager.progress(id)).toMatchObject({status:"completed",completed:4,reserved:sends});
  const {token}=manager.prepare({operation:"rerun",sourceId:id});
  const second=manager.launch({token,acceptCharges:true},"rerun",id);
  manager.cancel(second.runId);
  await manager.idle();
  expect(second.sourceId).toBe(id);
  const stats=manager.usage().rows[0]!;
  const daily=trend(manager.db,{zone:"America/Los_Angeles"});
  expect(daily.days.reduce((s,d)=>s+d.reserved,0)).toBe(sends);
  expect(manager.usage({groupBy:"provider"}).rows).toMatchObject([{reserved:sends,runs:1}]);
  expect(manager.usage({groupBy:"globalModel"}).rows).toHaveLength(2);
  expect(manager.usage({groupBy:"run",runId:id}).rows[0]).toMatchObject({occupied:sends,budget:e.maxApiCalls});
  expect(stats).toMatchObject({runs:2,seeds:4,completed:4,gameAttempts:4,calls:sends,failures:1,
    total:(sends-1)*10,totalKnown:sends-1});
  expect(manager.usage({groupBy:"run"}).rows.length).toBe(2);
  const models=manager.usage({groupBy:"model",runId:id}).rows;
  expect(models).toHaveLength(2);
  expect(models.reduce((sum,m)=>sum+m.reserved,0)).toBe(sends);
  expect(manager.usage({from:"2100-01-01T00:00:00Z"}).rows).toEqual([]);
  const bound=calls[10]!.startedAt!;
  expect(manager.usage({to:bound}).rows[0]!.reserved).toBe(calls.filter(c=>c.startedAt!<bound).length);
  await manager.close();
  const bytes=readFileSync(join(root,"runs","lab.sqlite"));
  for(const text of [secret,"test-private-memory","test-private-reason"]) expect(bytes.includes(text)).toBe(false);
},60000);

it("rejects exhausted resume, stale builds and changed historical snapshots",async()=>{
  await configure(async()=>Response.json({choices:[{message:{content:"invalid"}}]}));
  const id=launch(remote());
  manager.pause(id);
  await manager.idle();
  manager.db.write("UPDATE runs SET reserved=maxApiCalls WHERE runId=?",id);
  expect(()=>resume(id,true)).toThrow("No budget");
  manager.db.write("UPDATE runs SET reserved=0,snapshot=json_set(snapshot,'$.groupA.provider.version',99) WHERE runId=?",id);
  expect(()=>resume(id,true)).toThrow("code");
  manager.db.write("UPDATE runs SET build='other',snapshot=json_set(snapshot,'$.groupA.provider.version',1) WHERE runId=?",id);
  expect(()=>resume(id,true)).toThrow("code");
  expect(manager.get(id).status).toBe("paused");
});
it("invalidates unconsumed resume confirmations after another pause",async()=>{
  const id=launch(comparison());
  manager.pause(id);
  await manager.idle();
  const {token}=manager.prepare({operation:"resume",sourceId:id});
  resume(id);
  manager.pause(id);
  await manager.idle();
  expect(()=>manager.launch({token,acceptCharges:false},"resume",id)).toThrow("changed");
  expect(manager.get(id).status).toBe("paused");
});
it("keeps an explicitly failed game skipped after pause and distinguishes discarded turns",async()=>{
  const e={...remote(),seedCount:2,concurrency:1};
  let requests=0;
  await configure(async()=>{
    requests++;
    if(requests===1) return new Response("{}",{status:401});
    return Response.json({choices:[{message:{content:"invalid"}}]});
  });
  const id=launch(e);
  await waitActive(id,1);
  manager.pause(id);
  await manager.idle();
  expect(manager.progress(id)).toMatchObject({status:"paused",failed:1,waiting:3});
  const first=manager.records(id,"decisions").items[0]!;
  expect(first).toMatchObject({status:"failed",commitIndex:null,committedAction:null});
  expect(manager.records(id,"telemetry").items[0]).toMatchObject({memory:{memoryUpdateStatus:"discarded"}});
  resume(id,true);
  await manager.idle();
  expect(manager.records(id,"attempts",{gameId:first.gameId}).items).toHaveLength(1);
  expect(manager.progress(id)).toMatchObject({status:"failed",failed:1,completed:3,completedPairs:1});
},30000);

it("serializes speeches, overlaps five votes and two secret cards, then commits in seat order",async()=>{
  const e:Experiment={...mock(),executionMode:"remote",concurrency:1,maxApiCalls:12,
    groupA:{...mock().groupA,modelPresetId:remote().groupA.modelPresetId}};
  const peaks:Record<string,number>={}, finished:number[]=[], requests:Record<string,unknown>[]=[];
  const original=orchestrator.runGame;
  const submitted:Record<string,number[]>={};
  vi.spyOn(orchestrator,"runGame").mockImplementation(options=>original({
    ...options,
    clientForTurn(rng) {
      const client=options.clientForTurn!(rng);
      return {decide(req) {
        (submitted[req.kind]??=[]).push(req.view.progress.submitted);
        expect(req.view.players.every(p=>!("role" in p))).toBe(true);
        expect(req.view).not.toHaveProperty("pending");
        return client.decide(req);
      }};
    },
  }));
  let active=0;
  await configure(async(_,init)=>{
    const {kind,playerId}=manager.db.one<{kind:string;playerId:number}>(
      "SELECT kind,playerId FROM decisions ORDER BY rowid DESC LIMIT 1")!;
    requests.push(JSON.parse(String(init.body)));
    peaks[kind]=Math.max(peaks[kind]??0,++active);
    await new Promise(resolve=>setImmediate(resolve));
    if(kind==="VOTE") {
      if(playerId===0) await new Promise(resolve=>setImmediate(resolve));
      finished.push(playerId);
    }
    active--;
    // The test provider selects both evil seats so neither card is automatic.
    const team=manager.db.all<{seat:number}>("SELECT seat FROM players WHERE faction='EVIL' ORDER BY seat").map(p=>p.seat);
    return Response.json({choices:[{message:{content:JSON.stringify({
      team,statement:"ok",content:"ok",approve:true,success:true,reasoning:"private"
    })}}]});
  });
  const id=launch(e);
  await manager.idle();
  expect(manager.progress(id)).toMatchObject({reason:"budget_exhausted",reserved:12});
  expect(peaks).toEqual({TEAM_PROPOSAL:1,SPEECH:1,VOTE:5,MISSION_CARD:2});
  // The leader's proposal statement is the first speech.
  expect(submitted.SPEECH).toEqual([1,2,3,4]);
  expect(submitted.VOTE).toEqual([0,0,0,0,0]);
  expect(submitted.MISSION_CARD).toEqual([0,0]);
  expect(finished.at(-1)).toBe(0);
  for(const request of requests){
    expect(request).toHaveProperty("enable_thinking",false);
    expect(request).not.toHaveProperty("thinking_budget");
  }
  const decisions=manager.records(id,"decisions").items;
  expect(decisions.filter(d=>d.kind==="VOTE").sort((a,b)=>a.commitIndex!-b.commitIndex!).map(d=>d.playerId))
    .toEqual([0,1,2,3,4]);
  expect(decisions.filter(d=>d.kind==="MISSION_CARD" && d.commitIndex!=null)).toHaveLength(2);
});

it("preserves provider defaults and the shared limit when rerunning a pre-thinking snapshot",async()=>{
  const e:Experiment={...mock(),executionMode:"remote",maxApiCalls:10,
    groupA:{...mock().groupA,modelPresetId:remote().groupA.modelPresetId}};
  catalog.models[1]!.enableThinking=true;
  const requests:Record<string,unknown>[]=[];
  let active=0,peak=0;
  await configure(async(_,init)=>{
    requests.push(JSON.parse(String(init.body)));
    peak=Math.max(peak,++active);
    await new Promise(resolve=>setImmediate(resolve));
    active--;
    return Response.json({choices:[{message:{content:JSON.stringify({
      team:[1,2],statement:"ok",content:"ok",approve:true,success:true,reasoning:"private"
    })}}]});
  });
  const id=launch(e);
  await manager.idle();
  expect(peak).toBe(5);
  expect(requests[0]).toHaveProperty("enable_thinking",true);
  expect(requests[0]).not.toHaveProperty("thinking_budget");
  const old=manager.details(id).snapshot;
  delete old.groupA.harness.prompt;
  delete old.experiment.requestConcurrency;
  delete old.groupA.model.enableThinking;
  delete old.groupA.model.thinkingBudget;
  manager.db.write("UPDATE runs SET snapshot=? WHERE runId=?",JSON.stringify(old),id);
  requests.length=peak=0;
  const {token,snapshot}=manager.prepare({operation:"rerun",sourceId:id});
  expect(snapshot).toEqual(old);
  const rerun=manager.launch({token,acceptCharges:true},"rerun",id);
  await manager.idle();
  expect(peak).toBe(1);
  expect(requests).toHaveLength(10);
  for(const request of requests){
    expect(request).not.toHaveProperty("enable_thinking");
    expect(request).not.toHaveProperty("thinking_budget");
  }
  const data=manager.exports.compare([id,rerun.runId],id);
  expect(report(data,"zh",false)).toContain("供应商默认值");
  expect(report(data,"en",true)).toContain("Request concurrency");
});

it("keeps a prepared vote uncommitted when a concurrent sibling fails",async()=>{
  const model=remote().groupA.modelPresetId;
  const e:Experiment={...mock(),traceDetailLevel:"detailed",executionMode:"remote",concurrency:1,
    groupA:{modelPresetId:model,harnessPresetId:"reflective-v1"}};
  const seen:number[]=[];
  await configure(async(_,init)=>{
    const turn=manager.db.one<{kind:string;playerId:number}>(
      "SELECT kind,playerId FROM decisions ORDER BY rowid DESC LIMIT 1")!;
    if(turn.kind==="VOTE"){
      seen.push(turn.playerId);
      if(turn.playerId===0) {
        await new Promise(resolve=>setImmediate(resolve));
        return new Response("{}",{status:401});
      }
      if(turn.playerId!==1)
        return new Promise<Response>((_,reject)=>init.signal!.addEventListener("abort",()=>reject(new Error(secret))));
    }
    return Response.json({choices:[{message:{content:JSON.stringify({
      team:[1,2],statement:"ok",content:"ok",approve:true,reasoning:"private",memoryUpdate:{unexpected:123}
    })}}]});
  });
  const id=launch(e);
  await manager.idle();
  expect(seen.sort()).toEqual([0,1,2,3,4]);
  const votes=manager.records(id,"decisions").items.filter(d=>d.kind==="VOTE");
  expect(votes).toHaveLength(5);
  expect(new Set(votes.map(v=>v.batchIndex)).size).toBe(1);
  expect(votes.every(d=>d.commitIndex===null && d.committedAction===null)).toBe(true);
  const prepared=votes.find(v=>v.playerId===1)!;
  expect(prepared.preparedAt).toBeTruthy();
  expect(manager.db.one("SELECT status FROM decision_snapshots WHERE decisionId=?",prepared.decisionId)).toEqual({status:"discarded"});
  expect(manager.library.list({runId:id}).total).toBe(0);
  const traces=manager.records(id,"telemetry",{decisionId:prepared.decisionId}).items;
  expect(traces).toHaveLength(1);
  expect(traces[0]).toMatchObject({playerId:1,commitIndex:null,
    memory:{memoryUpdateStatus:"discarded",memoryUpdateValidationFailed:true}});
  expect(manager.records(id,"gameEvents").items.some(r=>r.event.kind==="VOTE_RESOLVED")).toBe(false);
});

it("deduplicates repeated observability callbacks without adding any calls or changing commits",async()=>{
  const original=orchestrator.runGame;
  vi.spyOn(orchestrator,"runGame").mockImplementation(options=>{
    const h=options.hooks!;
    return original({...options,hooks:{...h,
      onHistoryTrace(t){h.onHistoryTrace!(t);h.onHistoryTrace!(t);},
      onMemoryTrace(t){h.onMemoryTrace!(t);h.onMemoryTrace!(t);},
      onDecisionPrepared(t){h.onDecisionPrepared!(t);h.onDecisionPrepared!(t);},
    }});
  });
  const id=launch(mock());
  await manager.idle();
  expect(manager.get(id).status).toBe("completed");
  const r=manager.results(id);
  expect(r.uncommitted).toBe(0);
  expect(r.resources.calls).toBe(0);
  expect(scalar("SELECT count(*) n FROM harness_observations")).toBe(r.decisions);
});
