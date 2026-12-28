import { message, t, l, name, label } from "./i18n";
import type { ReactNode } from "react";
import type { Library } from "../server/store";
import type { Category, Preset, ProviderStatus, Presets, Experiment, Model } from "../core/presets";
import type { metrics } from "../core/evaluation";
import type { Resolution } from "../core/resolve";
import type { Preview } from "../core/plan";

export type Data = Library & {
  metricDefinitions: typeof import("../core/research").registry;
  providers: ProviderStatus[];
  experience:{scopes:string[];actions:string[];tags:string[]};
  roleOptions: {
    playerCount: number;
    standard: Presets["scenarios"]["roles"];
    options: Presets["scenarios"]["roles"][];
  }[];
  metrics: typeof metrics;
};
export type Report = Resolution & { preview: Preview | null };
export const labels = {
  harnesses: "Harnesses",
  models: "Models",
  scenarios: "Scenarios",
  evaluations: "Evaluations",
  experiments: "Experiments",
};
export const kinds = Object.keys(labels) as Category[];
export const singular = {
  harnesses: "harness",
  models: "model",
  scenarios: "scenario",
  evaluations: "evaluation",
  experiments: "experiment",
};
export const modeNames = {
  self_play: "Self-play",
  harness_vs_harness: "Harness vs Harness",
  model_vs_model: "Model vs Model",
};
export type Actions = {
  data: Data;
  refresh: () => Promise<void>;
  open: (e: Experiment) => void;
  notify: (s: string) => void;
};
export async function api<T>(
  path: string,
  method = "GET",
  input?: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const res = await fetch("/api/" + path, {
    signal,
    method,
    headers: {
      "X-Avalon-Lab": "1",
      "Content-Type": "application/json",
    },
    body: JSON.stringify(input),
  });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? "Request failed.");
  return body;
}
export function save<T extends Preset>(kind: Category, preset: T, update: boolean) {
  if (!update) preset = { ...preset, id: singular[kind] + "-" + crypto.randomUUID() };
  return api<T>("presets/" + kind + (update ? "/" + preset.id : ""), update ? "PUT" : "POST", preset);
}
export function copy<T extends Preset>(p: T, blank = false): T {
  return {
    ...structuredClone(p),
    name: blank ? "" : name(p).slice(0, 113).trimEnd() + l(" copy", " 副本"),
    id: "",
    version: 1,
    description: blank ? "" : p.description,
  };
}
export const errorText = (e: unknown) =>
  e instanceof Error ? message(e.message) : message("Unexpected error.");
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <label className="field">
      <span>{label}</span>
      {children}
    </label>
  );
}
export function Text({
  label,
  value,
  onChange,
  disabled,
  placeholder,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
  disabled?: boolean;
  placeholder?: string;
}) {
  return (
    <Field label={label}>
      <input
        value={value}
        disabled={disabled}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value)}
      />
    </Field>
  );
}
export function Num({
  label,
  value,
  onChange,
  min = 1,
  max,
  disabled,
  placeholder,
  step = 1,
  optional = false,
}: {
  label: string;
  value: number | null;
  onChange: (v: number) => void;
  min?: number;
  max?: number;
  disabled?: boolean;
  placeholder?: string;
  step?: number;
  optional?: boolean;
}) {
  return (
    <Field label={label}>
      <input
        type="number"
        min={min}
        max={max}
        disabled={disabled}
        step={step}
        value={value === null || Number.isNaN(value) ? "" : value}
        placeholder={placeholder ?? (optional ? t("Provider default") : t("Required"))}
        onChange={(e) => onChange(e.target.valueAsNumber)}
      />
    </Field>
  );
}
export function Select({
  label,
  value,
  onChange,
  children,
}: {
  label: string;
  value: string | number;
  onChange: (v: string) => void;
  children: ReactNode;
}) {
  return (
    <Field label={label}>
      <select aria-label={label} value={value} onChange={(e) => onChange(e.target.value)}>
        {children}
      </select>
    </Field>
  );
}
export function Check({
  label,
  value,
  onChange,
}: {
  label: string;
  value: boolean;
  onChange: (v: boolean) => void;
}) {
  return (
    <label className="check">
      <input type="checkbox" checked={value} onChange={(e) => onChange(e.target.checked)} />
      {label}
    </label>
  );
}
export function Metadata({
  item,
  update,
}: {
  item: Preset;
  update: (patch: Partial<Pick<Preset, "name" | "description">>) => void;
}) {
  return (
    <div className="grid">
      <Text label={t("Name")} value={item.name} onChange={(name) => update({ name })} />
      <Text
        label={t("Description")}
        value={item.description}
        onChange={(description) => update({ description })}
      />
    </div>
  );
}

