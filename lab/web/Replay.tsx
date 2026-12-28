import { useEffect, useState, type ReactNode } from "react";
import { api, Field, type Data } from "./shared";
import { l, label, t } from "./i18n";
import type { ReplayManager } from "../server/replay-manager";
import type { Datasets } from "../server/replay-data";
import type {
  ReplayDatasetV1 as Dataset,
  ReplayExperimentV1 as Experiment,
  ReplaySampleV1 as Sample,
  Filters,
  Scenario,
} from "../core/replay";
import "./replay.css";

type R = ReplayManager;
type Preview = ReturnType<R["prepare"]>;
type Props = { page: string; id?: string; tab?: string; data: Data; notify: (s: string) => void };
const sets = "replay-datasets",
  runs = "replay-runs";
const names: Record<Scenario, [string, string]> = {
  assassination: ["Assassination", "刺杀梅林"],
  percival: ["Percival Identification", "派西维尔辨认"],
  evil: ["Evil Identification", "阵营判断"],
  belief: ["Belief Update", "信念更新"],
  team: ["Team Selection", "队长组队"],
  recall: ["Historical Recall", "历史回忆"],
  vote: ["Vote Prediction", "投票预测"],
  speech: ["Speech Response", "发言回应"],
};
const kinds = Object.keys(names) as Scenario[];
const title = (k: Scenario) => l(...names[k]);
const protocol = (k: Scenario) =>
  ["assassination", "team", "speech"].includes(k) ? l("Action", "原生动作") : l("Probe", "认知测试");
