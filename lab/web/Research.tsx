import {TokenView,TokenCompare} from "./TokenAnalysis";
import { useState, useEffect } from "react";
import type { Evaluation } from "../core/engine";
import type { PairResult, Row } from "../core/research";
import type { GameSummary, Page } from "../core/records";
import type { Comparison, ExportJob, ExportFile } from "../core/comparison";
import { type Run, RunList, selection } from "./Runs";
import { t, label, language, l, name } from "./i18n";
import {
  api,
  errorText,
  differenceLabel,
  differenceValue,
  Select,
  thinkingSummary,
  type Data,
} from "./shared";
import { Table, Pager, Filter, num, pct, query, update, useApi, scopeLabel, Bar } from "./ui";
type EvaluationResult = Evaluation & { generatedAt: string };
const key = (r: Row) => [r.id, r.scope, r.group ?? "all", r.field, r.unit].join("/");
const pp = (v: number | null) => (v == null ? "N/A" : num(v * 100) + l(" pp", " 个百分点"));
function interval(ci: Row["confidence95"], effect = false) {
  return ci ? ci.map((v) => (effect ? pp(v) : pct(v))).join(" … ") : "N/A";
}
const display = (r: Row) =>
  r.value == null
    ? "N/A"
    : r.unit === "rate"
      ? pct(r.value)
      : num(r.value) + " " + (r.unit === "count" ? "" : r.unit);
