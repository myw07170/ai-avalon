import {generate,LearningLinks} from "./Experience";
import { useState } from "react";
import type { LibraryPage, Selection } from "../server/library";
import type { libraryInspection } from "../server/archives";
import { api, errorText, modeNames, Select } from "./shared";
import { Dates, Filter, Pager, date, duration, num, params, query, update, useApi, wake } from "./ui";
import { l, label, t } from "./i18n";
import { Review } from "./Games";
import { DeleteRun } from "./DeleteRun";
import "./archive.css";

type Row = LibraryPage["items"][number];
import { createDataset } from "./Replay";
const base = "game-library";
const headers = { "X-Avalon-Lab": "1" };
const filters = [
  "search",
  "experimentId",
  "runId",
  "mode",
  "execution",
  "model",
  "harness",
  "playerCount",
  "locale",
  "roles",
  "winner",
  "reason",
  "level",
  "tag",
  "favorite",
  "removed",
  "sort",
];
const options = (values: string[]) => Object.fromEntries(values.map((v) => [v, v]));
const roles = (value: string) => value.split(",").map(label).join(" · ");

function Archive({ id }: { id: string }) {
  const { value, status } = useApi<ReturnType<typeof libraryInspection>>(base + "/" + id);
  if (!value) return status;
  const { inspection, source, linked, capabilities: c } = value;
  return (
    <>
      <div className="heading">
        <button className="primary" onClick={()=>generate({ids:[id]})}>{t("Generate Experience")}</button>
        <LearningLinks archive={id}/>
        <button onClick={() => createDataset({ selection: { ids: [id] } })}>
          {l("Create Replay Dataset", "创建回放数据集")}
        </button>
        <a href="#game-library">← {t("Game Library")}</a>
        {linked ? (
          <a
            href={
              "#runs/" +
              source.runId +
              "/games/" +
              source.gameId +
              (source.gameAttemptId ? "?attempt=" + encodeURIComponent(source.gameAttemptId) : "")
            }
          >
            {l("Source run", "来源运行")} ↗
          </a>
        ) : (
          <span className="badge">{l("Independent archive", "独立归档")}</span>
        )}
      </div>
      <details className="panel coverage">
        <summary>
          {l("Data availability", "数据可用性")} · {l("Public review", "公开复盘")}{" "}
          {c.publicReview ? "✓" : "—"} · {l("Private memory", "私人记忆")} {c.privateReview}/{c.total}
        </summary>
        <div className="row">
          {[
            [l("Context replay", "上下文重放"), c.contextReplay],
            [l("Prompt replay", "提示词重放"), c.promptReplay],
            [l("Harness comparison", "Harness 对照"), c.harnessComparison],
            [l("Private learning", "私人学习"), c.privateLearning],
          ].map(([title, n]) => (
            <span key={title}>
              {title}{" "}
              <b>
                {n}/{c.total}
              </b>
            </span>
          ))}
          <span>
            {l("Public learning", "公开学习")} {c.publicLearning ? "✓" : "—"}
          </span>
        </div>
        <small>{c.reasons.map((r) => label(r)).join(" · ")}</small>
        <code>{id}</code>
        <details>
          <summary>{t("Configuration")}</summary>
          <pre>{JSON.stringify(source, null, 2)}</pre>
        </details>
      </details>
      <Review x={inspection} run={source} archive={id} linked={linked} />
      {linked && (
        <details className="panel">
          <summary>{l("Manage source run", "管理来源运行")}</summary>
          <div className="row">
            <DeleteRun id={source.runId} keep />
            <DeleteRun id={source.runId} />
          </div>
        </details>
      )}
    </>
  );
}
export function GameLibrary({ id, notify }: { id?: string; notify: (s: string) => void }) {
  return id ? <Archive id={id} /> : <Collection notify={notify} />;
}
function Collection({ notify }: { notify: (s: string) => void }) {
  const scope = params(filters, true),
    q = params([...filters, "page"], true);
  const { value, status } = useApi<LibraryPage>(base + "?" + q);
  const [selection, set] = useState<Selection>({ ids: [] });
  const [all, setAll] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [editing, edit] = useState<Row>();
  const [searchScope, remember] = useState(scope.toString());
  function clear() {
    set({ ids: [] });
    setAll([]);
  }
  if (scope.toString() !== searchScope) {
    remember(scope.toString());
    clear();
  }
  const count = "ids" in selection ? selection.ids.length : all.length - selection.exclude.length;
  const selected = (id: string) =>
    "ids" in selection ? selection.ids.includes(id) : all.includes(id) && !selection.exclude.includes(id);
  function toggle(id: string) {
    const change = (ids: string[]) => (ids.includes(id) ? ids.filter((x) => x !== id) : [...ids, id]);
    set(
      "ids" in selection
        ? { ids: change(selection.ids) }
        : { ...selection, exclude: change(selection.exclude) },
    );
  }
  async function perform(fn: () => Promise<void>) {
    setBusy(true);
    try {
      await fn();
    } catch (e) {
      alert(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  function batch(op: string, data: object = {}, single?: Row) {
    const confirmText =
      op === "remove"
        ? l("Hide selected games? You can restore them from Removed.", "移除所选对局？可从已移除列表恢复。")
        : op === "deleteArchive"
          ? l(
              "Delete independent copies? Games without a source run will be lost permanently.",
              "删除独立归档？没有来源运行的对局将永久丢失。",
            )
          : "";
    void perform(async () => {
      let extra = "";
      if (op === "deleteArchive") {
        const { retained } = await api<{ retained: number }>(
          base + "/replay-impact",
          "POST",
          single ? { ids: [single.archiveId] } : selection,
        );
        extra = "\n" + l("Independent replay datasets retained", "保留的独立回放数据集") + " · " + retained;
      }
      if (confirmText && !confirm(confirmText + " (" + count + ")" + extra)) return;
      const r = await api<{ updated: number }>(base + "/batch", "POST", {
        selection: single ? { ids: [single.archiveId] } : selection,
        op,
        confirm: true,
        ...data,
      });
      if (!single) clear();
      edit(undefined);
      wake();
      notify(l("Updated games", "已更新对局") + " · " + r.updated);
    });
  }
  function download(detailed: boolean) {
    if (
      !confirm(
        detailed
          ? l(
              "Include private memory, prompts and model responses? Only share this file with trusted researchers.",
              "导出私人记忆、提示词和模型输出？仅向可信研究者提供此文件。",
            )
          : l("Export final reviews including revealed roles and votes?", "导出含终局身份和投票的复盘包？"),
      )
    )
      return;
    void perform(async () => {
      const res = await fetch("/api/" + base + "/export", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/json" },
        body: JSON.stringify({ selection, detailed, confirm: true }),
      });
      if (!res.ok) throw Error((await res.json()).error);
      const url = URL.createObjectURL(await res.blob()),
        a = document.createElement("a");
      a.download = "avalon-" + (detailed ? "detailed" : "review") + ".jsonl";
      a.href = url;
      a.click();
      setTimeout(() => URL.revokeObjectURL(url), 30000);
    });
  }
  function upload(file: File) {
    void perform(async () => {
      const res = await fetch("/api/" + base + "/import", {
        method: "POST",
        headers: { ...headers, "Content-Type": "application/x-ndjson" },
        body: file,
      });
      const r = await res.json();
      if (!res.ok) throw Error(r.error);
      clear();
      wake();
      alert(
        l("Imported / upgraded / skipped / rejected", "已导入 / 已补全 / 已跳过 / 已拒绝") +
          " · " +
          [r.imported, r.upgraded, r.skipped, r.rejected].join(" / "),
      );
    });
  }
  const f = value?.filters,
    removed = query().get("removed") === "1";
  return (
    <>
      <div className="heading">
        <h1>{t("Game Library")}</h1>
        <div className="row">
          <button onClick={() => update({ removed: removed ? "" : "1" })}>
            {removed ? l("Back to library", "返回历史库") : l("Removed", "已移除")}
          </button>
          <label className="button">
            {l("Import JSONL", "导入 JSONL")}
            <input
              className="file"
              type="file"
              disabled={busy}
              accept=".jsonl,.ndjson"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) upload(file);
                e.target.value = "";
              }}
            />
          </label>
        </div>
      </div>
      <section className="panel archiveFilters">
        <div className="filters">
          <Filter id="search" title={t("Search")} />
          <Filter id="execution" title={t("Execution mode")} options={{ mock: "Mock", remote: "Remote" }} />
          <Filter
            id="level"
            title={l("Trace", "采集级别")}
            options={{ basic: l("Basic", "基础"), detailed: l("Detailed", "详细") }}
          />
          <Filter
            id="favorite"
            title={l("Favorite", "收藏")}
            options={{ 1: l("Starred", "已收藏"), 0: l("Unstarred", "未收藏") }}
          />
          <Filter id="tag" title={l("Tag", "标签")} options={options(f?.tags ?? [])} />
          <Select
            label={l("Sort by", "排序")}
            value={query().get("sort") ?? "recent"}
            onChange={(sort) => update({ sort })}
          >
            {Object.entries({
              recent: l("Newest", "最新"),
              oldest: l("Oldest", "最早"),
              duration: l("Longest", "耗时最长"),
              tokens: "Token ↓",
              decisions: t("Decisions") + " ↓",
              rounds: l("Rounds ↓", "轮次 ↓"),
              seed: "Seed ↑",
            }).map(([key, title]) => (
              <option key={key} value={key}>
                {title}
              </option>
            ))}
          </Select>
        </div>
        <div className="bar">
          <details className="wide">
            <summary>
              {l("More filters", "更多筛选")} · {Array.from(scope.keys()).length}
            </summary>
            <div className="filters">
              <Filter
                id="experimentId"
                title={l("Experiment", "实验")}
                options={options(f?.experiments ?? [])}
              />
              <Filter
                id="mode"
                title={t("Experiment mode")}
                options={Object.fromEntries(Object.entries(modeNames).map(([k, v]) => [k, label(v)]))}
              />
              <Dates />
              <Filter id="model" title={t("Model")} options={options(f?.models ?? [])} />
              <Filter id="harness" title="Harness" options={options(f?.harnesses ?? [])} />
              <Filter id="playerCount" title={t("Players")} options={["5", "6", "7", "8", "9"]} />
              <Filter id="locale" title={l("Language", "语言")} options={{ zh: "中文", en: "English" }} />
              <Filter
                id="roles"
                title={l("Role setup", "角色配置")}
                options={Object.fromEntries((f?.roles ?? []).map((r) => [r, roles(r)]))}
              />
              <Filter id="winner" title={t("Winner")} options={["GOOD", "EVIL"]} />
              <Filter
                id="reason"
                title={t("Win reason")}
                options={["THREE_MISSIONS", "ASSASSINATION_HIT", "ASSASSINATION_MISS", "REJECT_LIMIT"]}
              />
              <Filter id="runId" title="Run ID" />
            </div>
          </details>
          <a href="#game-library">{t("Reset filters")}</a>
        </div>
      </section>
      {status}
      {value && (
        <section className="panel history">
          <div className="bar">
            <h2>
              {removed ? l("Removed", "已移除") : t("Games")} · {value.total}
            </h2>
            <button
              disabled={busy || !value.total}
              onClick={() =>
                perform(async () => {
                  const result = await api<{ token: string; ids: string[] }>(
                    base + "/select",
                    "POST",
                    Object.fromEntries(scope),
                  );
                  set({ token: result.token, exclude: [] });
                  setAll(result.ids);
                })
              }
            >
              {l("Select all matches", "全选筛选结果")}
            </button>
          </div>
          <small>
            {l(
              "Only the completed attempt is counted. Actual tokens show known totals and request coverage.",
              "仅统计完成尝试。实际 Token 显示已知小计及请求覆盖数。",
            )}
          </small>
          {count > 0 && (
            <fieldset className="row selection" disabled={busy}>
              <strong>
                {l("Selected", "已选择")} · {count}
              </strong>
              <button onClick={()=>generate(selection)}>{t("Generate Experience")}</button>
              <button className="primary" onClick={() => createDataset({ selection })}>
                {l("Create Replay Dataset", "创建回放数据集")}
              </button>
              <button onClick={clear}>{l("Clear", "清空")}</button>
              <button onClick={() => batch("edit", { annotations: { favorite: true } })}>
                ★ {l("Favorite", "收藏")}
              </button>
              <button
                onClick={() => {
                  const tag = prompt(l("Add tag", "添加标签"))?.trim();
                  if (tag) batch("edit", { addTag: tag });
                }}
              >
                + {l("Tag", "标签")}
              </button>
              <button onClick={() => batch("archive")}>{l("Archive", "独立归档")}</button>
              <button onClick={() => download(false)}>{l("Export review", "导出复盘")}</button>
              <button onClick={() => download(true)}>{l("Export detailed", "导出详细包")}</button>
              <button onClick={() => batch(removed ? "restore" : "remove")}>
                {removed ? l("Restore", "恢复") : l("Remove", "移除")}
              </button>
              <button className="danger" onClick={() => batch("deleteArchive")}>
                {l("Delete archive", "删除独立归档")}
              </button>
            </fieldset>
          )}
          {!value.total && (
            <p className="offline">
              {l(
                "No matching completed games. Adjust filters or finish an experiment.",
                "没有符合条件的完整对局。请调整筛选条件或完成一次实验。",
              )}
            </p>
          )}
          {value.items.map((g) => (
            <div className="gameRow" key={g.archiveId}>
              <div className="row">
                <input
                  aria-label={l("Select", "选择") + " " + g.gameId}
                  type="checkbox"
                  checked={selected(g.archiveId)}
                  disabled={busy || ("token" in selection && !all.includes(g.archiveId))}
                  onChange={() => toggle(g.archiveId)}
                />
                <button
                  className="star"
                  aria-label={l("Favorite", "收藏") + " " + g.gameId}
                  aria-pressed={!!g.favorite}
                  disabled={busy}
                  onClick={() => batch("edit", { annotations: { favorite: !g.favorite } }, g)}
                >
                  {g.favorite ? "★" : "☆"}
                </button>
              </div>
              <div>
                {g.locked ? (
                  <b>
                    {g.gameId} · {l("Protected", "受保护")}
                  </b>
                ) : (
                  <a href={"#" + base + "/" + g.archiveId}>{g.gameId} ↗</a>
                )}
                <small>
                  {g.name} · {date(g.finishedAt)}
                </small>
                <small>
                  {g.runId.slice(0, 8)} · {JSON.parse(g.harnesses).join(" / ")}
                </small>
                <small>
                  {g.playerCount}
                  {l(" seats", " 人")} · {g.locale} · {g.execution === "mock" ? "Mock" : "Remote"} ·{" "}
                  {label(g.level)} {g.archived ? l(" · Archived", " · 已归档") : ""}
                </small>
                <small>
                  <LearningLinks jobs={g.learning}/>
                  {JSON.parse(g.tags).join(" · ")} {g.note.slice(0, 60)}
                </small>
              </div>
              <div>
                <b className={g.winner === "GOOD" ? "good" : "evil"}>{label(g.winner)}</b>
                <small>{label(g.reason)}</small>
              </div>
              <div>
                {num(g.rounds)} {l("rounds", "轮")} · {num(g.decisions)} {l("decisions", "次决策")}
                <small>
                  {num(g.calls)} {l("calls", "次调用")} · {g.duration == null ? "—" : duration(g.duration)}
                </small>
              </div>
              <div>
                {num(g.tokens)} Token{" "}
                {g.calls ? (
                  <small>
                    {g.known}/{g.calls}
                  </small>
                ) : null}
                <small>
                  {l("Estimated input", "估算输入")} {num(g.estimated)}
                </small>
              </div>
              <div className="row">
                {g.source ? <a href={"#runs/" + g.runId + "/games/" + g.gameId}>Run ↗</a> : null}
                <button onClick={() => edit(g)}>{l("Notes & tags", "备注与标签")}</button>
              </div>
            </div>
          ))}
          <Pager total={value.total} />
        </section>
      )}
      {editing && (
        <dialog
          ref={(el) => {
            if (el && !el.open) el.showModal();
          }}
          onCancel={() => edit(undefined)}
        >
          <form
            className="grid"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              batch(
                "edit",
                {
                  annotations: {
                    note: form.get("note"),
                    tags: String(form.get("tags"))
                      .split("\n")
                      .map((t) => t.trim())
                      .filter(Boolean),
                  },
                },
                editing,
              );
            }}
          >
            <h2>{editing.gameId}</h2>
            <label className="field">
              {l("Notes", "备注")}
              <textarea name="note" maxLength={8000} rows={5} defaultValue={editing.note} />
            </label>
            <label className="field">
              {l("Tags · one per line", "标签 · 每行一个")}
              <textarea name="tags" defaultValue={JSON.parse(editing.tags).join("\n")} />
            </label>
            <div className="row end">
              <button type="button" onClick={() => edit(undefined)}>
                {l("Cancel", "取消")}
              </button>
              <button disabled={busy} className="primary">
                {l("Save", "保存")}
              </button>
            </div>
          </form>
        </dialog>
      )}
    </>
  );
}
