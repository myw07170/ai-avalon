import { useEffect, useRef, useState } from "react";
import type { Experiment } from "../core/presets";
import type { Proportion } from "../core/evaluation";
import type { Confirmation, Details, Progress, Results, RunInfo } from "../core/runs";
import { api, Check, errorText, Json, modeNames } from "./shared";

import { Usage } from "./Usage";
import { Compare, EvaluationPanel } from "./Research";

const running = (run:RunInfo) => run.status === "running" || run.status === "planned" || run.status==="pausing";
const date = (value:string) => new Date(value).toLocaleString();
function duration(ms:number) {
  if (ms < 1000) return ms+" ms";
  const s = Math.floor(ms/1000);
  return [Math.floor(s/3600),Math.floor(s/60)%60,s%60].map(v=>String(v).padStart(2,"0")).join(":");
}
function Badge({run}:{run:RunInfo}) {
  return <span className={"badge "+(running(run) ? "" : run.status === "completed" ? "ok" : "warn")}>{run.status}</span>;
}
function Offline() {
  return <p className="offline">Offline simulation · No API calls. Mock checks the workflow and cannot measure model ability.</p>;
}
type Intent = {operation:"start";experiment:Experiment} | {operation:"resume"|"rerun";sourceId:string};
export function Launch({intent,disabled,onStart}:{intent:Intent;disabled?:boolean;onStart?:()=>void}) {
  const [summary,setSummary] = useState<Confirmation>();
  const [error,setError] = useState("");
  const [busy,setBusy] = useState(false);
  const [accept,setAccept] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const label = intent.operation === "start" ? "Start Experiment" : intent.operation === "resume" ? "Resume" : "Run Again";
  async function review() {
    setError(""); setBusy(true); setAccept(false); setSummary(undefined);
    dialog.current?.showModal();
    try { setSummary(await api<Confirmation>("runs/prepare","POST",intent)); }
    catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }
  async function confirm(c:Confirmation) {
    setBusy(true); setError("");
    try {
      const path = c.operation === "start" ? "runs" : "runs/"+c.sourceId+"/"+c.operation;
      const run = await api<RunInfo>(path,"POST",{token:c.token,acceptCharges:accept});
      dialog.current?.close();
      onStart?.();
      location.hash = "#runs/"+run.runId;
    } catch (err) { setError(errorText(err)); }
    finally { setBusy(false); }
  }
  const s = summary?.snapshot;
  const remote = s?.experiment.executionMode === "remote";
  const models = Array.from(new Set([s?.groupA.model.model,s?.groupB?.model.model].filter(Boolean)));
  return <>
    <button className={intent.operation === "rerun" ? "" : "primary"} disabled={busy || disabled} onClick={review}>{label}</button>
    <dialog ref={dialog} aria-label="Review experiment" onCancel={e=>{if(busy) e.preventDefault();}}>
      <h2>{summary ? s!.experiment.name : "Review experiment"}</h2>
      {summary && s && <>
        <p>{modeNames[s.experiment.experimentMode]} · {remote ? "Remote" : "Mock"}</p>
        <dl className="facts">
          <dt>Group A</dt><dd>{s.groupA.harness.name} · {s.groupA.model.name}</dd>
          {s.groupB && <><dt>Group B</dt><dd>{s.groupB.harness.name} · {s.groupB.model.name}</dd></>}
          <dt>Model</dt><dd>{remote ? models.join(" / ") : "Offline Mock"}</dd>
          <dt>Players</dt><dd>{s.scenario.playerCount} · {s.scenario.locale}</dd>
          <dt>Seeds</dt><dd>{s.experiment.seedCount} from {s.experiment.seedStart}</dd>
          <dt>Games</dt><dd>{summary.gameCount} games · {summary.pairCount} pairs</dd>
          <dt>Concurrency</dt><dd>{s.experiment.concurrency}</dd>
          <dt>Max API calls</dt><dd>{s.experiment.maxApiCalls.toLocaleString()}</dd>
          {summary.operation === "resume" && <>
            <dt>Games to run</dt><dd>{summary.remainingGames}</dd>
            <dt>API budget</dt><dd>{summary.reserved} used · {s.experiment.maxApiCalls-summary.reserved} left · {summary.uncertain} uncertain</dd>
          </>}
        </dl>
        {summary.warnings.map((w,i)=><p key={i} className="warning">{w}</p>)}
        {remote ? <>
          <p className="warning">Remote requests may cost money. Retries count toward the limit. Interrupted games restart from the beginning and may incur additional charges.</p>
          <Check label="I authorize paid model requests within this call limit" value={accept} onChange={setAccept}/>
        </> : <Offline/>}
      </>}
      {error && <div role="alert">{error}</div>}
      {busy && <p role="status">{summary ? "Starting…" : "Checking configuration…"}</p>}
      <div className="row end">
        <button disabled={busy} onClick={()=>dialog.current?.close()}>Cancel</button>
        {summary && <button className="primary" disabled={busy || (remote && !accept)} onClick={()=>confirm(summary)}>{label}</button>}
      </div>
    </dialog>
  </>;
}

