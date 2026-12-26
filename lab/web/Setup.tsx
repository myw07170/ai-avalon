import { useEffect, useRef, useState } from "react";
import type { Experiment, Group } from "../core/presets";
import { Launch } from "./Runs";
import { api, copy, errorText, Field, Json, Metadata, ModelDetails, modeNames, Num, save, Select, Text,
  type Actions, type Data, type Report } from "./shared";

function GroupPanel({ title, value, update, data, mode }: {
  title: string; value: Group; update: (patch: Partial<Group>) => void; data: Data; mode: Experiment["experimentMode"];
}) {
  const { harnesses, models } = data.catalog;
  const harness = harnesses.find(h => h.id === value.harnessPresetId);
  const model = models.find(m => m.id === value.modelPresetId);
  return <section className={"panel group " + mode}>
    <h2>{title}</h2>
    <div className="grid">
      {mode !== "model_vs_model" && <Select label={title + " harness"} value={value.harnessPresetId}
        onChange={harnessPresetId => update({ harnessPresetId })}>
        {harnesses.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}
      </Select>}
      {harness && <div className="spec"><strong>{harness.name}</strong>
        <p>{harness.context.history.strategy} history · {harness.memory.strategy} memory · {harness.memory.reflection} reflection</p></div>}
      {mode !== "harness_vs_harness" && <Select label={title + " model"} value={value.modelPresetId ?? ""}
        onChange={id => update({ modelPresetId: id || null })}>
        <option value="">Select a model</option>
        {models.filter(m => mode !== "model_vs_model" || m.providerProfileId !== "mock").map(m =>
          <option key={m.id} value={m.id}>{m.name} · {m.model}</option>)}
      </Select>}
      {model && <div className="spec"><strong>{model.name}</strong><ModelDetails model={model} /></div>}
      <details><summary>View all parameters</summary><Json value={{ harness, model }} /></details>
    </div>
  </section>;
}

function Preview({ report }: {report: Report}) {
  const preview = report.preview!;
  const { groupA, groupB } = report.snapshot;
  return <>
    <h3>{report.gameCount} games · {report.pairCount} pairs</h3>
    <p>Showing the first {new Set(preview.map(g => g.seed)).size} seeds. Seeds reproduce initial conditions only.</p>
    <details><summary>Effective harnesses and models</summary><Json value={{ groupA, groupB }} /></details>
    {preview.map(g => <article key={g.gameId} className="preview">
      <div className="bar"><h3>Seed {g.seed} · {g.gameId}</h3><span>Good → {g.good}　 Evil → {g.evil}</span></div>
      <div className="tableLayout">
        <svg viewBox="0 0 220 220" role="img" aria-label={"Seats for " + g.gameId}>
          <circle cx="110" cy="110" r="86" fill="none" stroke="#94b7df" strokeDasharray="2 3" />
          <text x="110" y="106" textAnchor="middle">Leader</text>
          <text x="110" y="127" textAnchor="middle">Seat {g.initialLeader}</text>
          {g.seats.map(s => {
            const angle = (s.seat - 1) * 2 * Math.PI / g.seats.length;
            return <g key={s.seat} transform={`translate(${110 + 86 * Math.sin(angle)},${110 - 86 * Math.cos(angle)})`}>
              <circle r="19" fill={s.groupId === "A" ? "#125acf" : "#166956"} />
              <text textAnchor="middle" dy="0.34em" fill="white">{s.seat}{s.groupId}</text>
            </g>;
          })}
        </svg>
        <div className="scroll"><table><thead><tr>{["Seat", "Role", "Persona", "Group", "Harness", "Model"].map(h => <th key={h}>{h}</th>)}</tr></thead>
          <tbody>{g.seats.map(s => <tr key={s.playerId}>
            <td>{s.seat}{s.seat === g.initialLeader && " ★"}</td><td>{s.role}</td><td title={s.personaId}>{s.name}</td>
            <td>{s.groupId}</td><td>{s.harnessPresetId}</td><td>{s.modelPresetId}</td>
          </tr>)}</tbody></table></div>
      </div>
    </article>)}
  </>;
}

