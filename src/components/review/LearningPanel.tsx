"use client";

import Link from "next/link";
import { ManualLearning } from "./ManualLearning";
import type { LearningStage } from "@/lib/reviews";
import { useEffect, useState } from "react";
import { BookOpen } from "lucide-react";
import { useLocale, useMessages } from "@/i18n/useMessages";
import type { Change } from "@/lib/ai/harness/experience/apply";
import type { Entry } from "@/lib/ai/harness/experience/model";
import type { LearningTrace } from "@/lib/ai/harness/experience/learning";

type Report = {
  stage: LearningStage;
  confirmedAt?: string | null;
  endedAt: string;
  runId: string;
  method?: "public" | "detailed";
  enabled: boolean;
  unavailable?: "MODEL" | "DATA";
  reports: Report[];
  model?: string;
  provider?: string;
  endpoint?: string;
  total: number;
  attempt: number;
  source: "platform" | "user";
  retryable: boolean;
  steps: {
    seat: number;
    attempt: number;
    state: string;
    busy: boolean;
    metrics?: LearningTrace & { sent?: boolean };
  }[];
  summary: {
    changes?: (Change & { current: Pick<Entry, "version" | "mode" | "locked"> | null })[];
    skipped?: string[];
    counterexamples?: { id: string; title: string; reason: string }[];
  };
};
export function LearningPanel({ id }: { id: string }) {
  const m = useMessages().experience;
  const locale = useLocale();
  const [issue, setIssue] = useState("");
  function explain(code: string) {
    switch (code) {
      case "BUDGET":
      case "PAUSED":
      case "RATE":
      case "INVALID_OUTPUT":
      case "INVALID_JSON":
      case "INVALID_FORMAT":
      case "INVALID_ENUM":
      case "INVALID_SCOPE":
      case "PRIVACY":
      case "LEARNING_INTERNAL":
      case "CONTEXT_LIMIT":
      case "PROVIDER_TIMEOUT":
      case "PROVIDER_REJECTED":
      case "PROVIDER_UNAVAILABLE":
      case "CONFIG_MISSING":
        return m[code];
      case "CONFLICT":
      case "MISSING":
        return m.changedGame;
      default:
        return m.error;
    }
  }
  function diagnostics(run: Report) {
    return run.steps?.map(({ seat, attempt, metrics }) => {
      const code = metrics?.error ?? metrics?.issue?.code;
      if (!code) return null;
      const step = seat >= 0 ? "AI " + (seat + 1) : run.method === "public" ? m.public : m.curationStep;
      return (
        <p key={seat + "-" + attempt} className="break-words text-muted">
          {run.attempt > 0 && (attempt ? m.secondPass : m.firstPass) + " · "}
          {step} · {metrics?.error && m.failedStep + " · "}
          {!!metrics?.rejected && m.rejectedFindings(metrics.rejected) + " · "}
          {explain(code)}
          {metrics?.httpStatus && " · HTTP " + metrics.httpStatus}
          {metrics?.issue && metrics.issue.path !== "$" && (
            <code className="ml-2 break-all text-xs">{metrics.issue.path}</code>
          )}
        </p>
      );
    });
  }
  const [report, setReport] = useState<Report | null>();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  const [revision, refresh] = useState(0);
  const [apiKey, setKey] = useState("");
  const path = "/api/game-sessions/" + id + "/learning";
  useEffect(() => {
    let active = true,
      timer: ReturnType<typeof setTimeout>;
    async function read() {
      clearTimeout(timer);
      try {
        const r = await fetch(path, { cache: "no-store" });
        if (!r.ok) throw Error();
        const data: Report | null = await r.json();
        if (!active) return;
        setError(false);
        setReport(data);
        if (data && ["queued", "reviewing", "curating"].includes(data.stage))
          timer = setTimeout(read, document.hidden ? 15000 : 2500);
      } catch {
        if (active) setError(true);
      }
    }
    void read();
    window.addEventListener("focus", read);
    return () => {
      active = false;
      clearTimeout(timer);
      window.removeEventListener("focus", read);
    };
  }, [path, revision]);
  const reload = () => {
    setError(false);
    setIssue("");
    refresh((n) => n + 1);
  };
  const failure = error && (
    <p className="text-mordred" role="alert">
      {issue || m.error}{" "}
      <button className="ui-button" onClick={reload}>
        {m.reload}
      </button>
    </p>
  );
  if (!report) return failure;
  const byok = report.source === "user";
  const done = report.steps.filter((s) => s.seat >= 0 && s.state === "ok").length;
  const running = report.stage === "queued" || report.stage === "reviewing" || report.stage === "curating";
  const wait = running && byok && !report.steps.some((s) => s.busy && ["claimed", "sent"].includes(s.state));
  const retry = report.retryable;
  const changes = report.summary.changes ?? [];
  const skips = report.summary.skipped ?? [];
  const calls = report.steps.filter((s) => s.metrics?.sent || s.state === "unknown" || s.state === "sent");
  async function resume() {
    if (!report || busy) return;
    if (retry && !confirm([m.retryWarning, report.total - done + 1, byok ? m.charged : m.platform].join(" ")))
      return;
    setBusy(true);
    setKey("");
    try {
      for (let i = 0; i < 10; i++) {
        const action = retry && i === 0 ? "retry" : "continue";
        const response = await fetch(path + "/" + action, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            apiKey: byok ? apiKey : undefined,
            confirm: true,
            runId: report.runId,
            requestId: crypto.randomUUID(),
          }),
        });
        if (!response.ok) {
          setIssue(explain((await response.json()).code));
          throw Error();
        }
        if (!(await response.json()).more) break;
        reload();
      }
      reload();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  async function patch(id: string, delta: object) {
    setBusy(true);
    try {
      const lib = await (await fetch("/api/experience", { cache: "no-store" })).json();
      const entry = lib.entries.find((e: Entry) => e.id === id);
      const expected = report?.summary.changes?.find((c) => c.id === id)?.current;
      if (!entry || entry.version !== expected?.version) throw Error();
      const response = await fetch("/api/experience/" + id, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ revision: lib.revision, ...delta }),
      });
      if (!response.ok) throw Error();
      reload();
    } catch {
      setError(true);
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="ui-panel mt-5 w-full space-y-3 p-4 text-left text-sm sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="font-display text-lg text-brass">{m.learning}</h3>
        <Link className="ui-button" href="/experience">
          <BookOpen size={16} />
          {m.title}
        </Link>
      </div>
      <Link href={"/reviews/" + id} className="block text-xs text-muted underline">
        {m.gameCount} · {new Date(report.endedAt).toLocaleString(locale)} · {id.slice(0, 8)}
      </Link>
      {report.confirmedAt === null && report.stage === "failed" && <p>{m.legacy}</p>}
      <p aria-live="polite">
        {m[report.stage]} {report.method && " · " + m[report.method]}
        {!!report.total && (
          <>
            {" "}
            · {done} / {report.total} AI
          </>
        )}
      </p>
      {!report.enabled && <p>{m.PAUSED}</p>}
      {report.unavailable && <p>{m[report.unavailable]}</p>}
      {!running && !retry && (
        <ManualLearning
          ids={[id]}
          onChange={reload}
          disabled={!report.enabled || !!report.unavailable}
          label={["unlearned", "unavailable"].includes(report.stage) ? m.learnGame : m.learnAgain}
        />
      )}
      {wait && <p>{m.pendingKey}</p>}
      {diagnostics(report)}
      {report.summary.counterexamples?.map((c) => (
        <p key={c.id}>
          {m.counter} · {c.title} · {c.reason}
        </p>
      ))}
      {report.reports.length > 0 && (
        <details className="space-y-2">
          <summary className="cursor-pointer text-brass">
            {m.past} · {report.reports.length}
          </summary>
          {report.reports.map((old) => (
            <article className="border-t border-ink-line pt-2" key={old.runId}>
              <p>
                {m[old.stage]} · {old.method && m[old.method]}
              </p>
              {diagnostics(old)}
              {old.summary.changes?.map((c, i) => (
                <p key={i}>
                  {m[c.op]} · {c.title} · {c.reason}
                </p>
              ))}
              {old.summary.counterexamples?.map((c) => (
                <p key={c.id}>
                  {m.counter} · {c.title} · {c.reason}
                </p>
              ))}
            </article>
          ))}
        </details>
      )}
      {running && <progress className="w-full accent-brass" max={report.total + 1} value={done} />}
      {report.steps.some((s) => s.state === "unknown") && <p className="text-mordred">{m.unknown}</p>}
      {report.stage === "complete" && !changes.length && <p>{m.emptyResult}</p>}
      {!!changes.length && (
        <p className="text-muted">
          {Array.from(new Set(changes.map((c) => c.op)))
            .map((k) => m[k] + " " + changes.filter((c) => c.op === k).length)
            .join(" · ")}
        </p>
      )}
      {changes.map((c, i) => (
        <article key={i} className="space-y-2 break-words border-t border-ink-line pt-3">
          <h4 className="text-brass">
            {m[c.op]} · {c.title}
          </h4>
          {c.before && c.before !== c.after && <del className="block text-muted">{c.before}</del>}
          {c.after && <p>{c.after}</p>}
          <p className="text-muted">{c.reason}</p>
          {c.current ? (
            <div className="flex flex-wrap items-center gap-2">
              {c.current.version !== c.version && <span>{m.changed}</span>}
              <Link href={"/experience?id=" + c.id} className="ui-button">
                {m.edit}
              </Link>
              {!c.current.locked && (
                <button className="ui-button" disabled={busy} onClick={() => patch(c.id, { locked: true })}>
                  {m.lock}
                </button>
              )}
              {c.current.mode !== "DISABLED" && (
                <button
                  className="ui-button"
                  disabled={busy}
                  onClick={() => patch(c.id, { mode: "DISABLED" })}
                >
                  {m.DISABLED}
                </button>
              )}
            </div>
          ) : (
            <span className="text-muted">{m.removed}</span>
          )}
        </article>
      ))}
      {!!skips.length && (
        <p className="text-muted">
          {m.skip} {skips.length} ·{" "}
          {skips.some((s) => s === "FULL" || s === "REQUIRED_LIMIT")
            ? m.capacity
            : skips.includes("CONFLICT")
              ? m.CONFLICT
              : m.protection}
        </p>
      )}
      {report.stage !== "unlearned" && (
        <p className="tabular text-xs text-muted">
          {m.calls} {calls.length} · Tokens{" "}
          {calls.length && calls.every((s) => s.metrics?.input !== undefined)
            ? calls.reduce((n, s) => n + s.metrics!.input! + s.metrics!.output!, 0)
            : "—"}
        </p>
      )}
      {(wait || retry) && report.enabled && !report.unavailable && !busy && (
        <div className="space-y-2">
          <p>
            {m.free} {byok && m.charged}
          </p>
          {byok && (
            <p className="break-all text-muted">
              {report.provider} · {report.model} · {report.endpoint}
            </p>
          )}
          {byok && (
            <label className="block">
              {m.key}
              <input
                type="password"
                autoComplete="off"
                className="ui-input mt-2 block w-full rounded-lg border border-ink-line p-2"
                value={apiKey}
                onChange={(ev) => setKey(ev.target.value)}
              />
            </label>
          )}
          <button className="ui-button" disabled={byok && !apiKey.trim()} onClick={resume}>
            {retry ? m.retry : m.resume}
          </button>
        </div>
      )}
      {failure}
    </section>
  );
}