// Only schedule a new request after the preceding one settles.
function usePolling<T>(path:string, again:(value:T)=>boolean) {
  const [value,setValue] = useState<T>();
  const [error,setError] = useState("");
  useEffect(()=>{
    let disposed = false, timer:number;
    async function read() {
      try {
        const next = await api<T>(path);
        if (disposed) return;
        setValue(next); setError("");
        if (!again(next)) return;
        if (path.endsWith("/progress") && (next as Progress).executionMode === "mock") {
          timer = window.setTimeout(read,250);
          return;
        }
      } catch (err) {
        if (disposed) return;
        setError(errorText(err)+" Reconnecting…");
      }
      timer = window.setTimeout(read,1000);
    }
    void read();
    return ()=>{disposed=true;window.clearTimeout(timer);};
  },[path]);
  return {value,error};
}
export function RunList({recent=false}:{recent?:boolean}) {
  const [selected,setSelected]=useState<string[]>([]);
  const [page,setPage] = useState(0);
  const {value,error} = usePolling<{runs:RunInfo[];more:boolean}>("runs?page="+page,v=>v.runs.some(running));
  const rows = value?.runs.slice(0,recent ? 3 : 20);
  return <>
    {!recent && <div className="heading"><h1>Runs</h1><a href="#experiment-setup">Experiment Setup</a></div>}
    <section className="panel">
      {recent && <div className="bar"><h2>Recent runs</h2><a href="#runs">All runs →</a></div>}
      {error && <p role="alert">{error}</p>}
      {!rows?.length && <p>{value ? "Open Reflection Comparison and choose Start Experiment to run your first offline comparison." : "Loading runs…"}</p>}
      {rows?.map(run=><div key={run.runId} className="runRow">
        <a href={"#runs/"+run.runId}><strong>{run.name}</strong><small>{date(run.createdAt)} · {modeNames[run.experimentMode]}</small></a>
        <div>{run.executionMode === "remote" ? "Remote · " : ""}{run.models.join(" / ")}
          <small>{run.completed} / {run.gameCount} games · {duration(run.elapsedMs)}</small></div>
        <Badge run={run}/>
        {!recent && !running(run) && <span className="row">
          <label className="check"><input type="checkbox" aria-label={"Compare "+run.runId.slice(0,8)}
            checked={selected.includes(run.runId)} disabled={selected.length>=4&&!selected.includes(run.runId)}
            onChange={e=>setSelected(e.target.checked?[...selected,run.runId]:selected.filter(id=>id!==run.runId))}/>
            {run.runId.slice(0,8)}</label>
          <Launch intent={{operation:"rerun",sourceId:run.runId}}/></span>}
      </div>)}
      {!recent && (page>0 || value?.more) && <div className="row end">
        <button disabled={!page} onClick={()=>setPage(page-1)}>Previous</button>
        <span>Page {page+1}</span><button disabled={!value?.more} onClick={()=>setPage(page+1)}>Next</button>
      </div>}
    </section>
    {!recent && selected.length>0 && <Compare key={selected.join()} ids={selected} clear={()=>setSelected([])}/>}
    {!recent && <Usage revision={rows?.map(r=>r.runId+r.status).join() ?? ""}/>}
  </>;
}
const rate = (p:Proportion) => p.value===null ? "N/A" : (p.value*100).toFixed(1)+"% ("+p.numerator+"/"+p.denominator+")";
function Sample({title,sample}:{title:string;sample:Results["all"]}) {
  return <div className="sample">
    <h3>{title} · {sample.games} games</h3>
    {sample.groups && <div className="scroll"><table>
      <thead><tr><th>Group</th><th>Wins</th><th>Losses</th><th>As Good</th><th>As Evil</th></tr></thead>
      <tbody>{Object.entries(sample.groups).map(([k,v])=><tr key={k}>
        <td>{k}</td><td>{v.wins}</td><td>{v.losses}</td><td>{rate(v.good)}</td><td>{rate(v.evil)}</td>
      </tr>)}</tbody>
    </table></div>}
    <p>Good wins {rate(sample.good)} · Evil wins {rate(sample.evil)}</p>
  </div>;
}
function Summary({run,result:r}:{run:Details;result:Results}) {
  const modules = run.snapshot.evaluation.modules;
  return <section className="panel">
    <h2>Results</h2>
    {r.pairs && <p>{run.pairCount-r.pairs.incomplete} complete pairs · {r.pairs.incomplete} incomplete</p>}
    {modules.gamePerformance && <>
      {r.paired && r.pairs && <>
        <Sample title="Complete pairs" sample={r.paired}/>
        <p>A won both {r.pairs.a} · Split {r.pairs.split} · B won both {r.pairs.b}</p>
      </>}
      <Sample title="All valid games" sample={r.all}/>
    </>}
    <dl className="facts">
      <dt>Decisions</dt><dd>{r.decisions} committed · {r.uncommitted} uncommitted</dd>
      {modules.reliability && <><dt>Actions</dt><dd>{r.auto} automatic · {r.fallback} fallback · {r.rescue} rescue</dd></>}
      <dt>Requests</dt><dd>{r.resources.calls} calls · {r.resources.retries} retries · {r.resources.uncertain} uncertain</dd>
      {modules.efficiency && (["input","output","total"] as const).map(key=><div className="fact" key={key}>
        <dt>{key} tokens</dt><dd>{r.resources[key] ?? "N/A"} · {r.resources[(key+"Known") as "inputKnown"|"outputKnown"|"totalKnown"]} / {r.resources.reserved} requests known</dd>
      </div>)}
      <dt>Run time</dt><dd>{duration(r.elapsedMs)}</dd>
    </dl>
    {!!r.issues.length && <details open><summary>Incomplete games and pairs · first 20</summary>
      {r.issues.some(row=>["http_401","http_403"].includes(row.reason)) &&
        <p className="warning">Check the Lab Qwen credentials and model permissions before trying again.</p>}
      {r.issues.some(row=>["http_400","http_404"].includes(row.reason)) &&
        <p className="warning">Check the Qwen base URL, model ID and supported request parameters.</p>}
      {r.issues.map(row=><p key={row.id}>{row.id} · {row.reason}</p>)}</details>}
  </section>;
}
export function RunPage({id}:{id:string}) {
  const [revision,setRevision] = useState(0);
  return <Monitor key={revision} id={id} reload={()=>setRevision(v=>v+1)}/>;
}
function Monitor({id,reload}:{id:string;reload:()=>void}) {
  const base = "runs/"+id;
  const {value:p,error} = usePolling<Progress>(base+"/progress",v=>running(v) || v.status==="paused");
  const [run,setRun] = useState<Details>();
  const [result,setResult] = useState<Results>();
  const [failure,setFailure] = useState("");
  const [pending,setPending] = useState<"cancel"|"pause">();
  const finished = p && !running(p);
  useEffect(()=>{
    api<Details>(base).then(setRun).catch(e=>setFailure(errorText(e)));
  },[base]);
  useEffect(()=>{
    let disposed=false;
    setResult(undefined);
    if (finished) api<Results>(base+"/results").then(v=>{if(!disposed)setResult(v);})
      .catch(e=>{if(!disposed)setFailure(errorText(e));});
    return ()=>{disposed=true;};
  },[finished,base,p?.status]);
  async function control(op:"pause"|"cancel") {
    setPending(op);
    try { await api(base+"/"+op,"POST",{}); reload(); }
    catch (e) { setFailure(errorText(e)); setPending(undefined); }
  }
  return <>
    <a href="#runs">← Runs</a>
    {error && <p role="alert">{error}</p>}
    {failure && <p role="alert">{failure} <button onClick={reload}>Retry</button></p>}
    {p && <>
      <div className="heading runHeading"><div><h1>{p.name}</h1>
        <p>{modeNames[p.experimentMode]} · {p.models.join(" / ")} · {date(p.createdAt)}</p></div>
        <div className="row"><Badge run={p}/>
          {p.status==="running" && !p.reason && <button disabled={!!pending} onClick={()=>control("pause")}>Pause</button>}
          {(!finished || p.status==="paused") && <button className="danger" disabled={!!pending || !!p.reason}
            onClick={()=>control("cancel")}>{pending==="cancel" || p.reason==="user_cancelled" ? "Cancelling…" : "Cancel Run"}</button>}
          {(p.status==="paused" || p.status==="interrupted") &&
            <Launch intent={{operation:"resume",sourceId:id}} disabled={!!pending} onStart={reload}/>}
          {finished && <Launch intent={{operation:"rerun",sourceId:id}} disabled={!!pending}/>}
        </div>
      </div>
      <section className="panel">
        <div className="bar"><h2>{p.completed} / {p.gameCount} games completed</h2><code>{duration(p.elapsedMs)}</code></div>
        <progress aria-label="Games completed" value={p.completed} max={p.gameCount}/>
        <div className="bar"><span>{p.pairCount ? p.completedPairs+" / "+p.pairCount+" pairs · " : ""}{p.failed} failed · {p.cancelled} cancelled</span>
          <span>{p.calls} API calls · {p.reserved} / {p.maxApiCalls} budget · {p.uncertain} uncertain · {p.total ?? "N/A"} known tokens</span></div>
        <dl className="facts">
          <dt>Plan</dt><dd>{p.prepared} prepared · {p.waiting} waiting · {p.running} in flight</dd>
          {p.pairCount>0 && <><dt>Pairs</dt><dd>{p.completedPairs} complete · {p.incompletePairs} incomplete</dd></>}
          <dt>Throughput</dt><dd>{p.gamesPerMinute===null ? "N/A" : p.gamesPerMinute.toFixed(1)+" games/min"} · ETA {p.etaMs===null ? "N/A" : duration(p.etaMs)}</dd>
          <dt>Retries</dt><dd>{p.retries} · {p.maxApiCalls-p.reserved} requests left</dd>
          {!!p.currentGames.length && <><dt>Running</dt><dd>{p.currentGames.map(g=>"Game "+g.gameNumber+" · seed "+g.seed).join(", ")}</dd></>}
        </dl>
        {p.status==="pausing" && <p role="status">Waiting for {p.running} active games. No new games will start.</p>}
        {p.status==="paused" && <p>Paused. Execution time and requests are stopped. Resume continues this run with its remaining budget.</p>}
        {p.sourceId && <p>Run again from <a href={"#runs/"+p.sourceId}>{p.sourceId}</a></p>}
        {p.reason && <p className="warning">{p.reason.replaceAll("_"," ")}</p>}
        {p.executionMode === "mock" && <Offline/>}
      </section>
      {result && run && <Summary run={run} result={result}/>}
      {finished && <EvaluationPanel key={id+p.status} id={id}/>}
      <section className="panel"><h2>Recent events</h2>
        {p.events.map((e,i)=><p key={i}><code>{new Date(e.time).toLocaleTimeString()}</code>　{e.message}</p>)}
        {run && <details><summary>Run configuration</summary>
          <p>{run.gitCommit ?? "Unknown commit"} {run.dirty && "· Local changes"}</p><Json value={run.snapshot}/></details>}
      </section>
    </>}
  </>;
}
