// Exercise real process death after durable reservation and before a response.
import {DatabaseSync} from "node:sqlite";
import { strict as assert } from "node:assert";
import { fork } from "node:child_process";
import { once } from "node:events";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { resolve, join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { start } from "../.cache/api/start.mjs";

const port = 5188;
const origin = "http://127.0.0.1:"+port;
const options = root => ({root,port,envFile:join(root,"test.env")});
const marker = "virtual-recovery-credential";
async function request(path,body,expected=200) {
  const response = await fetch(origin+"/api/"+path,{headers:{origin,"x-avalon-lab":"1","content-type":"application/json"},
    method:body ? "POST":"GET",body:JSON.stringify(body)});
  const text = await response.text();
  assert(!text.includes(marker));
  assert.equal(response.status,expected,text);
  return JSON.parse(text);
}
if (process.send) {
  globalThis.fetch = async () => {
    process.send("request");
    return new Promise(()=>{});
  };
  await start(options(process.argv[2]));
  process.send("ready");
} else {
  const root = mkdtempSync(resolve(".cache","recovery-"));
  writeFileSync(options(root).envFile,"LAB_QWEN_API_KEY="+marker+"\nLAB_QWEN_BASE_URL=https://example.invalid/v1");
  const child = fork(new URL(import.meta.url),[root],{windowsHide:true});
  const exit = once(child,"exit");
  const original = globalThis.fetch;
  let server;
  try {
    const message = async () => (await once(child,"message",{signal:AbortSignal.timeout(15000)}))[0];
    assert.equal(await message(),"ready");
    const {catalog} = await request("catalog");
    const model = {...catalog.models[0],id:"test",providerProfileId:"qwen-plan",model:"virtual"};
    await request("presets/models",model);
    const experiment = {...catalog.experiments[0],traceDetailLevel:"detailed",executionMode:"remote",seedCount:1,maxApiCalls:2,
      groupA:{...catalog.experiments[0].groupA,modelPresetId:"test"}};
    const {token} = await request("runs/prepare",{operation:"start",experiment});
    const sent = message();
    const {runId} = await request("runs",{token,acceptCharges:true},202);
    assert.equal(await sent,"request");
    assert.equal((await request("runs/"+runId+"/pause",{},202)).status,"pausing");
    child.kill("SIGKILL");
    await exit;
    let calls = 0;
    globalThis.fetch = (url,init) => {
      if (String(url).startsWith(origin+"/")) return original(url,init);
      calls++;
      return Promise.resolve(Response.json({choices:[{message:{content:"invalid"}}]}));
    };
    server = await start(options(root));
    const path = "runs/"+runId;
    const progress = await request(path+"/progress");
    assert.equal(progress.status,"interrupted");
    assert.equal(progress.reserved,1);
    assert.equal(progress.uncertain,1);
    assert.equal(progress.calls,0);
    async function evaluation(){
      for(let i=0;i<100;i++){
        const job=await request(path+"/evaluation");
        if(job.status==="ready")return job.result;
        assert.notEqual(job.status,"failed");
        await pause(25);
      }
      throw Error("Evaluation timed out");
    }
    const first=await evaluation();
    assert.equal(first.observations[0].resources.interrupted.uncertain,1);
    assert.equal(first.metrics.find(m=>m.id==="R03").denominator,0);
    const interrupted=(await request(path+"/attempts")).items[0];
    assert.equal(interrupted.status,"interrupted");
    assert.equal(interrupted.attemptIndex,0);
    const unknown=(await request(path+"/calls")).items[0];
    assert.equal(unknown.uncertain,true);
    assert.equal(unknown.budgetReserved,true);
    assert.equal(unknown.usageComplete,null);
    const obs=(await request(path+"/telemetry?decisionId="+unknown.decisionId)).items;
    assert.equal(obs.length,1);
    assert(obs[0].history);
    assert.equal(obs[0].memory,null);
    assert.equal(obs[0].commitIndex,null);
    assert.equal((await request(path+"/segments")).items[0].endedAt,null);
    assert.equal((await request("runs",{token,acceptCharges:true},202)).runId,runId);
    const resume = await request("runs/prepare",{operation:"resume",sourceId:runId});
    await request(path+"/resume",{token:resume.token,acceptCharges:false},400);
    assert.equal(calls,0);
    await request(path+"/resume",{token:resume.token,acceptCharges:true},202);
    let result;
    for (let i=0;i<100;i++) {
      result = await request(path+"/progress");
      if (result.status==="failed") break;
      await pause(30);
    }
    assert.equal(result.reason,"budget_exhausted");
    assert.equal(result.reserved,2);
    assert.equal(result.uncertain,1);
    assert.equal(calls,1);
    const attempts=(await request(path+"/attempts")).items;
    assert.equal(attempts.length,2);
    assert.equal(attempts[1].gameId,interrupted.gameId);
    assert.equal(attempts[1].attemptIndex,1);
    const usage=(await request("usage?runId="+runId)).rows[0];
    assert.equal(usage.extraAttemptReservations,1);
    assert.equal(usage.reserved,2);
    assert.equal(usage.uncertain,1);
    const final=await evaluation();
    assert(final.revision>first.revision);
    assert.equal(final.observations[0].resources.all.calls,1);
    assert.equal(final.observations[0].resources.all.uncertain,1);
    assert.equal(final.quality.replayed,1);
    assert.equal(calls,1);
    assert.equal((await request("game-library")).total,0);
    await server.close();server=null;
    const db=new DatabaseSync(join(root,"runs","lab.sqlite"),{readOnly:true});
    try{
      assert.equal(db.prepare("SELECT status FROM decision_snapshots WHERE attempt=?").get(interrupted.gameAttemptId).status,"interrupted");
      assert.equal(db.prepare("SELECT count(*) n FROM decision_snapshots WHERE status IN ('started','prepared')").get().n,0);
      assert.deepEqual(db.prepare("PRAGMA foreign_key_check").all(),[]);
    }finally{db.close()}
    console.log("Forced restart · uncertain reservation retained · explicit resume · budget enforced");
  } finally {
    if (child.exitCode===null && child.signalCode===null) child.kill("SIGKILL");
    await exit;
    await server?.close();
    globalThis.fetch = original;
    rmSync(root,{recursive:true,force:true});
  }
}
