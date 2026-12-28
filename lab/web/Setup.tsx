import { name, t, l, label, message } from "./i18n";
import { useEffect, useRef, useState } from "react";
import { PresetDrawer, type ComponentKind, type EditRequest } from "./Library";
import type { Experiment, Group, Preset } from "../core/presets";
import { Launch } from "./Launch";
import {
  api,
  copy,
  errorText,
  presetName,
  discardChanges,
  differenceLabel,
  differenceValue,
  Field,
  Json,
  Metadata,
  ModelDetails,
  modeNames,
  Num,
  save,
  Select,
  Text,
  type Actions,
  type Data,
  type Report,
} from "./shared";

const modeLabel = label;

type Create = (request: EditRequest, apply: (id: string) => void) => void;
function Picker({
  kind,
  title,
  value,
  update,
  data,
  create,
  remoteOnly = false,
}: {
  kind: ComponentKind;
  title: string;
  value: string | null;
  update: (id: string) => void;
  data: Data;
  create: Create;
  remoteOnly?: boolean;
}) {
  const items: Preset[] = data.catalog[kind];
  const options = items.filter(
    (item) => !remoteOnly || ("model" in item && item.providerProfileId !== "mock"),
  );
  const current = options.find((p) => p.id === value);
  const add = l("New ", "新建") + title;
  const customize = l("Customize ", "复制调整") + title;
  return (
    <div className="picker">
      <Select label={title} value={current?.id ?? ""} onChange={update}>
        {(!current || kind === "models") && (
          <option value="" disabled>
            {kind === "models" ? t("Select a model") : l("Select a preset", "请选择预设")}
          </option>
        )}
        {options.map((p) => (
          <option key={p.id} value={p.id}>
            {presetName(p, items)}
            {"model" in p ? " · " + p.model : ""}
          </option>
        ))}
      </Select>
      <button aria-label={add} title={add} onClick={() => create({ kind }, update)}>
        ＋
      </button>
      {current && (
        <button
          aria-label={customize}
          title={customize}
          onClick={() => create({ kind, source: current }, update)}
        >
          {l("Customize", "复制调整")}
        </button>
      )}
    </div>
  );
}

