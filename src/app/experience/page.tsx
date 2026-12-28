"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { BookOpen, LockKeyhole, Plus, Shield, Swords } from "lucide-react";
import { useOptionalAuthSession } from "@/components/account/AuthGate";
import { RoleArtwork } from "@/components/table/RoleArtwork";
import { useLocale, useMessages } from "@/i18n/useMessages";
import { ROLE_TEXT } from "@/i18n/roles";
import {
  actions,
  categories,
  chars,
  enabled,
  states,
  tags,
  type Category,
  type Entry,
  type ExperienceSnapshot,
  type Strategy,
} from "@/lib/ai/harness/experience/model";
import type { capacityIssue } from "@/lib/ai/harness/experience/selection";

const field = "ui-input w-full min-w-0 rounded-lg border border-ink-line px-3 py-2 text-sm";
const chip =
  "rounded-md border border-ink-line px-2.5 py-2 text-sm text-muted hover:text-vellum aria-pressed:border-brass aria-pressed:bg-brass-soft aria-pressed:text-brass";
type Draft = { id?: string; revision: number; strategy: Strategy; locked: boolean; mode: Entry["mode"] };
type Problem = { code: string; details?: ReturnType<typeof capacityIssue> };

export default function ExperiencePage() {
  const session = useOptionalAuthSession();
  return session ? <Library key={session.user.id} /> : null;
}
function Library() {
  const msg = useMessages(),
    m = msg.experience,
    locale = useLocale();
  const label = (key: Category) =>
    key === "GENERAL" || key === "GOOD" || key === "EVIL" ? m[key] : ROLE_TEXT[locale][key].label;
  const [library, setLibrary] = useState<ExperienceSnapshot>();
  const [key, setKey] = useState<Category>("GENERAL");
  const [selected, select] = useState<string>();
  const [draft, setDraft] = useState<Draft>();
  const [filters, filter] = useState({ action: "", source: "", mode: "", protection: "" });
  const [problem, setProblem] = useState<Problem>();
  const [busy, setBusy] = useState(false);
  const [refresh, reload] = useState(0);
  const editing = !!draft;
  useEffect(() => {
    window.scrollTo({ top: 0, behavior: "instant" });
  }, [selected, editing, problem]);
  useEffect(() => {
    let active = true,
      initial = true;
    const load = async () => {
      try {
        const response = await fetch("/api/experience", { cache: "no-store" });
        if (!response.ok) throw Error();
        const data: ExperienceSnapshot = await response.json();
        if (!active) return;
        setLibrary((old) => (old && old.revision > data.revision ? old : data));
        if (initial && !refresh) {
          initial = false;
          const id = new URLSearchParams(location.search).get("id");
          const target = data.entries.find((e) => e.id === id);
          if (target) {
            setKey(target.category);
            select(target.id);
          }
        }
      } catch {
        if (active) setProblem({ code: "error" });
      }
    };
    void load();
    window.addEventListener("focus", load);
    return () => {
      active = false;
      window.removeEventListener("focus", load);
    };
  }, [refresh]);
  const entries = library?.entries ?? [];
  const group = entries.filter((e) => e.category === key);
  const visible = group
    .filter(
      (e) =>
        (!filters.action || e.actions.some((k) => k === filters.action)) &&
        (!filters.source || filters.source === e.source) &&
        (!filters.mode || filters.mode === e.mode) &&
        (!filters.protection || filters.protection === (e.locked ? "locked" : "open")),
    )
    .sort((a, b) => b.updatedAt.localeCompare(a.updatedAt));
  const current = entries.find((e) => e.id === selected) ?? visible[0];
  function edit(e?: Entry) {
    const {
      title,
      content,
      situation,
      actions: types,
      tags: conditions,
      category,
    } = e ?? { title: "", content: "", situation: "", actions: [...actions], tags: [], category: key };
    setDraft({
      id: e?.id,
      revision: library!.revision,
      locked: true,
      mode: e?.mode ?? "AUTO",
      strategy: { title, content, situation, actions: types, tags: conditions, category },
    });
    setProblem(undefined);
  }
  async function change(path: string, method: string, payload: object) {
    if (!library || busy) return;
    setBusy(true);
    try {
      const r = await fetch("/api/experience" + path, {
        method,
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: library.revision, ...payload }),
      });
      const data = await r.json();
      if (!r.ok) {
        setProblem(data);
        return;
      }
      setLibrary(data.library);
      filter({ action: "", source: "", mode: "", protection: "" });
      setDraft(undefined);
      setProblem(undefined);
      select(method === "DELETE" ? undefined : data.id);
      if (draft) setKey(draft.strategy.category);
    } catch {
      setProblem({ code: "error" });
    } finally {
      setBusy(false);
    }
  }
  function remove(target: Entry | Category | null) {
    const one = typeof target === "object" && target !== null;
    const affected = one ? [target] : entries.filter((e) => !target || e.category === target);
    const locked = affected.filter((e) => e.locked).length;
    const title = one ? target.title : target ? label(target) : m.all;
    if (!confirm([m.confirm, title + " · " + affected.length, m.locked + " · " + locked].join("\n"))) return;
    if (locked && !confirm(m.protected)) return;
    if (one) void change("/" + target.id, "DELETE", { confirm: true });
    else void change("/reset", "POST", { category: target, includeLocked: !!locked, confirm: true });
  }
  const error = problem && (
    <div role="alert" className="ui-panel p-4 text-sm text-mordred">
      {problem.code === "CONFLICT"
        ? m.CONFLICT
        : problem.code === "INVALID"
          ? m.INVALID
          : problem.code === "FULL"
            ? m.FULL
            : problem.code === "REQUIRED_LIMIT"
              ? m.REQUIRED_LIMIT
              : m.error}
      {problem.details?.key && problem.code === "REQUIRED_LIMIT" && (
        <p>
          {label(problem.details.key)} · {m.remaining} {problem.details.remaining} / {problem.details.space}
        </p>
      )}
      <button
        className="ui-button ml-3"
        onClick={() => {
          reload((n) => n + 1);
          setProblem(undefined);
        }}
      >
        {m.reload}
      </button>
    </div>
  );
  if (!library) return <main className="mx-auto p-8">{error ?? m.loading}</main>;
  const content = draft?.strategy;
  function update(patch: Partial<Strategy>) {
    if (draft) setDraft({ ...draft, strategy: { ...draft.strategy, ...patch } });
  }
  const details = !!draft || !!selected;
  return (
    <main className="mx-auto w-full max-w-7xl space-y-5 px-4 py-6 text-vellum sm:px-7">
      <header className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h1 className="font-display text-2xl text-brass">
            {m.title}{" "}
            <small className="tabular ml-2 font-sans text-sm text-muted">
              {entries.length} / {enabled.capacity * categories.length}
            </small>
          </h1>
          <p className="mt-1 text-sm text-muted">{m.intro}</p>
        </div>
        <Link href="/reviews" className="ui-button"><BookOpen size={17} />{m.learnHistory}</Link>
        <button className="ui-button ui-button-primary" disabled={busy || !!draft} onClick={() => edit()}>
          <Plus size={17} />
          {m.teach}
        </button>
      </header>
      {error}
      <div className="grid items-start gap-4 lg:grid-cols-[13rem_minmax(16rem,1fr)_minmax(21rem,1.35fr)]">
        <nav
          aria-label={m.category}
          className={(details ? "hidden " : "flex ") + "gap-1 overflow-auto pb-2 lg:flex lg:flex-col"}
        >
          {categories.map((k, i) => (
            <div key={k}>
              {(i === 1 || i === 3) && (
                <p className="my-2 hidden border-t border-ink-line px-2 pt-3 text-xs text-muted lg:block">
                  {i === 1 ? m.teams : m.roles}
                </p>
              )}
              <button
                disabled={!!draft}
                aria-pressed={key === k}
                className={chip + " flex w-full items-center gap-2 whitespace-nowrap text-left"}
                onClick={() => {
                  setKey(k);
                  select(undefined);
                }}
              >
                {k === "GENERAL" ? (
                  <BookOpen size={20} />
                ) : k === "GOOD" ? (
                  <Shield className="text-loyal" size={20} />
                ) : k === "EVIL" ? (
                  <Swords className="text-mordred" size={20} />
                ) : (
                  <RoleArtwork role={k} className="size-8 rounded-full" />
                )}
                {label(k)}
                <small className="tabular ml-auto">{entries.filter((e) => e.category === k).length}</small>
              </button>
            </div>
          ))}
        </nav>
        <section className={(details ? "hidden " : "") + "min-w-0 space-y-4 lg:block"}>
          <h2 className="font-display text-xl">
            {label(key)}{" "}
            <small className="text-sm text-muted">
              {group.length} / {enabled.capacity}
            </small>
          </h2>
          <div className="grid grid-cols-2 gap-2">
            {(["action", "source", "mode", "protection"] as const).map((f) => (
              <select
                key={f}
                aria-label={m[f]}
                disabled={!!draft}
                className={field}
                value={filters[f]}
                onChange={(ev) => {
                  filter({ ...filters, [f]: ev.target.value });
                  select(undefined);
                }}
              >
                <option value="">{m[f]}</option>
                {f === "action"
                  ? actions.map((k) => (
                      <option key={k} value={k}>
                        {msg.gameOver.kind[k]}
                      </option>
                    ))
                  : (f === "source"
                      ? (["USER", "AI"] as const)
                      : f === "mode"
                        ? states
                        : (["locked", "open"] as const)
                    ).map((k) => (
                      <option key={k} value={k}>
                        {m[k]}
                      </option>
                    ))}
              </select>
            ))}
          </div>
          <div className="divide-y divide-ink-line lg:max-h-[62vh] lg:overflow-auto">
            {!visible.length && (
              <p className="py-8 text-sm leading-6 text-muted">{group.length ? m.none : m.empty}</p>
            )}
            {visible.map((e) => (
              <button
                key={e.id}
                disabled={!!draft}
                aria-pressed={current === e}
                className="block w-full break-words rounded-lg p-4 text-left hover:bg-ink-highlight aria-pressed:bg-ink-raised aria-pressed:shadow-[inset_3px_0_var(--color-brass)]"
                onClick={() => select(e.id)}
              >
                <span className="font-display text-base text-brass">{e.title}</span>
                <span className="my-1 block line-clamp-2 text-sm">{e.content}</span>
                <span className="flex items-center gap-2 text-xs text-muted">
                  {e.locked && <LockKeyhole size={13} />}
                  {m[e.mode]} · {m[e.source]}
                </span>
              </button>
            ))}
          </div>
          <div className="flex flex-wrap gap-3 text-sm text-muted">
            <button disabled={!group.length || busy || !!draft} onClick={() => remove(key)}>
              {m.reset}
            </button>
            <button disabled={!entries.length || busy || !!draft} onClick={() => remove(null)}>
              {m.all}
            </button>
          </div>
        </section>
        <section
          className={(details ? "" : "hidden ") + "ui-panel min-w-0 space-y-4 break-words p-5 lg:block"}
        >
          {draft && content ? (
            <form
              className="space-y-4 text-sm"
              onSubmit={(event) => {
                event.preventDefault();
                const { id, ...rest } = draft;
                void change(id ? "/" + id : "", id ? "PATCH" : "POST", { ...rest, language: locale });
              }}
            >
              <p className="text-muted">{m.hint}</p>
              <label className="block">
                {m.category}
                <select
                  className={field}
                  value={content.category}
                  onChange={(ev) => update({ category: ev.target.value as Category })}
                >
                  {categories.map((k) => (
                    <option key={k} value={k}>
                      {label(k)}
                    </option>
                  ))}
                </select>
              </label>
              {(["title", "content", "situation"] as const).map((k) => {
                const limit = { title: 60, content: 320, situation: 160 }[k];
                return (
                  <label className="block" key={k}>
                    {k === "title" ? m.name : k === "content" ? m.strategy : m.when}
                    <span className="tabular float-right text-xs text-muted">
                      {chars(content[k])} / {limit}
                    </span>
                    <textarea
                      className={field + " mt-1"}
                      required={k !== "situation"}
                      rows={k === "content" ? 4 : k === "title" ? 1 : 2}
                      value={content[k]}
                      onChange={(ev) =>
                        update({
                          [k]: Array.from(ev.target.value.replace(/[\r\n]/g, " "))
                            .slice(0, limit)
                            .join(""),
                        })
                      }
                    />
                  </label>
                );
              })}
              <fieldset>
                <legend>{m.action}</legend>
                <div className="mt-2 flex flex-wrap gap-1">
                  {actions.map((a) => (
                    <button
                      key={a}
                      type="button"
                      className={chip}
                      aria-pressed={content.actions.includes(a)}
                      onClick={() => update({ actions: toggle(content.actions, a) })}
                    >
                      {msg.gameOver.kind[a]}
                    </button>
                  ))}
                </div>
              </fieldset>
              <fieldset>
                <legend>{m.conditions}</legend>
                <div className="mt-2 flex flex-wrap gap-1">
                  {tags.map((t) => (
                    <button
                      key={t}
                      type="button"
                      className={chip}
                      aria-pressed={content.tags.includes(t)}
                      onClick={() => update({ tags: toggle(content.tags, t) })}
                    >
                      {m[t]}
                    </button>
                  ))}
                </div>
              </fieldset>
              <label className="block">
                {m.mode}
                <select
                  className={field}
                  value={draft.mode}
                  onChange={(ev) => setDraft({ ...draft, mode: ev.target.value as Entry["mode"] })}
                >
                  {states.map((s) => (
                    <option key={s} value={s}>
                      {m[s]}
                    </option>
                  ))}
                </select>
              </label>
              {draft.mode === "REQUIRED" && <p className="text-muted">{m.pin}</p>}
              <label className="flex items-center gap-2">
                <input
                  type="checkbox"
                  checked={draft.locked}
                  onChange={(e) => setDraft({ ...draft, locked: e.target.checked })}
                />
                {m.lock}
              </label>
              {draft.revision !== library.revision && (
                <p role="alert">
                  {m.CONFLICT}{" "}
                  <button
                    type="button"
                    className="ui-button"
                    onClick={() => setDraft({ ...draft, revision: library.revision })}
                  >
                    {m.reload}
                  </button>
                </p>
              )}
              <div className="flex gap-2">
                <button
                  className="ui-button ui-button-primary"
                  disabled={busy || !content.actions.length || draft.revision !== library.revision}
                >
                  {m.save}
                </button>
                <button
                  className="ui-button"
                  type="button"
                  onClick={() => {
                    setDraft(undefined);
                    setProblem(undefined);
                  }}
                >
                  {m.cancel}
                </button>
              </div>
            </form>
          ) : current ? (
            <>
              <button className="ui-button lg:hidden" onClick={() => select(undefined)}>
                ← {m.back}
              </button>
              <p className="text-xs text-muted">
                {m[current.source]} · {m[current.locked ? "locked" : "open"]} ·{" "}
                {current.language.toUpperCase()}
              </p>
              <h2 className="font-display text-xl text-brass">{current.title}</h2>
              <p className="leading-7">{current.content}</p>
              <p className="text-sm text-muted">
                {[
                  ...current.actions.map((k) => msg.gameOver.kind[k]),
                  ...current.tags.map((k) => m[k]),
                  current.situation,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
              <div className="flex flex-wrap gap-2">
                {states.map((mode) => (
                  <button
                    key={mode}
                    className={chip}
                    aria-pressed={mode === current.mode}
                    disabled={busy}
                    onClick={() => change("/" + current.id, "PATCH", { mode })}
                  >
                    {m[mode]}
                  </button>
                ))}
              </div>
              <p className="text-xs text-muted">{m.pin}</p>
              <dl className="grid grid-cols-3 gap-3 border-y border-ink-line py-4 text-center">
                {(["eligible", "injected", "used", "SUPPORTED", "COUNTEREXAMPLE", "UNKNOWN"] as const).map(
                  (k) => (
                    <div key={k}>
                      <dt className="text-xs text-muted">{m[k]}</dt>
                      <dd className="tabular mt-1">{current.stats[k]}</dd>
                    </div>
                  ),
                )}
              </dl>
              {!!current.feedback.length && (
                <details>
                  <summary className="cursor-pointer text-brass">{m.feedback}</summary>
                  {current.feedback.map((f, i) => (
                    <p key={i} className="mt-2 text-sm">
                      {f.date.slice(0, 10)} · {m[f.verdict]} {f.reason}
                    </p>
                  ))}
                </details>
              )}
              <p className="text-xs text-muted">
                {m.created} {current.createdAt.slice(0, 10)} · {m.revised} {current.updatedAt.slice(0, 10)} ·{" "}
                {m[current.updatedBy]}
              </p>
              <div className="flex flex-wrap gap-2">
                <button className="ui-button" onClick={() => edit(current)}>
                  {m.edit}
                </button>
                <button
                  className="ui-button"
                  disabled={busy}
                  onClick={() => change("/" + current.id, "PATCH", { locked: !current.locked })}
                >
                  {current.locked ? m.unlock : m.lock}
                </button>
                <button className="ui-button text-mordred" disabled={busy} onClick={() => remove(current)}>
                  {m.delete}
                </button>
              </div>
            </>
          ) : (
            <div className="py-10 text-center">
              <BookOpen size={40} className="mx-auto mb-5 text-brass" />
              <p className="text-sm text-muted">{m.hint}</p>
              <button className="ui-button mt-4 lg:hidden" onClick={() => select(undefined)}>
                {m.back}
              </button>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
function toggle<T>(list: T[], key: T) {
  return list.includes(key) ? list.filter((v) => v !== key) : [...list, key];
}
