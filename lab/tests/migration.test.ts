import {inspect} from "../server/inspect";
import { it,expect } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { randomUUID } from "node:crypto";
import { mkdirSync,mkdtempSync,rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Database,schemaV1,schemaV2,schemaV3 } from "../server/database";
import { Manager } from "../server/manager";
import { providerContext } from "../server/providers";
import { resolveExperiment } from "../core/resolve";
import { builtins } from "../config/builtins";

function fixture() {
  const root=mkdtempSync(join(tmpdir(),"lab-upgrade-"));
  mkdirSync(join(root,"runs"));
  const path=join(root,"runs","lab.sqlite");
  const sqlite=new DatabaseSync(path);
  sqlite.exec(schemaV1);
  return {root,path,sqlite};
}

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
      expect(db.one("PRAGMA user_version")).toEqual({user_version:4});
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
        expect(m.db.one("PRAGMA user_version")).toEqual({user_version:4});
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
      expect(db.one("PRAGMA user_version")).toEqual({user_version:4});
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
