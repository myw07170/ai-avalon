import { useEffect, useState } from "react";
import type { UsagePage, UsageRow } from "../core/runs";
import { api, errorText } from "./shared";

function boundary(day:string,next=false) {
  const date=new Date(day+"T00:00:00");
  if(next) date.setDate(date.getDate()+1);
  return date.toISOString();
}
function tokens(value:number|null,known:number,count:number) {
  return <td>{value?.toLocaleString() ?? "N/A"}{count>0 && <small>{known} / {count} known</small>}</td>;
}
export function Usage({revision}:{revision:string}) {
  const [from,setFrom]=useState("");
  const [to,setTo]=useState("");
  const [experiment,setExperiment]=useState<UsageRow>();
  const [run,setRun]=useState<UsageRow>();
  const [page,setPage]=useState(0);
  const [data,setData]=useState<UsagePage>();
  const [error,setError]=useState("");
  const [reload,setReload]=useState(0);
  useEffect(()=>{
    let disposed=false;
    setError(""); setData(undefined);
    if(from && to && from>to) { setError("Choose an end date on or after the start date."); return; }
    const params=new URLSearchParams({groupBy:run ? "model" : experiment ? "run" : "experiment",page:String(page)});
    if(from) params.set("from",boundary(from));
    if(to) params.set("to",boundary(to,true));
    if(experiment) params.set("experimentId",experiment.experimentId);
    if(run?.runId) params.set("runId",run.runId);
    api<UsagePage>("usage?"+params).then(v=>{if(!disposed)setData(v);})
      .catch(e=>{if(!disposed)setError(errorText(e));});
    return ()=>{disposed=true;};
  },[from,to,page,experiment,run,revision,reload]);
  function select(e?:UsageRow,r?:UsageRow) { setExperiment(e); setRun(r); setPage(0); }
  return <section className="panel usage">
    <div className="bar"><h2>Experiment Usage</h2>
      <button onClick={()=>setReload(v=>v+1)}>Refresh usage</button>
    </div>
    <div className="row">
      <label>From<input type="date" value={from} onChange={e=>{setPage(0);setFrom(e.target.value);}}/></label>
      <label>Through<input type="date" value={to} onChange={e=>{setPage(0);setTo(e.target.value);}}/></label>
      {(from || to) && <button onClick={()=>{setPage(0);setFrom("");setTo("");}}>All dates</button>}
    </div>
    <small>Local records only. Dates filter request start times in your time zone. Game counts cover entire matching runs.</small>
    {experiment && <div className="row">
      <button onClick={()=>select()}>All experiments</button>
      {run ? <><button onClick={()=>select(experiment)}>{experiment.name}</button>
        <a href={"#runs/"+run.runId}>Open run · {run.runId?.slice(0,8)}</a></> : <strong>{experiment.name}</strong>}
    </div>}
    {error ? <p role="alert">{error}</p> : !data ? <p>Loading usage…</p> :
      !data.rows.length ? <p>{run ? "No remote requests." : "No matching runs."}</p> :
      <div className="scroll"><table>
        <thead><tr><th>{run ? "Provider / model" : experiment ? "Run" : "Experiment"}</th>
          {!run && <><th>Runs</th><th>Seeds</th><th>Games</th><th>Attempts</th></>}
          <th>Calls</th><th>Retries</th><th>Failed</th><th>Uncertain</th><th>Reserved</th>
          <th>Input</th><th>Output</th><th>Total tokens</th></tr></thead>
        <tbody>{data.rows.map(row=><tr key={JSON.stringify([row.experimentId,row.runId,row.requestedModel,row.providerProfileId])}>
          <td>{run ? <>{row.providerProfileId}<small>{row.requestedModel}</small></> :
            <button onClick={()=>experiment ? select(experiment,row) : select(row)}>
              {row.runId ? row.runId.slice(0,8)+" · "+new Date(row.createdAt!).toLocaleString() : row.name} →</button>}
            {!experiment && <small>{row.experimentId}</small>}</td>
          {!run && <><td>{row.runs}</td><td>{row.seeds}</td><td>{row.completed} / {row.planned}</td><td>{row.gameAttempts}</td></>}
          <td>{row.calls}</td><td>{row.retries}</td><td>{row.failures}</td><td>{row.uncertain}</td>
          <td>{row.reserved}<small>{row.extraAttemptReservations} on replays</small></td>
          {tokens(row.input,row.inputKnown,row.reserved)}{tokens(row.output,row.outputKnown,row.reserved)}
          {tokens(row.total,row.totalKnown,row.reserved)}
        </tr>)}</tbody>
      </table></div>}
    {(page>0 || data?.more) && <div className="row end">
      <button disabled={!page} onClick={()=>setPage(page-1)}>Previous usage</button>
      <button disabled={!data?.more} onClick={()=>setPage(page+1)}>Next usage</button>
    </div>}
  </section>;
}