function GroupPanel({
  title,
  value,
  update,
  data,
  mode,
  create,
}: {
  title: string;
  value: Group;
  update: (patch: Partial<Group>) => void;
  data: Data;
  mode: Experiment["experimentMode"];
  create: Create;
}) {
  const harness = data.catalog.harnesses.find((h) => h.id === value.harnessPresetId);
  const model = data.catalog.models.find((m) => m.id === value.modelPresetId);
  return (
    <section className={"panel group " + mode}>
      <h2>{title}</h2>
      <div className="grid">
        {mode !== "model_vs_model" && (
          <Picker
            {...{ data, create }}
            kind="harnesses"
            title={title + " " + t("harness")}
            value={value.harnessPresetId}
            update={(harnessPresetId) => update({ harnessPresetId })}
          />
        )}
        {mode !== "harness_vs_harness" && (
          <Picker
            {...{ data, create }}
            kind="models"
            title={title + " " + t("model")}
            value={value.modelPresetId}
            remoteOnly={mode === "model_vs_model"}
            update={(modelPresetId) => update({ modelPresetId })}
          />
        )}
        {harness && (
          <div className="spec">
            <strong>{presetName(harness, data.catalog.harnesses)}</strong>
            <p>
              {harness.prompt?.expression??"standard"} · {harness.prompt?.contextStrategy??"standard"}<br/>
              {t("History")} · {label(harness.context.history.strategy)}
              <br />
              {t("Memory")} · {label(harness.memory.strategy)}
              <br />
              {t("Reflection")} · {label(harness.memory.reflection ?? "none")}
            </p>
          </div>
        )}
        {model && (
          <div className="spec">
            <strong>{presetName(model, data.catalog.models)}</strong>
            <ModelDetails model={model} />
          </div>
        )}
        <details>
          <summary>{t("View all parameters")}</summary>
          <Json value={{ harness, model }} />
        </details>
      </div>
    </section>
  );
}
function Preview({ report }: { report: Report }) {
  const preview = report.preview!;
  const { groupA, groupB } = report.snapshot;
  return (
    <>
      <h3>
        {report.gameCount} {t("games")} · {report.pairCount} {t("pairs")}
      </h3>
      <p>
        {l("First seeds shown. Seeds reproduce openings only.", "展示前几个种子，仅保证初始条件可复现。")}
      </p>
      <details>
        <summary>{t("Effective harnesses and models")}</summary>
        <Json value={{ groupA, groupB }} />
      </details>
      {preview.map((g) => (
        <article key={g.gameId} className="preview">
          <div className="bar">
            <h3>
              {t("Seed")} {g.seed} · {g.gameId}
            </h3>
            <span>
              {t("Good")} → {g.good}　 {t("Evil")} → {g.evil}
            </span>
          </div>
          {!g.seats.length ? (
            <p>
              {l("Opening protected until this seed finishes.", "该种子有尚未结束的对局，座位信息暂时隐藏。")}
            </p>
          ) : (
            <div className="tableLayout">
              <svg viewBox="0 0 220 220" role="img" aria-label={t("Seat") + " " + g.gameId}>
                <circle cx="110" cy="110" r="86" fill="none" stroke="#94b7df" strokeDasharray="2 3" />
                <text x="110" y="106" textAnchor="middle">
                  {t("Leader")}
                </text>
                <text x="110" y="127" textAnchor="middle">
                  {t("Seat")} {g.initialLeader}
                </text>
                {g.seats.map((s) => {
                  const angle = ((s.seat - 1) * 2 * Math.PI) / g.seats.length;
                  return (
                    <g
                      key={s.seat}
                      transform={`translate(${110 + 86 * Math.sin(angle)},${110 - 86 * Math.cos(angle)})`}
                    >
                      <circle r="19" fill={s.groupId === "A" ? "#125acf" : "#7654B8"} />
                      <text textAnchor="middle" dy="0.34em" fill="white">
                        {s.seat}
                        {s.groupId}
                      </text>
                    </g>
                  );
                })}
              </svg>
              <div className="scroll">
                <table>
                  <thead>
                    <tr>
                      {["Seat", "Role", "Persona", "Group", "Harness", "Model"].map((h) => (
                        <th key={h}>{label(h)}</th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {g.seats.map((s) => (
                      <tr key={s.playerId}>
                        <td>
                          {s.seat}
                          {s.seat === g.initialLeader && " ★"}
                        </td>
                        <td>{label(s.role)}</td>
                        <td title={s.personaId}>{s.name}</td>
                        <td>{s.groupId}</td>
                        <td>{name((s.groupId === "B" ? groupB : groupA)!.harness)}</td>
                        <td>{name((s.groupId === "B" ? groupB : groupA)!.model)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </article>
      ))}
    </>
  );
}

function Differences({ report }: { report: Report }) {
  const changes = report.diff.filter((d) => d.kind !== "display");
  const meta = report.diff.filter((d) => d.kind === "display");
  return (
    <>
      {!changes.length ? (
        <p>
          {report.snapshot.groupB
            ? t("No behavioral differences.")
            : t("Self-play uses one configuration for every seat.")}
        </p>
      ) : (
        <div className="scroll">
          <table>
            <thead>
              <tr>
                <th>{t("Effective field")}</th>
                <th>{t("Group A")}</th>
                <th>{t("Group B")}</th>
                <th>{t("Classification")}</th>
              </tr>
            </thead>
            <tbody>
              {changes.map((d) => (
                <tr key={d.path}>
                  <td>{differenceLabel(d.path)}</td>
                  <td>{differenceValue(d.path, d.a)}</td>
                  <td>{differenceValue(d.path, d.b)}</td>
                  <td>
                    <span className={"badge " + (d.kind === "expected" ? "ok" : "warn")}>
                      {label(d.kind)}
                    </span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {!!changes.length && (
        <details>
          <summary>{l("Field paths", "字段路径")}</summary>
          {changes.map((d) => (
            <p key={d.path}>
              {differenceLabel(d.path)} · <code>{d.path}</code>
            </p>
          ))}
        </details>
      )}
      {!!meta.length && (
        <details>
          <summary>
            {t("Display and reference differences")} ({meta.length})
          </summary>
          {meta.map((d) => (
            <p key={d.path}>
              {d.path} · {String(d.a)} → {String(d.b)}
            </p>
          ))}
        </details>
      )}
    </>
  );
}

import {Templates,Frozen} from "./ExperienceSetup";
export function Setup({
  initial,
  remember,
  resumed,
  keep,
  data,
  refresh,
  notify,
}: Actions & {
  initial: Experiment;
  remember: (e: Experiment) => void;
  resumed?: Experiment;
  keep: (e: Experiment) => void;
}) {
  const { experiments, models, harnesses, scenarios, evaluations } = data.catalog;
  const [draft, setDraft] = useState(() => {
    const current = resumed ?? initial;
    // An older tab may have a user-entered ID on a never-saved draft.
    return !initial.id && current.id ? { ...current, id: "" } : current;
  });
  const [original, setOriginal] = useState(initial);
  const [report, setReport] = useState<Report>();
  const [error, setError] = useState("");
  const [tab, setTab] = useState("Config Diff");
  const [busy, setBusy] = useState(false);
  const seq = useRef(0);
  const pending = useRef<number | undefined>(undefined);
  const [paths, setPaths] = useState(draft.expectedDifferences?.join(", ") ?? "");
  const output = useRef<HTMLElement>(null);
  const runSettings = useRef<HTMLElement>(null);
  const [as, setAs] = useState<Experiment>();
  const modal = useRef<HTMLDialogElement>(null);
  const [saveError, setSaveError] = useState("");
  const mode = draft.experimentMode;
  const scenario = scenarios.find((s) => s.id === draft.scenarioPresetId);
  const [drawer, setDrawer] = useState<{ request: EditRequest; apply: (id: string) => void }>();
  const create: Create = (request, apply) => setDrawer({ request, apply });
  const dirty = JSON.stringify(original) !== JSON.stringify(draft);
  const editing = Object.hasOwn(data.modified, original.id);
  const builtin = !!original.id && !editing;
  function replace(next: Experiment) {
    seq.current++;
    setDraft(next);
    keep(next);
    setError("");
    setReport(undefined);
    setSaveError("");
    if (tab === "Plan Preview") setTab("Config Diff");
  }
  function patch(changes: Partial<Experiment>) {
    replace({ ...draft, ...changes });
  }
  function load(e: Experiment) {
    setPaths(e.expectedDifferences?.join(", ") ?? "");
    setOriginal(e);
    remember(e);
    replace(e);
  }
  function switchTo(e: Experiment) {
    if (!dirty || discardChanges()) load(e);
  }
  function changeMode(next: Experiment["experimentMode"]) {
    const a = { ...draft.groupA };
    const b = { ...a };
    if (next === "model_vs_model") {
      const remote = models.filter((m) => m.providerProfileId !== "mock");
      a.modelPresetId = remote[0]?.id ?? null;
      b.modelPresetId =
        remote.find(
          (m) => m.providerProfileId !== remote[0]?.providerProfileId || m.model !== remote[0]?.model,
        )?.id ?? null;
    } else {
      a.modelPresetId ??= "mock-v1";
      b.modelPresetId = a.modelPresetId;
      b.harnessPresetId = harnesses.find((h) => h.id !== a.harnessPresetId)!.id;
    }
    setPaths(next === "model_vs_model" ? "model.model" : "");
    patch({
      experimentMode: next,
      groupA: a,
      groupB: next === "self_play" ? undefined : b,
      assignmentMode: next === "self_play" ? "single" : "paired_faction_swap",
      expectedDifferences: next === "model_vs_model" ? ["model.model"] : [],
    });
  }
  function shared(changes: Partial<Group>) {
    patch({ groupA: { ...draft.groupA, ...changes }, groupB: { ...draft.groupB!, ...changes } });
  }
  async function inspect(preview = false, manual = false) {
    window.clearTimeout(pending.current);
    const token = ++seq.current;
    try {
      const next = await api<Report>(preview ? "preview" : "resolve", "POST", draft);
      if (token !== seq.current) return;
      setReport(next);
      if (!next.preview && tab === "Plan Preview") setTab("Config Diff");
      setError("");
      if (manual) {
        setTab(next.preview ? "Plan Preview" : "Config Diff");
        output.current?.scrollIntoView({ block: "start" });
      }
    } catch (e) {
      if (token === seq.current) {
        setError(errorText(e));
        setReport(undefined);
        if (manual) output.current?.scrollIntoView({ block: "center" });
      }
    }
  }
  useEffect(() => {
    pending.current = window.setTimeout(() => void inspect(), 300);
    return () => window.clearTimeout(pending.current);
  }, [draft, data]);
  async function persist(e: Experiment, update: boolean) {
    setBusy(true);
    setSaveError("");
    try {
      const saved = await save("experiments", e, update);
      await refresh();
      load(saved);
      modal.current?.close();
      notify(t("Experiment saved"));
    } catch (err) {
      setSaveError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  function saveAs() {
    const next = copy(draft);
    if (draft.name !== original.name) next.name = draft.name;
    setAs(next);
    setSaveError("");
    modal.current?.showModal();
  }
  const games = draft.seedCount * (draft.groupB ? 2 : 1);

  const unexpected = report?.diff.filter((d) => d.kind === "unexpected").length ?? 0;
  const invalid = !!error || !!report?.errors.length;
  const missing = report && !invalid && draft.executionMode === "remote" && !report.credentialsReady;
  const ready = report && !invalid && !missing;
  const scale =
    Number.isSafeInteger(games) && games > 0
      ? games + " " + t("games") + (draft.groupB ? " · " + draft.seedCount + " " + t("pairs") : "")
      : t("Invalid seeds");
  const remoteModels = models.filter((m) => m.providerProfileId !== "mock");
  const simulated =
    draft.executionMode === "mock" &&
    remoteModels.some((m) => m.id === draft.groupA.modelPresetId || m.id === draft.groupB?.modelPresetId);
  const needModels =
    mode === "model_vs_model" &&
    new Set(remoteModels.map((m) => m.providerProfileId + "/" + m.model)).size < 2;
  function reveal() {
    setTab("Config Diff");
    output.current?.focus({ preventScroll: true });
    output.current?.scrollIntoView({ block: "start" });
  }
  return (
    <>
      {drawer && (
        <PresetDrawer
          request={drawer.request}
          {...{ data, refresh, notify }}
          useAfterSave
          close={(saved) => {
            if (saved) drawer.apply(saved.id);
            setDrawer(undefined);
          }}
        />
      )}
      <div className="heading setupHeading">
        <div>
          <h1>{t("Experiment Setup")}</h1>
          {dirty && <small>{l("Unsaved changes", "有未保存的修改")}</small>}
        </div>
        <div className="readiness" aria-live="polite">
          <small>
            {draft.executionMode === "mock"
              ? l("Offline Mock", "离线 Mock")
              : l("Remote · paid", "远程 · 付费")}{" "}
            · {draft.seedCount || 0} {t("Seeds")} · {scale}
          </small>
          {invalid ? (
            <button className="flag warn" onClick={reveal}>
              {t("Check configuration")} ↓
            </button>
          ) : missing ? (
            <a className="flag warn" href="#presets/models">
              {l("Configure provider", "请配置供应商")} →
            </a>
          ) : !report ? (
            <small>{t("Checking…")}</small>
          ) : unexpected ? (
            <button className="flag warn" onClick={reveal}>
              {l(unexpected + " unexpected differences · Review", unexpected + " 项非预期差异 · 查看差异")} ↓
            </button>
          ) : simulated && report.warnings.length === 1 ? (
            <span className="flag warn">{l("No model calls", "不会调用所选模型")}</span>
          ) : report.warnings.length ? (
            <button className="flag warn" onClick={reveal}>
              {l("Review warnings", "查看提示")} ↓
            </button>
          ) : (
            <span className="flag ok">{t("Valid configuration")}</span>
          )}
        </div>
        <div className="row">
          <button disabled={busy} onClick={() => void inspect(true, true)}>
            {t("Preview Plan")}
          </button>
          <Launch intent={{ operation: "start", experiment: draft }} disabled={busy || !ready} />
        </div>
      </div>
      <Templates data={data} baseGroup={draft.groupA} strict={!!draft.independentTest} toggle={independentTest=>patch({independentTest})} apply={([groupA,groupB],expectedDifferences)=>{
        setPaths(expectedDifferences.join(", "));patch({groupA,groupB,expectedDifferences,experimentMode:"harness_vs_harness",assignmentMode:"paired_faction_swap"})
      }}/>
      {report&&<Frozen groups={[report.snapshot.groupA,report.snapshot.groupB]}/>}
      <section className="panel grid setup">
        <div className="bar">
          <h2>{l("Basics", "基本信息")}</h2>
          <button disabled={busy} onClick={() => switchTo(copy(experiments[0]!, true))}>
            {t("+ New experiment")}
          </button>
        </div>
        <div className="grid three">
          <div>
            <Text
              label={t("Name")}
              value={builtin && draft.name === original.name ? name(original) : draft.name}
              onChange={(name) => patch({ name })}
            />
            {!draft.name.trim() && <small className="fieldIssue">{t("Required")}</small>}
          </div>
          <Select
            label={t("Experiment preset")}
            value={original.id}
            onChange={(id) => switchTo(experiments.find((e) => e.id === id) ?? copy(experiments[0]!, true))}
          >
            <option value="">{t("Custom experiment")}</option>
            {experiments.map((e) => (
              <option key={e.id} value={e.id}>
                {presetName(e, experiments)} · v{e.version}
              </option>
            ))}
          </Select>
          <Select label={t("Experiment mode")} value={mode} onChange={(v) => changeMode(v as typeof mode)}>
            {Object.entries(modeNames).map(([id, label]) => (
              <option key={id} value={id}>
                {modeLabel(label)}
              </option>
            ))}
          </Select>
        </div>
        {builtin && <small>{t("Built-in preset · Saving creates a user copy.")}</small>}
      </section>
      <section className="panel grid setup">
        <h2>{l("Environment", "实验环境")}</h2>
        <div className="grid two">
          <Picker
            {...{ data, create }}
            kind="scenarios"
            title={t("Scenario")}
            value={draft.scenarioPresetId}
            update={(scenarioPresetId) => patch({ scenarioPresetId })}
          />
          <Picker
            {...{ data, create }}
            kind="evaluations"
            title={t("Evaluation")}
            value={draft.evaluationPresetId}
            update={(evaluationPresetId) => patch({ evaluationPresetId })}
          />
          <Select
            label={t("Players")}
            value={scenario?.playerCount ?? ""}
            onChange={(v) =>
              patch({
                scenarioPresetId:
                  scenarios.find((s) => s.playerCount === Number(v) && s.locale === scenario?.locale)?.id ??
                  scenarios.find((s) => s.playerCount === Number(v))!.id,
              })
            }
          >
            {Array.from(new Set(scenarios.map((s) => s.playerCount)))
              .sort()
              .map((n) => (
                <option key={n}>{n}</option>
              ))}
          </Select>
          <Select
            label={t("Language")}
            value={scenario?.locale ?? ""}
            onChange={(v) =>
              patch({
                scenarioPresetId: scenarios.find(
                  (s) => s.playerCount === scenario?.playerCount && s.locale === v,
                )!.id,
              })
            }
          >
            {["zh", "en"].map((v) => (
              <option
                key={v}
                value={v}
                disabled={!scenarios.some((s) => s.playerCount === scenario?.playerCount && s.locale === v)}
              >
                {v === "zh" ? t("Chinese") : t("English")}
              </option>
            ))}
          </Select>
        </div>
        {scenario && (
          <div className="context">
            <span>
              {scenario.roles.map(label).join(" · ")}　{t("Rejection limit")} {scenario.maxRejects} ·{" "}
              {t("Force pass on last attempt")} {scenario.forcePassOnLastAttempt ? t("Yes") : t("No")}
            </span>
            <span>
              {Object.entries(evaluations.find((e) => e.id === draft.evaluationPresetId)?.modules ?? {})
                .filter(([, on]) => on)
                .map(([key]) =>
                  key === "gamePerformance"
                    ? t("Game Performance")
                    : key === "reliability"
                      ? t("Reliability")
                      : t("Efficiency"),
                )
                .join(" · ") || t("All modules off")}
            </span>
          </div>
        )}
      </section>
      <div className="comparisonHead">
        <h2>{mode === "self_play" ? l("Player setup", "玩家设置") : l("Comparison", "对照设置")}</h2>
        {mode === "harness_vs_harness" && (
          <Picker
            {...{ data, create }}
            kind="models"
            title={t("Shared model")}
            value={draft.groupA.modelPresetId}
            update={(modelPresetId) => shared({ modelPresetId })}
          />
        )}
        {mode === "model_vs_model" && (
          <Picker
            {...{ data, create }}
            kind="harnesses"
            title={t("Shared harness")}
            value={draft.groupA.harnessPresetId}
            update={(harnessPresetId) => shared({ harnessPresetId })}
          />
        )}
      </div>
      {simulated && (
        <div className="mockNotice">
          <span>{t("Mock simulates decisions offline. Selected models will not be called.")}</span>
          <button
            onClick={() => {
              runSettings.current?.scrollIntoView({ block: "start" });
              runSettings.current?.querySelector("select")?.focus({ preventScroll: true });
            }}
          >
            {l("Change execution mode", "更改执行方式")} ↓
          </button>
        </div>
      )}
      {needModels && (
        <div className="bar panel">
          <p>
            {l(
              "Add two different provider model IDs. Preview needs no API key.",
              "请添加两个不同的供应商模型 ID，预览无需密钥。",
            )}
          </p>
          <button
            onClick={() =>
              create({ kind: "models" }, (modelPresetId) => {
                if (!draft.groupA.modelPresetId) patch({ groupA: { ...draft.groupA, modelPresetId } });
                else patch({ groupB: { ...draft.groupB!, modelPresetId } });
              })
            }
          >
            + {t("New")} {t("model")}
          </button>
        </div>
      )}
      <div className={draft.groupB ? "columns" : ""}>
        <GroupPanel
          title={t("Group A")}
          mode={mode}
          value={draft.groupA}
          update={(g) => patch({ groupA: { ...draft.groupA, ...g } })}
          data={data}
          create={create}
        />
        {draft.groupB && (
          <GroupPanel
            title={t("Group B")}
            mode={mode}
            value={draft.groupB}
            update={(g) => patch({ groupB: { ...draft.groupB!, ...g } })}
            data={data}
            create={create}
          />
        )}
      </div>
      <section className="panel" ref={output} tabIndex={-1}>
        <div className="tabs">
          {["Config Diff", "Resolved Config", ...(report?.preview ? ["Plan Preview"] : [])].map((t) => (
            <button key={t} aria-pressed={tab === t} onClick={() => setTab(t)}>
              {label(t)}
            </button>
          ))}
        </div>
        {error && <div role="alert">{error}</div>}
        {!report && !error && <p>{t("Checking…")}</p>}
        {report && (
          <>
            {report.errors.map((s, i) => (
              <div role="alert" key={i}>
                {message(s)}
              </div>
            ))}
            {report.warnings
              .filter((s) => s !== "Mock simulates decisions offline. Selected models will not be called.")
              .map((s, i) => (
                <p className="warning" key={i}>
                  {message(s)}
                </p>
              ))}
            {tab === "Config Diff" ? (
              <Differences report={report} />
            ) : tab === "Plan Preview" && report.preview ? (
              <Preview report={report} />
            ) : (
              <Json value={report.snapshot} />
            )}
          </>
        )}
      </section>

      <section className="panel grid plan" ref={runSettings}>
        <div className="bar">
          <h2>{t("Run settings")}</h2>
          <span className="badge">{scale}</span>
        </div>
        <div className="grid two">
          <Select
            label={t("Execution mode")}
            value={draft.executionMode}
            onChange={(v) => patch({ executionMode: v as Experiment["executionMode"] })}
          >
            <option value="mock">Mock</option>
            <option value="remote">Remote</option>
          </Select>
          <div>
            <Num
              label={t("Seed count")}
              value={draft.seedCount}
              onChange={(seedCount) => patch({ seedCount })}
            />
            {(!Number.isInteger(draft.seedCount) || draft.seedCount < 1) && (
              <small className="fieldIssue">{l("Enter a positive whole number.", "请输入正整数。")}</small>
            )}
          </div>
        </div>
        <Select label={l("Trace detail level","决策采集级别")} value={draft.traceDetailLevel ?? "basic"} onChange={v=>patch({traceDetailLevel:v as Experiment["traceDetailLevel"]})}>
          <option value="basic">{l("Basic · lightweight traces","基础 · 轻量观测")}</option>
          <option value="detailed">{l("Detailed · private snapshots","详细 · 含私人快照")}</option>
        </Select>
        <small>{l("Detailed stores seat views, prompts, responses and private memory locally. It needs more disk space and makes no extra model calls.","详细模式在本地保存座位视图、提示词、输出和私人记忆，磁盘占用较高，不增加模型请求。")}</small>
        {draft.executionMode === "mock" ? (
          <p>{t("Offline simulation · Verify your workflow without measuring model ability.")}</p>
        ) : (
          <p className="warning">
            {t("Remote requests can incur charges. Review the budget before starting.")}
          </p>
        )}
        <details open={draft.executionMode === "remote"}>
          <summary>
            {t("Advanced settings")} · {t("Game concurrency")} {draft.concurrency}
            {draft.executionMode === "remote" &&
              ` · ${t("Request concurrency")} ${draft.requestConcurrency ?? scenario?.playerCount ?? "—"}`}
            {" · "}
            {draft.maxApiCalls} {t("API calls max")}
          </summary>
          <div className="grid three">
            <Num
              label={t("Seed start")}
              min={0}
              value={draft.seedStart}
              onChange={(seedStart) => patch({ seedStart })}
            />
            <Num
              label={t("Game concurrency")}
              max={256}
              value={draft.concurrency}
              onChange={(concurrency) => patch({ concurrency })}
            />
            {draft.executionMode === "remote" && (
              <Num
                label={t("Request concurrency")}
                value={draft.requestConcurrency ?? null}
                max={256}
                placeholder={t("Automatic") + " · " + (scenario?.playerCount ?? "—")}
                onChange={(v) => patch({ requestConcurrency: Number.isNaN(v) ? undefined : v })}
              />
            )}
            <Num
              label={t("Max API calls")}
              value={draft.maxApiCalls}
              onChange={(maxApiCalls) => patch({ maxApiCalls })}
            />
          </div>
          {draft.executionMode === "remote" && (
            <small>
              {t("Request concurrency")} ·{" "}
              {t("Shared across all games. Leave empty to use the player count.")}
            </small>
          )}
        </details>
        <details>
          <summary>{l("Research question and hypothesis", "研究问题与假设")}</summary>
          <Text
            label={t("Description")}
            value={draft.description}
            onChange={(description) => patch({ description })}
          />
          <Text
            label={t("Research question")}
            value={draft.researchQuestion ?? ""}
            onChange={(researchQuestion) => patch({ researchQuestion })}
          />
          <Text
            label={t("Hypothesis")}
            value={draft.hypothesis ?? ""}
            onChange={(hypothesis) => patch({ hypothesis })}
          />
          {draft.groupB && (
            <Field label={t("Expected differences · comma-separated field paths")}>
              <input
                value={paths}
                onChange={(e) => {
                  setPaths(e.target.value);
                  patch({
                    expectedDifferences: e.target.value
                      .split(",")
                      .map((s) => s.trim())
                      .filter(Boolean),
                  });
                }}
              />
            </Field>
          )}
        </details>
      </section>

      {saveError && !as && <div role="alert">{saveError}</div>}
      <div className="actions">
        <button disabled={busy} onClick={() => switchTo(original)}>
          {t("Reset")}
        </button>
        {!builtin && (
          <button disabled={busy} onClick={() => void persist(draft, editing)}>
            {editing ? l("Save changes", "保存修改") : t("Save Preset")}
          </button>
        )}
        {original.id && (
          <button disabled={busy} onClick={saveAs}>
            {t("Save As")}
          </button>
        )}
      </div>
      <dialog
        ref={modal}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
        onClose={() => {
          setAs(undefined);
          setSaveError("");
        }}
      >
        <h2>{t("Save as new experiment")}</h2>
        {as && <Metadata item={as} update={(v) => setAs({ ...as, ...v })} />}
        {saveError && <div role="alert">{saveError}</div>}
        <div className="row end">
          <button disabled={busy} onClick={() => modal.current?.close()}>
            {t("Cancel")}
          </button>
          <button className="primary" disabled={busy} onClick={() => as && void persist(as, false)}>
            {t("Save copy")}
          </button>
        </div>
      </dialog>
    </>
  );
}
