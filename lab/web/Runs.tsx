import { useState } from "react";
import type { RunInfo, Progress } from "../core/runs";
import type { Reports } from "../server/results";
import type { EvaluationJob } from "../core/engine";
import { api, errorText, modeNames, Json, Select, thinkingSummary, type Data } from "./shared";
import { t, l, label, name } from "./i18n";
import {
  query,
  params,
  update,
  Dates,
  Filter,
  Pager,
  useApi,
  wake,
  Table,
  Badge,
  date,
  duration,
  num,
  pct,
  statusList,
} from "./ui";
import { Launch } from "./Launch";
import { Results, ExportPanel } from "./Research";
import { DeleteRun } from "./DeleteRun";
import { Games, Inspector } from "./Games";
export type Run = ReturnType<Reports["view"]>;
const active = (r: RunInfo) => ["planned", "running", "pausing"].includes(r.status);
const resume = (r: RunInfo) => ["paused", "interrupted"].includes(r.status);
export const selection = () => [...new Set((query().get("ids") ?? "").split(",").filter(Boolean))].slice(0, 4);
export function RunList({ recent = false, picker = false }: { recent?: boolean; picker?: boolean }) {
  const q = params(["search", "mode", "execution", "model", "status", "page", "sort"], true);
  const { value, status } = useApi<ReturnType<Reports["list"]>>("runs?" + q, 3000);
  const recover = useApi<ReturnType<Reports["list"]>>(recent ? "runs?status=recoverable" : undefined, 3500);
  const current = value?.runs.find(active);
  const live = useApi<Progress>(recent && current ? "runs/" + current.runId + "/progress" : undefined, 1000);
  const ids = selection();
  const opened = live.value;
  return (
    <>
      {!recent && (
        <>
          {!picker && (
            <div className="heading">
              <h1>{t("Runs")}</h1>
              <a className="button" href="#experiment-setup">
                {t("Experiment Setup")} →
              </a>
            </div>
          )}
          <div className="filters">
            <Filter title={t("Search")} id="search" />
            <Filter title={t("Status")} id="status" options={[...statusList, "pausing", "paused"]} />
            <Filter
              title={t("Experiment mode")}
              id="mode"
              options={Object.fromEntries(Object.entries(modeNames).map(([k, v]) => [k, label(v)]))}
            />
            <Filter title={t("Execution mode")} id="execution" options={["mock", "remote"]} />
            <Filter title={l("Configured model ID", "配置模型 ID")} id="model" />
            <Dates />
            <Select label={t("Sort")} value={q.get("sort") ?? "recent"} onChange={(sort) => update({ sort })}>
              {Object.entries({
                recent: t("Recent first"),
                oldest: t("Oldest first"),
                duration: t("Duration"),
                size: t("Game count"),
              }).map(([k, v]) => (
                <option key={k} value={k}>
                  {v}
                </option>
              ))}
            </Select>
            <a href={picker ? "#compare" : "#runs"}>{t("Reset filters")}</a>
          </div>
        </>
      )}
      {opened && (
        <section className="panel active">
          <div className="bar">
            <h2>
              {t("Active run")} · {opened.name}
            </h2>
            <a href={"#runs/" + opened.runId}>{t("Monitor")} →</a>
          </div>
          <Meter p={opened} />
        </section>
      )}
      {recover.status}
      {live.status}
      {!!recover.value?.total && (
        <section className="panel">
          <div className="bar">
            <h2>{t("Resume research")}</h2>
            <a href="#runs?status=recoverable">{recover.value.total} →</a>
          </div>
          {recover.value.runs.slice(0, 3).map((r) => (
            <div className="bar line" key={r.runId}>
              <a href={"#runs/" + r.runId}>{r.name}</a>
              <Badge value={r.status} />
              <span>
                {r.completed} / {r.gameCount}
              </span>
              <Launch intent={{ operation: "resume", sourceId: r.runId }} />
            </div>
          ))}
        </section>
      )}
      <section className="panel runlist">
        {recent ? (
          <div className="bar">
            <h2>{t("Recent runs")}</h2>
            <a href="#runs">{t("All runs")} →</a>
          </div>
        ) : (
          <div className="bar">
            <h2>
              {t("Runs")} · {value?.total ?? "—"}
            </h2>
            <div className="row">
              <small>{ids.length} / 4</small>
              {!!ids.length && (
                <button onClick={() => update({ ids: "", baseline: "" })}>{t("Clear selection")}</button>
              )}
              <button
                disabled={ids.length < 2}
                className="primary"
                onClick={() => (location.hash = "compare?ids=" + ids.join(",") + "&baseline=" + ids[0])}
              >
                {t("Compare runs")}
              </button>
            </div>
          </div>
        )}
        {status}
        {value && !value.total && (
          <p>
            {recent
              ? l("Choose a template below to start a local experiment.", "选择下方模板即可开始本地实验。")
              : t("No matching runs.")}
          </p>
        )}
        {value?.runs.slice(0, recent ? 4 : 20).map((r) => (
          <div className="runline" key={r.runId}>
            {!recent && (
              <input
                type="checkbox"
                aria-label={t("Compare") + " " + r.name + " " + r.runId}
                disabled={active(r) || (!ids.includes(r.runId) && ids.length === 4)}
                checked={ids.includes(r.runId)}
                onChange={(e) =>
                  update({
                    ids: (e.target.checked ? [...ids, r.runId] : ids.filter((v) => v !== r.runId)).join(","),
                    baseline: "",
                    page: q.get("page") ?? "",
                  })
                }
              />
            )}
            <a
              className="runname"
              href={"#runs/" + r.runId + "/" + (active(r) || resume(r) ? "monitor" : "results")}
            >
              {name({ id: r.experimentId, name: r.name })}
              <small>
                {date(r.createdAt)} · {r.runId.slice(0, 8)}
              </small>
            </a>
            <span>
              {label(modeNames[r.experimentMode])}
              <small>{r.executionMode === "mock" ? t("Offline Mock") : r.models.join(" / ")}</small>
            </span>
            <span>
              {r.completed} / {r.gameCount} {t("games")}
              <small>{duration(r.elapsedMs)}</small>
            </span>
            <Badge value={r.status} />
            {!recent && !active(r) && (
              <div className="row">
                {resume(r) && <Launch intent={{ operation: "resume", sourceId: r.runId }} />}
                <Launch intent={{ operation: "rerun", sourceId: r.runId }} />
              </div>
            )}
          </div>
        ))}
        {!recent && <Pager total={value?.total ?? 0} />}
      </section>
    </>
  );
}
function Meter({ p }: { p: Progress }) {
  return (
    <>
      <div className="bar">
        <strong>
          {p.completed} / {p.gameCount} {l("games completed", "局已完成")}
        </strong>
        <b>{pct(p.completed / p.gameCount)}</b>
      </div>
      <progress aria-label={t("Progress")} max={p.gameCount} value={p.completed} />
      <div className="bar">
        <p>
          {p.running} {t("running")} · {p.waiting} {t("Waiting")} · {p.failed} {t("failed")} · {p.cancelled}{" "}
          {t("cancelled")}
        </p>
        <code>{duration(p.elapsedMs)}</code>
      </div>
    </>
  );
}
function Monitor({ p }: { p: Progress }) {
  return (
    <>
      <section className="panel">
        <Meter p={p} />
        <dl className="facts">
          <dt>{t("Pair")}</dt>
          <dd>
            {p.pairCount
              ? p.completedPairs + " / " + p.pairCount + " · " + p.incompletePairs + " " + t("incomplete")
              : t("not_applicable")}
          </dd>
          <dt>{t("Throughput")}</dt>
          <dd>
            {num(p.gamesPerMinute)} {t("games")}/min · ETA {p.etaMs == null ? "N/A" : duration(p.etaMs)}
          </dd>
          <dt>{t("Requests")}</dt>
          <dd>
            {p.calls} · {p.retries} {t("retry")} · {p.uncertain} {t("uncertain")}
          </dd>
          <dt>{t("API budget")}</dt>
          <dd>
            {p.reserved} / {p.maxApiCalls} · {p.maxApiCalls - p.reserved} {t("left")}
          </dd>
          {(
            [
              ["Input", p.input, p.inputKnown],
              ["Output", p.output, p.outputKnown],
              ["Total", p.total, p.totalKnown],
            ] as const
          ).map(([k, v, n]) => (
            <div className="fact" key={k}>
              <dt>{t(k)} Token</dt>
              <dd>
                {num(v)}　
                <small>
                  {t("Coverage")} {n} / {p.reserved} · {pct(p.reserved ? n / p.reserved : null)}
                </small>
              </dd>
            </div>
          ))}
        </dl>
        {p.status === "pausing" && (
          <p className="warning">
            {l(
              "Waiting for active games. Requests may continue until they finish.",
              "已停止分配新局，在途对局仍可能消耗请求。",
            )}
          </p>
        )}
        {p.status === "paused" && (
          <p>{l("Paused. Resume uses the remaining budget.", "已安全暂停，恢复将沿用剩余预算。")}</p>
        )}
        {active(p) && (
          <>
            <h3>
              {t("Running games")} · {p.running}
            </h3>
            <div className="row">
              {p.currentGames.map((g) => (
                <a key={g.gameId} href={"#runs/" + p.runId + "/games/" + g.gameId}>
                  #{g.gameNumber} · {t("Seed")} {g.seed}
                </a>
              ))}
            </div>
          </>
        )}
      </section>
      <section className="panel">
        <h2>{t("Recent events")}</h2>
        {p.events.map((e) => (
          <div key={e.id} className="line">
            <code>{date(e.time)}</code>　
            {e.message.startsWith("game-")
              ? e.message.split(" ").map(label).join(" ")
              : label(e.message.split(" · ")[0]!)}{" "}
            {e.reason && label(e.reason)}
          </div>
        ))}
      </section>
    </>
  );
}
export function Config({ run }: { run: Run }) {
  const s = run.snapshot;
  const remote = s.experiment.executionMode === "remote";
  return (
    <>
      <section className="panel">
        <h2>{t("Configuration")}</h2>
        <dl className="facts">
          <dt>Run ID</dt>
          <dd>{run.runId}</dd>
          <dt>Git</dt>
          <dd>
            {run.gitCommit ?? "N/A"} {run.dirty && l("(local changes)", "（本地改动）")}
          </dd>
          <dt>Build</dt>
          <dd>{run.build}</dd>
          <dt>RNG</dt>
          <dd>
            {run.rng} · v{run.schemaVersion}
          </dd>
          <dt>{t("Scenario")}</dt>
          <dd>
            {name(s.scenario)} · v{s.scenario.version}
          </dd>
          <dt>{t("Evaluation")}</dt>
          <dd>
            {name(s.evaluation)} · v{s.evaluation.version}
          </dd>
          <dt>{t("Game concurrency")}</dt>
          <dd>{s.experiment.concurrency}</dd>
          <dt>{l("Trace detail level", "决策采集级别")}</dt>
          <dd>{label(s.experiment.traceDetailLevel ?? "basic")}</dd>
          {remote && (
            <>
              <dt>{t("Request concurrency")}</dt>
              <dd>{s.experiment.requestConcurrency ?? s.experiment.concurrency}</dd>
            </>
          )}
        </dl>
        {run.sourceId && !run.sourceAvailable && <small>{l("Deleted source","来源已删除")} · {run.sourceId}</small>}
        {run.sourceAvailable && run.sourceId && (
          <a href={"#runs/" + run.sourceId}>
            {t("Source")} · {run.sourceId}
          </a>
        )}
        <Table
          heads={[t("Group"), "Harness", t("Model"), t("Temperature"), "Token", ...(remote ? [t("Deep thinking")] : []), "ms", t("retry")]}
          rows={[s.groupA, s.groupB].flatMap((g, i) =>
            g
              ? [
                  [
                    i ? "B" : "A",
                    <>{name(g.harness)} v{g.harness.version}<small>{g.harness.prompt?.expression??"standard"} · {g.harness.prompt?.contextStrategy??"standard"}</small></>,
                    g.model.model + " v" + g.model.version,
                    g.model.temperature ?? t("default"),
                    g.model.maxTokens ?? t("default"),
                    ...(remote ? [thinkingSummary(g.model)] : []),
                    g.model.timeoutMs,
                    g.model.maxRetries,
                  ],
                ]
              : [],
          )}
        />
        <details>
          <summary>{t("Resolved Config")}</summary>
          <Json value={s} />
        </details>
      </section>
    </>
  );
}
const tabs = ["Monitor", "Results", "Games", "Configuration", "Export"] as const;
export function RunPage({ id, tab, game, data }: { id: string; tab: string; game?: string; data: Data }) {
  const base = "runs/" + id;
  const detail = useApi<Run>(base);
  const run = detail.value;
  const progress = useApi<Progress>(base + "/progress", run?.executionMode === "remote" ? 1000 : 500);
  const p = progress.value;
  const stable = p && !active(p);
  const evalJob = useApi<EvaluationJob>(
    stable && (tab === "results" || tab === "export") ? base + "/evaluation" : undefined,
    1200,
  );
  const [busy, set] = useState(false),
    [err, fail] = useState("");
  async function control(op: string) {
    if (
      op === "cancel" &&
      !confirm(
        l(
          "End this run permanently? Completed games and usage will be retained.",
          "确定永久终止本次运行？已完成对局和用量会保留。",
        ),
      )
    )
      return;
    set(true);
    fail("");
    try {
      await api(base + "/" + op, "POST", {});
      wake();
    } catch (e) {
      fail(errorText(e));
    } finally {
      set(false);
    }
  }
  return (
    <>
      {detail.status}
      {progress.status}
      {run && p && (
        <>
          <div className="heading">
            <div>
              <h1>{name(run.snapshot.experiment)}</h1>
              <p>
                {label(modeNames[p.experimentMode])} · {p.executionMode} · {date(p.createdAt)} · {id.slice(0, 8)}
              </p>
            </div>
            <div className="row">
              <Badge value={p.status} />
              {p.status === "running" && !p.reason && (
                <button disabled={busy} onClick={() => control("pause")}>
                  {t("Pause")}
                </button>
              )}
              {resume(p) && <Launch intent={{ operation: "resume", sourceId: id }} disabled={busy} />}
              {(resume(p) || (active(p) && !p.reason)) && (
                <button className="danger" disabled={busy} onClick={() => control("cancel")}>
                  {t("Cancel Run")}
                </button>
              )}
              {stable && <Launch intent={{ operation: "rerun", sourceId: id }} />}
            </div>
          </div>
          <div className="tabs">
            {tabs.map((k) => (
              <a
                key={k}
                aria-current={tab === k.toLowerCase() ? "page" : undefined}
                href={"#" + base + "/" + k.toLowerCase()}
              >
                {t(k)}
              </a>
            ))}
          </div>
          {err && <div role="alert">{err}</div>}
          {p.reason && <p className="warning">{label(p.reason)}</p>}
          {p.executionMode === "mock" && (
            <p className="offline">
              {t("Offline simulation · No API calls. Mock checks the workflow and cannot measure model ability.")}
            </p>
          )}
          {tab === "monitor" && <Monitor p={p} />}
          {tab === "configuration" && (
            <>
              <Config run={run} />
              {stable && !resume(p) && (
                <section className="panel row">
                  <DeleteRun id={id} keep />
                  <DeleteRun id={id} />
                </section>
              )}
            </>
          )}
          {tab === "games" &&
            (game ? (
              <Inspector run={run} game={game} live={!stable || resume(p)} />
            ) : (
              <Games id={id} live={!stable || resume(p)} />
            ))}
          {(tab === "results" || tab === "export") && (
            <>
              {stable ? (
                <div className="bar">
                  <small>
                    {t("Evaluation")} · {label(evalJob.value?.status ?? "pending")} ·{" "}
                    {evalJob.value?.result?.evaluationVersion} · {date(evalJob.value?.result?.generatedAt)}
                  </small>
                  <button
                    disabled={busy || !evalJob.value || ["pending", "running"].includes(evalJob.value.status)}
                    onClick={() => control("evaluation/recalculate")}
                  >
                    {t("Recalculate")}
                  </button>
                </div>
              ) : (
                <p>{l("Available after pausing or finishing this run.", "暂停或结束运行后可查看。")}</p>
              )}
              {evalJob.status}
              {evalJob.value?.status === "failed" && (
                <div role="alert">{l("Evaluation failed. Recalculate to retry.", "评价失败，请重新计算。")}</div>
              )}
              {stable &&
                evalJob.value?.result &&
                (tab === "results" ? (
                  <Results data={data} run={run} result={evalJob.value.result} />
                ) : (
                  <ExportPanel
                    ids={[id]}
                    baseline={id}
                    limited={resume(p)}
                    stamp={evalJob.value.result.generatedAt}
                  />
                ))}
            </>
          )}
        </>
      )}
    </>
  );
}
