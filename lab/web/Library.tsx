import { useState } from "react";
import type { Category, Harness, Model, Preset, Presets } from "../core/presets";
import { api, Check, copy, errorText, Json, kinds, labels, Metadata, ModelDetails, Num, save, Select,
  singular, Status, Text, type Actions, type Data } from "./shared";

function HarnessEditor({ h, change }: { h: Harness; change: (h: Harness) => void }) {
  const { context, memory } = h;
  const history = context.history;
  function setHistory(p: Partial<typeof history>) { change({ ...h, context: { ...context, history: { ...history, ...p } } }); }
  function setMemory(p: Partial<typeof memory>) { change({ ...h, memory: { ...memory, ...p } }); }
  return <>
    <div className="row">
      <Check label="Persona" value={context.includePersona} onChange={includePersona => change({ ...h, context: { ...context, includePersona } })} />
      <Check label="Perspective" value={context.includePerspective} onChange={includePerspective => change({ ...h, context: { ...context, includePerspective } })} />
    </div>
    <div className="grid two">
      <Select label="History" value={history.strategy} onChange={v => setHistory({ strategy: v as typeof history.strategy })}>
        {["full", "sliding_window", "structured", "hybrid"].map(s => <option key={s}>{s}</option>)}</Select>
      <Num label="History window" value={history.windowSize} onChange={windowSize => setHistory({ windowSize })} />
      <Num label="Max excerpt chars" value={history.maxExcerptChars} onChange={maxExcerptChars => setHistory({ maxExcerptChars })} />
      <Num label="Max compressed chars" value={history.maxCompressedChars} onChange={maxCompressedChars => setHistory({ maxCompressedChars })} />
      <Select label="Memory" value={memory.strategy} onChange={v => setMemory({ strategy: v as typeof memory.strategy })}>
        {["none", "sliding_window", "structured", "hybrid"].map(s => <option key={s}>{s}</option>)}</Select>
      <Select label="Reflection" value={memory.reflection ?? "none"} onChange={v => setMemory({ reflection: v as typeof memory.reflection })}>
        <option>none</option><option>social_v1</option></Select>
      <Num label="Memory window" value={memory.windowSize} onChange={windowSize => setMemory({ windowSize })} />
      <Num label="Max recent chars" value={memory.maxRecentChars} onChange={maxRecentChars => setMemory({ maxRecentChars })} />
      <Num label="Max belief chars" value={memory.maxBeliefChars} onChange={maxBeliefChars => setMemory({ maxBeliefChars })} />
      <Num label="Max memory chars" value={memory.maxMemoryChars} onChange={maxMemoryChars => setMemory({ maxMemoryChars })} />
    </div>
    <small>Cross-game experience use and learning are disabled.</small>
  </>;
}

function Editor({ item, data, change }: { item: Preset; data: Data; change: (p: Preset) => void }) {
  if ("memory" in item) return <HarnessEditor h={item} change={change} />;
  if ("model" in item) {
    function patch(p: Partial<Model>) { change({ ...item as Model, ...p }); }
    return <div className="grid two">
      <Select label="Provider profile" value={item.providerProfileId} onChange={() => patch({ providerProfileId: "qwen-plan" })}>
        <option value="qwen-plan">Qwen Plan</option></Select>
      <Text label="Model ID" value={item.model} onChange={model => patch({ model })} />
      <Num label="Temperature" value={item.temperature} min={0} step={0.1} optional onChange={v => patch({ temperature: Number.isNaN(v) ? null : v })} />
      <Num label="Max tokens" value={item.maxTokens} optional onChange={v => patch({ maxTokens: Number.isNaN(v) ? null : v })} />
      <Num label="Timeout (ms)" value={item.timeoutMs} onChange={timeoutMs => patch({ timeoutMs })} />
      <Num label="Max retries" value={item.maxRetries} min={0} onChange={maxRetries => patch({ maxRetries })} />
      <small className="wide">Leave temperature or token limit empty to use provider defaults.</small>
    </div>;
  }
  if ("modules" in item) return <>
    {(["gamePerformance", "reliability", "efficiency"] as const).map((key, i) =>
      <div key={key}><Check value={item.modules[key]} label={["Game Performance", "Reliability", "Efficiency"][i]!}
        onChange={v => change({ ...item, modules: { ...item.modules, [key]: v } })} />
        <small>{data.metrics.filter(m => m[2] === key).map(m => m[0] + " " + m[1]).join(" · ")}</small></div>)}
  </>;
  if ("roles" in item) {
    const current = data.roleOptions.find(r => r.playerCount === item.playerCount)!;
    return <>
      <div className="grid two">
        <Select label="Players" value={item.playerCount} onChange={v => change({ ...item, playerCount: Number(v),
          roles: data.roleOptions.find(r => r.playerCount === Number(v))!.standard })}>
          {data.roleOptions.map(r => <option key={r.playerCount}>{r.playerCount}</option>)}</Select>
        <Select label="Language" value={item.locale} onChange={v => change({ ...item, locale: v as "zh" | "en" })}>
          <option value="zh">Chinese</option><option value="en">English</option></Select>
      </div>
      <Select label="Role configuration" value={item.roles.join(",")} onChange={v => change({ ...item, roles: v.split(",") as typeof item.roles })}>
        {current.options.map(roles => <option key={roles.join()} value={roles.join()}>
          {roles.filter(r => ["MORDRED", "OBERON", "MINION"].includes(r)).join(", ") || "Fixed roles"}</option>)}
      </Select>
      <small>{item.roles.join(" · ")}</small>
      <Num label="Rejection limit" value={item.maxRejects} onChange={maxRejects => change({ ...item, maxRejects })} />
      <Check label="Force pass on last attempt" value={item.forcePassOnLastAttempt}
        onChange={forcePassOnLastAttempt => change({ ...item, forcePassOnLastAttempt })} />
      <small>All AI · Seeded roles, catalog personas and initial leader</small>
    </>;
  }
  return null;
}