const ratio = (r: Row["coverage"]) => r.numerator + " / " + r.denominator + " · " + pct(r.value);
const def = (data: Data, r: Row) => data.metricDefinitions.find((m) => m.id === r.id)!;
function field(r: Row) {
  if (r.id === "G10" && r.field === "A") return t("A wins both");
  if (r.id === "G10" && r.field === "B") return t("B wins both");
  return r.field.split(".").map(label).join(" · ");
}
function Measures({ data, rows, run }: { data: Data; rows: Row[]; run: Run }) {
  const grouped = new Map<string, Row[]>();
  for (const row of rows) {
    const k = row.id + row.field + row.scope;
    const list = grouped.get(k) ?? [];
    list.push(row);
    grouped.set(k, list);
  }
  const flags: Record<string, string> = { R03: "retry", R04: "fallback", R05: "rescue", E01: "missing" };
  return (
    <div className="measures">
      {Array.from(grouped, ([id, list]) => {
        const first = list[0]!,
          m = def(data, first);
        const max =
          first.unit === "rate"
            ? 1
            : Math.max(
                ...rows.filter((r) => r.unit === first.unit && r.id === first.id).map((r) => r.value ?? 0),
              );
        return (
          <div key={id} className="measure">
            <div>
              <strong>
                <code>{m.id}</code> {m.name[language]}
              </strong>
              <small>{field(first)}</small>
              {flags[m.id] && (
                <a href={"#runs/" + run.runId + "/games?flag=" + flags[m.id]}>{label(flags[m.id]!)} →</a>
              )}
              {m.id === "G09" && (
                <a href={"#runs/" + run.runId + "/games?reason=" + first.field}>{t("Games")} →</a>
              )}
            </div>
            {list.map((r) => (
              <div key={key(r)} className={"metric " + (r.group ?? "shared")}>
                <div className="bar">
                  <b>{r.group ?? t("Total")}</b>
                  <strong>{display(r)}</strong>
                </div>
                <Bar value={r.value} max={max} title={m.name[language] + " " + display(r)} group={r.group} />
                <small>
                  {r.status !== "available" && label(r.status) + " · "}
                  {r.denominator != null ? num(r.numerator) + " / " + num(r.denominator) + " · " : ""}n=
                  {r.sampleSize}
                </small>
                {r.confidence95 && <small>95% CI　{interval(r.confidence95)}</small>}
                {r.coverage.denominator !== r.sampleSize && (
                  <small>
                    {t("Coverage")} {ratio(r.coverage)}
                  </small>
                )}
              </div>
            ))}
          </div>
        );
      })}
      <details>
        <summary>
          {t("Definitions")} · {l("exact values and denominators", "原始数值与分母")}
        </summary>
        {data.metricDefinitions
          .filter((d) => rows.some((r) => r.id === d.id))
          .map((d) => (
            <p key={d.id}>
              <b>
                {d.id} · {d.name[language]}
              </b>
              　{d.definition[language]} · {label(d.statisticalUnit)} · {d.missing[language]}
            </p>
          ))}
        <Table
          heads={[
            t("Metric"),
            t("Group"),
            t("Value"),
            l("Numerator / denominator", "分子 / 分母"),
            "n",
            t("Coverage"),
            "95% CI",
            t("Status"),
          ]}
          rows={rows.map((r) => [
            r.id + " · " + field(r),
            r.group ?? "—",
            r.value == null ? "N/A" : String(r.value) + " " + r.unit,
            r.denominator == null ? "—" : (r.numerator ?? "N/A") + " / " + r.denominator,
            r.sampleSize,
            ratio(r.coverage),
            interval(r.confidence95),
            label(r.status),
          ])}
        />
      </details>
    </div>
  );
}
function Effect({ result: r }: { result: Evaluation }) {
  const e = r.effect;
  if (!e) return null;
  const pos = (v: number) => 200 + v * 190;
  return (
    <div className="effect">
      <div>
        <strong>{l("Balanced win rate · A − B", "平衡胜率差 · A − B")}</strong>
        <h1>{pp(e.value)}</h1>
        <small>
          95% CI　{interval(e.confidence95, true)} · n={e.sampleSize} {t("pairs")}
        </small>
      </div>
      <svg
        viewBox="0 0 400 70"
        role="img"
        aria-label={"A − B " + pp(e.value) + " · " + interval(e.confidence95, true)}
      >
        <path d="M10 30h380M200 7v39" stroke="#88a1b9" />
        {e.confidence95 && (
          <line
            x1={pos(e.confidence95[0])}
            x2={pos(e.confidence95[1])}
            y1="30"
            y2="30"
            stroke="#125acf"
            strokeWidth="6"
          />
        )}
        {e.value != null && <circle cx={pos(e.value)} cy="30" r="6" fill="#125acf" />}
        <text x="10" y="62" fill="#7654b8">
          B −100
        </text>
        <text x="200" y="62" textAnchor="middle">
          0
        </text>
        <text x="390" y="62" textAnchor="end" fill="#125acf">
          +100 A
        </text>
      </svg>
    </div>
  );
}
function QualityWarnings({ result }: { result: Evaluation }) {
  const warnings = result.quality.warnings.filter((w) => w !== "mock_only");
  return warnings.length ? <p className="warning">{warnings.map(label).join(" ")}</p> : null;
}
function Pairs({ run, result }: { run: Run; result: Evaluation }) {
  const page = Number(query().get("page")) || 0;
  const outcome = query().get("outcome");
  const pairs = useApi<
    Page<PairResult & { games: GameSummary[]; seats: { seat: number; faction: string; role: string }[] }> & {
      total: number;
    }
  >(
    run.pairCount
      ? "runs/" +
          run.runId +
          "/evaluation/pairs?games=1&limit=12&cursor=" +
          page * 12 +
          (outcome ? "&outcome=" + encodeURIComponent(outcome) : "")
      : undefined,
  );
  if (!run.pairCount) return <p>{t("not_applicable")}</p>;
  return (
    <>
      <Effect result={result} />
      <QualityWarnings result={result} />
      <p>
        {l(
          "Each seed fixes roles, seats, personas and leader. Only the group controlling each faction changes.",
          "同种子的角色、座位、人设和队长固定，第二局交换两组负责的阵营。",
        )}
      </p>
      <div className="row">
        <Filter
          id="outcome"
          title={t("Outcome")}
          options={{
            A: t("A wins both"),
            B: t("B wins both"),
            split: t("split"),
            incomplete: t("incomplete"),
          }}
        />
        {result.metrics
          .filter((r) => r.id === "G10" && r.status !== "disabled")
          .map((r) => (
            <b key={r.field}>
              {field(r)}　{r.numerator ?? r.value ?? "N/A"}
            </b>
          ))}
      </div>
      {pairs.status}
      {pairs.value?.items.map((p) => (
        <div className="pairline" key={p.seed}>
          <div>
            <strong>
              {t("Seed")} {p.seed}
            </strong>
            <small>{p.pairId}</small>
          </div>
          <div className="pairplot">
            {[0, 1].map((i) => {
              const g = p.games.find((v) => v.gameId.endsWith("-" + (i + 1)));
              const winner = g?.winner ? ((g.winner === "GOOD") !== Boolean(i) ? "A" : "B") : null;
              return (
                <a key={i} href={g ? "#runs/" + run.runId + "/games/" + g.gameId : undefined}>
                  <strong>
                    {t("Game")} {i + 1}
                  </strong>
                  <span className={i ? "B" : "A"}>
                    {i ? "B" : "A"} <span className="good">{t("Good")}</span>{" "}
                    {g?.winner === "GOOD" ? "✓" : ""}
                  </span>
                  <span className={i ? "A" : "B"}>
                    {i ? "A" : "B"} <span className="evil">{t("Evil")}</span>{" "}
                    {g?.winner === "EVIL" ? "✓" : ""}
                  </span>
                  <span className="seatstrip">
                    {p.seats.map((s) => {
                      const group = (s.faction === "GOOD") !== Boolean(i) ? "A" : "B";
                      return (
                        <b
                          key={s.seat}
                          className={group}
                          title={t("Seat") + " " + s.seat + " · " + label(s.role) + " · " + group}
                        >
                          {s.seat}
                          <small>{group}</small>
                        </b>
                      );
                    })}
                  </span>
                  <div className="pairVerdict">
                    {winner && <strong className={winner}>{l(winner + " wins", winner + " 组胜")}</strong>}
                    <small>
                      {g ? label(g.winReason ?? g.failureReason ?? g.status) + " ↗" : label("not_generated")}
                    </small>
                  </div>
                </a>
              );
            })}
          </div>
          <span>
            {p.outcome === "A"
              ? t("A wins both")
              : p.outcome === "B"
                ? t("B wins both")
                : label(p.outcome ?? "disabled")}
            <small>{p.reasons.map(label).join(" · ")}</small>
          </span>
        </div>
      ))}
      {pairs.value?.total === 0 && <p>{t("No data")}</p>}
      {pairs.value && <Pager total={pairs.value.total} size={12} />}
    </>
  );
}
function Telemetry({
  result: r,
  keys,
}: {
  result: Evaluation;
  keys: ("history" | "memory" | "reflection" | "experience" | "requests" | "errors" | "parse")[];
}) {
  return (
    <>
      {keys.map((k) => {
        const fields = Array.from(new Set(r.observations.flatMap((o) => Object.keys(o[k])))).filter(
          (v) => !v.endsWith("Known"),
        );
        return (
          <section key={k}>
            <h3>{label(k)}</h3>
            <Table
              heads={[t("Metric"), ...r.observations.map((o) => o.group ?? t("Total"))]}
              rows={fields.map((f) => [
                label(f),
                ...r.observations.map((o) => {
                  const v = o[k][f],
                    n = o[k][f + "Known"];
                  return n && v != null
                    ? ([
                        "compressionRatio",
                        "budgetTruncated",
                        "memoryTruncated",
                        "memoryUpdateValidationFailed",
                        "first",
                        "afterMission",
                        "afterVote",
                        "predictionMade",
                        "use",
                        "learn",
                        "invalid",
                      ].includes(f)
                        ? pct(v / n)
                        : num(v / n, 4)) +
                        " (n=" +
                        n +
                        ")"
                    : num(v);
                }),
              ])}
            />
          </section>
        );
      })}
    </>
  );
}
import {Curve,points} from "./ExperienceResults";
import {Frozen} from "./ExperienceSetup";
export function Results({ data, run, result: r }: { data: Data; run: Run; result: EvaluationResult }) {
  const q = r.quality,
    s = run.snapshot,
    e = s.experiment;
  const views = [
    "Overview",
    "Game Performance",
    "Paired Analysis",
    "Reliability",
    "Efficiency",
    "Harness telemetry",
    "Data quality",
    "Token Analysis",
  ] as const;
  const view = Number(query().get("view")) || 0;
  const paired = run.pairCount > 0 && query().get("scope") !== "all";
  const scope = paired ? "complete_pairs" : "all_valid_games";
  const rows = r.metrics.filter((row) => row.scope === scope);
  const prefix = "#runs/" + run.runId + "/games";
  return (
    <div className="research">
      <div className="analysisSelect">
        <Select
          label={l("Analysis view", "分析视图")}
          value={view}
          onChange={(v) => update({ view: Number(v) })}
        >
          {views.map((v, i) => (
            <option key={v} value={i}>
              {t(v)}
            </option>
          ))}
        </Select>
      </div>
      <div className="tabs sub">
        {views.map((v, i) => (
          <button
            key={v}
            aria-pressed={view === i}
            onClick={(e) => {
              e.currentTarget.scrollIntoView({ inline: "nearest", block: "nearest" });
              update({ view: i });
            }}
          >
            {t(v)}
          </button>
        ))}
      </div>
      <section className="panel">
        <div className="bar">
          <h2>{views[view] ? t(views[view]!) : t("Results")}</h2>
          <a href={prefix}>
            {q.valid} {l("valid games", "有效局")} →
          </a>
        </div>
        {view === 0 && (
          <>
            <Effect result={r} />
            <Frozen groups={[s.groupA,s.groupB]}/><Curve rows={points(r)}/>
            <div className="totals">
              {[
                [t("planned"), q.planned],
                [l("Started", "已启动"), q.started],
                [t("completed"), q.completed],
                [t("Complete pairs"), run.pairCount ? q.paired + " / " + run.pairCount : "N/A"],
              ].map(([k, v]) => (
                <div key={k}>
                  <small>{k}</small>
                  <b>{v}</b>
                </div>
              ))}
            </div>
            <QualityWarnings result={r} />
            {e.researchQuestion && (
              <p>
                {t("Research question")}　{e.researchQuestion}
              </p>
            )}
            {e.hypothesis && (
              <p>
                {t("Hypothesis")}　{e.hypothesis}
              </p>
            )}
            <div className="columns">
              {[s.groupA, s.groupB].map(
                (g, i) =>
                  g && (
                    <div key={i} className="spec">
                      <strong className={i ? "B" : "A"}>
                        {i ? "B" : "A"} · {name(g.harness)}
                      </strong>
                      {" · "}
                      {g.model.model}
                      <small>
                        {label(g.harness.context.history.strategy)} · {label(g.harness.memory.strategy)} ·{" "}
                        {label(g.harness.memory.reflection ?? "none")}
                      </small>
                    </div>
                  ),
              )}
            </div>
            {!s.evaluation.modules.gamePerformance && (
              <p>
                {t("Game Performance")} · {t("disabled")}
              </p>
            )}
            {run.diff
              .filter((d) => d.kind !== "display")
              .map((d) => (
                <p key={d.path}>
                  <span title={d.path}>{differenceLabel(d.path)}</span>　{differenceValue(d.path, d.a)} →{" "}
                  {differenceValue(d.path, d.b)}　{label(d.kind)}
                </p>
              ))}
            <h3>{scopeLabel(scope)}</h3>
            <Measures
              data={data}
              rows={rows.filter((row) => ["G01", "G02", "G03"].includes(row.id))}
              run={run}
            />
            {Object.entries(q.excluded).map(([k, n]) => (
              <small key={k}>
                {label(k)} · {n}
              </small>
            ))}
          </>
        )}
        {view === 1 && (
          <>
            {!!run.pairCount && (
              <div className="row">
                <button aria-pressed={paired} onClick={() => update({ scope: "paired" })}>
                  {t("Complete pairs")} · {q.paired * 2}
                </button>
                <button aria-pressed={!paired} onClick={() => update({ scope: "all" })}>
                  {t("All valid games")} · {q.valid}
                </button>
              </div>
            )}
            <p>
              {paired
                ? l("Primary comparison. Only verified swaps.", "主比较仅采用交换条件验证通过的完整配对。")
                : l(
                    "Descriptive results including valid games from incomplete pairs.",
                    "描述性结果，包含不完整配对中的有效局。",
                  )}
            </p>
            <Measures
              data={data}
              run={run}
              rows={rows.length ? rows : r.metrics.filter((x) => x.id.startsWith("G"))}
            />
          </>
        )}
        {view === 2 && <Pairs run={run} result={r} />}
        {view === 3 && (
          <>
            <Measures data={data} run={run} rows={r.metrics.filter((row) => row.id.startsWith("R"))} />
            <h3>{t("Decisions")}</h3>
            <Table
              heads={[
                t("Group"),
                t("Committed"),
                t("Uncommitted"),
                t("Automatic"),
                t("fallback"),
                t("rescue"),
              ]}
              rows={r.observations.map((o) => [
                o.group ?? t("Total"),
                o.committed,
                o.uncommitted,
                o.automatic,
                ...["fallback", "rescue"].map(
                  (k) => (o.actions.committed[k] ?? 0) + " / " + (o.actions.uncommitted[k] ?? 0),
                ),
              ])}
            />
            <p>
              {l(
                "Fallback and rescue counts show committed / uncommitted. Rates use remote decisions.",
                "兜底与救援次数按已提交 / 未提交列出，比例使用远程决策口径。",
              )}
            </p>
            <Telemetry result={r} keys={["requests", "parse", "errors"]} />
          </>
        )}
        {view === 4 && (
          <>
            <Measures data={data} run={run} rows={r.metrics.filter((row) => row.id.startsWith("E"))} />
            <h3>
              {l("Consumption by attempt status · replays overlap", "按尝试状态统计消耗 · 重跑为重叠子集")}
            </h3>
            <Table
              heads={[
                t("Group"),
                t("Status"),
                t("Requests"),
                t("uncertain"),
                t("retry"),
                t("Input"),
                t("Output"),
                t("Total"),
                t("Coverage"),
              ]}
              rows={r.observations.flatMap((o) =>
                Object.entries(o.resources)
                  .filter(([k, u]) => k === "all" || u.reserved)
                  .map(([k, u]) => [
                    o.group ?? t("Total"),
                    label(k),
                    u.calls,
                    u.uncertain,
                    u.retries,
                    ...Object.values(u.sum).map((v) => num(v)),
                    pct(u.reserved ? u.complete / u.reserved : null),
                  ]),
              )}
            />
          </>
        )}
        {view === 5 && (
          <>
            <p>
              {l(
                "Observed numeric means, boolean fractions and category counts.",
                "数值显示观测均值，布尔值显示为真比例，分类显示次数。",
              )}
            </p>
            <Table
              heads={[t("Group"), t("History"), t("Memory"), t("Reflection"), t("experience")]}
              rows={r.observations.map((o) => [
                o.group ?? t("Total"),
                ratio(o.coverage.history),
                ratio(o.coverage.memory),
                ratio(o.coverage.reflection),
                ratio(o.coverage.experience),
              ])}
            />
            <Telemetry result={r} keys={["history", "memory", "reflection", "experience"]} />
          </>
        )}
        {view === 7 && <TokenView analysis={r.tokenAnalysis}/>}
        {view === 6 && (
          <>
            {q.warnings.map((w) => (
              <p className="warning" key={w}>
                {label(w)}
              </p>
            ))}
            <Table
              heads={[t("Metric"), t("Value")]}
              rows={Object.entries(q)
                .filter(([, v]) => typeof v === "number")
                .map(([k, v]) => [label(k), String(v)])
                .concat([
                  [t("Pair"), ratio(q.pairCoverage)],
                  ["Token", ratio(q.tokenCoverage)],
                ])}
            />
            <h3>{l("Pair exclusions · reasons can overlap", "配对排除原因 · 可重叠")}</h3>
            <Table
              heads={[t("Reason"), t("Count")]}
              rows={Object.entries(q.excluded).map(([k, v]) => [label(k), v])}
            />
            <p>
              {l(
                "Wilson intervals for eligible proportions. A − B uses 10,000 paired bootstrap draws with seed 42. Fewer than two pairs yield no interval.",
                "适用比例采用 Wilson 区间。A − B 按配对进行 10,000 次 Bootstrap 重采样，固定种子 42，少于两对不提供区间。",
              )}
            </p>
          </>
        )}
        <div className="row">
          {["error", "uncommitted", "missing", "uncertain", "observation"].map((k) => (
            <a key={k} href={prefix + "?flag=" + k}>
              {label(k)} ↗
            </a>
          ))}
        </div>
      </section>
    </div>
  );
}
type ExportProps = { ids: string[]; baseline: string; limited: boolean; stamp: string };
export function ExportPanel(props: ExportProps) {
  return <ExportForm key={props.ids.join() + props.baseline + props.stamp} {...props} />;
}
function ExportForm({ ids, baseline, limited, stamp }: ExportProps) {
  const storage = "lab.export." + ids.join() + baseline + stamp;
  const [format, choose] = useState(
    sessionStorage.getItem(storage + ".format") ?? (limited ? "html" : "bundle"),
  );
  const [lang, setLang] = useState(
    sessionStorage.getItem(storage + ".lang") ?? localStorage.getItem("lab.report") ?? "zh",
  );
  const [jobId, setJob] = useState(sessionStorage.getItem(storage) ?? "");
  const [busy, set] = useState(false),
    [error, fail] = useState("");
  const [interval, setIntervalMs] = useState(500);
  const job = useApi<ExportJob>(jobId ? "exports/" + jobId : undefined, interval);
  useEffect(() => {
    if (job.value?.status === "ready" || job.value?.status === "failed") setIntervalMs(0);
  }, [job.value?.status]);
  const waiting = busy || job.value?.status === "running" || job.value?.status === "pending";
  async function generate() {
    set(true);
    fail("");
    try {
      const result = await api<ExportJob>("exports", "POST", {
        runIds: ids,
        baselineRunId: baseline,
        format,
        language: lang,
      });
      sessionStorage.setItem(storage, result.exportId);
      sessionStorage.setItem(storage + ".format", format);
      sessionStorage.setItem(storage + ".lang", lang);
      setJob(result.exportId);
      setIntervalMs(500);
    } catch (e) {
      fail(errorText(e));
    } finally {
      set(false);
    }
  }
  async function download(file: ExportFile) {
    try {
      const response = await fetch("/api/exports/" + jobId + "/files/" + file.fileId, {
        headers: { "X-Avalon-Lab": "1" },
      });
      if (!response.ok) throw Error(l("Download failed.", "下载失败"));
      const link = document.createElement("a");
      link.href = URL.createObjectURL(await response.blob());
      link.download = file.name;
      link.click();
      setTimeout(() => URL.revokeObjectURL(link.href), 30000);
    } catch (e) {
      fail(errorText(e));
    }
  }
  return (
    <section className="panel export">
      <h2>{t("Research export")}</h2>
      <p>
        {limited
          ? l(
              "Paused or interrupted runs allow reports and statistical CSV only. Resume to completion or cancel to export identities.",
              "选择中包含暂停或中断的运行。当前仅可生成报告和统计 CSV，完成或取消后可导出含身份的原始记录。",
            )
          : l(
              "Raw data contains role assignments. Keep it local. ZIP includes bilingual reports, all tables, JSONL and the Node 24 evaluator.",
              "原始数据包含真实身份，请妥善保管。ZIP 包含双语报告、全部表格、JSONL 和 Node 24 复算工具。",
            )}
      </p>
      <div className="row">
        <Select
          label={t("Format")}
          value={format}
          onChange={(v) => {
            choose(v);
            setJob("");
          }}
        >
          <option value="bundle" disabled={limited}>
            {t("Complete package")} · ZIP
          </option>
          <option value="html">HTML</option>
          <option value="markdown">Markdown</option>
          <option value="csv">CSV · {limited ? l("Statistics", "统计") : l("15 tables", "15 张表")}</option>
          <option value="jsonl" disabled={limited}>
            JSONL
          </option>
        </Select>
        {["html", "markdown"].includes(format) && (
          <Select
            label={t("Report language")}
            value={lang}
            onChange={(v) => {
              localStorage.setItem("lab.report", v);
              setLang(v);
              setJob("");
            }}
          >
            <option value="zh">中文</option>
            <option value="en">English</option>
          </Select>
        )}
        <button className="primary" disabled={waiting} onClick={generate}>
          {waiting ? l("Generating…", "生成中…") : t("Generate export")}
        </button>
      </div>
      <code>lab-data/exports/{jobId}</code>
      {job.status}
      {(error || job.value?.error) && (
        <div role="alert">
          {error || l("Export failed. Check storage and regenerate.", "导出失败，请检查存储后重新生成。")}
        </div>
      )}
      {job.value?.status === "ready" && (
        <>
          <h3>{t("ready")}</h3>
          <div className="row">
            {job.value.files.map((f) => (
              <button key={f.fileId} onClick={() => download(f)}>
                {t("Download")} {f.name}
                <small aria-hidden>{num(f.bytes)} B</small>
              </button>
            ))}
          </div>
        </>
      )}
    </section>
  );
}
function executionRows({ studies }: Comparison) {
  const snapshots = studies.map(({ run }) => run.snapshot);
  const rows = [[t("Game concurrency"), ...snapshots.map(({ experiment }) => experiment.concurrency)]];
  if (!snapshots.some(({ experiment }) => experiment.executionMode === "remote")) return rows;
  rows.push([
    t("Request concurrency"),
    ...snapshots.map(({ experiment: e }) =>
      e.executionMode === "remote" ? (e.requestConcurrency ?? e.concurrency) : "—",
    ),
  ]);
  for (const key of ["groupA", "groupB"] as const) {
    if (!snapshots.some((s) => s[key])) continue;
    rows.push([
      (key === "groupA" ? "A" : "B") + " · " + t("Deep thinking"),
      ...snapshots.map((s) => {
        const group = s[key];
        return group && s.experiment.executionMode === "remote" ? thinkingSummary(group.model) : "—";
      }),
    ]);
  }
  return rows;
}
export function Compare({ data }: { data: Data }) {
  const ids = selection(),
    base = query().get("baseline");
  const baseline = base && ids.includes(base) ? base : (ids[0] ?? "");
  const comparison = useApi<Comparison>(ids.length >= 2 ? "evaluations/compare" : undefined, 4000, {
    runIds: ids,
    baselineRunId: baseline,
  });
  const c = comparison.value;
  const rows = Array.from(
    new Map(c?.studies.flatMap((s) => s.result.metrics.map((r) => [key(r), r] as const))).values(),
  );
  const [module, select] = useState("G");
  const changes = Array.from(new Set(c?.comparisons.flatMap((v) => v.changes.map((d) => d.path))));
  return (
    <>
      <div className="heading">
        <h1>{t("Compare")}</h1>
        {ids.length > 0 && (
          <button onClick={() => (location.hash = "compare")}>{t("Clear selection")}</button>
        )}
      </div>
      {ids.length < 2 ? (
        <>
          <p>{l("Select two to four stable runs.", "请选择 2–4 次已停止执行的运行。")}</p>
          <RunList picker />
        </>
      ) : (
        <>
          <div className="row">
            <Select label={t("Baseline run")} value={baseline} onChange={(baseline) => update({ baseline })}>
              {ids.map((id) => (
                <option key={id} value={id}>
                  {c?.studies.find((s) => s.run.runId === id)?.run.snapshot.experiment.name} ·{" "}
                  {id.slice(0, 8)}
                </option>
              ))}
            </Select>
            <a href={"#runs?ids=" + ids.join(",")}>{l("Edit selection", "修改选择")}</a>
          </div>
          {comparison.status}
          {c && (
            <div className="research">
              <section className="panel">
                <h2>{t("Configuration differences")}</h2>
                <p>
                  {l(
                    "Descriptive only. Samples remain separate. Differences are current minus baseline.",
                    "仅作描述性比较，样本不合并。差值为当前运行减基准。",
                  )}
                </p>
                {new Set(c.studies.map((s) => s.run.snapshot.experiment.executionMode)).size > 1 && (
                  <p className="warning">
                    {l(
                      "Mixed Mock / Remote runs cannot establish model capability.",
                      "混合了 Mock 和 Remote 运行，无法推断模型能力。",
                    )}
                  </p>
                )}
                <Curve rows={c.studies.flatMap(x=>points(x.result,x.run.runId))}/>
                {c.studies.map(({ run: r, result }) => {
                  const warnings = c.comparisons.find((x) => x.runId === r.runId)?.warnings ?? [];
                  return (
                    <div className="line" key={r.runId}>
                      <a href={"#runs/" + r.runId + "/results"}>
                        {r.snapshot.experiment.name} · {r.runId.slice(0, 8)}
                      </a>
                      　{r.runId === baseline && <b>{t("Baseline run")}</b>}
                      {!!warnings.length && (
                        <p className="warning">
                          {l("Check comparability", "请核对可比性")} · {warnings.map(label).join(" / ")}
                        </p>
                      )}
                      <small>{result.quality.warnings.map(label).join(" ")}</small>
                    </div>
                  );
                })}
                <Table
                  heads={[t("Metric"), ...ids.map((id) => id.slice(0, 8))]}
                  rows={[
                    [
                      t("Experiment mode"),
                      ...c.studies.map(
                        ({ run: r }) =>
                          r.snapshot.experiment.experimentMode + " · " + r.snapshot.experiment.executionMode,
                      ),
                    ],
                    [
                      t("Seeds"),
                      ...c.studies.map(
                        ({ run: r }) =>
                          r.snapshot.experiment.seedStart +
                          " – " +
                          (r.snapshot.experiment.seedStart + r.snapshot.experiment.seedCount - 1),
                      ),
                    ],
                    [
                      t("Sample"),
                      ...c.studies.map(({ result: r }) => r.quality.valid + " / " + r.quality.planned),
                    ],
                    [t("Complete pairs"), ...c.studies.map(({ result: r }) => ratio(r.quality.pairCoverage))],
                    ["A − B", ...c.studies.map(({ result: r }) => pp(r.effect?.value ?? null))],
                    ...executionRows(c),
                    [
                      t("Requests"),
                      ...c.studies.map(
                        ({ run: r }) => r.reserved + " / " + r.snapshot.experiment.maxApiCalls,
                      ),
                    ],
                    ...[0, 1].flatMap((i) =>
                      [t("Model"), "Harness"].map((title, j) => [
                        (i ? "B" : "A") + " · " + title,
                        ...c.studies.map(({ run: r }) => {
                          const g = i ? r.snapshot.groupB : r.snapshot.groupA;
                          return !g
                            ? "—"
                            : j
                              ? <>{name(g.harness)} v{g.harness.version}<small>{g.harness.prompt?.expression??"standard"} · {g.harness.prompt?.contextStrategy??"standard"}</small></>
                              : g.model.model + " · " + g.model.providerProfileId;
                        }),
                      ]),
                    ),
                    [
                      t("Scenario"),
                      ...c.studies.map(
                        ({ run: r }) => name(r.snapshot.scenario) + " · " + r.snapshot.scenario.locale,
                      ),
                    ],
                    ...["inputTokens", "outputTokens", "totalTokens"].map((k) => [
                      label(k),
                      ...c.studies.map(({ result }) =>
                        num(
                          result.observations[0]!.resources.all.sum[
                            k as "inputTokens" | "outputTokens" | "totalTokens"
                          ],
                        ),
                      ),
                    ]),
                    [
                      t("Version"),
                      ...c.studies.map(
                        ({ run: r, result }) =>
                          (r.gitCommit?.slice(0, 8) ?? "—") + " · " + result.evaluationVersion,
                      ),
                    ],
                    ...changes.map((path) => {
                      const original = c.comparisons
                        .flatMap((x) => x.changes)
                        .find((v) => v.path === path)!.before;
                      return [
                        <code>{path}</code>,
                        ...ids.map((id) => {
                          const item = c.comparisons
                            .find((v) => v.runId === id)
                            ?.changes.find((v) => v.path === path);
                          return (
                            <span className={item ? "change" : ""}>
                              {JSON.stringify(item ? item.after : original)}
                            </span>
                          );
                        }),
                      ];
                    }),
                  ]}
                />
              </section>
              <section className="panel">
                <div className="tabs">
                  {(["Game Performance", "Reliability", "Efficiency"] as const).map((v, i) => (
                    <button key={v} aria-pressed={module === "GRE"[i]} onClick={() => select("GRE"[i]!)}>
                      {t(v)}
                    </button>
                  ))}
                </div>
                <Table
                  heads={[t("Metric"), ...ids.map((id) => (id === baseline ? "★ " : "") + id.slice(0, 8))]}
                  rows={rows
                    .filter((r) => r.id.startsWith(module))
                    .map((r) => {
                      const values = c.studies.map((s) => s.result.metrics.find((x) => key(x) === key(r)));
                      const max = r.unit === "rate" ? 1 : Math.max(...values.map((x) => x?.value ?? 0));
                      return [
                        <>
                          {r.id} · {def(data, r).name[language]}
                          <small>
                            {scopeLabel(r.scope)} · {r.group} {field(r)}
                          </small>
                        </>,
                        ...values.map((v, i) => {
                          const delta = c.comparisons
                            .find((x) => x.runId === ids[i])
                            ?.deltas.find((x) => x.key === key(r))?.delta;
                          const direction =
                            r.status !== "available" || v?.status !== "available"
                              ? 0
                              : r.id === "R01"
                                ? 1
                                : ["R03", "R04", "R05", "E04"].includes(r.id) && r.field !== "retryCount"
                                  ? -1
                                  : 0;
                          const score = direction * (delta ?? 0);
                          return v ? (
                            <>
                              {display(v)}
                              <Bar title={display(v)} value={v.value} max={max} group={v.group} />
                              <small>
                                {label(v.status)} · n={v.sampleSize}
                              </small>
                              {delta != null && (
                                <b className={score > 0 ? "good" : score < 0 ? "evil" : ""}>
                                  Δ {delta > 0 ? "+" : ""}
                                  {r.unit === "rate" ? pp(delta) : num(delta)}
                                </b>
                              )}
                            </>
                          ) : (
                            "N/A"
                          );
                        }),
                      ];
                    })}
                />
              </section>
              <TokenCompare c={c}/>
              <ExportPanel
                ids={ids}
                baseline={baseline}
                limited={c.studies.some((s) => ["paused", "interrupted"].includes(s.run.status))}
                stamp={c.studies.map((s) => s.result.generatedAt).join()}
              />
            </div>
          )}
        </>
      )}
    </>
  );
}
