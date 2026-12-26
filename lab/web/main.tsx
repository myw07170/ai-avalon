import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import type { Experiment } from "../core/presets";
import { api, copy, errorText, labels, modeNames, Status, type Actions, type Data } from "./shared";
import { LibraryPage } from "./Library";
import { Setup } from "./Setup";
import { RunList, RunPage } from "./Runs";
import "./style.css";

const pages = ["Dashboard", "Experiment Setup", "Runs", "Presets", "Models & Providers"] as const;
type Page = typeof pages[number];

function Dashboard({ data, open }: Actions) {
  const experiments = data.catalog.experiments;
  const recent = experiments.filter(e => Object.hasOwn(data.modified, e.id))
    .sort((a, b) => data.modified[b.id]! - data.modified[a.id]!).slice(0, 5);
  return <>
    <div className="heading"><h1>Dashboard</h1>
      <button className="primary" onClick={() => open(copy(experiments[0]!, true))}>+ New experiment</button>
    </div>
    <RunList recent />
    <section className="panel">
      <div className="bar"><h2>Lab environment</h2><span className="badge">Local · Mock by default</span></div>
      <div className="counts">{(["harnesses", "models", "scenarios", "experiments"] as const).map(k =>
        <div key={k}><strong>{data.catalog[k].length}</strong>{k === "experiments" ? "Experiment presets" : labels[k]}</div>)}</div>
      <div className="row">{data.providers.map(p => <span key={p.id}>{p.name} <Status provider={p} /></span>)}
        <small>Remote connectivity has not been tested.</small></div>
    </section>
    <div className="columns">
      <section className="panel">
        <h2>Start from a preset</h2>
        {experiments.filter(e => !Object.hasOwn(data.modified, e.id)).sort((a,b) =>
          Number(b.id === "reflection-comparison-v1") - Number(a.id === "reflection-comparison-v1")).map(e =>
          <button className="entry" key={e.id} onClick={() => open(e)}>
            <span>{e.name}<small>{modeNames[e.experimentMode]} · {e.groupA.modelPresetId ? e.seedCount + " seeds" : "Select models"}</small></span>
            {e.id === "reflection-comparison-v1" && <span className="badge">Try first</span>}<span aria-hidden>→</span>
          </button>)}
      </section>
      <section className="panel"><h2>Recently edited</h2>
        {!recent.length && <p>Save your first experiment in Experiment Setup to find it here.</p>}
        {recent.map(e => <button className="entry" key={e.id} onClick={() => open(e)}>
          <span>{e.name}<small>{new Date(data.modified[e.id]!).toLocaleString()}</small></span><span>v{e.version}</span>
        </button>)}
      </section>
    </div>
  </>;
}

function App() {
  const [hash, setHash] = useState(location.hash);
  useEffect(() => {
    const changed = () => { setHash(location.hash); window.scrollTo(0,0); };
    window.addEventListener("hashchange",changed);
    return () => window.removeEventListener("hashchange",changed);
  },[]);
  const runId = /^#runs\/([a-f0-9-]{36})$/.exec(hash)?.[1];
  const page = runId ? "Runs" : pages.find(p => route(p) === hash) ?? "Dashboard";
  function route(p:Page) { return "#" + p.toLowerCase().replaceAll(/[^a-z]+/g,"-"); }
  function setPage(p:Page) { location.hash = route(p); }
  const [data, setData] = useState<Data>();
  const [initial, setInitial] = useState<Experiment>();
  const [draft, setDraft] = useState<Experiment>();
  const [failure, setFailure] = useState("");
  const [notice, notify] = useState("");
  async function refresh() {
    try { setData(await api<Data>("catalog")); setFailure(""); }
    catch (err) { setFailure(errorText(err)); }
  }
  useEffect(() => { void refresh(); }, []);
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => notify(""), 3500);
    return () => clearTimeout(timer);
  }, [notice]);
  function open(e: Experiment) {
    setDraft(undefined);
    setInitial(structuredClone(e));
    setPage("Experiment Setup");
    window.scrollTo(0, 0);
  }
  const actions = data && { data, open, refresh, notify };
  return <>
    <header><div className="nav">
      <strong className="brand">AI Avalon <em>Lab</em></strong>
      <nav>{pages.map(p => <button key={p} aria-current={page === p ? "page" : undefined}
        onClick={() => setPage(p)}>{p}</button>)}</nav>
      <span className="local">● LOCAL</span>
    </div></header>
    <main>
      {failure && <div role="alert">{failure} <button onClick={refresh}>Retry</button></div>}
      {data?.issues.map((issue, i) => <div key={i} role="alert">{issue}</div>)}
      {actions && data ? <>
        {page === "Dashboard" && <Dashboard {...actions} />}
        {page === "Runs" && (runId ? <RunPage key={runId} id={runId} /> : <RunList />)}
        {page === "Experiment Setup" && <Setup {...actions} initial={initial ?? data.catalog.experiments[0]!}
          remember={setInitial} resumed={draft} keep={setDraft} />}
        {page === "Presets" && <LibraryPage key="all" {...actions} />}
        {page === "Models & Providers" && <LibraryPage key="models" {...actions} models />}
      </> : !failure && <p>Loading Lab…</p>}
    </main>
    {notice && <div role="status" className="toast">{notice}</div>}
  </>;
}
createRoot(document.getElementById("root")!).render(<App />);
