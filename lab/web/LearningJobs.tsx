import { useState } from "react";
import type { Learning } from "../server/learning";
import type { Options } from "../server/learning-input";
import {
  act,
  bookChoices,
  jobs,
  source,
  StrategyForm,
  useBooks,
  type Props,
  type Preview,
} from "./Experience";
import { api, Check, Json, Select, Num, Text, type Data } from "./shared";
import { l, t, label, language } from "./i18n";
import { Table, useApi, wake, date } from "./ui";

const modes = {
  public: "Public Replay Learning",
  batch: "Batch Summary Learning",
  detailed: "Detailed Decision Learning",
};
const post = <T,>(path: string, body: unknown) => api<T>(path, "POST", body);
function Confirm({ p, reset }: { p: Preview; reset: () => void }) {
  const [paid, pay] = useState(false),
    [again, repeat] = useState(false),
    [risk, accept] = useState(false),
    [busy, set] = useState(false);
  return (
    <section className="panel xpReview">
      <h2>
        {l("Review learning request", "核对学习请求")} · {p.model}
      </h2>
      <strong>
        {p.games} {l("games", "局")} · {p.seats} {l("seats", "席")} · {p.seqs.length} {l("steps", "个步骤")} ·{" "}
        {p.calls} {l("paid requests", "次远程请求")}
      </strong>
      <p>
        {l("Estimated input / maximum output", "估算输入 / 输出上限")}　{p.input} / {p.output} tokens ·{" "}
        {p.cost == null ? "N/A" : p.cost.toFixed(6) + " " + p.currency}
      </p>
      <details>
        <summary>
          {l("Sources, exclusions and batches", "来源、排除项与分批")} ({p.excluded.length}{" "}
          {l("excluded", "已排除")})
        </summary>
        <Json value={{ sources: p.sources, excluded: p.excluded, steps: p.steps }} />
      </details>
      {p.overBudget && (
        <p role="alert">
          {l(
            "May exceed budget. Steps stop before an excessive reservation.",
            "可能超出预算。超出预留上限的步骤会停止。",
          )}
        </p>
      )}
      {p.duplicate && (
        <>
          <a href={"#learning-jobs/" + p.duplicate}>{l("Matching job", "已有相同配置任务")}</a>
          <Check
            label={l("Repeat learning and accept possible charges", "确认重复学习及潜在重复费用")}
            value={again}
            onChange={repeat}
          />
        </>
      )}
      {p.operation === "unknown" && (
        <Check
          label={l(
            "The provider may have already charged for this request. Resend it.",
            "此请求可能已计费，确认承担重复费用并重新发送。",
          )}
          value={risk}
          onChange={accept}
        />
      )}
      {p.remote && (
        <Check
          label={l(
            "Send selected data to the provider and accept charges",
            "确认将所选数据发送给供应商并接受费用",
          )}
          value={paid}
          onChange={pay}
        />
      )}
      <div className="row">
        <button onClick={reset}>{t("Cancel")}</button>
        <button
          className="primary"
          disabled={
            busy || (!!p.duplicate && !again) || (p.remote && !paid) || (p.operation === "unknown" && !risk)
          }
          onClick={() =>
            act(async () => {
              set(true);
              try {
                const { id } = await post<{ id: string }>(jobs, {
                  token: p.token,
                  acceptCharges: paid,
                  repeat: again,
                  acceptUnknown: risk,
                });
                reset();
                wake();
                location.hash = "#learning-jobs/" + id;
              } finally {
                set(false);
              }
            })
          }
        >
          {l("Confirm learning", "确认学习")}
        </button>
      </div>
    </section>
  );
}
function New({ data }: { data: Data }) {
  const { value: list } = useBooks();
  const [p, preview] = useState<Preview>();
  const [estimates, compare] = useState<ReturnType<Learning["estimate"]>>();
  const [o, set] = useState<Options>(() => ({
    selection: JSON.parse(sessionStorage.getItem("lab.learning.selection") ?? "null"),
    mode: "public",
    locale: language,
    model: "mock-v1",
    focus: "all",
    value: "",
    name: "",
    reference: true,
    direct: false,
    concurrency: 3,
    context: 64000,
    output: 2048,
    maxCalls: 100,
    maxInput: 1000000,
    maxOutput: 200000,
  }));
  const patch = (x: Partial<Options>) => {
    set({ ...o, ...x });
    preview(undefined);
    compare(undefined);
  };
  const [busy, lock] = useState(false);
  if (!o.selection) return <a href="#game-library">{t("Game Library")}</a>;
  return (
    <>
      <fieldset className="panel" disabled={busy}>
        <h1>{t("Generate Experience")}</h1>
        <details>
          <summary>
            {l("Selected games", "来源对局")} ·{" "}
            {"ids" in o.selection ? o.selection.ids.length : l("Filtered selection", "筛选结果")}
          </summary>
          {"ids" in o.selection ? o.selection.ids.map(source) : <Json value={o.selection} />}
        </details>
        <div className="grid two">
          <Select
            label={l("Learning mode", "学习模式")}
            value={o.mode}
            onChange={(mode) => patch({ mode: mode as Options["mode"] })}
          >
            {Object.entries(modes).map(([k, v]) => (
              <option key={k} value={k}>
                {v}
              </option>
            ))}
          </Select>
          <Select
            label={l("Learning provider / model", "学习服务商与模型")}
            value={o.model}
            onChange={(model) => patch({ model })}
          >
            {data.catalog.models.map((m) => (
              <option key={m.id} value={m.id}>
                {m.providerProfileId} · {m.model} · {m.name}
              </option>
            ))}
          </Select>
          <Select
            label={l("Focus", "学习对象")}
            value={o.focus}
            onChange={(v) => patch({ focus: v as Options["focus"], value: "" })}
          >
            {["all", "team", "role", "seat", "winner", "loser"].map((x, i) => (
              <option key={x} value={x}>
                {l(
                  ["All AI", "Team", "Role", "Seat", "Winners", "Losers"][i]!,
                  ["全部 AI", "指定阵营", "指定角色", "指定座位", "获胜方", "失败方"][i]!,
                )}
              </option>
            ))}
          </Select>
          {["team", "role", "seat"].includes(o.focus) && (
            <Select label={l("Target", "指定对象")} value={o.value} onChange={(value) => patch({ value })}>
              <option value="">—</option>
              {(o.focus === "team"
                ? ["GOOD", "EVIL"]
                : o.focus === "role"
                  ? data.experience.scopes.slice(3)
                  : Array.from({ length: 9 }, (_, i) => String(i + 1))
              ).map((v) => (
                <option key={v} value={v}>
                  {label(v)}
                </option>
              ))}
            </Select>
          )}
          <Select
            label={l("Output language", "经验语言")}
            value={o.locale}
            onChange={(v) => patch({ locale: v as Options["locale"] })}
          >
            <option value="zh">中文</option>
            <option value="en">English</option>
          </Select>
          <Select
            label={l("Target library", "目标经验库")}
            value={o.target ?? ""}
            onChange={(v) => patch({ target: v || undefined })}
          >
            <option value="">{l("Create new", "新建经验库")}</option>
            {bookChoices(list?.filter((b) => b.id === b.library))}
          </Select>
          {!o.target && (
            <Text
              label={l("New library name", "新库名称")}
              value={o.name ?? ""}
              onChange={(name) => patch({ name })}
            />
          )}
        </div>
        <small>
          {o.mode === "public"
            ? l(
                "Whole-game review · public history, including basic · one request per game",
                "整局公开复盘，支持 basic，每局一次请求",
              )
            : o.mode === "batch"
              ? l(
                  "Public history · grouped by context · one request per batch",
                  "公开复盘，按上下文分批，每批一次请求",
                )
              : l(
                  "Detailed snapshots required · one review per seat, one curator per game",
                  "需详细决策快照，每席一次复盘，每局一次整理",
                )}
        </small>
        <Check
          label={l("Use existing entries as reference", "参考目标经验库已有内容")}
          value={o.reference}
          onChange={(reference) => patch({ reference })}
        />
        <Check
          label={l("Write directly without manual review", "生成后直接写入，跳过人工审核")}
          value={o.direct}
          onChange={(direct) => patch({ direct })}
        />
        <div className="xpGrid">
          {(
            ["concurrency", "maxCalls", "context", "output", "maxInput", "maxOutput", "maxCost"] as const
          ).map((k, i) => (
            <Num
              key={k}
              label={l(
                [
                  "Concurrency",
                  "Max requests",
                  "Context tokens",
                  "Output per call",
                  "Total input tokens",
                  "Total output tokens",
                  "Max cost (optional)",
                ][i]!,
                [
                  "请求并发",
                  "最大请求数",
                  "上下文 Token",
                  "单次最大输出",
                  "总输入 Token",
                  "总输出 Token",
                  "费用上限（可选）",
                ][i]!,
              )}
              value={o[k] ?? null}
              step={k === "maxCost" ? 0.01 : 1}
              min={k === "maxCost" ? 0 : 1}
              onChange={(v) => patch({ [k]: Number.isNaN(v) ? undefined : v })}
            />
          ))}
        </div>
        <button
          disabled={busy || (!o.target && !o.name?.trim())}
          onClick={() =>
            act(async () => {
              lock(true);
              try {
                compare(await post(jobs + "/estimate", o));
              } finally {
                lock(false);
              }
            })
          }
        >
          {l("Compare mode estimates", "比较三种模式的预计消耗")}
        </button>
        {estimates && (
          <Table
            heads={[
              l("Mode", "模式"),
              l("Games / seats", "局数 / 座位"),
              l("Steps / calls", "步骤 / 远程请求"),
              "Input / Output",
              l("Cost", "费用"),
            ]}
            rows={estimates.map((x) => [
              modes[x.mode],
              x.error ?? x.games + " / " + x.seats,
              x.error ? "—" : x.steps + " / " + x.calls,
              x.error ? "—" : x.input + " / " + x.output,
              x.cost == null ? "N/A" : x.cost.toFixed(6) + " " + x.currency,
            ])}
          />
        )}
        <button
          disabled={busy || (!o.target && !o.name?.trim())}
          onClick={() =>
            act(async () => {
              lock(true);
              try {
                preview(await post(jobs + "/prepare", o));
              } finally {
                lock(false);
              }
            })
          }
        >
          {l("Preview cost and samples", "预检样本与费用")}
        </button>
      </fieldset>
      {p && <Confirm p={p} key={p.token} reset={() => preview(undefined)} />}
    </>
  );
}
function Detail({ id, data }: { id: string; data: Data }) {
  const path = jobs + "/" + id;
  const { value: d, status } = useApi<ReturnType<Learning["detail"]>>(path, 1500);
  const [p, preview] = useState<Preview>();
  if (!d) return status;
  const next = (operation: string, seq?: number) =>
    act(async () => preview(await post(jobs + "/prepare", { job: id, operation, seq })));
  const control = (op: string) =>
    act(async () => {
      await post(path + "/" + op, {});
      wake();
    });
  const review = (action: string, item?: string, value?: unknown) =>
    act(async () => {
      await post(path + "/candidates", {
        action,
        revision: d.revision,
        ids: item ? [item] : undefined,
        value,
      });
      wake();
    });
  const completed = d.steps.filter((x) => x.status === "completed").length,
    ready = ["completed", "partial_failed"].includes(d.status) && d.revision != null;
  return (
    <>
      <section className="panel">
        <div className="bar">
          <h1>{modes[d.options.mode]}</h1>
          <span className="badge">{label(d.status)}</span>
        </div>
        <p>
          {d.model.model} → <a href={"#experience-libraries/" + d.target}>{d.options.name}</a> · {completed} /{" "}
          {d.steps.length} · {d.calls.length} {l("requests", "次请求")}
        </p>
        <progress value={completed} max={d.steps.length} />
        <div className="row">
          {d.status === "running" && <button onClick={() => control("pause")}>{t("Pause")}</button>}
          {["running", "paused", "interrupted", "pausing"].includes(d.status) && (
            <button onClick={() => control("cancel")}>{t("Cancel")}</button>
          )}
          {["paused", "interrupted"].includes(d.status) && (
            <button onClick={() => next("resume")}>{t("Resume")}</button>
          )}
          {d.steps.some((x) => x.status === "failed") && (
            <button onClick={() => next("retry")}>{l("Retry failed steps", "重试失败步骤")}</button>
          )}
        </div>
        <details>
          <summary>{l("Source games and settings", "来源对局与配置")}</summary>
          {d.sources.map((s) => source(s.archive))}
          <Json value={d.options} />
        </details>
        <Table
          heads={[
            l("Phase", "阶段"),
            l("Calls", "请求"),
            "Input",
            "Output",
            d.model.rates?.currency ?? l("Cost", "费用"),
          ]}
          rows={["review", "curator", "public", "batch"].flatMap((k) => {
            const calls = d.calls.filter((x) => x.phase === k);
            if (!calls.length) return [];
            return [
              [
                k,
                calls.length,
                ...(["input", "output", "cost"] as const).map((field) => {
                  const values = calls.flatMap((x) => x[field] ?? []);
                  if (field === "cost" && values.length < calls.length) return "N/A";
                  return values.length
                    ? Number(values.reduce((a, v) => a + v, 0).toFixed(8)) +
                        " (" +
                        values.length +
                        "/" +
                        calls.length +
                        ")"
                    : "N/A";
                }),
              ],
            ];
          })}
        />
        <details>
          <summary>{l("Steps & requests", "步骤与请求")}</summary>
          {d.steps.map((x) => (
            <div className="xpItem" key={x.seq}>
              <b>
                #{x.seq + 1} · {x.kind} {x.seat == null ? "" : " · " + (x.seat + 1)} · {label(x.status)}{" "}
                {x.error}
              </b>
              <span>
                {x.indices.map((i) => source(d.sources[i]!.archive))} · ~{x.tokens} tokens
              </span>
              {x.status === "unknown" && (
                <button onClick={() => next("unknown", x.seq)}>
                  {l("Review uncertain request", "核对结果未知的请求")}
                </button>
              )}
            </div>
          ))}
          <Json value={d.calls} />
        </details>
      </section>
      {p && <Confirm p={p} key={p.token} reset={() => preview(undefined)} />}
      <section className="panel">
        <div className="bar">
          <h2>
            {l("Candidate review", "候选审核")} · {d.candidates.filter((x) => x.status === "pending").length}
          </h2>
          {ready && d.candidates.some((x) => x.status === "pending") && (
            <div className="row">
              <button onClick={() => review("reject")}>{l("Reject all", "全部拒绝")}</button>
              <button className="primary" onClick={() => review("accept")}>
                {l("Accept all pending", "确认全部待审项")}
              </button>
            </div>
          )}
        </div>
        {d.candidates.map((x) => (
          <article key={x.id + JSON.stringify(x.op)} className="xpItem">
            <div className="bar">
              <b>
                {x.op.op} · {"value" in x.op ? x.op.value.title : x.op.id}
              </b>
              <span>
                {label(x.status)} {x.reason} {x.edited && l("Edited", "人工编辑")}
              </span>
            </div>
            {"value" in x.op && (
              <>
                <p>{x.op.value.content}</p>
                <small>
                  {label(x.op.value.category)} · {x.op.value.situation} · {x.op.value.actions.join(" / ")} ·{" "}
                  {x.op.value.tags.join(" + ")}
                </small>
              </>
            )}
            {x.feedback.length > 0 && <Json value={x.feedback} />}
            <div>
              {x.op.reason} · {x.indices.map((i) => source(d.sources[i]!.archive))}
            </div>
            {ready && x.status === "pending" && (
              <>
                <div className="row">
                  <button onClick={() => review("accept", x.id)}>{l("Accept", "接受")}</button>
                  <button onClick={() => review("reject", x.id)}>{l("Reject", "拒绝")}</button>
                </div>
                {"value" in x.op && (
                  <details>
                    <summary>{t("Edit")}</summary>
                    <StrategyForm initial={x.op.value} data={data} onSave={(v) => review("edit", x.id, v)} />
                  </details>
                )}
              </>
            )}
          </article>
        ))}
      </section>
    </>
  );
}
export function Jobs({ id, data }: Props) {
  const { value: list, status } = useApi<ReturnType<Learning["list"]>>(id ? undefined : jobs, 2000);
  return (
    <div className="xp">
      <div className="heading">
        {id ? <a href="#learning-jobs">← {t("Learning Jobs")}</a> : <h1>{t("Learning Jobs")}</h1>}
        <a href="#game-library">{t("Game Library")} →</a>
      </div>
      {id === "new" ? (
        <New data={data} />
      ) : id ? (
        <Detail id={id} data={data} />
      ) : list ? (
        <section className="panel">
          {!list.length && (
            <p>
              {l(
                "Select games in Game Library to generate experience.",
                "在对局历史库中选择游戏，点击生成经验。",
              )}
            </p>
          )}
          {list.map((x) => (
            <a className="entry" key={x.id} href={"#learning-jobs/" + x.id}>
              <span>
                <b>
                  {x.model} → {x.name}
                </b>
                <small>
                  {modes[x.mode]} · {x.games} {l("games", "局")} · {date(x.created)}
                </small>
              </span>
              <span>
                {x.completed} / {x.total} · {label(x.status)}
              </span>
            </a>
          ))}
        </section>
      ) : (
        status
      )}
    </div>
  );
}
