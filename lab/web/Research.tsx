import { useEffect, useState } from "react";
import type { Comparison, ExportFile, ExportJob } from "../core/comparison";
import type { EvaluationJob } from "../core/engine";
import type { Row } from "../core/research";
import { api, errorText, Json, Select } from "./shared";

const value = (v: number | null, rate = false) =>
  v === null ? "N/A" : rate ? (v * 100).toFixed(2) + "%" : String(Number(v.toFixed(3)));
const interval = (v: [number, number] | null) => (v ? v.map((x) => value(x, true)).join(" to ") : "N/A");
const labels = {
  complete_pairs: "Complete pairs",
  all_valid_games: "All valid games",
  run: "Reliability and efficiency",
};
const warnings: Record<string, string> = {
  mock_only: "Offline Mock cannot measure remote model ability.",
  partial_run: "Provisional results may be biased.",
  legacy: "Legacy records have limited telemetry.",
  missing_records: "Some records are incomplete.",
  missing_observations: "Some observations are unavailable.",
  uncertain_calls: "Call outcomes or reservations are uncertain.",
  partial_tokens: "Token totals include known values only.",
  incomplete_pairs: "Incomplete pairs are excluded from the primary effect.",
  small_sample: "Fewer than 30 complete pairs. Intervals may be unstable.",
  degenerate: "All observed pair effects are identical. The interval is degenerate.",
};
function Metrics({ rows }: { rows: Row[] }) {
  return (
    <>
      {Object.entries(labels).map(([scope, label]) => {
        const items = rows.filter((r) => r.scope === scope && r.status !== "disabled");
        if (!items.length) return null;
        return (
          <details key={scope} open={scope === "complete_pairs"}>
            <summary>{label}</summary>
            <div className="scroll">
              <table>
                <thead>
                  <tr>
                    {["Metric", "Group", "Value", "n", "Num / den", "Coverage", "95% CI", "Status"].map((h) => (
                      <th key={h}>{h}</th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {items.map((m) => (
                    <tr key={[m.id, m.group, m.field].join("-")}>
                      <td>
                        {m.id} · {m.field}
                      </td>
                      <td>{m.group ?? "All"}</td>
                      <td>
                        {value(m.value, m.unit === "rate")}{" "}
                        {m.value !== null && m.unit !== "rate" && m.unit !== "count" ? m.unit : ""}
                      </td>
                      <td>{m.sampleSize}</td>
                      <td>{m.denominator === null ? "—" : (m.numerator ?? "N/A") + " / " + m.denominator}</td>
                      <td>
                        {m.coverage.numerator} / {m.coverage.denominator}
                      </td>
                      <td>{interval(m.confidence95)}</td>
                      <td>{m.status.replaceAll("_", " ")}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </details>
        );
      })}
    </>
  );
}
function Export({ ids, baseline }: { ids: string[]; baseline: string }) {
  const [format, setFormat] = useState("bundle"),
    [language, setLanguage] = useState("zh");
  const [job, setJob] = useState<ExportJob>(),
    [error, setError] = useState(""),
    [busy, setBusy] = useState(false);
  const waiting = job?.status === "running" || job?.status === "pending";
  useEffect(() => {
    if (!job || !waiting) return;
    const timer = setTimeout(
      () =>
        api<ExportJob>("exports/" + job.exportId)
          .then(setJob)
          .catch((e) => {
            setError(errorText(e));
            setJob(undefined);
          }),
      500,
    );
    return () => clearTimeout(timer);
  }, [job, waiting]);
  async function generate() {
    setError("");
    setBusy(true);
    try {
      setJob(await api("exports", "POST", { format, language, runIds: ids, baselineRunId: baseline }));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function download(file: ExportFile) {
    try {
      const response = await fetch("/api/exports/" + job!.exportId + "/files/" + file.fileId, {
        headers: { "X-Avalon-Lab": "1" },
      });
      if (!response.ok) throw Error("Download failed.");
      const a = document.createElement("a");
      a.href = URL.createObjectURL(await response.blob());
      a.download = file.name;
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 30000);
    } catch (e) {
      setError(errorText(e));
    }
  }
  return (
    <div className="export">
      <h3>Research export</h3>
      <div className="row">
        <Select
          label="Format"
          value={format}
          onChange={(v) => {
            setFormat(v);
            setJob(undefined);
          }}
        >
          <option value="bundle">Complete package · ZIP</option>
          <option value="html">HTML</option>
          <option value="markdown">Markdown</option>
          <option value="csv">CSV tables</option>
          <option value="jsonl">JSONL + offline evaluator</option>
        </Select>
        {["html", "markdown"].includes(format) && (
          <Select
            label="Report language"
            value={language}
            onChange={(v) => {
              setLanguage(v);
              setJob(undefined);
            }}
          >
            <option value="zh">中文</option>
            <option value="en">English</option>
          </Select>
        )}
        <button disabled={waiting || busy} className="primary" onClick={generate}>
          {busy || waiting ? "Generating…" : "Generate export"}
        </button>
      </div>
      <small>
        {format === "bundle" ? "Includes Chinese and English reports, CSV, JSONL and the Node 24 evaluator. " : ""}Files
        stay in lab-data/exports/. Research data includes role assignments.
      </small>
      {(error || job?.error) && <p role="alert">{error || "Export failed. Check local storage and retry."}</p>}
      {job?.status === "ready" && (
        <>
          <div className="row">
            {job.files.slice(0, 1).map((f) => (
              <button key={f.fileId} onClick={() => download(f)}>
                Download {f.name}
              </button>
            ))}
          </div>
          <details>
            <summary>All files · {job.files.length}</summary>
            <div className="row">
              {job.files.map((f) => (
                <button key={f.fileId} onClick={() => download(f)}>
                  {f.name} · {Math.ceil(f.bytes / 1024)} KB
                </button>
              ))}
            </div>
          </details>
        </>
      )}
    </div>
  );
}
export function EvaluationPanel({ id }: { id: string }) {
  const [job, setJob] = useState<EvaluationJob>(),
    [error, setError] = useState(""),
    [tick, setTick] = useState(0);
  const path = "runs/" + id + "/evaluation";
  useEffect(() => {
    let stale = false,
      timer: number;
    async function poll() {
      try {
        const j = await api<EvaluationJob>(path);
        if (stale) return;
        setJob(j);
        setError("");
        if (["pending", "running"].includes(j.status)) timer = window.setTimeout(poll, 500);
      } catch (e) {
        if (!stale) setError(errorText(e));
      }
    }
    void poll();
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [path, tick]);
  const r = job?.result,
    e = r?.effect;
  return (
    <section className="panel research">
      <div className="bar">
        <h2>Evaluation</h2>
        <button
          disabled={!error && (!job || ["running", "pending"].includes(job.status))}
          onClick={async () => {
            try {
              setJob(await api(path + "/recalculate", "POST", {}));
              setTick((t) => t + 1);
            } catch (err) {
              setError(errorText(err));
            }
          }}
        >
          Recalculate
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {!r && (
        <p role="status">
          {job?.status === "failed"
            ? "Evaluation failed. The original run is unchanged."
            : job?.status === "inactive"
              ? "No evaluation yet."
              : "Calculating metrics…"}
        </p>
      )}
      {r && (
        <>
          <p>
            Version {r.evaluationVersion} · {r.preset.name} v{r.preset.version} ·{" "}
            {new Date(r.generatedAt).toLocaleString()}
          </p>
          {e && (
            <div className="effect">
              <strong>Balanced win rate · A − B</strong>
              <b>{e.value === null ? "N/A" : value(e.value * 100) + " pp"}</b>
              <span>
                95% CI {interval(e.confidence95)} · {e.sampleSize} / {r.quality.pairCoverage.denominator} pairs
              </span>
            </div>
          )}
          <p>
            {r.quality.valid} valid games · {r.quality.started} started · {r.quality.notStarted} not started
          </p>
          {!!r.quality.warnings.length && (
            <p className="warning">{r.quality.warnings.map((w) => warnings[w] ?? w).join(" ")}</p>
          )}
          <Metrics rows={r.metrics} />
          <details>
            <summary>Data quality</summary>
            <Json value={r.quality} />
          </details>
          <details>
            <summary>Harness observations and resources</summary>
            <Json value={r.observations} />
          </details>
          <Export key={r.generatedAt} ids={[id]} baseline={id} />
        </>
      )}
    </section>
  );
}
export function Compare({ ids, clear }: { ids: string[]; clear: () => void }) {
  const [baseline, setBaseline] = useState(ids[0]!);
  const [data, setData] = useState<Comparison>(),
    [error, setError] = useState("");
  async function load() {
    try {
      setError("");
      setData(await api("evaluations/compare", "POST", { runIds: ids, baselineRunId: baseline }));
    } catch (e) {
      setError(errorText(e));
    }
  }
  return (
    <section className="panel research">
      <div className="bar">
        <h2>Compare runs · {ids.length} / 4</h2>
        <button onClick={clear}>Clear selection</button>
      </div>
      <div className="row">
        <Select
          label="Baseline run"
          value={baseline}
          onChange={(id) => {
            setBaseline(id);
            setData(undefined);
          }}
        >
          {ids.map((id) => (
            <option key={id} value={id}>
              {id.slice(0, 8)}
            </option>
          ))}
        </Select>
        <button onClick={load} disabled={ids.length < 2}>
          Compare runs
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {data && (
        <>
          <p>Descriptive differences only. Rate changes are in percentage points.</p>
          {data.studies.map(({ run, result }) => (
            <p key={run.runId}>
              {run.runId.slice(0, 8)} · {run.snapshot.experiment.name} · {result.quality.valid} valid games ·{" "}
              {result.quality.paired} pairs
            </p>
          ))}
          {data.comparisons.map((c) => (
            <div key={c.runId}>
              <h3>
                {c.runId.slice(0, 8)} vs {baseline.slice(0, 8)}
              </h3>
              {!!c.warnings.length && <p className="warning">Check comparability · {c.warnings.join(", ")}</p>}
              <details>
                <summary>Configuration differences</summary>
                <Json value={c.changes} />
              </details>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      <th>Metric / scope / group / field / unit</th>
                      <th>Baseline</th>
                      <th>Current</th>
                      <th>Change</th>
                    </tr>
                  </thead>
                  <tbody>
                    {c.deltas.map((d) => (
                      <tr key={d.key}>
                        <td>{d.key}</td>
                        <td>{value(d.baseline, d.unit === "rate")}</td>
                        <td>{value(d.current, d.unit === "rate")}</td>
                        <td>{d.unit === "rate" ? value(d.delta * 100) + " pp" : value(d.delta)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          ))}
          <Export ids={ids} baseline={baseline} />
        </>
      )}
    </section>
  );
}
