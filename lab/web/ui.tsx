import { useState, useEffect, type ReactNode } from "react";
import { api, errorText, Field, Select } from "./shared";
import { language, t, label, l } from "./i18n";
export const query = () => new URLSearchParams(location.hash.split("?")[1]);
export function update(values: Record<string, string | number>, replace = false) {
  const q = query();
  if (!("page" in values)) q.delete("page");
  for (const [key, value] of Object.entries(values))
    if (value === "") q.delete(key);
    else q.set(key, String(value));
  const hash = location.hash.split("?")[0] + (q.size ? "?" + q : "");
  // Controlled fields need the updated route before React restores their value.
  if (replace) history.replaceState(null, "", hash);
  else history.pushState(null, "", hash);
  window.dispatchEvent(new Event("hashchange"));
}
export function params(keys: string[], dates = false) {
  const q = query(),
    out = new URLSearchParams();
  for (const key of keys) if (q.get(key)) out.set(key, q.get(key)!);
  if (dates)
    for (const key of ["from", "to"]) {
      const v = q.get(key);
      if (!v) continue;
      const date = new Date(v + "T00:00:00");
      if (key === "to") date.setDate(date.getDate() + 1);
      if (!isNaN(+date)) out.set(key, date.toISOString());
    }
  return out;
}
export const day = (d: Date) => new Date(+d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 10);
export const date = (v?: string | null) =>
  v ? new Date(v).toLocaleString(language === "zh" ? "zh-CN" : "en-GB") : "—";
export const num = (v: number | null | undefined, digits = 2) =>
  v == null ? "N/A" : v.toLocaleString(language, { maximumFractionDigits: digits });
export const pct = (v: number | null | undefined) => (v == null ? "N/A" : num(v * 100) + "%");
export const duration = (ms: number) =>
  ms < 1000
    ? ms + " ms"
    : [Math.floor(ms / 3600000), Math.floor(ms / 60000) % 60, Math.floor(ms / 1000) % 60]
        .map((v) => String(v).padStart(2, "0"))
        .join(":");
export const wake = () => window.dispatchEvent(new Event("lab:update"));
export function useApi<T>(path: string | undefined, interval = 0, body?: unknown) {
  const payload = JSON.stringify(body);
  const key = path + ":" + payload;
  const [state, set] = useState<{ key: string; value?: T; error?: string }>();
  const [tick, refresh] = useState(0);
  useEffect(() => {
    if (!path) return;
    const ctrl = new AbortController();
    let timer = 0;
    const reload = () => refresh((n) => n + 1);
    async function load() {
      try {
        const value = await api<T>(
          path!,
          payload ? "POST" : "GET",
          payload ? JSON.parse(payload) : undefined,
          ctrl.signal,
        );
        if (!ctrl.signal.aborted) set({ key, value });
      } catch (e) {
        if (!ctrl.signal.aborted)
          set((prev) => ({
            key,
            value: path?.endsWith("/progress") && prev?.key === key ? prev.value : undefined,
            error: errorText(e),
          }));
      }
      if (!ctrl.signal.aborted && interval)
        timer = window.setTimeout(load, document.hidden ? Math.max(interval, 5000) : interval);
    }
    void load();
    window.addEventListener("focus", reload);
    window.addEventListener("online", reload);
    window.addEventListener("lab:update", reload);
    return () => {
      ctrl.abort();
      clearTimeout(timer);
      window.removeEventListener("focus", reload);
      window.removeEventListener("online", reload);
      window.removeEventListener("lab:update", reload);
    };
  }, [path, interval, payload, key, tick]);
  const current = state?.key === key ? state : undefined;
  const status = current?.error ? (
    <div role="alert">
      {current.error} <button onClick={wake}>{t("Retry")}</button>
    </div>
  ) : !current && path ? (
    <p role="status">{t("Loading…")}</p>
  ) : null;
  return { value: current?.value, status };
}
export function Filter({
  id,
  title,
  options,
  type = "text",
}: {
  id: string;
  title: string;
  options?: Record<string, string> | string[];
  type?: string;
}) {
  const v = query().get(id) ?? "";
  return options ? (
    <Select label={title} value={v} onChange={(val) => update({ [id]: val })}>
      <option value="">{t("All")}</option>
      {(Array.isArray(options) ? options.map((x) => [x, label(x)] as const) : Object.entries(options)).map(
        ([key, name]) => (
          <option key={key} value={key}>
            {name}
          </option>
        ),
      )}
    </Select>
  ) : (
    <Field label={title}>
      <input type={type} value={v} onChange={(e) => update({ [id]: e.target.value }, true)} />
    </Field>
  );
}
export function Dates() {
  return (
    <>
      <Filter id="from" title={t("From")} type="date" />
      <Filter id="to" title={t("Through")} type="date" />
    </>
  );
}
export function Pager({ total, size = 20 }: { total: number; size?: number }) {
  const page = Number(query().get("page")) || 0;
  return (
    <div className="pager row">
      <small>
        {num(total)} · {page + 1} / {Math.max(1, Math.ceil(total / size))}
      </small>
      <button disabled={!page} onClick={() => update({ page: page - 1 })}>
        {t("Previous")}
      </button>
      <button disabled={(page + 1) * size >= total} onClick={() => update({ page: page + 1 })}>
        {t("Next")}
      </button>
    </div>
  );
}
export function Table({ heads, rows }: { heads: ReactNode[]; rows: ReactNode[][] }) {
  return rows.length ? (
    <div className="scroll" tabIndex={0}>
      <table>
        <thead>
          <tr>
            {heads.map((h, i) => (
              <th scope="col" key={i}>
                {h}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={i}>
              {row.map((v, j) => (
                <td key={j}>{v ?? "N/A"}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  ) : (
    <p>{t("No data")}</p>
  );
}
export function Badge({ value }: { value: string }) {
  return (
    <span
      className={
        "badge " +
        (["completed", "ready", "available"].includes(value)
          ? "ok"
          : ["running", "planned"].includes(value)
            ? ""
            : "warn")
      }
    >
      {label(value)}
    </span>
  );
}
export function Bar({
  value,
  max = 1,
  group,
  title,
}: {
  value: number | null;
  max?: number;
  group?: string | null;
  title: string;
}) {
  if (value === null) return null;
  return (
    <svg
      className={"barplot " + (group ?? "")}
      viewBox="0 0 100 8"
      preserveAspectRatio="none"
      role="img"
      aria-label={title}
    >
      <rect width="100" height="8" rx="2" fill="#eaf0f6" />
      <rect width={max > 0 ? (value / max) * 100 : 0} height="8" rx="2" fill="currentColor" />
    </svg>
  );
}
export const truth = (v?: boolean | null) => (v == null ? "N/A" : v ? t("Yes") : t("No"));
export const statusList = ["planned", "running", "completed", "failed", "cancelled", "interrupted"];
export const scopeLabel = (s: string) =>
  s === "complete_pairs"
    ? t("Complete pairs")
    : s === "all_valid_games"
      ? t("All valid games")
      : l("Whole run", "整次运行");
