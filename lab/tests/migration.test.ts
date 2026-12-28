import {inspect} from "../server/inspect";
import { it,expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync,mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database,schemaV1,schemaV2,schemaV3,schemaV4 } from "../server/database";
import {migrations} from "../server/database";
import { Manager } from "../server/manager";
import { providerContext } from "../server/providers";
import { resolveExperiment } from "../core/resolve";
import { builtins } from "../config/builtins";

import {exportGame,importGame} from '../server/exchange';
import {backfill,libraryPage} from "../server/library-index";

it("upgrades v5 archives and keeps annotations without creating learning tasks", () => {
  const {root, sqlite} = fixture();
  try {
    migrations.slice(1, 5).forEach(sql => sqlite.exec(sql));
    sqlite.exec(`PRAGMA user_version=5;
      INSERT INTO game_library(archiveId,runId,gameId,source) VALUES('old','run','game-1-1',0);
      INSERT INTO game_annotations VALUES('old',1,'saved before replay');`);
    sqlite.close();
    const db = new Database(root);
    try {
      expect(db.one("PRAGMA user_version")).toEqual({user_version:7});
      expect(db.one("SELECT * FROM game_annotations")).toEqual({archiveId:"old",favorite:1,note:"saved before replay"});
      expect(db.all("SELECT * FROM learning_jobs")).toEqual([]);
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    } finally { db.close(); }
  } finally { rmSync(root,{recursive:true,force:true}); }
});

it("upgrades a populated v6 database without changing Replay or scheduling learning",()=>{
 const {root,sqlite}=fixture();
 try{
  migrations.slice(1,6).forEach(sql=>sqlite.exec(sql));
  sqlite.exec("INSERT INTO replay_presets VALUES('example',2,'{}'); PRAGMA user_version=6");
  sqlite.close();
  const db=new Database(root);
  try{
   expect(db.one("PRAGMA user_version")).toEqual({user_version:7});
   expect(db.one("SELECT * FROM replay_presets")).toEqual({id:"example",version:2,data:"{}"});
   expect(db.all("SELECT * FROM learning_jobs")).toEqual([]);
   expect(db.all("PRAGMA foreign_key_check")).toEqual([])
  }finally{db.close()}
 }finally{rmSync(root,{recursive:true,force:true})}
});

function fixture() {
  const root=mkdtempSync(join(tmpdir(),"lab-upgrade-"));
  mkdirSync(join(root,"runs"));
  const path=join(root,"runs","lab.sqlite");
  const sqlite=new DatabaseSync(path);
  sqlite.exec(schemaV1);
  return {root,path,sqlite};
}

it("backfills v4 in restartable batches and rejects conflicting or ambiguous completions",()=>{
  const {root,sqlite}=fixture();
  sqlite.exec(schemaV2+schemaV3+schemaV4);
  const run=randomUUID();
  const frozen=structuredClone(resolveExperiment(builtins,{...builtins.experiments[0],seedCount:70}).snapshot);
  delete frozen.experiment.traceDetailLevel;
  sqlite.prepare("INSERT INTO experiments VALUES(?,?,?,?)").run(frozen.experiment.id,"old","then","start");
  sqlite.prepare("INSERT INTO runs(runId,experimentId,status,schemaVersion,snapshot) VALUES(?,?,'cancelled',4,?)")
    .run(run,frozen.experiment.id,JSON.stringify(frozen));
  const first=frozen.experiment.seedStart;
  for(let i=0;i<70;i++){
    const key="game-"+(first+i)+"-1";
    sqlite.prepare("INSERT INTO games(runId,gameId,seed,status,winner,winReason) VALUES(?,?,?,'completed',?,'THREE_MISSIONS')")
      .run(run,key,first+i,i===66?"GOOD":"EVIL");
    const add=sqlite.prepare("INSERT INTO game_attempts(gameAttemptId,runId,gameId,status) VALUES(?,?,?,?)");
    add.run("attempt-"+i,run,key,i===67?"interrupted":"completed");
    if(i===68)add.run("duplicate",run,key,"completed");
    if(i===69)sqlite.prepare("INSERT INTO game_events VALUES('attempt-69',0,?,?)")
      .run(JSON.stringify({kind:"GAME_OVER",winner:"GOOD",reason:"ASSASSINATION_MISS"}),run);
  }
  sqlite.close();
  try{
    const db=new Database(root);
    try{
      db.write("CREATE TRIGGER backfill_stop BEFORE INSERT ON game_library WHEN NEW.gameAttemptId='attempt-64' BEGIN SELECT RAISE(ABORT,'stop'); END");
      expect(()=>backfill(db)).toThrow();
      expect(libraryPage(db,{}).total).toBe(64);
      db.write("DROP TRIGGER backfill_stop");
    }finally{db.close()}
    const again=new Database(root);
    try{
      backfill(again);backfill(again);
      expect(libraryPage(again,{level:"basic"}).total).toBe(66);
      expect(again.one("SELECT count(*) n FROM games")).toEqual({n:70});
      expect(again.one("SELECT snapshot FROM runs")).toEqual({snapshot:JSON.stringify(frozen)});
      expect(again.one("PRAGMA integrity_check")).toEqual({integrity_check:"ok"});
    }finally{again.close()}
  }finally{rmSync(root,{recursive:true,force:true})}
});

