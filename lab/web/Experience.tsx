import { useState } from "react";
import type { Libraries, Contents } from "../server/experience";
import type { Learning } from "../server/learning";
import type { Selection } from "../server/library";
import type { Strategy, Entry } from "@/lib/ai/harness/experience";
import { api, Check, Text, Select, Json, errorText, type Data } from "./shared";
import { l, t, label, language } from "./i18n";
import { Table, useApi, date, wake } from "./ui";
import "./experience.css";
export const books = "experience-libraries",
  jobs = "learning-jobs";
type List = ReturnType<Libraries["list"]>;
type JobList = ReturnType<Learning["list"]>;
type Preview = ReturnType<Learning["prepare"]>;
type Props = { id?: string; data: Data };
const link = (id: string) => "#" + books + "/" + id;
const source = (id: string) => (
  <a key={id} href={"#game-library/" + id}>
    {id.slice(0, 10)} ↗{" "}
  </a>
);
const act = (f: () => Promise<unknown>) => void f().catch((e) => alert(errorText(e)));
export const choices = (xs: readonly string[]) =>
  xs.map((x) => (
    <option key={x} value={x}>
      {label(x)}
    </option>
  ));
export function useBooks() {
  return useApi<List>(books);
}
export function bookChoices(rows?: List) {
  return rows?.map((b) => (
    <option key={b.id} value={b.id}>
      {b.id === b.library ? l("Library", "库") : l("Snapshot", "快照")} · {b.name} · v{b.revision} · {b.games}{" "}
      {l("games", "局")} / {b.enabled} {l("active", "启用")}
    </option>
  ));
}
function StrategyForm({
  data,
  initial,
  onSave,
}: {
  data: Data;
  initial?: Strategy;
  onSave: (s: Strategy) => void;
}) {
  const [v, set] = useState<Strategy>(
    initial
      ? {
          category: initial.category,
          title: initial.title,
          content: initial.content,
          situation: initial.situation,
          actions: initial.actions,
          tags: initial.tags,
        }
      : { category: "GENERAL", title: "", content: "", situation: "", actions: ["VOTE"], tags: [] },
  );
  const update = (p: Partial<Strategy>) => set({ ...v, ...p });
  return (
    <div className="xpEditor">
      <div className="grid two">
        <Text label={l("Title", "标题")} value={v.title} onChange={(title) => update({ title })} />
        <Select
          label={l("Role or faction", "角色或阵营")}
          value={v.category}
          onChange={(x) => update({ category: x as Strategy["category"] })}
        >
          {choices(data.experience.scopes)}
        </Select>
      </div>
      <label className="field">
        {l("Strategy", "经验正文")}
        <textarea rows={3} value={v.content} onChange={(e) => update({ content: e.target.value })} />
      </label>
      <Text
        label={l("Situation", "适用情境")}
        value={v.situation}
        onChange={(situation) => update({ situation })}
      />
      {(["actions", "tags"] as const).map((k) => (
        <fieldset key={k} className="row">
          <legend>
            {k === "actions" ? l("Actions", "动作") : l("All tags must match", "同时满足的情境标签")}
          </legend>
          {data.experience[k].map((x) => (
            <Check
              key={x}
              label={label(x)}
              value={v[k].some((y) => y === x)}
              onChange={(b) => update({ [k]: b ? [...v[k], x] : v[k].filter((y) => y !== x) })}
            />
          ))}
        </fieldset>
      ))}
      <button
        className="primary"
        disabled={!v.title || !v.content || !v.actions.length}
        onClick={() => onSave(v)}
      >
        {l("Save", "保存")}
      </button>
    </div>
  );
}
async function mutate(body: unknown) {
  const res = await api<{ id: string | null }>(books, "POST", body);
  wake();
  location.hash = res.id ? link(res.id) : "#" + books;
}
function Catalog({ list }: { list: List }) {
  const [title, set] = useState(""),
    [desc, describe] = useState("");
  return (
    <>
      <div className="heading">
        <h1>{t("Experience Libraries")}</h1>
        <a href="#learning-jobs">{t("Learning Jobs")} →</a>
      </div>
      <section className="panel">
        <div className="grid two">
          <Text label={t("Name")} value={title} onChange={set} />
          <Text label={t("Description")} value={desc} onChange={describe} />
        </div>
        <div className="row">
          <button
            className="primary"
            disabled={!title.trim()}
            onClick={() => act(() => mutate({ op: "create", name: title, description: desc }))}
          >
            {l("Create library", "创建经验库")}
          </button>
          <label>
            {l("Import Lab or product JSON", "导入 Lab 或正式格式 JSON")}{" "}
            <input
              type="file"
              accept=".json"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file)
                  act(async () =>
                    mutate({
                      op: "import",
                      file: JSON.parse(await file.text()),
                      name: title || file.name.slice(0, 110),
                    }),
                  );
              }}
            />
          </label>
        </div>
      </section>
      {[false, true].map((f) => (
        <section className="panel" key={String(f)}>
          <h2>{f ? l("Frozen snapshots", "冻结快照") : l("Editable libraries", "可编辑经验库")}</h2>
          <Table
            heads={[
              t("Name"),
              l("Enabled / all", "启用 / 全部"),
              l("Trained / contributed", "训练局 / 贡献局"),
              l("Runs", "实验次数"),
              t("Version"),
              l("Updated", "更新时间"),
            ]}
            rows={list
              .filter((b) => (b.id !== b.library) === f)
              .map((b) => [
                <a href={link(b.id)}>
                  {b.name}
                  <small>{b.description}</small>
                </a>,
                b.enabled + " / " + b.total,
                (b.unknown ? "≥ " : "") + b.games + " / " + b.contributed,
                b.uses,
                "v" + b.revision,
                date(b.updated),
              ])}
          />
        </section>
      ))}
    </>
  );
}
function diff(left: Entry[], right: Entry[]) {
  const map = new Map(left.map((e) => [e.id, e])),
    after = new Map(right.map((e) => [e.id, e]));
  return [...new Set([...map.keys(), ...after.keys()])].flatMap((id) =>
    JSON.stringify(map.get(id)) === JSON.stringify(after.get(id))
      ? []
      : [{ id, before: map.get(id), after: after.get(id) }],
  );
}
function Book({ id, data, list }: { id: string; data: Data; list: List }) {
  const { value: b, status } = useApi<ReturnType<Libraries["detail"]>>(books + "/" + id);
  const [compare, setCompare] = useState(""),
    [revision, setRevision] = useState(""),
    [filters, filter] = useState<Record<string, string>>({}),
    [query, search] = useState("");
  const other = useApi<Contents>(
    compare
      ? books + "/" + compare
      : revision
        ? books + "/" + b?.library + "/history?revision=" + revision
        : undefined,
  );
  if (!b) return status;
  const { snapshot: s } = b,
    editable = id === b.library;
  function change(op: string, args: object = {}) {
    act(() => mutate({ op, id, ...(op === "copy" ? {} : { revision: s.revision }), ...args }));
  }
  function download(product: boolean) {
    act(async () => {
      const file = await api(books + "/" + id + "/export?product=" + Number(product));
      const a = document.createElement("a");
      a.href = URL.createObjectURL(new Blob([JSON.stringify(file, null, 2)], { type: "application/json" }));
      a.download = (product ? "product" : "lab") + "-" + id + ".json";
      a.click();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }
  const fields = {
    category: data.experience.scopes,
    actions: data.experience.actions,
    tags: data.experience.tags,
    source: ["AI", "USER"],
    mode: ["AUTO", "REQUIRED", "DISABLED"],
    locked: ["true", "false"],
  };
  const entries = s.entries.filter(
    (e) =>
      [
        e.title,
        e.content,
        e.situation,
        ...b.sources.filter((x) => x.entries.includes(e.id)).map((x) => x.model),
      ]
        .join(" ")
        .toLowerCase()
        .includes(query.toLowerCase()) &&
      Object.entries(filters).every(([k, v]) => {
        const x = e[k as keyof typeof fields];
        return !v || (Array.isArray(x) ? x.some((a) => a === v) : String(x) === v);
      }),
  );
  return (
    <>
      <div className="heading">
        <a href={"#" + books}>← {t("Experience Libraries")}</a>
        <a href="#game-library">{t("Generate Experience")} ↗</a>
      </div>
      <section className="panel">
        <h1>
          {b.name}{" "}
          <small>
            v{s.revision} · {editable ? l("Editable", "可编辑") : l("Frozen", "已冻结")}
          </small>
        </h1>
        <p>{b.description}</p>
        <div className="row">
          {editable && (
            <>
              <button
                className="primary"
                onClick={() => {
                  const name = prompt(
                    l("Snapshot name", "快照名称"),
                    "E" + new Set(b.sources.filter((x) => !x.pending).map((x) => x.archive)).size,
                  );
                  if (name) change("snapshot", { name });
                }}
              >
                {l("Freeze snapshot", "创建快照")}
              </button>
              <button
                onClick={() => {
                  const name = prompt(t("Name"), b.name);
                  if (name) {
                    const description = prompt(t("Description"), b.description);
                    if (description !== null) change("rename", { name, description });
                  }
                }}
              >
                {l("Rename / describe", "修改名称与描述")}
              </button>
            </>
          )}
          <button
            onClick={() => {
              const name = prompt(t("Name"), b.name + " · " + l("Copy", "副本"));
              if (name) change("copy", { name });
            }}
          >
            {l("Copy to library", "复制为新库")}
          </button>
          <button onClick={() => download(false)}>{l("Export Lab JSON", "导出 Lab JSON")}</button>
          <button onClick={() => download(true)}>{l("Product JSON", "正式兼容 JSON")}</button>
          {editable && (
            <button
              onClick={() => {
                if (
                  confirm(
                    l(
                      "Delete editable library and history? Frozen snapshots remain.",
                      "删除可编辑库和修改历史？已冻结快照仍保留。",
                    ),
                  )
                )
                  change("delete", { confirm: true });
              }}
            >
              {t("Delete")}
            </button>
          )}
        </div>
        <details>
          <summary>
            {l("Provenance and content hash", "来源与内容哈希")} ·{" "}
            {new Set(b.sources.filter((x) => !x.pending).map((x) => x.archive)).size} {l("games", "局")}
          </summary>
          <code>{b.hash}</code>
          <p>
            {b.id} · {b.library} · {date(b.updated)}
          </p>
          {b.unknown && <p>{l("Some training sources are unknown.", "部分训练来源未知。")}</p>}
          {b.sources.map((x) => (
            <p key={x.job + x.archive}>
              {b.missing.includes(x.archive) ? l("Deleted game", "来源已删除") : source(x.archive)}{" "}
              {x.pending && l("(in review)", "（审核中）")} {x.model} · {x.mode} · Run {x.run} ·{" "}
              <a href={"#learning-jobs/" + x.job}>{x.job.slice(0, 8)}</a>
            </p>
          ))}
        </details>
        <div className="grid two">
          <Select
            label={l("Compare library or snapshot", "比较库或快照")}
            value={compare}
            onChange={(x) => {
              setCompare(x);
              setRevision("");
            }}
          >
            <option value="">—</option>
            {bookChoices(list)}
          </Select>
          <Select
            label={l("Revision history", "修改历史")}
            value={revision}
            onChange={(x) => {
              setRevision(x);
              setCompare("");
            }}
          >
            <option value="">—</option>
            {b.versions.map((v) => (
              <option key={v.revision} value={v.revision}>
                v{v.revision} · {v.reason} · {date(v.time)}
              </option>
            ))}
          </Select>
        </div>
        {other.value && <Json value={diff(other.value.snapshot.entries, s.entries)} />}
      </section>
      <section className="panel">
        <div className="bar">
          <h2>
            {l("Entries", "条目")} · {entries.length} / {s.entries.length}
          </h2>
          {editable && (
            <details key={s.revision}>
              <summary>+ {l("New entry", "手写经验")}</summary>
              <StrategyForm data={data} onSave={(value) => change("entry", { value, language })} />
            </details>
          )}
        </div>
        <Text
          label={l("Search title, text, situation, model", "搜索标题、正文、情境、模型")}
          value={query}
          onChange={search}
        />
        <div className="xpGrid">
          {Object.entries(fields).map(([k, x], i) => (
            <Select
              key={k}
              label={l(k, ["角色或阵营", "动作", "标签", "来源", "状态", "锁定"][i]!)}
              value={filters[k] ?? ""}
              onChange={(v) => filter({ ...filters, [k]: v })}
            >
              <option value="">{l("All", "全部")}</option>
              {choices(x)}
            </Select>
          ))}
        </div>
        {entries.map((e) => (
          <article className="xpItem" key={e.id + e.version}>
            <div className="bar">
              <strong>{e.title}</strong>
              <span className="badge">
                {label(e.category)} · {label(e.source)} · {label(e.mode)} {e.locked ? "🔒" : ""}
              </span>
            </div>
            <p>{e.content}</p>
            <small>
              {e.situation} · {e.actions.map(label).join(" / ")} · {e.tags.map(label).join(" + ")} ·{" "}
              {l("Weight", "权重")} {e.weight}
            </small>
            <div className="row">
              <details>
                <summary>{l("Evidence & sources", "证据与来源")}</summary>
                {b.sources.filter((x) => x.entries.includes(e.id)).map((x) => source(x.archive))}
                <Json value={e} />
              </details>
              {editable && (
                <>
                  <Select
                    label={t("Status")}
                    value={e.mode}
                    onChange={(mode) => change("entry", { entryId: e.id, mode })}
                  >
                    {choices(fields.mode)}
                  </Select>
                  <button onClick={() => change("entry", { entryId: e.id, locked: !e.locked })}>
                    {e.locked ? l("Unlock", "解锁") : l("Lock", "锁定")}
                  </button>
                  <button
                    onClick={() => {
                      if (confirm(l("Delete entry?", "删除这条经验？")))
                        change("remove", { entryId: e.id, confirm: true });
                    }}
                  >
                    {t("Delete")}
                  </button>
                </>
              )}
            </div>
            {editable && (
              <>
                <details>
                  <summary>{l("Edit strategy", "编辑经验")}</summary>
                  <StrategyForm
                    initial={e}
                    data={data}
                    onSave={(value) => change("entry", { entryId: e.id, value, language })}
                  />
                </details>
                {b.similar[e.id]?.map((removeId) => (
                  <button
                    key={removeId}
                    onClick={() => {
                      if (
                        confirm(
                          l("Keep this entry and merge the similar entry?", "保留当前条目并合并相似条目？"),
                        )
                      )
                        change("merge", { entryId: e.id, removeId });
                    }}
                  >
                    {l("Merge duplicate", "合并相似项")} · {s.entries.find((x) => x.id === removeId)?.title}
                  </button>
                ))}
              </>
            )}
          </article>
        ))}
      </section>
    </>
  );
}
export function Books({ id, data }: Props) {
  const { value, status } = useBooks();
  return value ? (
    <div className="xp">{id ? <Book id={id} data={data} list={value} /> : <Catalog list={value} />}</div>
  ) : (
    status
  );
}
export function generate(selection: Selection) {
  sessionStorage.setItem("lab.learning.selection", JSON.stringify(selection));
  location.hash = "#learning-jobs/new";
}
export function LearningLinks({ jobs: rows, archive }: { jobs?: JobList; archive?: string }) {
  const { value } = useApi<JobList>(archive ? jobs + "?archive=" + archive : undefined);
  const items = rows ?? value ?? [];
  return (
    <span>
      {l("Learning jobs", "学习次数")} {items.filter((x) => x.learned).length}{" "}
      {items.map((x) => (
        <a key={x.id} href={"#learning-jobs/" + x.id}>
          {x.model} · {x.mode} → {x.name} ({label(x.status)}){" "}
        </a>
      ))}
    </span>
  );
}
export { act, source, StrategyForm };
export type { Preview, Props };
