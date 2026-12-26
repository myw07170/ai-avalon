import type { UsagePage, UsageRow } from "../core/runs";
import type { trend } from "../server/usage";
import { t, l } from "./i18n";
import { Dates, query, update, day, useApi, params, Table, num, pct, wake, Bar } from "./ui";
function useTrend() {
  const q = params([], true);
  q.set("zone", Intl.DateTimeFormat().resolvedOptions().timeZone);
  return useApi<ReturnType<typeof trend>>("usage/trend?" + q, 5000);
}
function Line({ days }: { days: ReturnType<typeof trend>["days"] }) {
  const first = days[0],
    last = days.at(-1);
  if (!first || !last) return <p>{t("No remote requests.")}</p>;
  if (days.length === 1)
    return (
      <div className="line">
        {first.day} · {num(first.reserved)}{" "}
        {l("reservations. A trend needs a second day.", "次请求占用。至少两个日期有记录时显示趋势。")}
      </div>
    );
  const points = days.map((d) => Date.parse(d.day)),
    start = points[0]!,
    span = points.at(-1)! - start + 86400000;
  const max = days.reduce((n, v) => Math.max(n, v.reserved), 1);
  const width = Math.min(34, (600 * 86400000) / span);
  return (
    <figure>
      <svg viewBox="0 0 680 116" role="img" aria-label={l("Reservations by local date", "按本地日期统计预算占用")}>
        {[0, 0.5, 1].map((r) => (
          <path key={r} d={"M0 " + (106 - r * 88) + " h680"} stroke="#dce8f2" strokeDasharray="4 4" />
        ))}
        {days.map((d, i) => (
          <rect
            key={d.day}
            x={((points[i]! - start + 43200000) / span) * 680 - width / 2}
            y={106 - (88 * d.reserved) / max}
            width={Math.max(0.7, width)}
            height={(88 * d.reserved) / max}
            rx="2"
            fill="#125acf"
          >
            <title>{d.day + " · " + d.reserved}</title>
          </rect>
        ))}
      </svg>
      <figcaption className="bar">
        <small>{first.day}</small>
        <small>
          {l("Daily peak", "单日峰值")} {num(max)}
        </small>
        <small>{last.day}</small>
      </figcaption>
    </figure>
  );
}
function Totals({ r }: { r: UsageRow }) {
  return (
    <div className="totals">
      {[
        [t("Requests"), r.calls],
        [t("Known tokens"), r.total],
        [t("uncertain"), r.uncertain],
        [t("Coverage"), pct(r.reserved ? r.completeKnown / r.reserved : null)],
      ].map(([key, v]) => (
        <div key={String(key)}>
          <small>{key}</small>
          <b>{typeof v === "string" ? v : num(v as number | null)}</b>
        </div>
      ))}
    </div>
  );
}
export function UsageSummary() {
  const { value, status } = useTrend();
  return (
    <>
      {status}
      {value && (
        <>
          <Totals r={value.summary} />
          <Line days={value.days} />
        </>
      )}
    </>
  );
}
export function Usage() {
  const q = query(),
    group = q.get("groupBy") ?? "experiment";
  const values = params(["groupBy", "experimentId", "runId", "page"], true);
  const { value, status } = useApi<UsagePage>("usage?" + values, 5000);
  const trend = useTrend();
  const ranges = [
    ["Today", 1],
    ["Last 7 days", 7],
    ["Last 30 days", 30],
    ["All dates", 0],
  ] as const;
  const groups = { experiment: t("Experiment"), run: t("Run"), globalModel: t("Model"), provider: t("Provider") };
  const token = (v: number | null, n: number, r: UsageRow) => (
    <>
      {num(v)}
      <small>
        {n} / {r.reserved}
      </small>
    </>
  );
  return (
    <>
      <div className="heading">
        <h1>{t("Usage")}</h1>
        <button onClick={wake}>{l("Refresh", "刷新")}</button>
      </div>
      <section className="panel usage">
        <p>
          {l(
            "Local Lab records only. Reservations include retries, failures and unknown outcomes. No provider balance or billing data.",
            "仅统计本地 Lab 记录。预算占用包含重试、失败和未知请求，不代表供应商余额或账单。",
          )}
        </p>
        <div className="row">
          {ranges.map(([k, n]) => (
            <button
              key={k}
              onClick={() => {
                const d = new Date();
                d.setDate(d.getDate() - n + 1);
                update({ from: n ? day(d) : "", to: n ? day(new Date()) : "" });
              }}
            >
              {t(k)}
            </button>
          ))}
          <Dates />
        </div>
        {trend.status}
        {trend.value && (
          <>
            <Totals r={trend.value.summary} />
            <h3>{l("Daily reservations · all runs", "每日请求占用 · 全部运行")}</h3>
            <Line days={trend.value.days} />
            <details>
              <summary>{l("Daily counts", "每日明细")}</summary>
              <Table heads={[t("Time"), t("Requests")]} rows={trend.value.days.map((d) => [d.day, d.reserved])} />
            </details>
          </>
        )}
      </section>
      <section className="panel usage">
        <div className="tabs">
          {Object.entries(groups).map(([key, title]) => (
            <button
              key={key}
              aria-pressed={group === key}
              onClick={() => update({ groupBy: key, experimentId: "", runId: "" })}
            >
              {title}
            </button>
          ))}
        </div>
        {q.has("experimentId") && (
          <div className="row">
            <button onClick={() => update({ groupBy: "experiment", experimentId: "", runId: "" })}>
              {t("All experiments")}
            </button>
            <code>{q.get("experimentId")}</code>
            {q.has("runId") && <a href={"#runs/" + q.get("runId")}>{q.get("runId")}</a>}
          </div>
        )}
        {status}
        {value &&
          (!value.rows.length ? (
            <p>
              {["model", "provider", "globalModel"].includes(group)
                ? t("No remote requests.")
                : t("No matching runs.")}
            </p>
          ) : (
            <Table
              heads={[
                group === "experiment" ? t("Experiment") : group === "run" ? t("Run") : t("Provider"),
                t("Runs"),
                t("Seeds"),
                t("Games"),
                t("Attempts"),
                t("Requests"),
                t("retry"),
                t("failed"),
                t("timeout"),
                t("uncertain"),
                t("Input"),
                t("Output"),
                t("Total"),
                t("Coverage"),
                t("Budget"),
              ]}
              rows={value.rows.map((r) => [
                group === "experiment" ? (
                  <button onClick={() => update({ groupBy: "run", experimentId: r.experimentId })}>
                    {r.name}
                  </button>
                ) : group === "run" ? (
                  <>
                    <button
                      onClick={() => update({ groupBy: "model", runId: r.runId!, experimentId: r.experimentId })}
                    >
                      {r.name} · {r.runId?.slice(0, 8)}
                    </button>
                    <br />
                    <a href={"#runs/" + r.runId}>{t("Monitor")} →</a>
                  </>
                ) : (
                  <>
                    {r.providerProfileId}
                    <small>{r.requestedModel}</small>
                  </>
                ),
                r.runs,
                r.seeds,
                r.completed + " / " + r.planned,
                r.gameAttempts,
                <>
                  {r.calls} / {r.reserved}
                  <small>
                    {t("running")} {r.inFlight} · {l("Replay", "重跑")} {r.extraAttemptReservations}
                  </small>
                </>,
                r.retries,
                r.failures,
                r.timedOut,
                r.uncertain,
                token(r.input, r.inputKnown, r),
                token(r.output, r.outputKnown, r),
                token(r.total, r.totalKnown, r),
                pct(r.reserved ? r.completeKnown / r.reserved : null),
                group === "run" ? (
                  <>
                    {r.occupied} / {r.budget}
                    <Bar title={t("Budget")} value={r.occupied} max={r.budget} />
                  </>
                ) : (
                  "—"
                ),
              ])}
            />
          ))}
        <small>
          {l(
            "Confirmed / reserved within the selected dates. Token cells show known / reserved. Run sizes and budgets cover the entire run.",
            "请求为日期内已确认数 / 占用数。Token 下方为已知数 / 占用数。规模和预算按整次运行统计。",
          )}
        </small>
        <div className="pager row">
          <button disabled={!Number(q.get("page"))} onClick={() => update({ page: Number(q.get("page")) - 1 })}>
            {t("Previous")}
          </button>
          <button disabled={!value?.more} onClick={() => update({ page: Number(q.get("page")) + 1 })}>
            {t("Next")}
          </button>
        </div>
      </section>
    </>
  );
}