it("keeps unknown v1 attempt and decision information absent in exchanged reviews",async()=>{
  const {root,sqlite}=fixture();
  const id=randomUUID();
  const snapshot=resolveExperiment(builtins,{...builtins.experiments[0],seedStart:1000,seedCount:1}).snapshot;
  const time="2026-01-01T00:00:00.000Z";
  sqlite.prepare("INSERT INTO experiments VALUES(?,?,?,?)").run(snapshot.experiment.id,"legacy",time,"start");
  sqlite.prepare(`INSERT INTO runs(runId,experimentId,snapshot,models,name,gameCount,pairCount,status,createdAt,build,schemaVersion,reserved)
    VALUES(?,?,?,'[]','legacy',1,0,'failed',?,'legacy-build',1,0)`).run(id,snapshot.experiment.id,JSON.stringify(snapshot),time);
  sqlite.prepare("INSERT INTO games(runId,gameId,status,seed,opening,winner,winReason) VALUES(?,'game-1000-1','completed',1000,'{}','EVIL','REJECT_LIMIT')").run(id);
  sqlite.close();
  const m=new Manager(root,()=>builtins,providerContext(join(root,"none")));
  try{
    const item=m.library.list({}).items[0]!;
    expect(item).toMatchObject({gameAttemptId:null,decisions:null,calls:null});
    const data=exportGame(m,item.archiveId,false);
    expect(data.archive.review.selected).toBeNull();
    expect(importGame(m,JSON.parse(JSON.stringify(data)))).toBe("skipped");
  }finally{await m.close();rmSync(root,{recursive:true,force:true})}
});