const init: Filters = { scenarios: [], seed: 42, limit: 0, perGame: 0, strata: "none", ratios: [70, 15, 15] };
const go = (s: string) => {
  location.hash = s;
};
const post = <T,>(path: string, data: unknown = {}) => api<T>(path, "POST", data);
function error(e: unknown) {
  return e instanceof Error ? e.message : String(e);
}
function act(work: () => Promise<unknown>) {
  void work().catch((e) => alert(error(e)));
}
function useRead<T>(path: string, body?: unknown, refresh = 0, loop?: (v: T) => boolean) {
  const [state, set] = useState<{ data?: T; err?: string }>({});
  const key = JSON.stringify(body);
  useEffect(() => {
    if (!path) return;
    let stopped = false,
      timer: number;
    const controller = new AbortController();
    async function fetchData() {
      try {
        const data = await api<T>(path, body ? "POST" : "GET", body, controller.signal);
        if (stopped) return;
        set({ data });
        if (loop?.(data)) timer = window.setTimeout(fetchData, 500);
      } catch (e) {
        if (!stopped) set({ err: error(e) });
      }
    }
    void fetchData();
    return () => {
      stopped = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, [path, key, refresh]);
  return { value: state.data, status: state.err ? <p role="alert">{state.err}</p> : <p>{t("Loading…")}</p> };
}
export function createDataset(input: unknown) {
  sessionStorage.setItem("lab.replay.selection", JSON.stringify(input));
  go("replay-datasets/new");
}
function Json({ value, title }: { value: unknown; title: string }) {
  return (
    <details>
      <summary>{title}</summary>
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </details>
  );
}
function NumberBox({
  text,
  value,
  set,
  min = 0,
}: {
  text: string;
  value?: number;
  set: (n: number) => void;
  min?: number;
}) {
  return (
    <Field label={text}>
      <input
        type="number"
        min={min}
        value={value ?? ""}
        placeholder={l("Any", "不限")}
        onChange={(e) => set(+e.target.value)}
      />
    </Field>
  );
}
function Pager({
  page,
  set,
  total,
  size = 20,
}: {
  page: number;
  set: (x: number) => void;
  total: number;
  size?: number;
}) {
  return (
    <div className="row">
      <button disabled={!page} onClick={() => set(page - 1)}>
        ←
      </button>
      {page + 1} / {Math.max(1, Math.ceil(total / size))}
      <button disabled={(page + 1) * size >= total} onClick={() => set(page + 1)}>
        →
      </button>
    </div>
  );
}
async function download(path: string, body: unknown, name: string) {
  const res = await fetch("/api/" + path, {
    method: "POST",
    headers: { "X-Avalon-Lab": "1", "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  if (!res.ok) throw Error((await res.json()).error);
  const link = document.createElement("a");
  link.href = URL.createObjectURL(await res.blob());
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}
function Filter({
  f,
  set,
  dataset,
  sources,
}: {
  f: Filters;
  set: (x: Filters) => void;
  dataset?: boolean;
  sources?: { archiveId: string; experiment: string; level: string }[];
}) {
  const change = (fields: Partial<Filters>) => set({ ...f, ...fields });
  return (
    <>
      <div className="row rpTags">
        {kinds.map((k) => (
          <button
            key={k}
            aria-pressed={f.scenarios.includes(k)}
            onClick={() =>
              change({
                scenarios: f.scenarios.includes(k) ? f.scenarios.filter((x) => x !== k) : [...f.scenarios, k],
              })
            }
          >
            {title(k)}
          </button>
        ))}
        <button onClick={() => set(init)}>{l("Reset · all", "重置 · 全部")}</button>
      </div>
      <div className="rpGrid">
        {!dataset && (
          <Field label={l("Split", "分集")}>
            <select
              value={f.split ?? ""}
              onChange={(e) => change({ split: (e.target.value || undefined) as Filters["split"] })}
            >
              <option value="">{l("All", "全部")}</option>
              <option value="train">{l("Train", "训练集")}</option>
              <option value="dev">{l("Dev", "开发集")}</option>
              <option value="test">{l("Test", "测试集")}</option>
            </select>
          </Field>
        )}
        <NumberBox
          text={l("Sample limit · 0 = all", "样本上限 · 0 不限")}
          value={f.limit}
          set={(limit) => change({ limit })}
        />
        <NumberBox
          text={l("Per game · 0 = all", "每局上限 · 0 不限")}
          value={f.perGame}
          set={(perGame) => change({ perGame })}
        />
        <NumberBox text={l("Seed", "随机种子")} value={f.seed} set={(seed) => change({ seed })} />
        <Field label={l("Stratify by", "分层抽样")}>
          <select value={f.strata} onChange={(e) => change({ strata: e.target.value as Filters["strata"] })}>
            {["none", "scenario", "role", "both"].map((k, i) => (
              <option key={k} value={k}>
                {l(k, ["简单随机", "场景", "角色", "场景与角色"][i]!)}
              </option>
            ))}
          </select>
        </Field>
      </div>
      <details>
        <summary>{l("More filters", "更多筛选")}</summary>
        <div className="rpGrid">
          {(["round", "attempt", "seat", "target", "players"] as const).map((key, i) => (
            <NumberBox
              key={key}
              text={l(
                ["Round", "Proposal", "Observer", "Vote target", "Players"][i]!,
                ["轮次", "提案次数", "观察座位", "投票目标", "人数"][i]!,
              )}
              value={f[key]}
              set={(n) => change({ [key]: n || undefined })}
            />
          ))}
          <Field label={l("Role", "角色")}>
            <select value={f.role ?? ""} onChange={(e) => change({ role: e.target.value || undefined })}>
              <option value="">{l("All", "全部")}</option>
              {[
                "MERLIN",
                "PERCIVAL",
                "LOYAL_SERVANT",
                "ASSASSIN",
                "MORGANA",
                "MINION",
                "MORDRED",
                "OBERON",
              ].map((k) => (
                <option key={k} value={k}>
                  {label(k)}
                </option>
              ))}
            </select>
          </Field>
          <Field label={l("Language", "语言")}>
            <select
              value={f.locale ?? ""}
              onChange={(e) => change({ locale: (e.target.value || undefined) as Filters["locale"] })}
            >
              <option value="">—</option>
              <option value="zh">中文</option>
              <option value="en">English</option>
            </select>
          </Field>
          <Field label={l("Source archive ID", "来源归档 ID")}>
            <input
              list="archives"
              value={f.archiveId ?? ""}
              onChange={(e) => change({ archiveId: e.target.value || undefined })}
            />
            <datalist id="archives">
              {sources?.map((s) => (
                <option key={s.archiveId} value={s.archiveId}>
                  {s.experiment}
                </option>
              ))}
            </datalist>
          </Field>
        </div>
      </details>
    </>
  );
}
function SampleInfo({ s }: { s: Sample }) {
  return (
    <>
      <strong>
        {title(s.scenario)} · {protocol(s.scenario)}
      </strong>{" "}
      <span className="badge">{s.split}</span> {label(s.role)} · #{s.seat} {s.target ? " → #" + s.target : ""}{" "}
      · {l("Round", "轮次")} {s.round}.{s.attempt} · {s.players}P · {s.locale}
      <small>
        {s.archiveId.slice(0, 12)} · {s.time} ·{" "}
        {s.private ? l("Private snapshot", "有私人快照") : l("Observation only", "仅合法观察")}
      </small>
      {s.question.text && <p>{s.question.text}</p>}
    </>
  );
}
function SampleDetail({ id, s, scan }: { id: string; s: Sample; scan: boolean }) {
  const { value, status } = useRead<ReturnType<Datasets["details"]>>(sets + "/details", {
    id,
    key: s.key,
    scan,
  });
  if (!value) return status;
  return (
    <>
      {value.linked ? (
        <a href={"#game-library/" + s.archiveId + "?section=1&decision=" + encodeURIComponent(s.decisionId)}>
          {l("Original decision", "原始决策")} ↗
        </a>
      ) : (
        <small>{l("Source removed or external", "来源已删除或来自外部")}</small>
      )}
      <pre>{JSON.stringify(value, null, 2)}</pre>
    </>
  );
}
function Wizard({ scan, base }: { scan: string; base?: Dataset }) {
  const [filter, set] = useState<Filters>(
      base ? { ...init, ratios: base.options.ratios, seed: base.options.seed } : init,
    ),
    [page, turn] = useState(0),
    [name, rename] = useState(base?.name ?? "Replay"),
    [selected, show] = useState(""),
    [busy, lock] = useState(false);
  const validRatios =
    filter.ratios.every((n) => n >= 0 && Number.isInteger(n)) &&
    filter.ratios.reduce((a, b) => a + b, 0) === 100;
  const { value: v, status } = useRead<ReturnType<Datasets["preview"]>>(
    sets + "/preview",
    { id: scan, filter: validRatios ? filter : { ...filter, ratios: init.ratios }, page },
    0,
    (x) => !x.done,
  );
  const save = (frozen: boolean) =>
    act(async () => {
      lock(true);
      try {
        await post(sets + "/freeze", { scan, base: base?.id, filter, name, frozen });
        if (location.hash === "#replay-datasets") location.reload();
        else go(sets);
      } finally {
        lock(false);
      }
    });
  if (!v) return status;
  const { summary: a } = v;
  return (
    <>
      <div className="panel">
        <div className="bar">
          <h2>
            {l("02 · Scan decisions", "02 · 扫描决策")}　{a.scanned} / {a.sources}
          </h2>
          <button
            onClick={() =>
              act(async () => {
                await post(sets + "/cancel", { id: scan });
                if (location.hash === "#replay-datasets") location.reload();
                else go(sets);
              })
            }
          >
            {l("Cancel", "取消")}
          </button>
        </div>
        <progress value={a.scanned} max={a.sources || 1} />
        <div className="scroll">
          <table>
            <thead>
              <tr>
                {[
                  l("Scenario", "场景"),
                  l("Candidates", "候选"),
                  l("Reconstructed / no memory", "重建 / 无记忆"),
                  l("Private snapshot", "具备私人快照"),
                ].map((x) => (
                  <th key={x}>{x}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {kinds.map((k) => (
                <tr key={k}>
                  <td>
                    {title(k)} · {protocol(k)}
                  </td>
                  <td>{a.candidates[k] ?? 0}</td>
                  <td>{a.usable[k] ?? 0}</td>
                  <td>{a.private[k] ?? 0}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {Object.entries(a.issues).map(([k, n]) => (
          <small key={k}>
            {issue(k)} · {n}
          </small>
        ))}
        <Json title={l("Sources and capture levels", "来源与采集等级")} value={v.sources} />
      </div>
      {v.done && (
        <>
          <section className="panel">
            <h2>{l("03 · Sample and split by game", "03 · 抽样与按局划分")}</h2>
            <Filter
              f={filter}
              set={(v) => {
                set(v);
                turn(0);
              }}
              dataset
              sources={v.sources}
            />
            <div className="rpGrid">
              {filter.ratios.map((n, i) => (
                <NumberBox
                  key={i}
                  text={l(["Train %", "Dev %", "Test %"][i]!, ["训练集 %", "开发集 %", "测试集 %"][i]!)}
                  value={n}
                  set={(x) => {
                    const ratios = [...filter.ratios] as Filters["ratios"];
                    ratios[i] = x;
                    set({ ...filter, ratios });
                  }}
                />
              ))}
            </div>
          </section>
          <section className="panel">
            <div className="bar">
              <h2>
                {l("04 · Preview", "04 · 预览")} · {v.total}
              </h2>
              <Pager page={page} set={turn} total={v.total ?? 0} />
            </div>
            <div className="row">
              {Object.entries(v.distribution ?? {}).map(([k, n]) => (
                <span className="badge" key={k}>
                  {k in names ? title(k as Scenario) : k} {n}
                </span>
              ))}
            </div>
            {!validRatios && (
              <p role="alert">{l("Split percentages must sum to 100.", "分集比例合计须为 100%。")}</p>
            )}
            {["train", "dev", "test"].some((k, i) => filter.ratios[i] && !v.distribution?.[k]) && (
              <p className="warning">
                {l("Too few games to populate every split.", "来源局数不足，部分分集为空。")}
              </p>
            )}
            {v.items?.map((s) => (
              <div key={s.key}>
                <button className="entry" onClick={() => show(selected === s.key ? "" : s.key)}>
                  <span>
                    <SampleInfo s={s} />
                  </span>
                  ⌄
                </button>
                {selected === s.key && <SampleDetail id={scan} s={s} scan />}
              </div>
            ))}
          </section>
          <div className="actions">
            <Field label={l("Dataset name", "数据集名称")}>
              <input value={name} onChange={(e) => rename(e.target.value)} />
            </Field>
            <button disabled={busy || !validRatios || !v.total} onClick={() => save(false)}>
              {l("Save draft", "保存草稿")}
            </button>
            <button
              disabled={busy || !validRatios || !v.total}
              className="primary"
              onClick={() => save(true)}
            >
              {l("Freeze dataset", "冻结数据集")}
            </button>
          </div>
        </>
      )}
    </>
  );
}
function issue(k: string) {
  const reasons: Record<string, [string, string]> = {
    no_private: ["Missing private snapshot", "缺少私人快照"],
    protected: ["Protected game", "受保护对局"],
    redacted: ["Redacted state", "已脱敏状态"],
    invalid_history: ["History incomplete or incompatible", "历史不完整或版本不兼容"],
    missing_snapshot: ["Incomplete snapshots", "快照不完整"],
    missing_decision: ["Decision missing", "缺少决策"],
    incompatible: ["Incompatible memory", "私人认知不兼容"],
  };
  return reasons[k]
    ? l(...reasons[k]!)
    : k.endsWith(".ineligible")
      ? title(k.split(".")[0] as Scenario) + l(" · no eligible targets", " · 无符合条件的目标")
      : label(k);
}
function Library({ list, id, reload }: { list: Dataset[]; id?: string; reload: () => void }) {
  const [scan, start] = useState(""),
    [base, choose] = useState(""),
    [hidden, toggle] = useState(false),
    [busy, lock] = useState(false);
  const selection = JSON.parse(sessionStorage.getItem("lab.replay.selection") ?? "{}");
  const edit = (q: unknown) =>
    act(async () => {
      lock(true);
      try {
        const x = await post<{ id: string }>(sets + "/scan", q);
        start(x.id);
      } finally {
        lock(false);
      }
    });
  function update(d: Dataset, op: string) {
    const name = op === "rename" ? prompt(l("Dataset name", "数据集名称"), d.name) : undefined;
    if (
      name === null ||
      (op === "delete" && !confirm(l("Delete this dataset version?", "删除此数据集版本？")))
    )
      return;
    act(async () => {
      await post(sets + "/update", { id: d.id, op, name });
      reload();
    });
  }
  const existing = list.find((d) => d.id === base);
  if (id === "new" || scan)
    return (
      <>
        <h1>{l("Create Replay Dataset", "创建回放数据集")}</h1>
        <section className="panel">
          <h2>{l("01 · Sources", "01 · 来源")}</h2>
          {scan ? (
            <p>{existing?.name ?? l("Game Library selection", "对局历史库选择")}</p>
          ) : (
            <>
              <p>
                {selection.decision
                  ? l("Decision", "决策") + " · " + selection.decision
                  : l("Selected games", "已选对局") +
                    " · " +
                    (selection.selection?.ids?.length ?? l("All matches", "全部匹配"))}
              </p>
              <Field label={l("Destination", "添加到")}>
                <select value={base} onChange={(e) => choose(e.target.value)}>
                  <option value="">{l("New dataset", "新数据集")}</option>
                  {list.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name} · v{d.version}
                    </option>
                  ))}
                </select>
              </Field>
              <button
                className="primary"
                disabled={busy}
                onClick={() => edit({ ...selection, base: base || undefined })}
              >
                {l("Scan scenarios", "扫描场景")}
              </button>
            </>
          )}
        </section>
        {scan && <Wizard scan={scan} base={existing} />}
      </>
    );
  return (
    <>
      <div className="heading">
        <h1>{t("Replay Datasets")}</h1>
        <a className="button" href="#game-library">
          {l("Create from Game Library", "从对局历史库创建")} ↗
        </a>
      </div>
      <div className="panel row">
        <button
          className="primary"
          onClick={() =>
            act(async () => {
              await post(sets + "/example");
              reload();
            })
          }
        >
          {l("Load offline example", "载入离线示例")}
        </button>
        <label className="button">
          {l("Import JSONL", "导入 JSONL")}
          <input
            className="file"
            type="file"
            accept=".jsonl"
            onChange={(e) => {
              const file = e.target.files?.[0];
              if (file)
                act(async () => {
                  const r = await fetch("/api/" + sets + "/import", {
                    method: "POST",
                    headers: { "X-Avalon-Lab": "1", "Content-Type": "application/x-ndjson" },
                    body: file,
                  });
                  if (!r.ok) throw Error((await r.json()).error);
                  reload();
                });
            }}
          />
        </label>
        <label className="check">
          <input type="checkbox" checked={hidden} onChange={() => toggle(!hidden)} />
          {l("Show hidden", "显示隐藏项")}
        </label>
        <small>
          {l(
            "Frozen versions retain independent copies of source records. Only import trusted data.",
            "冻结版本保留独立来源副本。仅导入可信数据。",
          )}
        </small>
      </div>
      {list
        .filter((d) => !d.hidden || hidden)
        .map((d) => (
          <section className="panel" key={d.id}>
            <div className="bar">
              <h2>
                {d.name} · v{d.version}{" "}
                <span className="badge">{d.frozen ? l("Frozen", "已冻结") : l("Draft", "草稿")}</span>
              </h2>
              {!!d.frozen && (
                <button className="primary" onClick={() => go("decision-replay/setup/" + d.id)}>
                  {l("New replay", "新建回放")}
                </button>
              )}
            </div>
            <p>
              {d.size} {l("samples", "个样本")} · {d.created} · {d.hash.slice(0, 12)}
            </p>
            <div className="row">
              <button
                onClick={() => {
                  choose(d.id);
                  edit({ base: d.id });
                }}
                disabled={busy}
              >
                {d.frozen ? l("Preview / new version", "预览 / 新版本") : l("Edit draft", "编辑草稿")}
              </button>
              {["copy", "rename", d.hidden ? "show" : "hide", "delete"].map((op, i) => (
                <button key={op} onClick={() => update(d, op)}>
                  {l(op, ["复制", "重命名", d.hidden ? "显示" : "隐藏", "删除"][i]!)}
                </button>
              ))}
              <button
                onClick={() => {
                  if (
                    confirm(
                      l(
                        "Export source games, answers and available private states?",
                        "确认导出来源对局、答案和可用的私人认知？",
                      ),
                    )
                  )
                    act(() => download(sets + "/export", { id: d.id, confirm: true }, "replay.jsonl"));
                }}
              >
                {l("Export JSONL", "导出 JSONL")}
              </button>
            </div>
          </section>
        ))}
    </>
  );
}

import {Templates,Frozen} from "./ExperienceSetup";
function Confirm({ v }: { v: Preview }) {
  const [accepted, set] = useState(false),
    [busy, lock] = useState(false);
  const { snapshot: s, stats: a } = v,
    remote = s.experiment.executionMode === "remote";
  return (
    <section className="panel rpConfirm">
      <h2>{l("Review and launch", "检查并启动")}</h2><Frozen groups={s.groups}/>
      <div className="counts">
        {[a.samples, s.groups.length, a.tests, remote ? a.maxCalls : 0].map((n, i) => (
          <div key={i}>
            <strong>{n}</strong>
            {l(
              ["Samples", "Groups", "Tests", "Max requests"][i]!,
              ["样本", "实验组", "最终测试", "最大请求数"][i]!,
            )}
          </div>
        ))}
      </div>
      <p>
        {l(
          "Pre/post pairs · deterministic reconstructions · model reconstructions · estimated input",
          "前后测配对 · 确定性重建 · 模型重建步骤 · 预计输入 Token",
        )}
        　{[a.beliefPairs, a.deterministic, a.rebuild, a.estimatedInput].join(" / ")}
      </p>
      <p>
        {l(
          "Expected calls without retries · reserved · uncertain · call budget",
          "无重试预计请求 · 已占用 · 未知结果 · 请求上限",
        )}
        　{a.expectedCalls} / {a.reserved} / {a.uncertain} / {s.experiment.maxApiCalls}
      </p>
      <small>
        {l(
          "Estimate uses up to 12 tasks per group and scenario, excluding retries and unknown reconstructed content. Mock sends no requests.",
          "每组每场景按最多 12 项任务估算，不含重试和待生成的重建内容。Mock 不发远程请求。",
        )}
      </small>
      {remote && a.maxCalls + a.reserved > s.experiment.maxApiCalls && (
        <p className="warning">{l("Budget may stop the run early.", "请求预算可能提前耗尽。")}</p>
      )}
      {Object.entries(s.exclusions).map(([k, n]) => (
        <p key={k}>
          {issue(k)} · {n}
        </p>
      ))}
      <Json title={l("Group differences", "实验组配置差异")} value={v.diffs} />
      <Json title={l("Frozen configuration", "冻结配置")} value={s} />
      {remote && (
        <label className="check warning">
          <input type="checkbox" checked={accepted} onChange={() => set(!accepted)} />
          {l(
            "I authorize paid requests using Lab credentials.",
            "我授权使用 Lab 独立凭据调用可能收费的服务。",
          )}
        </label>
      )}
      <button
        className="primary"
        disabled={busy || (remote && !accepted)}
        onClick={() =>
          act(async () => {
            lock(true);
            try {
              const r = await post<{ id: string }>(runs, { token: v.token, acceptCharges: accepted });
              if (location.hash === "#decision-replay/" + r.id) location.reload();
              else go("decision-replay/" + r.id);
            } finally {
              lock(false);
            }
          })
        }
      >
        {l("Start replay", "启动回放")}
      </button>
    </section>
  );
}
function Setup({
  list,
  data,
  tab,
  notify,
  reload,
  version,
}: {
  list: Dataset[];
  data: Data;
  tab?: string;
  notify: Props["notify"];
  reload: () => void;
  version: number;
}) {
  const { value: p, status } = useRead<ReturnType<R["presets"]>>("replay-presets", undefined, version);
  const history = useRead<ReturnType<R["list"]>>(runs);
  const [draft, edit] = useState<Experiment>(),
    [preset, choose] = useState(""),
    [preview, review] = useState<Preview>(),
    [busy, lock] = useState(false);
  if (!p) return status;
  const valid = list.filter((x) => x.frozen && !x.hidden);
  const e = draft ?? { ...p.defaults, dataset: tab ?? p.defaults.dataset };
  const update = (fields: Partial<Experiment>) => {
    review(undefined);
    edit({ ...e, ...fields });
  };
  function save(copy: boolean) {
    const old = p!.list.find((x) => x.id === preset);
    act(async () => {
      const res = await post<{ id: string }>("replay-presets", {
        experiment: e,
        ...(!copy && old ? { id: old.id, version: old.version } : {}),
      });
      choose(res.id);
      reload();
      notify(l("Preset saved", "已保存预设"));
    });
  }
  const [h, m] = [data.catalog.harnesses, data.catalog.models];
  return (
    <>
      <div className="heading">
        <h1>{t("Decision Replay")}</h1>
        <a href="#experiment-setup">{l("Full Game setup", "完整对局实验")} ↗</a>
      </div>
      {!valid.length ? (
        <section className="panel">
          <p>{l("Freeze a dataset or load the offline example first.", "请先冻结数据集或载入离线示例。")}</p>
          <a href="#replay-datasets">{t("Replay Datasets")} →</a>
        </section>
      ) : (
        <>
          <section className="panel">
            <div className="bar">
              <h2>{l("Experiment setup", "实验配置")}</h2>
              <div className="row">
                <button onClick={() => save(false)}>{l("Save preset", "保存预设")}</button>
                {preset && <button onClick={() => save(true)}>{l("Save copy", "保存副本")}</button>}
              </div>
            </div>
            <div className="rpGrid">
              <div className="wide"><Templates data={data} baseGroup={e.groups[0]!} strict={!!e.independentTest} toggle={independentTest=>update({independentTest})} apply={groups=>update({groups:groups.map(g=>({...g,modelPresetId:g.modelPresetId!})),baseline:0})}/></div>
              <Field label={l("Replay preset", "回放预设")}>
                <select
                  value={preset}
                  onChange={(event) => {
                    const id = event.target.value;
                    choose(id);
                    review(undefined);
                    edit(p.list.find((x) => x.id === id)?.experiment);
                  }}
                >
                  <option value="">{l("Offline comparison", "离线对照")}</option>
                  {p.list.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.experiment.name} · v{x.version}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label={l("Name", "名称")}>
                <input value={e.name} onChange={(event) => update({ name: event.target.value })} />
              </Field>
              <Field label={l("Frozen dataset", "冻结数据集")}>
                <select value={e.dataset} onChange={(event) => update({ dataset: event.target.value })}>
                  {valid.map((x) => (
                    <option key={x.id} value={x.id}>
                      {x.name} · v{x.version} · {x.size}
                    </option>
                  ))}
                </select>
              </Field>
            </div>
            <Filter f={e.filter} set={(filter) => update({ filter })} />
            <details>
              <summary>{l("Repeats per scenario", "各场景重复次数")}</summary>
              <div className="rpGrid">
                {kinds.map((k) => (
                  <NumberBox
                    key={k}
                    min={1}
                    value={e.repeats[k] ?? 1}
                    text={title(k)}
                    set={(n) => update({ repeats: { ...e.repeats, [k]: n } })}
                  />
                ))}
              </div>
            </details>
          </section>
          <section className="panel">
            <div className="bar">
              <h2>{l("Paired groups", "配对实验组")}</h2>
              <button onClick={() => update({ groups: [...e.groups, { ...e.groups[0]! }] })}>
                + {l("Add group", "添加组")}
              </button>
            </div>
            {e.groups.map((g, i) => (
              <div className="rpGroup" key={i}>
                <strong>G{i + 1}</strong>
                {(["harnessPresetId", "modelPresetId"] as const).map((k, j) => (
                  <Field label={j ? l("Model", "模型") : "Harness"} key={k}>
                    <select
                      value={g[k]}
                      onChange={(event) =>
                        update({
                          groups: e.groups.map((a, b) => (i === b ? { ...a, [k]: event.target.value } : a)),
                        })
                      }
                    >
                      {(j ? m : h).map((x) => (
                        <option key={x.id} value={x.id}>
                          {x.name} · v{x.version}
                        </option>
                      ))}
                    </select>
                  </Field>
                ))}
                <button aria-pressed={i === e.baseline} onClick={() => update({ baseline: i })}>
                  {i === e.baseline ? "★" : "☆"} {l("Baseline", "基准")}
                </button>
                <button
                  disabled={e.groups.length <= 2}
                  onClick={() => update({ groups: e.groups.filter((_, n) => n !== i), baseline: 0 })}
                >
                  −
                </button>
              </div>
            ))}
            <div className="rpGrid">
              <Field label={l("Cognitive state", "认知状态")}>
                <select
                  value={e.mode}
                  onChange={(ev) => update({ mode: ev.target.value as Experiment["mode"] })}
                >
                  <option value="frozen">{l("Frozen State", "冻结认知")}</option>
                  <option value="reconstructed">{l("Reconstructed State", "重建认知")}</option>
                </select>
              </Field>
              <Field label={l("Execution", "执行方式")}>
                <select
                  value={e.executionMode}
                  onChange={(ev) => update({ executionMode: ev.target.value as Experiment["executionMode"] })}
                >
                  <option value="mock">Mock</option>
                  <option value="remote">Remote</option>
                </select>
              </Field>
              {(["concurrency", "requestConcurrency", "maxApiCalls"] as const).map((k, i) => (
                <NumberBox
                  key={k}
                  min={1}
                  text={l(
                    ["Concurrent tasks", "Concurrent requests", "Request limit"][i]!,
                    ["任务并发", "请求并发", "请求上限"][i]!,
                  )}
                  value={e[k]}
                  set={(n) => update({ [k]: n })}
                />
              ))}
            </div>
            {e.mode === "reconstructed" && (
              <label className="check">
                <input
                  type="checkbox"
                  checked={e.rebuildEach}
                  onChange={() => update({ rebuildEach: !e.rebuildEach })}
                />
                {l("Reconstruct on every repeat", "每次重复独立重建")}
              </label>
            )}
            <small>
              {l(
                "Prompt budgets follow Harness presets. Retries, thinking and output limits follow Model presets. Mock only checks the workflow.",
                "提示词预算沿用 Harness 预设。重试、思考和输出上限沿用模型预设。Mock 仅用于流程验证。",
              )}
            </small>
            <button
              disabled={busy}
              className="primary"
              onClick={() =>
                act(async () => {
                  lock(true);
                  try {
                    review(await post(runs + "/prepare", { experiment: e }));
                  } finally {
                    lock(false);
                  }
                })
              }
            >
              {busy ? l("Preparing…", "预览中…") : l("Preview replay", "预览回放")}
            </button>
          </section>
          {preview && <Confirm key={preview.token} v={preview} />}
        </>
      )}
      <section className="panel">
        <h2>{l("Replay runs", "回放记录")}</h2>
        {history.value?.map((r) => (
          <a className="entry" key={r.id} href={"#decision-replay/" + r.id}>
            <span>
              {r.name}{" "}
              <small>
                {r.created} · {r.id}
              </small>
            </span>
            <span className="badge">{label(r.status)}</span>
          </a>
        ))}
      </section>
    </>
  );
}
function Table({ head, children }: { head: string[]; children: ReactNode }) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {head.map((s) => (
              <th key={s}>{s}</th>
            ))}
          </tr>
        </thead>
        <tbody>{children}</tbody>
      </table>
    </div>
  );
}
const fmt = (x: number | undefined | null) => (x == null ? "—" : String(+x.toFixed(4)));
function Inspector({ id, dataset }: { id: string; dataset: string }) {
  const [filter, set] = useState(init),
    [page, turn] = useState(0),
    [failed, toggle] = useState(false);
  const { value: v, status } = useRead<ReturnType<R["inspect"]>>(runs + "/" + id + "/inspect", {
    page,
    filter,
    error: failed,
  });
  return (
    <>
      <Filter
        f={filter}
        set={(x) => {
          turn(0);
          set(x);
        }}
      />
      <div className="bar">
        <label className="check">
          <input
            type="checkbox"
            checked={failed}
            onChange={() => {
              toggle(!failed);
              turn(0);
            }}
          />
          {l("Missing answers only", "仅缺失结果")}
        </label>
        <Pager page={page} set={turn} total={v?.total ?? 0} size={5} />
      </div>
      {v
        ? v.items.map(({ sample: s, rows }) => (
            <section className="rpSample" key={s.key}>
              <SampleInfo s={s} />
              <details>
                <summary>{l("Legal input & source", "合法输入与来源")}</summary>
                <SampleDetail id={dataset} s={s} scan={false} />
              </details>
              <div className="rpGroupCards">
                {[...new Set(rows.map((r) => r.arm))].map((arm) => (
                  <div className="spec" key={arm}>
                    <h3>G{arm + 1}</h3>
                    {rows
                      .filter((r) => r.arm === arm)
                      .map((x) => (
                        <div key={x.rep}>
                          <small>
                            #{x.rep + 1} · {x.error ?? label(x.status)} · {x.resource.calls} calls ·{" "}
                            {fmt(x.resource.total.value)} tokens · {Math.round(x.resource.ms)} ms ·{" "}
                            {l("Failure rate", "请求失败率")} {fmt(x.resource.failureRate)}
                          </small>
                          {x.result?.speech && <blockquote>{x.result.speech}</blockquote>}
                          {x.result && s.scenario !== "speech" && (
                            <p>
                              {x.result.values
                                .map((vals) =>
                                  vals
                                    .map((v, i) =>
                                      s.question.targets.length
                                        ? "#" + (s.question.targets[i]! + 1) + " = " + fmt(v)
                                        : fmt(
                                            v +
                                              Number(
                                                s.scenario === "team" ||
                                                  s.scenario === "assassination" ||
                                                  s.question.format === "seat" ||
                                                  s.question.format === "team",
                                              ),
                                          ),
                                    )
                                    .join(" · "),
                                )
                                .join(" → ")}
                            </p>
                          )}
                          <small>
                            {Object.entries(x.scores)
                              .map(([k, n]) => metric(k) + " " + fmt(n))
                              .join(" · ")}
                          </small>
                          <Json title={l("Scoring data & requests", "评分数据与请求")} value={x} />
                        </div>
                      ))}
                  </div>
                ))}
              </div>
            </section>
          ))
        : status}
    </>
  );
}
import {Curve,replayPoints} from "./ExperienceResults";
function Results({ id, final }: { id: string; final: boolean }) {
  const [tab, select] = useState(0),
    [detail, toggle] = useState(false);
  const { value: v, status } = useRead<ReturnType<R["results"]>>(runs + "/" + id + "/results");
  if (!v) return status;
  const { evaluation: a, snapshot: s } = v;
  return (
    <section className="panel">
      <div className="tabs">
        {[
          l("Overview", "总览"),
          l("Scenario metrics", "场景指标"),
          l("Paired comparison", "配对差异"),
          l("Resource analysis", "资源分析"),
          l("Sample inspector", "样本检查"),
        ].map((x, i) => (
          <button key={i} aria-pressed={tab === i} onClick={() => select(i)}>
            {x}
          </button>
        ))}
      </div>
      <div className="row">
        {s.groups.map((g, i) => (
          <span className="badge" key={i}>
            {s.experiment.baseline === i ? "★ " : ""}G{i + 1} · {g.harness.name} / {g.model.name}
          </span>
        ))}
      </div>
      <Frozen groups={s.groups}/>
      {!tab&&<Curve rows={replayPoints(a)}/>}
      <p>
        {l(
          "Local decisions only. These metrics cannot establish game win rates or optimal team strategy.",
          "仅评价局部决策。这些指标无法推导完整游戏胜率或最优组队策略。",
        )}
      </p>
      {!tab && (
        <>
          <div className="counts">
            {[s.keys.length, s.groups.length, a.total.calls, a.total.total.value ?? "—"].map((n, i) => (
              <div key={i}>
                <strong>{n}</strong>
                {l(
                  ["Samples", "Groups", "Requests", "Known tokens"][i]!,
                  ["样本", "组数", "请求", "已知 Token"][i]!,
                )}
              </div>
            ))}
          </div>
          <Table
            head={[
              l("Scenario", "场景"),
              l("Group", "组"),
              l("Valid samples", "有效样本"),
              l("Executed", "执行覆盖"),
              l("Valid / planned", "有效 / 计划"),
              l("Missing", "缺失"),
            ]}
          >
            {a.rows.map((x) => (
              <tr key={x.scenario + x.arm}>
                <td>{title(x.scenario)}</td>
                <td>G{x.arm + 1}</td>
                <td>
                  {x.validSamples}/{x.samples}
                </td>
                <td>
                  {x.executed}/{x.planned}
                </td>
                <td>
                  {x.valid}/{x.planned}
                </td>
                <td>
                  {Object.entries(x.missing)
                    .map(([k, n]) => k + " × " + n)
                    .join(", ") || "—"}
                </td>
              </tr>
            ))}
          </Table>
          <details>
            <summary>{l("Extraction coverage", "提取覆盖率")}</summary>
            <Table
              head={[l("Scenario", "场景"), l("Usable / candidates", "可用 / 候选"), l("Coverage", "覆盖率")]}
            >
              {kinds.map((k) => {
                const count = s.extraction.candidates[k] ?? 0,
                  n = s.extraction.usable[k] ?? 0;
                return (
                  <tr key={k}>
                    <td>
                      {title(k)} · {protocol(k)}
                    </td>
                    <td>
                      {n}/{count}
                    </td>
                    <td>{count ? fmt((100 * n) / count) + "%" : "—"}</td>
                  </tr>
                );
              })}
            </Table>
          </details>
          <Json title={l("Frozen configuration and extraction coverage", "冻结配置及提取覆盖")} value={s} />
          {final && (
            <div className="row">
              <label className="check">
                <input type="checkbox" checked={detail} onChange={() => toggle(!detail)} />
                {l("Include generated speeches", "包含生成的发言")}
              </label>
              <button
                onClick={() => {
                  if (!detail || confirm(l("Include speech text?", "确认包含发言原文？")))
                    act(() =>
                      download(
                        runs + "/" + id + "/export",
                        { detailed: detail, confirm: detail },
                        "replay-study.zip",
                      ),
                    );
                }}
              >
                {l("Export research ZIP", "导出研究包")} · CSV / JSONL / Markdown
              </button>
            </div>
          )}
        </>
      )}
      {tab === 1 && (
        <div className="rpGrid metrics">
          {a.rows.map((x) => (
            <section className="spec" key={x.scenario + x.arm}>
              <h3>
                {title(x.scenario)} · G{x.arm + 1}
              </h3>
              {Object.entries(x.metrics).map(([k, m]) => (
                <div key={k}>
                  <div className="bar">
                    <small>
                      {metric(k)} · n={m.n}
                    </small>
                    <strong>{fmt(m.value)}</strong>
                  </div>
                  {m.value != null && (
                    <meter
                      min={k === "improvement" ? -1 : 0}
                      max={Math.max(
                        1,
                        ...a.rows
                          .filter((y) => y.scenario === x.scenario)
                          .map((y) => y.metrics[k]?.value ?? 0),
                      )}
                      value={m.value}
                    />
                  )}
                </div>
              ))}
              {x.calibration.length > 0 && (
                <details>
                  <summary>{l("Probability calibration", "概率校准")}</summary>
                  {x.calibration.map((c, i) => (
                    <div key={i}>
                      <small>
                        p {fmt(c.p)} → {fmt(c.actual)} · n={c.n}
                      </small>
                      <meter value={c.p} />
                      <meter value={c.actual} />
                    </div>
                  ))}
                </details>
              )}
              {x.scenario === "team" && (
                <Json title={l("Evil count distribution", "坏人数量分布")} value={x.distribution} />
              )}
            </section>
          ))}
        </div>
      )}
      {tab === 2 && (
        <>
          <p>
            {l(
              "Group minus baseline. Equal game weights, 10,000 bootstrap draws. ⚠ fewer than 30 games.",
              "实验组减基准组。每局等权，按来源游戏重采样 10,000 次。⚠ 少于 30 局。",
            )}
          </p>
          <Table
            head={[
              l("Scenario", "场景"),
              l("Contrast", "对照"),
              l("Metric", "指标"),
              "Δ",
              "95% CI",
              l("Pairs", "配对"),
              l("Games", "来源局数"),
            ]}
          >
            {a.paired.map((x, i) => (
              <tr key={i}>
                <td>{title(x.scenario)}</td>
                <td>
                  G{x.arm + 1} − G{s.experiment.baseline + 1}
                </td>
                <td>{metric(x.metric)}</td>
                <td>{fmt(x.delta)}</td>
                <td>
                  {x.interval?.map(fmt).join(" … ") ?? "—"}
                  {x.interval && (
                    <span className="rpRange">
                      <i
                        style={{
                          left: 50 + (45 * x.interval[0]!) / Math.max(1, ...x.interval.map(Math.abs)) + "%",
                          width:
                            Math.max(
                              1,
                              (45 * (x.interval[1]! - x.interval[0]!)) /
                                Math.max(1, ...x.interval.map(Math.abs)),
                            ) + "%",
                        }}
                      />
                    </span>
                  )}
                </td>
                <td>
                  {x.pairs}/{x.planned}
                </td>
                <td>
                  {x.games} {x.games < 30 ? "⚠" : ""}
                </td>
              </tr>
            ))}
          </Table>
        </>
      )}
      {tab === 3 && (
        <>
          <Table
            head={[
              l("Group", "组"),
              l("Stage", "阶段"),
              l("Calls", "请求"),
              l("Failures · rate", "失败数 · 失败率"),
              l("Retries", "重试"),
              l("Estimated input", "输入估算"),
              l("Known tokens", "已知用量"),
              l("Coverage", "覆盖"),
              "P50 ms",
              "P95 ms",
            ]}
          >
            {a.resources.map((x, i) => (
              <tr key={i}>
                <td>G{x.arm + 1}</td>
                <td>{metric(x.phase)}</td>
                <td>{x.calls}</td>
                <td>
                  {x.failedCalls} · {fmt(x.failureRate)}
                </td>
                <td>{x.retries}</td>
                <td>
                  {x.estimated}
                  <meter value={x.estimated} max={a.total.estimated || 1} />
                </td>
                <td>{fmt(x.total.value)}</td>
                <td>
                  {x.total.known}/{x.calls}
                </td>
                <td>{fmt(x.timing.p50)}</td>
                <td>{fmt(x.timing.p95)}</td>
              </tr>
            ))}
          </Table>
          <Json title={l("Details", "资源明细")} value={a.resources} />
        </>
      )}
      {tab === 4 && <Inspector id={id} dataset={s.experiment.dataset} />}
    </section>
  );
}
function metric(k: string) {
  const zh: Record<string, string> = {
    legalRate: "合法率",
    formatRate: "有效格式比例",
    agreement: "重复一致率",
    jaccard: "队伍 Jaccard",
    probabilitySD: "概率标准差",
    lengthSD: "长度标准差",
    accuracy: "准确率",
    targets: "目标数",
    hit: "命中率",
    random: "随机基准",
    before: "前测 Brier",
    after: "后测 Brier",
    improvement: "Brier 改善",
    corrected: "纠错率",
    introduced: "错误引入率",
    pure: "纯好人队伍比例",
    evilCount: "坏人数量",
    length: "发言长度",
    format: "格式合规",
    verified: "已核实",
    conflict: "有冲突",
    unknown: "无法核实",
    rebuild: "认知重建",
    pre: "前测",
    post: "后测",
    action: "原生动作",
    probe: "认知测试",
  };
  return l(k, zh[k] ?? k);
}
function Monitor({ id }: { id: string }) {
  const [revision, refresh] = useState(0),
    [v, set] = useState<Preview>();
  const path = runs + "/" + id + "/";
  const { value: p, status } = useRead<ReturnType<R["progress"]>>(
    path + "progress",
    undefined,
    revision,
    (x) => ["running", "pausing"].includes(x.status),
  );
  if (!p) return status;
  const active = ["running", "pausing"].includes(p.status),
    resume = ["interrupted", "paused"].includes(p.status);
  const control = (op: string) =>
    act(async () => {
      if (op === "pause" || op === "cancel") {
        await post(path + op);
        refresh((x) => x + 1);
      } else set(await post(runs + "/prepare", { operation: op, sourceId: id }));
    });
  return (
    <>
      <div className="heading">
        <h1>{p.name}</h1>
        <a href="#decision-replay">← {t("Decision Replay")}</a>
      </div>
      <section className="panel">
        <div className="bar">
          <h2>
            {label(p.status)} · {p.finished} / {p.total}
          </h2>
          <div className="row">
            {active && <button onClick={() => control("pause")}>{l("Pause", "暂停")}</button>}
            {resume && <button onClick={() => control("resume")}>{l("Resume", "恢复")}</button>}
            {(active || resume) && <button onClick={() => control("cancel")}>{l("Cancel", "取消")}</button>}
            {!active && <button onClick={() => control("rerun")}>{l("Run again", "重新运行")}</button>}
          </div>
        </div>
        <progress value={p.finished} max={p.total} />
        <p>
          {l("Failed", "失败")} {p.failed} · {l("Requests", "请求")} {p.reserved}/{p.budget} ·{" "}
          {fmt(p.elapsed ? (p.finished * 1000) / p.elapsed : null)}/s · ETA{" "}
          {p.finished ? Math.ceil((p.elapsed * (p.total - p.finished)) / p.finished / 1000) : "—"}s　
          {p.reason}
        </p>
        <div className="row">
          {p.phases.map((x) => (
            <span className="badge" key={x.phase}>
              {metric(x.phase)} {x.n}
            </span>
          ))}
        </div>
        <Json title={l("Recent events", "最近事件")} value={p.events} />
      </section>
      {v && <Confirm key={v.token} v={v} />}
      {!active && <Results id={id} final={!resume} />}
    </>
  );
}
export function Replay({ page, id, tab, data, notify }: Props) {
  const [version, set] = useState(0);
  const { value: list, status } = useRead<Dataset[]>(sets, undefined, version);
  const reload = () => set((x) => x + 1);
  if (!list) return status;
  return (
    <div className="replay">
      {page === sets ? (
        <Library list={list} id={id} reload={reload} />
      ) : id && id !== "setup" ? (
        <Monitor id={id} />
      ) : (
        <Setup list={list} data={data} notify={notify} version={version} reload={reload} tab={tab} />
      )}
    </div>
  );
}
