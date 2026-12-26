import { t, label, language, name, l } from "./i18n";
import { useState } from "react";
import type { Category, Harness, Model, Preset, Presets } from "../core/presets";
import {
  api,
  Check,
  copy,
  errorText,
  Json,
  kinds,
  labels,
  Metadata,
  ModelDetails,
  Num,
  save,
  Select,
  singular,
  Status,
  Text,
  type Actions,
  type Data,
} from "./shared";

function HarnessEditor({ h, change }: { h: Harness; change: (h: Harness) => void }) {
  const { context, memory } = h;
  const history = context.history;
  function setHistory(p: Partial<typeof history>) {
    change({ ...h, context: { ...context, history: { ...history, ...p } } });
  }
  function setMemory(p: Partial<typeof memory>) {
    change({ ...h, memory: { ...memory, ...p } });
  }
  return (
    <>
      <div className="row">
        <Check
          label={t("Persona")}
          value={context.includePersona}
          onChange={(includePersona) => change({ ...h, context: { ...context, includePersona } })}
        />
        <Check
          label={t("Perspective")}
          value={context.includePerspective}
          onChange={(includePerspective) => change({ ...h, context: { ...context, includePerspective } })}
        />
      </div>
      <div className="grid two">
        <Select
          label={t("History")}
          value={history.strategy}
          onChange={(v) => setHistory({ strategy: v as typeof history.strategy })}
        >
          {["full", "sliding_window", "structured", "hybrid"].map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </Select>
        <Num
          label={t("History window")}
          value={history.windowSize}
          onChange={(windowSize) => setHistory({ windowSize })}
        />
        <Num
          label={t("Max excerpt chars")}
          value={history.maxExcerptChars}
          onChange={(maxExcerptChars) => setHistory({ maxExcerptChars })}
        />
        <Num
          label={t("Max compressed chars")}
          value={history.maxCompressedChars}
          onChange={(maxCompressedChars) => setHistory({ maxCompressedChars })}
        />
        <Select
          label={t("Memory")}
          value={memory.strategy}
          onChange={(v) => setMemory({ strategy: v as typeof memory.strategy })}
        >
          {["none", "sliding_window", "structured", "hybrid"].map((s) => (
            <option key={s} value={s}>
              {label(s)}
            </option>
          ))}
        </Select>
        <Select
          label={t("Reflection")}
          value={memory.reflection ?? "none"}
          onChange={(v) => setMemory({ reflection: v as typeof memory.reflection })}
        >
          <option value="none">{t("none")}</option>
          <option value="social_v1">{t("social_v1")}</option>
        </Select>
        <Num
          label={t("Memory window")}
          value={memory.windowSize}
          onChange={(windowSize) => setMemory({ windowSize })}
        />
        <Num
          label={t("Max recent chars")}
          value={memory.maxRecentChars}
          onChange={(maxRecentChars) => setMemory({ maxRecentChars })}
        />
        <Num
          label={t("Max belief chars")}
          value={memory.maxBeliefChars}
          onChange={(maxBeliefChars) => setMemory({ maxBeliefChars })}
        />
        <Num
          label={t("Max memory chars")}
          value={memory.maxMemoryChars}
          onChange={(maxMemoryChars) => setMemory({ maxMemoryChars })}
        />
      </div>
      <small>{t("Cross-game experience use and learning are disabled.")}</small>
    </>
  );
}

function Editor({ item, data, change }: { item: Preset; data: Data; change: (p: Preset) => void }) {
  if ("memory" in item) return <HarnessEditor h={item} change={change} />;
  if ("model" in item) {
    function patch(p: Partial<Model>) {
      change({ ...(item as Model), ...p });
    }
    return (
      <div className="grid two">
        <Select
          label={t("Provider profile")}
          value={item.providerProfileId}
          onChange={() => patch({ providerProfileId: "qwen-plan" })}
        >
          <option value="qwen-plan">Qwen Plan</option>
        </Select>
        <Text label={t("Model ID")} value={item.model} onChange={(model) => patch({ model })} />
        <Num
          label={t("Temperature")}
          value={item.temperature}
          min={0}
          step={0.1}
          optional
          onChange={(v) => patch({ temperature: Number.isNaN(v) ? null : v })}
        />
        <Num
          label={t("Max tokens")}
          value={item.maxTokens}
          optional
          onChange={(v) => patch({ maxTokens: Number.isNaN(v) ? null : v })}
        />
        <Num label={t("Timeout (ms)")} value={item.timeoutMs} onChange={(timeoutMs) => patch({ timeoutMs })} />
        <Num
          label={t("Max retries")}
          value={item.maxRetries}
          min={0}
          onChange={(maxRetries) => patch({ maxRetries })}
        />
        <small className="wide">{t("Leave temperature or token limit empty to use provider defaults.")}</small>
        {item.providerProfileId === "qwen-plan" && (
          <>
            <Check
              label={t("Deep thinking")}
              value={item.enableThinking ?? false}
              onChange={(enableThinking) => patch({
                enableThinking,
                ...(enableThinking && item.thinkingBudget === undefined && { thinkingBudget: 1024 }),
              })}
            />
            <Num
              label={t("Thinking budget (tokens)")}
              value={item.thinkingBudget ?? null}
              disabled={!item.enableThinking}
              max={262144}
              optional
              onChange={(v) => patch({ thinkingBudget: Number.isNaN(v) ? null : v })}
            />
            <small className="wide">{t("Leave the thinking budget empty to use the provider default.")}</small>
          </>
        )}
      </div>
    );
  }
  if ("modules" in item)
    return (
      <>
        {(["gamePerformance", "reliability", "efficiency"] as const).map((key, i) => (
          <div key={key}>
            <Check
              value={item.modules[key]}
              label={[t("Game Performance"), t("Reliability"), t("Efficiency")][i]!}
              onChange={(v) => change({ ...item, modules: { ...item.modules, [key]: v } })}
            />
            <small>
              {data.metrics
                .filter((m) => m[2] === key)
                .map((m) => m[0] + " " + data.metricDefinitions.find((d) => d.id === m[0])!.name[language])
                .join(" · ")}
            </small>
          </div>
        ))}
      </>
    );
  if ("roles" in item) {
    const current = data.roleOptions.find((r) => r.playerCount === item.playerCount)!;
    return (
      <>
        <div className="grid two">
          <Select
            label={t("Players")}
            value={item.playerCount}
            onChange={(v) =>
              change({
                ...item,
                playerCount: Number(v),
                roles: data.roleOptions.find((r) => r.playerCount === Number(v))!.standard,
              })
            }
          >
            {data.roleOptions.map((r) => (
              <option key={r.playerCount}>{r.playerCount}</option>
            ))}
          </Select>
          <Select
            label={t("Language")}
            value={item.locale}
            onChange={(v) => change({ ...item, locale: v as "zh" | "en" })}
          >
            <option value="zh">{t("Chinese")}</option>
            <option value="en">{t("English")}</option>
          </Select>
        </div>
        <Select
          label={t("Role configuration")}
          value={item.roles.join(",")}
          onChange={(v) => change({ ...item, roles: v.split(",") as typeof item.roles })}
        >
          {current.options.map((roles) => (
            <option key={roles.join()} value={roles.join()}>
              {roles
                .filter((r) => ["MORDRED", "OBERON", "MINION"].includes(r))
                .map(label)
                .join(", ") || t("Fixed roles")}
            </option>
          ))}
        </Select>
        <small>{item.roles.map(label).join(" · ")}</small>
        <Num
          label={t("Rejection limit")}
          value={item.maxRejects}
          onChange={(maxRejects) => change({ ...item, maxRejects })}
        />
        <Check
          label={t("Force pass on last attempt")}
          value={item.forcePassOnLastAttempt}
          onChange={(forcePassOnLastAttempt) => change({ ...item, forcePassOnLastAttempt })}
        />
        <small>{t("All AI · Seeded roles, catalog personas and initial leader")}</small>
      </>
    );
  }
  return null;
}

function download(p: Preset) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(new Blob([JSON.stringify(p, null, 2)], { type: "application/json" }));
  link.download = p.id + ".json";
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

export function LibraryPage({ data, refresh, open, notify, models }: Actions & { models?: boolean }) {
  const [kind, setKind] = useState<Category>(models ? "models" : "harnesses");
  const items: Preset[] = data.catalog[kind];
  const [id, select] = useState("");
  const current = items.find((p) => p.id === id) ?? items[0]!;
  const owned = Object.hasOwn(data.modified, current.id);
  const [draft, setDraft] = useState<Preset>();
  const [editing, setEditing] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  function reset(id = "") {
    select(id);
    setDraft(undefined);
    setError("");
  }
  function begin(type: "new" | "copy" | "edit") {
    const blank = type === "new";
    let item = type === "edit" ? structuredClone(current) : copy(blank ? items[0]! : current, blank);
    if ("experimentMode" in item) return open(item);
    if ("model" in item && item.providerProfileId === "mock") {
      item = {
        ...item,
        name: "",
        description: "",
        providerProfileId: "qwen-plan",
        enableThinking: false,
        model: "",
        temperature: 0.8,
        maxRetries: 2,
      };
    }
    setEditing(type === "edit");
    setError("");
    setDraft(item);
  }
  async function persist(input: unknown, update: boolean, importing = false) {
    setBusy(true);
    try {
      const saved = importing
        ? await api<Preset>("import/" + kind, "POST", input)
        : await save(kind, input as Presets[typeof kind], update);
      await refresh();
      reset(saved.id);
      notify(t("Preset saved"));
    } catch (e) {
      setError(errorText(e));
    } finally {
      setBusy(false);
    }
  }
  async function remove() {
    if (!confirm(t("Delete") + " " + current.name + "?")) return;
    try {
      await api("presets/" + kind + "/" + current.id, "DELETE", { version: current.version });
      await refresh();
      reset();
      notify(t("Preset deleted"));
    } catch (e) {
      setError(errorText(e));
    }
  }
  async function importFile(file: File) {
    if (file.size > 65536) return setError(t("JSON files must be at most 64 KiB."));
    try {
      await persist(JSON.parse(await file.text()), false, true);
    } catch {
      setError(t("Invalid JSON file."));
    }
  }
  return (
    <>
      <div className="heading">
        <h1>{models ? t("Models & Providers") : t("Presets")}</h1>
      </div>
      {models ? (
        <section className="panel">
          <h2>{t("Provider status")}</h2>
          {data.providers.map((p) => (
            <div key={p.id} className="provider">
              <strong>{p.name}</strong>
              <Status provider={p} />
              <span>
                {data.catalog.models.filter((m) => m.providerProfileId === p.id).length} {t("models")}
              </span>
              <small>
                {p.provider === "mock"
                  ? t("No credentials required")
                  : (p.keyConfigured ? t("Key configured") : t("Key missing")) +
                    " · " +
                    (p.addressConfigured ? t("Address configured") : t("Address missing or invalid"))}
              </small>
            </div>
          ))}
          <p>
            {t("Remote connectivity has not been tested. Configure credentials locally and restart Lab.")}{" "}
            {l(
              "Use only lab/.env.local. Launch requires separate payment approval.",
              "仅使用 lab/.env.local。启动时需独立授权付费。",
            )}
          </p>
        </section>
      ) : (
        <div className="tabs">
          {kinds.map((k) => (
            <button
              key={k}
              aria-pressed={k === kind}
              onClick={() => {
                reset();
                setKind(k);
              }}
            >
              {label(labels[k])} · {data.catalog[k].length}
            </button>
          ))}
        </div>
      )}
      <div className="bar libraryHead">
        <h2>{models ? t("Model management") : label(labels[kind])}</h2>
        <div className="row">
          <label className="button">
            {t("Import JSON")}
            <input
              type="file"
              accept=".json,application/json"
              className="file"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void importFile(f);
                e.target.value = "";
              }}
            />
          </label>
          <button className="primary" onClick={() => begin("new")}>
            + {t("New")} {label(singular[kind])}
          </button>
        </div>
      </div>
      <div className="library">
        <section className="panel list">
          {items.map((p) => (
            <button
              key={p.id}
              className="entry"
              aria-pressed={p.id === current.id && !draft}
              onClick={() => reset(p.id)}
            >
              <span>
                {name(p)}
                <small>{"model" in p ? p.model : p.id}</small>
              </span>
              <small>
                {Object.hasOwn(data.modified, p.id) ? t("User") : t("Built-in")} · v{p.version}
              </small>
            </button>
          ))}
        </section>
        <section className="panel grid">
          {error && <div role="alert">{error}</div>}
          {draft ? (
            <>
              <h2>
                {editing ? t("Edit") : t("New")} {label(singular[kind])}
              </h2>
              <Metadata item={draft} editing={editing} update={(v) => setDraft({ ...draft, ...v })} />
              <Editor item={draft} data={data} change={setDraft} />
              <div className="row end">
                <button onClick={() => reset(current.id)}>{t("Cancel")}</button>
                <button className="primary" disabled={busy} onClick={() => void persist(draft, editing)}>
                  {t("Save Preset")}
                </button>
              </div>
            </>
          ) : (
            <>
              <div className="bar">
                <h2>{name(current)}</h2>
                <span className="badge">
                  {owned ? t("User") : t("Read-only")} · v{current.version}
                </span>
              </div>
              <code>{current.id}</code>
              <p>{owned ? current.description : label(current.description)}</p>
              {"model" in current && <ModelDetails model={current} />}
              {"modules" in current && (
                <p>
                  {data.metrics
                    .filter((m) => current.modules[m[2]])
                    .map((m) => m[0] + " " + data.metricDefinitions.find((d) => d.id === m[0])!.name[language])
                    .join(" · ") || t("All modules off")}
                </p>
              )}
              <div className="row">
                {"experimentMode" in current && (
                  <button className="primary" onClick={() => open(current)}>
                    {t("Open in Setup")}
                  </button>
                )}
                <button onClick={() => begin("copy")}>{t("Copy")}</button>
                {owned && <button onClick={() => begin("edit")}>{t("Edit")}</button>}
                <button onClick={() => download(current)}>{t("Export JSON")}</button>
                {owned && (
                  <button className="danger" onClick={remove}>
                    {t("Delete")}
                  </button>
                )}
              </div>
              <Json value={current} />
            </>
          )}
        </section>
      </div>
    </>
  );
}