export function presetName(item: Preset, items: readonly Preset[]) {
  const display = name(item);
  const same = items.filter((other) => name(other) === display && other.id !== item.id);
  if (!same.length) return display;
  let length = 8;
  while (length < item.id.length && same.some((other) => other.id.slice(-length) === item.id.slice(-length)))
    length++;
  return display + " · " + item.id.slice(-length);
}

export function discardChanges() {
  return confirm(l("Discard unsaved changes?", "放弃未保存的修改？"));
}

export function differenceLabel(path: string) {
  const fields: Record<string, string> = {
    "prompt.expression": l("Prompt expression","表达策略"),
    "prompt.contextStrategy":l("Context strategy","上下文策略"),
    "context.includePersona": t("Persona"),
    "context.includePerspective": t("Perspective"),
    "context.history.strategy": t("History"),
    "context.history.windowSize": t("History window"),
    "context.history.maxExcerptChars": t("Max excerpt chars"),
    "context.history.maxCompressedChars": t("Max compressed chars"),
    "memory.strategy": t("Memory"),
    "memory.reflection": t("Reflection"),
    "memory.windowSize": t("Memory window"),
    "memory.maxRecentChars": t("Max recent chars"),
    "memory.maxBeliefChars": t("Max belief chars"),
    "memory.maxMemoryChars": t("Max memory chars"),
    "model.providerProfileId": t("Provider profile"),
    "model.model": t("Provider model ID"),
    "model.temperature": t("Temperature"),
    "model.maxTokens": t("Max tokens"),
    "model.timeoutMs": t("Timeout (ms)"),
    "model.maxRetries": t("Max retries"),
    "model.enableThinking": t("Deep thinking"),
    "model.thinkingBudget": t("Thinking budget (tokens)"),
  };
  return fields[path] ?? label(path);
}
export function differenceValue(path: string, value: unknown) {
  if (value == null) return t("Provider default");
  if (typeof value === "boolean") return value ? t("On") : t("Off");
  return path.startsWith("model.") ? String(value) : label(String(value));
}
export const Json = ({ value }: { value: unknown }) => <pre>{JSON.stringify(value, null, 2)}</pre>;
export function thinkingSummary(model: Model) {
  if (model.providerProfileId === "mock") return "—";
  if (model.enableThinking === undefined) return t("Provider default");
  if (!model.enableThinking) return t("Off");
  return (
    t("On") +
    " · " +
    (model.thinkingBudget == null ? t("Provider default") : model.thinkingBudget + " tokens")
  );
}
export function ModelDetails({ model, frozen = false }: { model: Model; frozen?: boolean }) {
  if (model.providerProfileId === "mock") return <p>{t("Offline simulation · No API calls")}</p>;
  return (
    <p>
      {model.model} · {t("Temperature")} {model.temperature ?? t("default")} ·{" "}
      {model.maxTokens ?? t("Default")} tokens · {model.timeoutMs} ms · {model.maxRetries} {t("retries")}
      {" · "}
      {t("Deep thinking")} {frozen || model.enableThinking !== undefined ? thinkingSummary(model) : t("Off")}
    </p>
  );
}
export function Status({ provider }: { provider: ProviderStatus }) {
  const ok = provider.provider === "mock" || (provider.keyConfigured && provider.addressConfigured);
  return (
    <span className={"badge " + (ok ? "ok" : "warn")}>
      {provider.provider === "mock" ? t("Offline") : ok ? t("Configured") : t("Not configured")}
    </span>
  );
}