function Differences({ report }: { report: Report }) {
  const changes = report.diff.filter(d => d.kind !== "display");
  const meta = report.diff.filter(d => d.kind === "display");
  return <>
    {!changes.length ? <p>{report.snapshot.groupB ? "No behavioral differences." : "Self-play uses one configuration for every seat."}</p> :
      <div className="scroll"><table><thead><tr><th>Effective field</th><th>Group A</th><th>Group B</th><th>Classification</th></tr></thead>
        <tbody>{changes.map(d => <tr key={d.path}><td><code>{d.path}</code></td>
          <td>{String(d.a)}</td><td>{String(d.b)}</td>
          <td><span className={"badge " + (d.kind === "expected" ? "ok" : "warn")}>{d.kind}</span></td>
        </tr>)}</tbody></table></div>}
    {!!meta.length && <details><summary>Display and reference differences ({meta.length})</summary>
      {meta.map(d => <p key={d.path}>{d.path} · {String(d.a)} → {String(d.b)}</p>)}</details>}
  </>;
}

export function Setup({ initial, remember, resumed, keep, data, refresh, notify }: Actions & {
  initial: Experiment; remember: (e: Experiment) => void; resumed?: Experiment; keep: (e: Experiment) => void;
}) {
  const { experiments, models, harnesses, scenarios, evaluations } = data.catalog;
  const [draft, setDraft] = useState(resumed ?? initial);
  const [original, setOriginal] = useState(initial);
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  const [tab, setTab] = useState("Config Diff");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const pending = useRef<number | undefined>(undefined);
  const [paths, setPaths] = useState(draft.expectedDifferences?.join(", ") ?? "");
  const output = useRef<HTMLElement>(null);
  const [as, setAs] = useState<Experiment>();
  const modal = useRef<HTMLDialogElement>(null);
  const [saveError, setSaveError] = useState("");
  const mode = draft.experimentMode;
  const scenario = scenarios.find(s => s.id === draft.scenarioPresetId);
  const editing = Object.hasOwn(data.modified, original.id);
  const builtin = !!original.id && !editing;
  function replace(next: Experiment) {
    seq.current++;
    setDraft(next); keep(next); setError(""); setReport(undefined);
    if (tab === "Plan Preview") setTab("Config Diff");
  }
  function patch(changes: Partial<Experiment>) { replace({ ...draft, ...changes }); }
  function load(e: Experiment) {
    setPaths(e.expectedDifferences?.join(", ") ?? "");
    setOriginal(e); remember(e); replace(e);
  }
  function changeMode(next: Experiment["experimentMode"]) {
    const a = { ...draft.groupA };
    const b = { ...a };
    if (next === "model_vs_model") {
      const remote = models.filter(m => m.providerProfileId !== "mock");
      a.modelPresetId = remote[0]?.id ?? null;
      b.modelPresetId = remote[1]?.id ?? null;
    } else {
      a.modelPresetId ??= "mock-v1";
      b.modelPresetId = a.modelPresetId;
      b.harnessPresetId = harnesses.find(h => h.id !== a.harnessPresetId)!.id;
    }
    setPaths(next === "model_vs_model" ? "model.model" : "");
    patch({ experimentMode: next, groupA: a, groupB: next === "self_play" ? undefined : b,
      assignmentMode: next === "self_play" ? "single" : "paired_faction_swap",
      expectedDifferences: next === "model_vs_model" ? ["model.model"] : [] });
  }
  function shared(changes: Partial<Group>) {
    patch({ groupA: { ...draft.groupA, ...changes }, groupB: { ...draft.groupB!, ...changes } });
  }
  async function inspect(preview = false, manual = false) {
    window.clearTimeout(pending.current);
    const token = ++seq.current;
    try {
      const next = await api<Report>(preview ? "preview" : "resolve", "POST", draft);
      if (token !== seq.current) return;
      setReport(next); setError("");
      if (manual) {
        setTab(next.preview ? "Plan Preview" : "Config Diff");
        output.current?.scrollIntoView({ block: "nearest" });
      }
    } catch (e) {
      if (token === seq.current) {
        setError(errorText(e)); setReport(undefined);
        if (manual) output.current?.scrollIntoView({ block: "center" });
      }
    }
  }
  useEffect(() => {
    pending.current = window.setTimeout(() => void inspect(), 300);
    return () => window.clearTimeout(pending.current);
  }, [draft, data]);
  async function persist(e: Experiment, update: boolean) {
    setBusy(true); setSaveError("");
    try {
      const saved = await save("experiments", e, update);
      await refresh(); load(saved); modal.current?.close(); notify("Experiment saved");
    } catch (err) { (modal.current?.open ? setSaveError : setError)(errorText(err)); }
    finally { setBusy(false); }
  }
  function saveAs() { setAs(copy(draft)); setSaveError(""); modal.current?.showModal(); }
  const games = draft.seedCount * (draft.groupB ? 2 : 1);
  return <>
    <div className="heading setupHeading"><h1>Experiment Setup</h1>
      <div className="row"><button onClick={() => load(copy(experiments[0]!, true))}>+ New experiment</button>
        <Launch intent={{operation:"start",experiment:draft}} disabled={busy}/>
      </div>
    </div>
    <section className="panel grid setup">
      <Select label="Experiment preset" value={original.id} onChange={id => load(experiments.find(e => e.id === id) ?? copy(experiments[0]!, true))}>
        <option value="">Custom experiment</option>
        {experiments.map(e => <option key={e.id} value={e.id}>{e.name} · v{e.version}</option>)}
      </Select>
      {builtin && <small>Built-in preset · Saving creates a user copy.</small>}
      <div className="grid three">
        <Text label="Name" value={draft.name} onChange={name => patch({name})} />
        <Num label="Seed count" value={draft.seedCount} onChange={seedCount => patch({ seedCount })} />
        <Select label="Execution mode" value={draft.executionMode} onChange={v => patch({ executionMode: v as Experiment["executionMode"] })}>
          <option value="mock">Mock</option><option value="remote">Remote</option></Select>
      </div>
      {!original.id && <Text label="Preset ID" placeholder="Optional for runs" value={draft.id} onChange={id=>patch({id})}/>}
      <div className="grid three">
        <Select label="Experiment mode" value={mode} onChange={v => changeMode(v as typeof mode)}>
          {Object.entries(modeNames).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
        </Select>
        <Select label="Players" value={scenario?.playerCount ?? ""} onChange={v => patch({
          scenarioPresetId: scenarios.find(s => s.playerCount === Number(v) && s.locale === scenario?.locale)?.id ??
            scenarios.find(s => s.playerCount === Number(v))!.id })}>
          {Array.from(new Set(scenarios.map(s => s.playerCount))).sort().map(n => <option key={n}>{n}</option>)}
        </Select>
        <Select label="Language" value={scenario?.locale ?? ""} onChange={v => patch({
          scenarioPresetId: scenarios.find(s => s.playerCount === scenario?.playerCount && s.locale === v)!.id })}>
          {["zh", "en"].map(v => <option key={v} value={v} disabled={!scenarios.some(s => s.playerCount === scenario?.playerCount && s.locale === v)}>{v === "zh" ? "Chinese" : "English"}</option>)}
        </Select>
      </div>
      <div className="grid two">
        <Select label="Scenario" value={draft.scenarioPresetId} onChange={scenarioPresetId => patch({ scenarioPresetId })}>
          {scenarios.map(s => <option key={s.id} value={s.id}>{s.name}</option>)}
        </Select>
        <Select label="Evaluation" value={draft.evaluationPresetId} onChange={evaluationPresetId => patch({ evaluationPresetId })}>
          {evaluations.map(e => <option key={e.id} value={e.id}>{e.name}</option>)}
        </Select>
      </div>
      {mode === "harness_vs_harness" && <Select label="Shared model" value={draft.groupA.modelPresetId ?? ""} onChange={modelPresetId => shared({ modelPresetId })}>
        {models.map(m => <option key={m.id} value={m.id}>{m.name} · {m.model}</option>)}</Select>}
      {mode === "model_vs_model" && <>
        <Select label="Shared harness" value={draft.groupA.harnessPresetId} onChange={harnessPresetId => shared({ harnessPresetId })}>
          {harnesses.map(h => <option key={h.id} value={h.id}>{h.name}</option>)}</Select>
        <small>Add two distinct model IDs in Models &amp; Providers. No API key is needed for preview.</small>
      </>}
    </section>
    <div className={draft.groupB ? "columns" : ""}>
      <GroupPanel title="Group A" mode={mode} value={draft.groupA} update={g => patch({ groupA: { ...draft.groupA, ...g } })} data={data} />
      {draft.groupB && <GroupPanel title="Group B" mode={mode} value={draft.groupB} update={g => patch({ groupB: { ...draft.groupB!, ...g } })} data={data} />}
    </div>
    <section className="panel grid plan">
      <div className="bar"><h2>Run settings</h2><span className="badge">{Number.isSafeInteger(games) && games > 0 ? games + " games · " + (draft.groupB ? draft.seedCount : 0) + " pairs" : "Invalid seeds"}</span></div>
      {draft.executionMode === "mock" ? <p>Offline simulation · Verify your workflow without measuring model ability.</p> :
        <p className="warning">Remote requests can incur charges. Review the budget before starting.</p>}
      <details open={draft.executionMode === "remote"}><summary>Advanced settings · {draft.concurrency} concurrent · {draft.maxApiCalls} API calls max</summary>
      <div className="grid three">
        <Num label="Seed start" min={0} value={draft.seedStart} onChange={seedStart => patch({ seedStart })} />
        <Num label="Concurrency" value={draft.concurrency} onChange={concurrency => patch({ concurrency })} />
        <Num label="Max API calls" value={draft.maxApiCalls} onChange={maxApiCalls => patch({ maxApiCalls })} />
      </div>
      {original.id && <Text label="Preset ID" value={draft.id} disabled onChange={()=>{}}/>}
      <Text label="Description" value={draft.description} onChange={description => patch({description})} />
      <Text label="Research question" value={draft.researchQuestion ?? ""} onChange={researchQuestion => patch({ researchQuestion })} />
      <Text label="Hypothesis" value={draft.hypothesis ?? ""} onChange={hypothesis => patch({ hypothesis })} />
      {draft.groupB && <Field label="Expected differences · comma-separated field paths">
        <input value={paths} onChange={e => {
          setPaths(e.target.value);
          patch({ expectedDifferences: e.target.value.split(",").map(s => s.trim()).filter(Boolean) });
        }} /></Field>}
      </details>
    </section>
    <section className="panel" ref={output}>
      <div className="tabs">{["Config Diff", "Resolved Config", ...(report?.preview ? ["Plan Preview"] : [])].map(t =>
        <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>{t}</button>)}</div>
      {error && <div role="alert">{error}</div>}
      {report && <>
        {report.errors.map((s, i) => <div role="alert" key={i}>{s}</div>)}
        {report.warnings.map((s, i) => <p className="warning" key={i}>{s}</p>)}
        {tab === "Config Diff" ? <Differences report={report} /> : tab === "Plan Preview" && report.preview ?
          <Preview report={report} /> : <Json value={report.snapshot} />}
      </>}
    </section>
    <div className="actions">
      <span className={"badge " + (error || report?.errors.length ? "warn" : report ? "ok" : "")}>
        {error || report?.errors.length ? "Check configuration" : report ? "Valid configuration" : "Checking…"}</span>
      <button onClick={() => load(original)}>Reset</button>
      <button onClick={() => void inspect(true, true)}>Preview Plan</button>
      <button disabled={busy} onClick={saveAs}>Save As</button>
      {!builtin && <button disabled={busy} onClick={() => !draft.id ? saveAs() : void persist(draft, editing)}>Save Preset</button>}
    </div>
    <dialog ref={modal}><h2>Save as new experiment</h2>
      {as && <Metadata item={as} editing={false} update={v => setAs({ ...as, ...v })} />}
      {saveError && <div role="alert">{saveError}</div>}
      <div className="row end"><button onClick={() => modal.current?.close()}>Cancel</button>
        <button className="primary" disabled={busy} onClick={() => as && void persist(as, false)}>Save copy</button></div>
    </dialog>
  </>;
}
