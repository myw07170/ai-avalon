import { useState } from "react";
import type { TokenRow } from "../core/token-analysis";
import type { Comparison } from "../core/comparison";
import type { Evaluation } from "../core/engine";
import { l, label, t } from "./i18n";
import { Select } from "./shared";
import { Bar, Table, num, pct } from "./ui";
import { moduleLabel } from "./PromptEditor";
import "./tokens.css";

function dimension(key: string) {
  const names: Record<string, string> = {
    all: l("All", "全程"),
    action: l("Action", "动作"),
    round: l("Round", "轮次"),
    phase: l("Phase", "阶段"),
    group: l("Group", "实验组"),
    harness: "Harness",
    model: l("Requested model", "请求模型"),
    actualModel: l("Returned model", "返回模型"),
    role: l("Role", "角色"),
    status: l("Request status", "请求状态"),
    parse: l("Parsing", "解析"),
    retry: l("Retry", "重试"),
    outcome: l("Decision outcome", "决策结果"),
  };
  return names[key] ?? key;
}
const fields = () => ({
  meanBase: l("Mean base estimate", "平均基础输入估算"),
  baseTokens: l("Base estimate", "基础输入估算"),
  totalTokens: l("Total", "总量"),
  inputTokens: l("Input", "输入"),
  outputTokens: l("Output", "输出"),
  perDecision: l("Per decision", "每决策"),
  perGame: l("Per game", "每局"),
  cachedTokens: l("Cached", "缓存"),
  reasoningTokens: l("Reasoning", "推理"),
  estimatedInput: l("Request estimate", "请求输入估算"),
  retryTokens: l("Retry extra", "重试增量"),
});
type Metric = keyof ReturnType<typeof fields>;
function keyName(k: string) {
  const names: Record<string, string> = {
    TEAM_BUILDING: l("Team building", "队长组队"),
    TEAM_VOTE: l("Team vote", "组队投票"),
    PROPOSAL_DISCUSSION: l("Discussion", "提议讨论"),
    MISSION_EXECUTION: l("Quest", "任务执行"),
    all: l("All", "全程"),
    initial: l("Initial", "首次"),
    retry_extended: l("Extended retry", "追加消息重试"),
    retry_unchanged: l("Unchanged retry", "原样重试"),
    normal: l("Normal", "正常"),
    rescue: l("Rescue", "救援"),
    fallback: l("Fallback", "兜底"),
  };
  return Object.hasOwn(names, k) ? names[k]! : label(k);
}
function Modules({ r }: { r: TokenRow }) {
  if (!r.profiles) return <p>{l("No recorded prompt estimates.", "没有可用的提示词估算记录。")}</p>;
  return (
    <>
      <h3>{l("Module share · estimated", "模块占比 · 估算")}</h3>
      <small>
        {l("Profiles", "已采集")} {r.profiles}/{r.decisions} · {l("Join adjustment", "拼接差异")}{" "}
        {num(r.joinDelta)} · {l("Over budget", "超限")} {r.overBudget} · {l("Excess tokens", "超出 Token")}{" "}
        {num(r.excessTokens)}
      </small>
      <Table
        heads={[l("Module", "模块"), l("Tokens", "Token"), l("Share", "占比")]}
        rows={Object.entries(r.modules)
          .sort((a, b) => b[1] - a[1])
          .map(([k, v]) => [
            moduleLabel(k),
            num(v),
            <>
              {pct(v / r.moduleTotal)}
              <Bar value={v} max={r.moduleTotal} title={moduleLabel(k) + " " + pct(v / r.moduleTotal)} />
            </>,
          ])}
      />
      <small>
        {l(
          "Experience is measured after trimming. Shares exclude message framing and retries.",
          "经验按实际裁剪后计量。占比不含消息封装和重试。",
        )}
      </small>
    </>
  );
}
function Trend({ rows, metric }: { rows: TokenRow[]; metric: Metric }) {
  const points = rows
    .filter((r) => r.dimension === "round" && Number.isInteger(Number(r.key)) && r[metric] != null)
    .sort((a, b) => Number(a.key) - Number(b.key));
  const max = Math.max(1, ...points.map((r) => r[metric]!));
  const x = (i: number) => 45 + 78 * (i - 1),
    y = (v: number) => 132 - (99 * v) / max;
  return (
    <>
      <h3>
        {l("Quest progression", "任务轮次趋势")} · {fields()[metric]}
      </h3>
      {points.length ? (
        <svg
          className="questPlot"
          viewBox="0 0 410 166"
          role="img"
          aria-label={points.map((r) => "M" + r.key + " " + num(r[metric])).join(", ")}
        >
          {[1, 2, 3, 4, 5].map((i) => (
            <g key={i}>
              <path d={`M${x(i)} 24V132`} stroke="var(--line)" strokeDasharray="3 3" />
              <text x={x(i)} y="155">
                M{i}
              </text>
            </g>
          ))}
          {points.map((r, i) => {
            const prev = points[i - 1],
              v = r[metric]!,
              n = Number(r.key);
            return (
              <g key={r.key}>
                {prev && Number(prev.key) === n - 1 && (
                  <line
                    x1={x(n - 1)}
                    x2={x(n)}
                    y1={y(prev[metric]!)}
                    y2={y(v)}
                    stroke="var(--accent)"
                    strokeWidth="2.5"
                  />
                )}
                <circle cx={x(n)} cy={y(v)} r="4" fill="var(--accent)" />
                <text x={x(n)} y={y(v) - 11}>
                  {num(v, 0)}
                </text>
              </g>
            );
          })}
        </svg>
      ) : (
        <small>N/A</small>
      )}
    </>
  );
}
export function TokenView({ analysis }: { analysis: Evaluation["tokenAnalysis"] }) {
  const [dim, set] = useState("action"),
    [metric, pick] = useState<Metric>("meanBase"),
    [focus, choose] = useState("");
  const [sort, order] = useState<{ field: keyof TokenRow; direction: number }>({
    field: "meanBase",
    direction: -1,
  });
  const rows = analysis.rows,
    total = rows[0]!,
    actions = rows.filter((r) => r.dimension === "action");
  const max = Math.max(1, ...actions.map((r) => r[metric] ?? 0));
  const data = rows
    .filter((r) => r.dimension === dim)
    .sort((a, b) => {
      const x = a[sort.field],
        y = b[sort.field];
      if (x == null || y == null) return x == null ? Number(y != null) : -1;
      return (typeof x === "number" ? x - Number(y) : String(x).localeCompare(String(y))) * sort.direction;
    });
  const focused = data.find((r) => r.key === focus) ?? total;
  const names = fields();
  const columns: [keyof TokenRow, string][] = [
    ["key", dimension(dim)],
    ["decisions", l("Decisions", "决策")],
    ["calls", l("Calls", "调用")],
    ["uncertain", l("Uncertain", "未知请求")],
    ...Object.entries(names).map(([k, v]) => [k as Metric, v] as [Metric, string]),
    ["derived", l("Derived totals", "派生次数")],
    ["overBudget", l("Over budget", "超限次数")],
  ];
  return (
    <div className="grid tokenView">
      <p>
        {l(
          "Provider totals include retries. Missing usage stays unknown. Derived totals use input + output. Cached and reasoning counts are subsets.",
          "供应商用量包含重试。缺失保留未知，仅在总量缺失时用输入和输出求和并标记派生。缓存和推理均为子项。",
        )}
      </p>
      <Table
        heads={[
          l("Calls / reserved", "调用 / 占用"),
          names.inputTokens,
          names.outputTokens,
          names.totalTokens,
          names.perDecision,
          names.perGame,
          names.meanBase,
        ]}
        rows={[
          [
            total.calls + " / " + total.reserved,
            ...(["inputTokens", "outputTokens", "totalTokens"] as const).map((k) => (
              <>
                {num(total[k])}
                <small>
                  {total.known[k]}/{total.reserved}
                  {k === "totalTokens" ? " · " + l("Derived", "派生") + " " + total.derived : ""}
                </small>
              </>
            )),
            num(total.perDecision),
            num(total.perGame),
            num(total.meanBase),
          ],
        ]}
      />
      <div className="bar">
        <Select label={l("Chart metric", "图表指标")} value={metric} onChange={(v) => pick(v as Metric)}>
          {Object.entries(names).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </Select>
        <small>
          {analysis.tokenizer} · {l("Local proxy estimate", "本地代理估算")}
        </small>
      </div>
      <div className="grid two">
        <div>
          <Trend rows={rows} metric={metric} />
          <Table
            heads={[dimension("action"), names[metric]]}
            rows={actions.map((r) => [
              label(r.key),
              <>
                {num(r[metric])}
                <Bar value={r[metric]} max={max} title={label(r.key) + " " + num(r[metric])} />
              </>,
            ])}
          />
        </div>
        <div>
          <Select label={l("Module breakdown", "模块分解")} value={focus} onChange={choose}>
            <option value="">{dimension("all")}</option>
            {data
              .filter((r) => r.profiles)
              .map((r) => (
                <option value={r.key} key={r.key}>
                  {dimension(dim)} · {keyName(r.key)}
                </option>
              ))}
          </Select>
          <Modules r={focused} />
        </div>
      </div>
      <div className="bar">
        <Select
          label={l("Break down by", "分析维度")}
          value={dim}
          onChange={(v) => {
            set(v);
            choose("");
          }}
        >
          {Array.from(new Set(rows.map((r) => r.dimension))).map((v) => (
            <option key={v} value={v}>
              {dimension(v)}
            </option>
          ))}
        </Select>
        <small>
          {l(
            "Known / reserved under each usage value. Request slices can share decisions.",
            "用量下方为已知数 / 占用数。不同请求分类可包含同一次决策。",
          )}
        </small>
      </div>
      <Table
        heads={columns.map(([field, v]) => (
          <button onClick={() => order({ field, direction: sort.field === field ? -sort.direction : -1 })}>
            {v} {field === sort.field ? (sort.direction === 1 ? "↑" : "↓") : ""}
          </button>
        ))}
        rows={data.map((r) =>
          columns.map(([k]) => {
            if (k === "key")
              return ["harness", "model", "actualModel"].includes(r.dimension) ? r.key : keyName(r.key);
            const n =
              k === "perDecision"
                ? r.completeDecisions
                : k === "perGame"
                  ? r.completeGames
                  : k === "meanBase" || k === "baseTokens"
                    ? r.profiles
                    : null;
            return (
              <>
                {num(r[k] as number | null)}
                {Object.hasOwn(r.known, k) ? (
                  <small>
                    {r.known[k as keyof typeof r.known]}/{r.reserved}
                  </small>
                ) : n != null ? (
                  <small>n={n}</small>
                ) : null}
              </>
            );
          }),
        )}
      />
    </div>
  );
}
export function TokenCompare({ c }: { c: Comparison }) {
  const [dim, set] = useState("all"),
    [metric, pick] = useState<Metric>("meanBase");
  const rows = c.studies.flatMap((s) => s.result.tokenAnalysis.rows);
  const metrics = fields();
  const modules = dim === "modules";
  const keys = Array.from(
    new Set(
      rows
        .filter((r) => r.dimension === (modules ? "all" : dim))
        .flatMap((r) => (modules ? Object.keys(r.modules) : [r.key])),
    ),
  );
  return (
    <section className="panel grid tokenView">
      <h2>{t("Token Analysis")}</h2>
      <div className="row">
        <Select label={l("Break down by", "分析维度")} value={dim} onChange={set}>
          {Array.from(new Set(rows.map((r) => r.dimension))).map((d) => (
            <option key={d} value={d}>
              {dimension(d)}
            </option>
          ))}
          <option value="modules">{l("Modules · estimated", "模块 · 估算")}</option>
        </Select>
        {!modules && (
          <Select label={l("Metric", "指标")} value={metric} onChange={(v) => pick(v as Metric)}>
            {Object.entries(metrics).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
        )}
      </div>
      <p>
        {l(
          "Δ vs baseline · saving as a percentage of baseline. Missing or incompatible data has no delta.",
          "Δ 为相对基准的差值，节省率以基准为分母。缺失或不可比时不计算差值。",
        )}
      </p>
      <Table
        heads={[
          modules ? l("Module", "模块") : dimension(dim),
          ...c.studies.map((s) => (s.run.runId === c.baselineRunId ? "★ " : "") + s.run.runId.slice(0, 8)),
        ]}
        rows={keys.map((k) => [
          modules ? moduleLabel(k) : ["harness", "model", "actualModel"].includes(dim) ? k : keyName(k),
          ...c.studies.map((s) => {
            const r = s.result.tokenAnalysis.rows.find((r) =>
              modules ? r.dimension === "all" : r.dimension === dim && r.key === k,
            );
            const delta = c.comparisons
              .find((x) => x.runId === s.run.runId)
              ?.tokenDeltas.find(
                (x) => x.key === (modules ? "all/all/module/" + k : [dim, k, metric].join("/")),
              );
            return (
              <>
                {num(modules ? r?.modules[k] : r?.[metric])}
                {r && (
                  <small>
                    {Object.hasOwn(r.known, metric) && !modules
                      ? r.known[metric as keyof typeof r.known] + "/" + r.reserved
                      : !modules && metric === "perGame"
                        ? "n=" + r.completeGames
                        : !modules && metric === "perDecision"
                          ? "n=" + r.completeDecisions
                          : r.profiles + "/" + r.decisions}
                  </small>
                )}
                {delta && (
                  <small>
                    Δ {num(delta.delta)} · {l("Saving", "节省")} {pct(delta.saving)}
                  </small>
                )}
              </>
            );
          }),
        ])}
      />
    </section>
  );
}
