import type { ReactNode } from "react";
import type { Library } from "../server/store";
import type { Category, Preset, ProviderStatus, Presets, Experiment, Model } from "../core/presets";
import type { metrics } from "../core/evaluation";
import type { Resolution } from "../core/resolve";
import type { Preview } from "../core/plan";

export type Data = Library & {
  providers: ProviderStatus[];
  roleOptions: { playerCount: number; standard: Presets["scenarios"]["roles"]; options: Presets["scenarios"]["roles"][] }[];
  metrics: typeof metrics;
};
export type Report = Resolution & { preview: Preview | null };
export const labels = { harnesses: "Harnesses", models: "Models", scenarios: "Scenarios", evaluations: "Evaluations", experiments: "Experiments" };
export const kinds = Object.keys(labels) as Category[];
export const singular = { harnesses: "harness", models: "model", scenarios: "scenario", evaluations: "evaluation", experiments: "experiment" };
export const modeNames = { self_play: "Self-play", harness_vs_harness: "Harness vs Harness", model_vs_model: "Model vs Model" };
export type Actions = {
  data: Data; refresh: () => Promise<void>; open: (e: Experiment) => void;
  notify: (s: string) => void;
};
export async function api<T>(path: string, method = "GET", input?: unknown): Promise<T> {
  const res = await fetch("/api/" + path, { method, headers: {
    "X-Avalon-Lab": "1", "Content-Type": "application/json",
  }, body: JSON.stringify(input) });
  const body = await res.json();
  if (!res.ok) throw new Error(body.error ?? "Request failed.");
  return body;
}
export function save<T extends Preset>(kind: Category, preset: T, update: boolean) {
  return api<T>("presets/" + kind + (update ? "/" + preset.id : ""), update ? "PUT" : "POST", preset);
}
export function copy<T extends Preset>(p: T, blank = false): T {
  return { ...structuredClone(p), name: blank ? "" : p.name.slice(0, 113) + " copy", id: "", version: 1,
    description: blank ? "" : p.description };
}
export const errorText = (e: unknown) => e instanceof Error ? e.message : "Unexpected error.";
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return <label className="field"><span>{label}</span>{children}</label>;
}
export function Text({ label, value, onChange, disabled, placeholder }: {
  label: string; value: string; onChange: (v: string) => void; disabled?: boolean; placeholder?: string;
}) {
  return <Field label={label}><input value={value} disabled={disabled} placeholder={placeholder} onChange={e => onChange(e.target.value)} /></Field>;
}
export function Num({ label, value, onChange, min = 1, step = 1, optional = false }: {
  label: string; value: number | null; onChange: (v: number) => void; min?: number; step?: number; optional?: boolean;
}) {
  return <Field label={label}><input type="number" min={min} step={step} value={value === null || Number.isNaN(value) ? "" : value}
    placeholder={optional ? "Provider default" : "Required"}
    onChange={e => onChange(e.target.valueAsNumber)} /></Field>;
}
export function Select({ label, value, onChange, children }: {
  label: string; value: string | number; onChange: (v: string) => void; children: ReactNode;
}) {
  return <Field label={label}><select aria-label={label} value={value} onChange={e => onChange(e.target.value)}>{children}</select></Field>;
}
export function Check({ label, value, onChange }: { label: string; value: boolean; onChange: (v: boolean) => void }) {
  return <label className="check"><input type="checkbox" checked={value} onChange={e => onChange(e.target.checked)} />{label}</label>;
}
export function Metadata({ item, update, editing }: {
  item: Preset; update: (patch: Partial<Pick<Preset, "id" | "name" | "description">>) => void; editing: boolean;
}) {
  return <div className="grid two">
    <Text label="Name" value={item.name} onChange={name => update({ name })} />
    <Text label="Preset ID" value={item.id} disabled={editing} placeholder="my-preset-v1" onChange={id => update({ id })} />
    <div className="wide"><Text label="Description" value={item.description} onChange={description => update({ description })} /></div>
  </div>;
}
export const Json = ({ value }: { value: unknown }) => <pre>{JSON.stringify(value, null, 2)}</pre>;
export function ModelDetails({ model }: { model: Model }) {
  if (model.providerProfileId === "mock") return <p>Offline simulation · No API calls</p>;
  return <p>{model.model} · Temperature {model.temperature ?? "default"} · {model.maxTokens ?? "Default"} tokens · {model.timeoutMs} ms · {model.maxRetries} retries</p>;
}
export function Status({ provider }: {provider: ProviderStatus}) {
  const ok = provider.provider === "mock" || (provider.keyConfigured && provider.addressConfigured);
  return <span className={"badge " + (ok ? "ok" : "warn")}>{provider.provider === "mock" ? "Offline" : ok ? "Configured" : "Not configured"}</span>;
}
