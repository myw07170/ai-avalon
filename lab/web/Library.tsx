import {ExperienceEditor,Rates} from "./ExperienceSetup";
import {PromptEditor} from "./PromptEditor";
import { t, label, language, l } from "./i18n";
import { useEffect, useRef, useState } from "react";
import type { Category, Harness, Model, Preset } from "../core/presets";
import {
  api,
  Check,
  copy,
  errorText,
  Json,
  kinds,
  labels,
  Metadata,
  presetName,
  discardChanges,
  modeNames,
  thinkingSummary,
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
      <ExperienceEditor h={h} change={change}/>
      <PromptEditor h={h} change={change}/>
    </>
  );
}

function Editor({ item, data, change }: { item: Preset; data: Data; change: (p: Preset) => void }) {
  if ("memory" in item) return <HarnessEditor h={item} change={change} />;
  if ("model" in item) {
    if (item.providerProfileId === "mock") return <p>{t("Offline simulation · No API calls")}</p>;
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
        <Rates model={item} patch={patch}/>
        <Text label={t("Provider model ID")} value={item.model} onChange={(model) => patch({ model })} />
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
        <Num
          label={t("Timeout (ms)")}
          value={item.timeoutMs}
          onChange={(timeoutMs) => patch({ timeoutMs })}
        />
        <Num
          label={t("Max retries")}
          value={item.maxRetries}
          min={0}
          onChange={(maxRetries) => patch({ maxRetries })}
        />
        <small className="wide">
          {t("Leave temperature or token limit empty to use provider defaults.")}
        </small>
        {item.providerProfileId === "qwen-plan" && (
          <>
            <Check
              label={t("Deep thinking")}
              value={item.enableThinking ?? false}
              onChange={(enableThinking) =>
                patch({
                  enableThinking,
                  ...(enableThinking && item.thinkingBudget === undefined && { thinkingBudget: 1024 }),
                })
              }
            />
            <Num
              label={t("Thinking budget (tokens)")}
              value={item.thinkingBudget ?? null}
              disabled={!item.enableThinking}
              max={262144}
              optional
              onChange={(v) => patch({ thinkingBudget: Number.isNaN(v) ? null : v })}
            />
            <small className="wide">
              {t("Leave the thinking budget empty to use the provider default.")}
            </small>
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

export type ComponentKind = Exclude<Category, "experiments">;
export type EditRequest = { kind: ComponentKind; source?: Preset; editing?: boolean };

function initialPreset({ kind, source, editing }: EditRequest, data: Data): Preset {
  if (source && editing) return structuredClone(source);
  const item = copy(source ?? data.catalog[kind][0]!, !source);
  if (!source && "model" in item && item.providerProfileId === "mock") {
    return {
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
  return item;
}

export function PresetDrawer({
  request,
  data,
  refresh,
  notify,
  close,
  useAfterSave = false,
}: Pick<Actions, "data" | "refresh" | "notify"> & {
  request: EditRequest;
  close: (saved?: Preset) => void;
  useAfterSave?: boolean;
}) {
  const { kind, editing, source } = request;
  const [initial] = useState(() => initialPreset(request, data));
  const [draft, change] = useState(initial);
  const [error, fail] = useState("");
  const [busy, setBusy] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const el = dialog.current!;
    el.showModal();
    return () => el.close();
  }, []);
  const dirty = JSON.stringify(draft) !== JSON.stringify(initial);
  useEffect(() => {
    if (!dirty && !busy) return;
    function guard(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    function leave(event: HashChangeEvent) {
      if (busy || !discardChanges()) {
        event.stopImmediatePropagation();
        history.replaceState(null, "", event.oldURL);
      }
    }
    window.addEventListener("hashchange", leave, true);
    window.addEventListener("beforeunload", guard);
    return () => {
      window.removeEventListener("beforeunload", guard);
      window.removeEventListener("hashchange", leave, true);
    };
  }, [dirty, busy]);
  function cancel() {
    if (!busy && (!dirty || discardChanges())) close();
  }
  async function persist(asCopy=false) {
    if (busy) return;
    const missing = !draft.name.trim()
      ? t("Name")
      : "model" in draft && !draft.model.trim()
        ? t("Provider model ID")
        : "";
    if (missing) {
      fail(missing + " · " + t("Required"));
      const field = [...dialog.current!.querySelectorAll("label.field")].find(
        (el) => el.firstChild?.textContent === missing,
      );
      field?.querySelector("input")?.focus();
      return;
    }
    setBusy(true);
    try {
      const saved = await save(kind,asCopy?copy(draft):draft,!!editing&&!asCopy);
      await refresh();
      close(saved);
      notify(t("Preset saved"));
    } catch (e) {
      fail(errorText(e));
      setBusy(false);
    }
  }
  const title =
    (editing ? t("Edit") : source ? l("Customize", "复制调整") : t("New")) + " " + label(singular[kind]);
  return (
    <dialog
      ref={dialog}
      className="drawer"
      aria-label={title}
      onCancel={(e) => {
        e.preventDefault();
        cancel();
      }}
    >
      <h2>{title}</h2>
      <fieldset className="grid" disabled={busy} onChange={() => fail("")}>
        <Metadata item={draft} update={(v) => change({ ...draft, ...v })} />
        <Editor item={draft} data={data} change={change} />
      </fieldset>
      <footer>
        {error && <div role="alert">{error}</div>}
        <div className="row end">
          <button onClick={cancel} disabled={busy}>
            {t("Cancel")}
          </button>
          {editing&&kind==="harnesses"&&<button disabled={busy} onClick={()=>persist(true)}>{l("Save as copy","另存为副本")}</button>}
          <button className="primary" disabled={busy} onClick={()=>persist()}>
            {busy ? t("Loading…") : useAfterSave ? l("Save and use", "保存并使用") : t("Save Preset")}
          </button>
        </div>
      </footer>
    </dialog>
  );
}

function ProviderSummary({ data }: { data: Data }) {
  return (
    <details className="panel providerSummary">
      <summary>
        {t("Provider status")}
        {data.providers.map((p) => (
          <span key={p.id}>
            {p.name} <Status provider={p} />
          </span>
        ))}
      </summary>
      {data.providers.map((p) => (
        <div className="row" key={p.id}>
          <strong>{p.name}</strong>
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
    </details>
  );
}

function Summary({ item, data }: { item: Preset; data: Data }) {
  const toggle = (v: boolean) => (v ? t("On") : t("Off"));
  const ref = (kind: Category, id: string | null) => {
    const items: Preset[] = data.catalog[kind];
    const target = items.find((p) => p.id === id);
    return target ? presetName(target, items) : id ? l("Missing preset", "预设不存在") : t("Select a model");
  };
  let rows: [string, string | number][];
  if ("memory" in item)
    rows = [
      [l("Expression","表达策略"), item.prompt?.expression??"standard"],
      [l("Context","上下文策略"), item.prompt?.contextStrategy??"standard"],
      [t("History"), label(item.context.history.strategy)],
      [t("Memory"), label(item.memory.strategy)],
      [t("Reflection"), label(item.memory.reflection ?? "none")],
      [t("Persona"), toggle(item.context.includePersona)],
      [t("Perspective"), toggle(item.context.includePerspective)],
    ];
  else if ("model" in item)
    rows = [
      [
        t("Provider profile"),
        data.providers.find((p) => p.id === item.providerProfileId)?.name ?? item.providerProfileId,
      ],
      [t("Provider model ID"), item.model],
      [
        t("Temperature"),
        item.temperature ?? (item.providerProfileId === "mock" ? "—" : t("Provider default")),
      ],
      [t("Max tokens"), item.maxTokens ?? (item.providerProfileId === "mock" ? "—" : t("Provider default"))],
      [
        t("Deep thinking"),
        item.providerProfileId !== "mock" && item.enableThinking === undefined
          ? t("Off")
          : thinkingSummary(item),
      ],
      [t("Timeout (ms)"), item.timeoutMs],
      [t("Max retries"), item.maxRetries],
    ];
  else if ("roles" in item)
    rows = [
      [t("Players"), item.playerCount],
      [t("Language"), item.locale === "zh" ? t("Chinese") : t("English")],
      [t("Role configuration"), item.roles.map(label).join(" · ")],
      [t("Rejection limit"), item.maxRejects],
      [t("Force pass on last attempt"), toggle(item.forcePassOnLastAttempt)],
    ];
  else if ("modules" in item) {
    rows = [];
    for (const [i, key] of (["gamePerformance", "reliability", "efficiency"] as const).entries()) {
      if (item.modules[key])
        rows.push([
          [t("Game Performance"), t("Reliability"), t("Efficiency")][i]!,
          data.metrics
            .filter((m) => m[2] === key)
            .map((m) => m[0] + " " + data.metricDefinitions.find((d) => d.id === m[0])!.name[language])
            .join(" · "),
        ]);
    }
    if (!rows.length) return <p>{t("All modules off")}</p>;
  } else {
    const group = (g: typeof item.groupA) =>
      ref("harnesses", g.harnessPresetId) + " · " + ref("models", g.modelPresetId);
    rows = [
      [t("Experiment mode"), label(modeNames[item.experimentMode])],
      [t("Scenario"), ref("scenarios", item.scenarioPresetId)],
      [t("Evaluation"), ref("evaluations", item.evaluationPresetId)],
      [t("Group A"), group(item.groupA)],
    ];
    if (item.groupB) rows.push([t("Group B"), group(item.groupB)]);
    rows.push([
      t("Run settings"),
      (item.executionMode === "mock" ? "Mock" : "Remote") +
        " · " +
        item.seedCount +
        " " +
        t("Seeds") +
        " · " +
        item.seedCount * (item.groupB ? 2 : 1) +
        " " +
        t("games"),
    ]);
  }
  return (
    <dl className="facts">
      {rows.map(([k, v]) => (
        <div className="fact" key={k}>
          <dt>{k}</dt>
          <dd>{v}</dd>
        </div>
      ))}
    </dl>
  );
}

export function LibraryPage({ data, refresh, open, notify, kind }: Actions & { kind: Category }) {
  const items: Preset[] = data.catalog[kind];
  const [id, select] = useState("");
  const current = items.find((p) => p.id === id) ?? items[0]!;
  const owned = Object.hasOwn(data.modified, current.id);
  const [request, edit] = useState<EditRequest>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  function reset(id = "") {
    select(id);
    setError("");
  }
  function begin(type: "new" | "copy" | "edit") {
    if (kind === "experiments") {
      const e = data.catalog.experiments.find((e) => e.id === current.id)!;
      return open(
        type === "edit" ? e : copy(type === "new" ? data.catalog.experiments[0]! : e, type === "new"),
      );
    }
    edit({ kind, source: type === "new" ? undefined : current, editing: type === "edit" });
  }
  async function copyId() {
    try {
      await navigator.clipboard.writeText(current.id);
      notify(l("Preset ID copied", "已复制预设 ID"));
    } catch {
      setError(
        l("Clipboard unavailable. Select and copy the ID manually.", "剪贴板不可用，请选中 ID 手动复制。"),
      );
    }
  }
  async function remove() {
    if (!confirm(t("Delete") + " " + presetName(current, items) + "?")) return;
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
      setBusy(true);
      const saved = await api<Preset>("import/" + kind, "POST", JSON.parse(await file.text()));
      await refresh();
      reset(saved.id);
      notify(t("Preset saved"));
    } catch (e) {
      setError(e instanceof SyntaxError ? t("Invalid JSON file.") : errorText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <>
      <div className="heading">
        <h1>{t("Presets")}</h1>
      </div>
      <div className="tabs presetTabs">
        {kinds.map((k) => (
          <button key={k} aria-pressed={k === kind} onClick={() => (location.hash = "presets/" + k)}>
            {label(labels[k])} · {data.catalog[k].length}
          </button>
        ))}
      </div>
      {kind === "models" && <ProviderSummary data={data} />}
      {request && (
        <PresetDrawer
          {...{ request, data, refresh, notify }}
          close={(saved) => {
            edit(undefined);
            if (saved) reset(saved.id);
          }}
        />
      )}
      <div className="bar libraryHead">
        <h2>{label(labels[kind])}</h2>
        <div className="row">
          <label className="button">
            {t("Import JSON")}
            <input
              disabled={busy}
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
              aria-pressed={p.id === current.id}
              onClick={() => reset(p.id)}
            >
              <span>
                {presetName(p, items)}
                {"model" in p && <small>{p.model}</small>}
              </span>
              <small>
                {Object.hasOwn(data.modified, p.id) ? t("User") : t("Built-in")} · v{p.version}
              </small>
            </button>
          ))}
        </section>
        <section className="panel grid">
          {error && <div role="alert">{error}</div>}
          <div className="bar">
            <h2>{presetName(current, items)}</h2>
            <span className="badge">
              {owned ? t("User") : t("Read-only")} · v{current.version}
            </span>
          </div>
          {current.description && (
            <p>{owned ? l("Notes · ", "备注 · ") + current.description : label(current.description)}</p>
          )}
          <Summary item={current} data={data} />
          <div className="row">
            {"experimentMode" in current && (
              <button className="primary" onClick={() => open(current)}>
                {t("Open in Setup")}
              </button>
            )}
            {owned && kind !== "experiments" && <button onClick={() => begin("edit")}>{t("Edit")}</button>}
            <button onClick={() => begin("copy")}>{t("Copy")}</button>
            <button onClick={() => download(current)}>{t("Export JSON")}</button>
          </div>
          <details key={current.id}>
            <summary>{l("Technical details", "技术详情")}</summary>
            <div className="row idLine">
              <code>{current.id}</code>
              <button onClick={copyId}>{l("Copy ID", "复制 ID")}</button>
            </div>
            <Json value={current} />
          </details>
          {owned && (
            <div className="row end removal">
              <button className="danger" onClick={remove}>
                {t("Delete")}
              </button>
            </div>
          )}
        </section>
      </div>
    </>
  );
}
