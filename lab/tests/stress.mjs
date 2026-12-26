// Run the built service and inspect the isolated database only after the owner closes it.
import { strict as assert } from "node:assert";
import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, rmSync, statSync } from "node:fs";
import { resolve, join } from "node:path";
import { setTimeout as delay } from "node:timers/promises";
import { start } from "../.cache/api/start.mjs";

const port=5189;
const origin="http://127.0.0.1:"+port;
const root=mkdtempSync(resolve(".cache","stress-"));
let server;
async function request(path,body) {
  const r=await fetch(origin+"/api/"+path,{method:body?"POST":"GET",
    headers:{origin,"x-avalon-lab":"1","content-type":"application/json"},body:JSON.stringify(body)});
  assert(r.ok,path+" "+r.status);
  return r.json();
}
try {
  server=await start({root,envFile:join(root,"none"),port});
  const {catalog}=await request("catalog");
  const experiment={...catalog.experiments.find(e=>e.id==="reflection-comparison-v1"),
    seedCount:100,concurrency:4,executionMode:"mock"};
  const {token}=await request("runs/prepare",{operation:"start",experiment});
  const {runId}=await request("runs",{token,acceptCharges:false});
  const base="runs/"+runId;
  let p,peak=0;
  const end=Date.now()+300000;
  do {
    assert(Date.now()<end,"stress test timeout");
    await delay(100);
    p=await request(base+"/progress");
    peak=Math.max(peak,p.running);
    assert(p.running<=4 && p.reserved===0);
  } while(p.status==="running");
  assert.equal(p.status,"completed");
  assert.equal(p.completed,200);
  assert.equal(p.completedPairs,100);
  const ids=new Set();
  let cursor=0;
  do {
    const page=await request(base+"/games?limit=17&cursor="+cursor);
    for(const game of page.items) ids.add(game.gameId);
    cursor=page.nextCursor;
  } while(cursor!==null);
  assert.equal(ids.size,200);
  const game=await request(base+"/games/game-1000-1");
  assert.equal(game.players.length,5);
  assert.equal((await request(base+"/pairs/"+game.pairId)).openingValid,true);
  const attempt=(await request(base+"/attempts?gameId="+game.gameId)).items[0];
  const query="?gameAttemptId="+attempt.gameAttemptId;
  const d=(await request(base+"/decisions"+query)).items[0];
  assert.equal((await request(base+"/telemetry?decisionId="+d.decisionId)).items[0].commitIndex,0);
  assert.equal((await request(base+"/gameEvents"+query)).items[0].event.kind,"GAME_STARTED");
  assert.equal((await request(base+"/events")).items[0].status,"planned");
  const usage=(await request("usage")).rows[0];
  assert.equal(usage.completed,200);
  assert.equal(usage.gameAttempts,200);
  assert.equal(usage.calls,0);
  const result=await request(base+"/results");
  await server.close();
  server=undefined;
  const path=join(root,"runs","lab.sqlite");
  const db=new DatabaseSync(path,{readOnly:true});
  try {
    const n=sql=>db.prepare(sql).get().n;
    assert.equal(db.prepare("PRAGMA integrity_check").get().integrity_check,"ok");
    assert.equal(db.prepare("PRAGMA foreign_key_check").get(),undefined);
    assert.equal(n("SELECT count(*) n FROM players"),1000);
    assert.equal(n("SELECT count(*) n FROM pairs WHERE openingValid=1"),100);
    assert.equal(n("SELECT count(*) n FROM decisions WHERE commitIndex IS NULL"),0);
    assert.equal(n("SELECT count(*) n FROM harness_observations"),result.decisions);
    const measured=n("SELECT count(*) n FROM harness_observations WHERE history IS NOT NULL AND memory IS NOT NULL");
    assert.equal(measured,result.decisions-result.auto);
    console.log(JSON.stringify({games:p.completed,pairs:p.completedPairs,elapsedMs:p.elapsedMs,peak,
      bytes:statSync(path).size,decisions:result.decisions,auto:result.auto,measured,calls:p.calls}));
  } finally {db.close();}
} finally {
  await server?.close();
  rmSync(root,{recursive:true,force:true});
}