it("upgrades v3 without losing observations or evaluations",()=>{
  const {root,sqlite}=fixture();
  sqlite.exec(schemaV2);sqlite.exec(schemaV3);
  sqlite.exec(`INSERT INTO experiments VALUES('legacy','legacy','now','start');
    INSERT INTO runs(runId,experimentId,status,schemaVersion,snapshot) VALUES('old','legacy','completed',3,'{}');
    INSERT INTO evaluations VALUES('old',1,'4a.1','ready','{}',NULL);
    INSERT INTO evaluation_pairs VALUES('old',42,'{}');`);
  sqlite.close();
  try{
    const db=new Database(root);
    try{
      expect(db.one("PRAGMA user_version")).toEqual({user_version:7});
      expect(db.one("SELECT experimentId FROM experiments")).toEqual({experimentId:"legacy"});
      expect(db.one("SELECT data FROM evaluations_v3")).toEqual({data:"{}"});
      expect(db.one("SELECT seed FROM evaluation_pairs_v3")).toEqual({seed:42});
      expect(db.one("SELECT name FROM pragma_table_info('harness_observations') WHERE name='profile'")).toEqual({name:"profile"});
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    }finally{db.close();}
  }finally{rmSync(root,{recursive:true,force:true});}
});
it("upgrades v1 in place without fabricating observations or changing the historical summary",async()=>{
  const {root,sqlite}=fixture();
  const id=randomUUID();
  const snapshot=resolveExperiment(builtins,{...builtins.experiments[0],seedCount:1}).snapshot;
  const time="2026-01-01T00:00:00.000Z";
  sqlite.prepare("INSERT INTO experiments VALUES(?,?,?,?)").run(snapshot.experiment.id,"legacy",time,"start");
  sqlite.prepare(`INSERT INTO runs(runId,experimentId,snapshot,models,name,gameCount,pairCount,status,createdAt,build,schemaVersion,reserved)
    VALUES(?,?,?,'[]','legacy',1,0,'completed',?,'legacy-build',1,1)`).run(id,snapshot.experiment.id,JSON.stringify(snapshot),time);
  sqlite.prepare("INSERT INTO games(runId,gameId,status,seed,opening) VALUES(?,'game-1000-1','completed',1000,'{}')").run(id);
  sqlite.prepare("INSERT INTO game_attempts VALUES('old',?,'game-1000-1','completed',?,?,NULL)").run(id,time,time);
  sqlite.exec(`INSERT INTO decisions VALUES('d','old',2,'VOTE','completed',0,'{"decisionId":"d","commitIndex":0}')`);
  sqlite.prepare(`INSERT INTO llm_calls(callId,runId,decisionId,attemptIndex,status,startedAt,totalTokens)
    VALUES('c',?,'d',0,'completed',?,8)`).run(id,time);
  sqlite.prepare("INSERT INTO run_summaries VALUES(?,?)").run(id,JSON.stringify({decisions:1}));
  sqlite.close();
  try {
    for(let i=0;i<2;i++){
      const m=new Manager(root,()=>builtins,providerContext(join(root,"none")));
      try {
        expect(m.db.one("PRAGMA user_version")).toEqual({user_version:7});
        expect(m.records(id,"calls").items[0]?.parseStatus).toBeNull();
        expect(m.records(id,"calls").items[0]?.cachedTokens).toBeNull();
        expect(m.db.all("PRAGMA foreign_key_check")).toEqual([]);
        expect(m.results(id)).toEqual({decisions:1});
        await m.idle();
        expect(m.research.ready(id).tokenAnalysis.rows[0]).toMatchObject({profiles:0,baseTokens:null,totalTokens:8});
        expect(m.research.ready(id).quality).toMatchObject({invalid:1,valid:0,unknownDecisionGroup:1});
        expect(m.research.ready(id).metrics.find(m=>m.id==="R04")).toMatchObject({value:null,numerator:null,denominator:1,status:"unavailable"});
        expect(m.details(id).snapshot).toEqual(snapshot);
        expect(m.records(id,"decisions").items[0]).toMatchObject({preparedAt:null,batchIndex:null,commitIndex:0});
        expect(m.records(id,"telemetry").items[0]).toMatchObject({history:null,memory:null,experience:null});
        expect(m.records(id,"calls").items[0]).toMatchObject({usageComplete:null,totalTokens:8});
        expect(m.records(id,"attempts").items[0]).toMatchObject({attemptIndex:null,result:null});
        expect(m.records(id,"segments").items).toEqual([]);
        expect(m.progress(id).reserved).toBe(1);
        const legacy=inspect(m,id,"game-1000-1",{attempt:"old"});
        expect(legacy.decisions[0]).toMatchObject({decisionId:"d",kind:"VOTE",committedAction:null,history:null,calls:[{totalTokens:8}]});
        expect(()=>m.prepare({operation:"rerun",sourceId:id})).not.toThrow();
      } finally {await m.close();}
    }
  } finally {rmSync(root,{recursive:true,force:true});}
});
it("adds v3 to a v2 store atomically and preserves original submission relationships",()=>{
  const {root,path,sqlite}=fixture();
  sqlite.exec(schemaV2);
  sqlite.exec("INSERT INTO experiments VALUES('existing','existing','now','start');CREATE TABLE evaluations(conflict TEXT)");
  sqlite.close();
  try{
    expect(()=>new Database(root)).toThrow();
    const check=new DatabaseSync(path);
    try{
      expect(check.prepare("PRAGMA user_version").get()).toEqual({user_version:2});
      expect(check.prepare("SELECT 1 FROM pragma_table_info('llm_calls') WHERE name='parseStatus'").get()).toBeUndefined();
      check.exec("DROP TABLE evaluations");
    }finally{check.close();}
    const db=new Database(root);
    try{
      expect(db.one("PRAGMA user_version")).toEqual({user_version:7});
      expect(db.one("SELECT experimentId FROM experiments")).toEqual({experimentId:"existing"});
      expect(db.all("PRAGMA foreign_key_check")).toEqual([]);
    }finally{db.close();}
  }finally{rmSync(root,{recursive:true,force:true});}
});
it("rolls back a failed migration and refuses newer schemas",()=>{
  const {root,path,sqlite}=fixture();
  sqlite.exec("CREATE TABLE harness_observations(incompatible TEXT)");
  sqlite.close();
  try {
    expect(()=>new Database(root)).toThrow();
    const check=new DatabaseSync(path);
    try {
      expect(check.prepare("PRAGMA user_version").get()).toEqual({user_version:1});
      expect(check.prepare("SELECT 1 FROM sqlite_master WHERE name='run_segments'").get()).toBeUndefined();
      check.exec("PRAGMA user_version=99");
    } finally {check.close();}
    expect(()=>new Database(root)).toThrow("Unsupported");
  } finally {rmSync(root,{recursive:true,force:true});}
});
