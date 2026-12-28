import {bindGame,bind,persist} from "./frozen";
import { Libraries } from "./experience";
import { Learning } from "./learning";
import { execFileSync } from "node:child_process";
import { randomUUID, createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { z } from "zod";
import { resolveExperiment, InvalidConfig, type Resolution, type Snapshot } from "../core/resolve";
import type { Confirmation, Operation } from "../core/runs";
import type { Catalog } from "../core/presets";
import { executeExperiment } from "../runner/experiment";
import type { Connection } from "../runner/remote";
import { providerContext } from "./providers";
import { Database, now } from "./database";
import { Reports } from "./results";
import { Research } from "./research";
import { Exports } from "./exports";
import {ReplayManager} from "./replay-manager";
import { LibraryService } from "./library";
import { indexExports, cleanExports } from "./lifecycle";
import { backfill } from "./library-index";
import { Telemetry, settle, OpeningMismatch } from "./telemetry";

type Provider = ReturnType<typeof providerContext>;
const request = z.discriminatedUnion("operation", [
  z.strictObject({ operation: z.literal("start"), experiment: z.union([z.string(), z.record(z.string(),z.unknown())]) }),
  z.strictObject({ operation: z.enum(["rerun","resume"]), sourceId: z.uuid() }),
]);
const confirm = z.strictObject({ token:z.uuid(), acceptCharges:z.boolean() });
type Request = z.infer<typeof request>;
function historical(snapshot: Snapshot): Catalog {
  const groups = snapshot.groupB ? [snapshot.groupA,snapshot.groupB] : [snapshot.groupA];
  return { experiments:[snapshot.experiment], scenarios:[snapshot.scenario], evaluations:[snapshot.evaluation],
    harnesses:groups.map(g => g.harness), models:groups.map(g => g.model) };
}
function git(...args: string[]) {
  try { return execFileSync("git", args, {encoding:"utf8",windowsHide:true,stdio:["ignore","pipe","ignore"],timeout:3000}).trim(); }
  catch { return null; }
}
// In the Node build this covers the bundled engine, corpus, harnesses and execution code.
const build = createHash("sha256").update(readFileSync(new URL(import.meta.url))).digest("hex");
type Active = { id:string; pausing:boolean; controller:AbortController; done:Promise<void>; elapsed:()=>number };

export class Manager extends Reports {
  readonly libraries:Libraries;
  readonly learning:Learning;
  busy(){return !!this.active||!!this.replay.active||this.closing}
  readonly replay:ReplayManager;
  readonly library = new LibraryService(this);
  readonly research=new Research(this);
  readonly exports:Exports;
  private active?: Active;
  private closing = false;
  private prepared = new Map<string, {input: Request; fingerprint:string; expires:number}>();
  constructor(root:string, readonly catalog:()=>Catalog, readonly provider:Provider, readonly transport?:Connection["transport"]) {
    super(new Database(root));
    this.libraries=new Libraries(this.db,provider.assertSafe);
    this.learning=new Learning(this);
    this.replay=new ReplayManager(this,build,()=>git("rev-parse","HEAD"),catalog,provider,transport,()=>!!this.active||!!this.learning.active||this.closing);
    this.exports=new Exports(root,this.research,provider.assertSafe);
    for (const row of this.db.all<{runId:string;reason:string|null;elapsedMs:number}>(
      "SELECT runId,reason,elapsedMs FROM runs WHERE status IN ('planned','running','pausing')")) {
      const run = this.get(row.runId);
      const complete = run.completed === run.gameCount;
      const reason = complete ? null : row.reason ?? (run.completed+run.failed===run.gameCount ? "game_failed" : "interrupted");
      const status = complete ? "completed" : reason==="user_cancelled" ? "cancelled" : reason==="interrupted" ? "interrupted" : "failed";
      settle(this.db,row.runId,status,reason,row.elapsedMs,true);
    }
    for (const row of this.db.all<{runId:string}>("SELECT runId FROM runs WHERE runId NOT IN (SELECT runId FROM run_summaries)"))
      this.summarize(row.runId);
    backfill(this.db);
    indexExports(root,this.db);
    cleanExports(root,this.db);
    this.research.recover();
  }
  private autoEvaluate(id:string) {
    try { this.research.schedule(id); }
    catch { console.error("Unable to schedule evaluation. Recalculate after checking storage."); }
  }
  private resolve(input:Request) {
    let resolution: Resolution;
    let reserved = 0, uncertain = 0, skipped = 0;
    const sourceId = input.operation === "start" ? undefined : input.sourceId;
    if (input.operation === "start") {
      resolution = bindGame(this.libraries,resolveExperiment(this.catalog(), input.experiment,this.provider.statuses));
    } else {
      const original = this.details(input.sourceId);
      this.provider.assertSafe(original.snapshot);
      resolution = bindGame(this.libraries,resolveExperiment(historical(original.snapshot),original.snapshot.experiment,this.provider.statuses,"snapshot"),original.snapshot);
      if (input.operation === "resume") {
        if (original.status !== "interrupted" && original.status !== "paused") throw new InvalidConfig("Only paused or interrupted runs can resume.");
        if (original.build !== build || JSON.stringify(resolution.snapshot) !== JSON.stringify(original.snapshot))
          throw new InvalidConfig("Execution code or opening settings changed. Use Run Again.");
        reserved = original.reserved;
        uncertain = this.resources(original.runId).uncertain;
        skipped = original.completed + original.failed + original.cancelled;
      }
    }
    if (resolution.errors.length) throw new InvalidConfig(resolution.errors.join(" "));
    const e = resolution.snapshot.experiment;
    if (e.concurrency > 256) throw new InvalidConfig("Choose at most 256 concurrent games for this local service.");
    if (e.executionMode === "remote") {
      this.provider.credentials();
      if (!resolution.credentialsReady) throw new InvalidConfig("Check Qwen configuration and remote models.");
      if (reserved >= e.maxApiCalls && skipped < resolution.gameCount) throw new InvalidConfig("No budget left. Create a new run.");
    }
    const {snapshot,warnings,gameCount,pairCount} = resolution;
    const resumeRevision=input.operation==="resume" ?
      this.db.one<{id:number}>("SELECT max(id) id FROM run_events WHERE runId=?",input.sourceId)?.id : undefined;
    const summary = {resumeRevision,operation:input.operation,sourceId,snapshot,warnings,gameCount,pairCount,reserved,uncertain,
      remainingGames:gameCount-skipped};
    return {summary,resolution};
  }
  prepare(body:unknown):Confirmation {
    this.provider.assertSafe(body);
    const input = request.parse(body);
    if (input.operation === "start" && typeof input.experiment === "object" &&
        (input.experiment.id === undefined || input.experiment.id === ""))
      input.experiment.id = "draft-" + randomUUID();
    const {summary} = this.resolve(input);
    const token = randomUUID();
    for (const [key,p] of this.prepared) if (p.expires < Date.now() || this.prepared.size >= 64) this.prepared.delete(key);
    this.prepared.set(token,{input,fingerprint:JSON.stringify(summary),expires:Date.now()+600_000});
    return {...summary,token};
  }
  launch(body:unknown,operation:Operation,sourceId?:string) {
    const {token,acceptCharges} = confirm.parse(body);
    const previous = this.db.one<{runId:string;operation:string;sourceId:string|null}>("SELECT * FROM submissions WHERE token=?",token);
    if (previous && previous.operation === operation && previous.sourceId === (sourceId ?? null)) return this.get(previous.runId);
    if (this.busy() || this.learning.active) throw new InvalidConfig("A run is active. Open Runs to check its progress.");
    const prep = this.prepared.get(token);
    if (!prep || prep.expires < Date.now()) throw new InvalidConfig("Confirmation expired. Review the experiment again.");
    const {resolution,summary} = this.resolve(prep.input);
    if (operation !== summary.operation || sourceId !== summary.sourceId || prep.fingerprint !== JSON.stringify(summary))
      throw new InvalidConfig("Settings changed. Review the experiment again.");
    const {snapshot,gameCount,pairCount} = summary;
    const e = snapshot.experiment;
    let connection: Connection | undefined;
    if (e.executionMode === "remote") {
      if (!acceptCharges) throw new InvalidConfig("Confirm possible provider charges before running.");
      connection = {...this.provider.credentials(),assertSafe:this.provider.assertSafe,transport:this.transport};
    }
    const id = operation === "resume" ? sourceId! : randomUUID();
    const time = now();
    this.db.transaction(() => {
      persist(this.libraries,[snapshot.groupA,snapshot.groupB]);
      if (operation !== "resume") {
        const models = connection ? [...new Set([snapshot.groupA.model.model, ...(snapshot.groupB ? [snapshot.groupB.model.model] : [])])] : ["Offline Mock"];
        const dirty = git("status","--porcelain","--untracked-files=normal");
        this.db.write("INSERT OR IGNORE INTO experiments VALUES(?,?,?,?)",e.id,e.name,time,operation);
        this.db.write(`INSERT INTO runs(runId,experimentId,snapshot,gitCommit,dirty,build,schemaVersion,rng,sourceId,
          name,executionMode,experimentMode,models,gameCount,pairCount,concurrency,maxApiCalls,status,createdAt)
          VALUES(?,?,?,?,?,?,5,'mulberry32/isolated-turn-v1',?,?,?,?,?,?,?,?,?,'planned',?)`,
          id,e.id,JSON.stringify(snapshot),git("rev-parse","HEAD"),dirty === null ? null : Number(!!dirty),build,
          sourceId ?? null,e.name,e.executionMode,e.experimentMode,JSON.stringify(models),gameCount,pairCount,e.concurrency,e.maxApiCalls,time);
      } else {
        this.db.write("DELETE FROM run_summaries WHERE runId=?",id);
        this.db.write("DELETE FROM evaluations WHERE runId=?",id);
        this.db.write("UPDATE runs SET status='planned',reason=NULL WHERE runId=?",id);
      }
      this.db.write("INSERT INTO submissions VALUES(?,?,?,?)",token,operation,sourceId ?? null,id);
      this.db.event(id,operation === "resume" ? "Resume confirmed" : "Run confirmed","planned");
    });
    this.prepared.delete(token);
    const previousMs = this.get(id).elapsedMs;
    const start = performance.now();
    const active: Active = { id, pausing:false, controller:new AbortController(),done:Promise.resolve(),
      elapsed:()=> previousMs + Math.round(performance.now()-start) };
    this.active = active;
    active.done = this.run(active,resolution,connection).finally(() => { this.active = undefined; this.autoEvaluate(id); });
    return this.get(id);
  }
  private stop(active:Active,reason:string) {
    if (active.controller.signal.aborted) return;
    try {
      this.db.write("UPDATE runs SET reason=?,elapsedMs=? WHERE runId=?",reason,active.elapsed(),active.id);
    } catch { reason = "storage_error"; }
    active.controller.abort(reason);
  }
  private async run(active:Active,resolution:Resolution,connection?:Connection) {
    const {id,controller,elapsed} = active;
    const signal = controller.signal;
    const sink = new Telemetry(this.db,id,elapsed);
    try {
      this.db.transaction(()=>{
        const time = now();
        this.db.write("UPDATE runs SET status='running',startedAt=coalesce(startedAt,?) WHERE runId=?",time,id);
        this.db.write("INSERT INTO run_segments(runId,startedAt,baseMs) SELECT runId,?,elapsedMs FROM runs WHERE runId=?",time,id);
        this.db.event(id,"Execution started","running");
      });
      const pausing = () => active.pausing;
      await sink.prepare(resolution,signal,pausing);
      if (!signal.aborted && !pausing())
        await executeExperiment(resolution,sink,{signal,pausing,stop:reason=>this.stop(active,reason)},connection,[resolution.snapshot.groupA,resolution.snapshot.groupB].map(g=>g?bind(this.libraries,g,[]):undefined));
      const run = this.get(id);
      if (active.pausing && !signal.aborted && run.completed+run.failed < run.gameCount) {
        settle(this.db,id,"paused",null,elapsed());
        this.summarize(id);
        return;
      }
      const reason = run.completed === run.gameCount ? null : signal.reason ?? "game_failed";
      const status = reason === "user_cancelled" ? "cancelled" : reason === "interrupted" ? "interrupted" : reason ? "failed" : "completed";
      settle(this.db,id,status,reason,elapsed());
      this.summarize(id);
    } catch (error) {
      const reason = error instanceof OpeningMismatch ? "opening_mismatch" : "storage_error";
      controller.abort(reason);
      try { settle(this.db,id,"failed",reason,elapsed()); this.summarize(id); }
      catch { console.error("Lab storage unavailable. Check free space and restart to recover."); }
    }
  }
  override progress(id:string) {
    return super.progress(id,this.active?.id===id ? this.active.elapsed() : undefined);
  }
  pause(id:string) {
    const a = this.active;
    if (a?.id===id && !a.pausing && !a.controller.signal.aborted) {
      try {
        this.db.transaction(()=>{
          this.db.write("UPDATE runs SET status='pausing',elapsedMs=? WHERE runId=?",a.elapsed(),id);
          this.db.event(id,"Waiting for active games","pausing");
        });
        a.pausing=true;
      } catch (error) {
        this.stop(a,"storage_error");
        throw error;
      }
    }
    return this.get(id);
  }
  cancel(id:string) {
    if (this.active?.id === id) this.stop(this.active,"user_cancelled");
    else {
      const run=this.get(id);
      if (run.status==="paused" || run.status==="interrupted") {
        settle(this.db,id,"cancelled","user_cancelled",run.elapsedMs);
        this.summarize(id);
        this.autoEvaluate(id);
      }
    }
    return this.get(id);
  }
  async idle() { await this.learning.active?.done; await this.active?.done; await this.replay.active?.done; await this.research.idle(); }
  async close() {
    if (this.closing) return;
    this.closing = true; this.learning.active?.control.abort("interrupted"); this.replay.close();
    if (this.active) this.stop(this.active,"interrupted");
    await this.idle();
    await this.exports.idle();
    this.db.close();
  }
}