function download(p: Preset) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(p, null, 2)], { type: "application/json" }));
  link.download = p.id + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function LibraryPage({ data, refresh, open, notify, models }: Actions & { models?: boolean }) {
  const [kind, setKind] = useState<Category>(models ? "models" : "harnesses");
  const items: Preset[] = data.catalog[kind];
  const [id, select] = useState("");
  const current = items.find(p => p.id === id) ?? items[0]!;
  const owned = Object.hasOwn(data.modified, current.id);
  const [draft, setDraft] = useState<Preset>();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  function reset(id = "") { select(id); setDraft(undefined); setError(""); }
  function begin(type: "new" | "copy" | "edit") {
    const blank = type === "new";
    let item = type === "edit" ? structuredClone(current) : copy(blank ? items[0]! : current, blank);
    if ("experimentMode" in item) return open(item);
    if ("model" in item && item.providerProfileId === "mock") {
      item = { ...item, name: "", description: "", providerProfileId: "qwen-plan", model: "", temperature: 0.8, maxRetries: 2 };
    }
    setEditing(type === "edit"); setError(""); setDraft(item);
  }
  async function persist(input: unknown, update: boolean, importing = false) {
    setBusy(true);
    try {
      const saved = importing ? await api<Preset>("import/" + kind, "POST", input) :
        await save(kind, input as Presets[typeof kind], update);
      await refresh(); reset(saved.id); notify("Preset saved");
    } catch (e) { setError(errorText(e)); }
    finally { setBusy(false); }
  }
  async function remove() {
    if (!confirm("Delete " + current.name + "?")) return;
    try {
      await api("presets/" + kind + "/" + current.id, "DELETE", { version: current.version });
      await refresh(); reset(); notify("Preset deleted");
    } catch (e) { setError(errorText(e)); }
  }
  async function importFile(file: File) {
    if (file.size > 65536) return setError("JSON files must be at most 64 KiB.");
    try { await persist(JSON.parse(await file.text()), false, true); }
    catch { setError("Invalid JSON file."); }
  }
  return <>
    <div className="heading"><h1>{models ? "Models & Providers" : "Presets"}</h1></div>
    {models ? <section className="panel">
      <h2>Provider status</h2>
      {data.providers.map(p => <div key={p.id} className="provider">
        <strong>{p.name}</strong><Status provider={p} />
        <span>{data.catalog.models.filter(m => m.providerProfileId === p.id).length} models</span>
        <small>{p.provider === "mock" ? "No credentials required" :
          (p.keyConfigured ? "Key configured" : "Key missing") + " · " + (p.addressConfigured ? "Address configured" : "Address missing or invalid")}</small>
      </div>)}
      <p>Remote connectivity has not been tested. Configure credentials locally and restart Lab.</p>
    </section> : <div className="tabs">{kinds.map(k => <button key={k} aria-pressed={k === kind}
      onClick={() => { reset(); setKind(k); }}>{labels[k]} · {data.catalog[k].length}</button>)}</div>}
    <div className="bar libraryHead"><h2>{models ? "Model management" : labels[kind]}</h2>
      <div className="row">
        <label className="button">Import JSON<input type="file" accept=".json,application/json" className="file" onChange={e => {
          const f = e.target.files?.[0]; if (f) void importFile(f); e.target.value = "";
        }} /></label>
        <button className="primary" onClick={() => begin("new")}>+ New {singular[kind]}</button>
      </div>
    </div>
    <div className="library">
      <section className="panel list">{items.map(p =>
        <button key={p.id} className="entry" aria-pressed={p.id === current.id && !draft} onClick={() => reset(p.id)}>
          <span>{p.name}<small>{"model" in p ? p.model : p.id}</small></span>
          <small>{Object.hasOwn(data.modified, p.id) ? "User" : "Built-in"} · v{p.version}</small>
        </button>)}</section>
      <section className="panel grid">
        {error && <div role="alert">{error}</div>}
        {draft ? <>
          <h2>{editing ? "Edit" : "New"} {singular[kind]}</h2>
          <Metadata item={draft} editing={editing} update={v => setDraft({ ...draft, ...v })} />
          <Editor item={draft} data={data} change={setDraft} />
          <div className="row end"><button onClick={() => reset(current.id)}>Cancel</button>
            <button className="primary" disabled={busy} onClick={() => void persist(draft, editing)}>Save Preset</button></div>
        </> : <>
          <div className="bar"><h2>{current.name}</h2><span className="badge">{owned ? "User" : "Read-only"} · v{current.version}</span></div>
          <code>{current.id}</code><p>{current.description}</p>
          {"model" in current && <ModelDetails model={current} />}
          {"modules" in current && <p>{data.metrics.filter(m => current.modules[m[2]]).map(m => m[0] + " " + m[1]).join(" · ") || "All modules off"}</p>}
          <div className="row">
            {"experimentMode" in current && <button className="primary" onClick={() => open(current)}>Open in Setup</button>}
            <button onClick={() => begin("copy")}>Copy</button>
            {owned && <button onClick={() => begin("edit")}>Edit</button>}
            <button onClick={() => download(current)}>Export JSON</button>
            {owned && <button className="danger" onClick={remove}>Delete</button>}
          </div>
          <Json value={current} />
        </>}
      </section>
    </div>
  </>;
}
