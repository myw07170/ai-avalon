import { useRef, useState } from "react";
import { l, label, message, name, t } from "./i18n";
import type { Experiment } from "../core/presets";

import type { Confirmation, RunInfo } from "../core/runs";
import { api, Check, errorText, modeNames, thinkingSummary } from "./shared";

import {Frozen} from "./ExperienceSetup";
function Offline() {
  return (
    <p className="offline">
      {t("Offline simulation · No API calls. Mock checks the workflow and cannot measure model ability.")}
    </p>
  );
}
type Intent =
  | { operation: "start"; experiment: Experiment }
  | { operation: "resume" | "rerun"; sourceId: string };
export function Launch({
  intent,
  disabled,
  onStart,
}: {
  intent: Intent;
  disabled?: boolean;
  onStart?: () => void;
}) {
  const [summary, setSummary] = useState<Confirmation>();
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [accept, setAccept] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const caption =
    intent.operation === "start"
      ? t("Start Experiment")
      : intent.operation === "resume"
        ? t("Resume")
        : t("Run Again");
  async function review() {
    setError("");
    setBusy(true);
    setAccept(false);
    setSummary(undefined);
    dialog.current?.showModal();
    try {
      setSummary(await api<Confirmation>("runs/prepare", "POST", intent));
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  async function confirm(c: Confirmation) {
    setBusy(true);
    setError("");
    try {
      const path = c.operation === "start" ? "runs" : "runs/" + c.sourceId + "/" + c.operation;
      const run = await api<RunInfo>(path, "POST", { token: c.token, acceptCharges: accept });
      dialog.current?.close();
      onStart?.();
      window.dispatchEvent(new Event("lab:update"));
      location.hash = "#runs/" + run.runId + "/monitor";
    } catch (err) {
      setError(errorText(err));
    } finally {
      setBusy(false);
    }
  }
  const s = summary?.snapshot;
  const remote = s?.experiment.executionMode === "remote";
  const models = Array.from(new Set([s?.groupA.model.model, s?.groupB?.model.model].filter(Boolean)));
  return (
    <>
      <button
        className={intent.operation === "rerun" ? "" : "primary"}
        disabled={busy || disabled}
        onClick={review}
      >
        {caption}
      </button>
      <dialog
        ref={dialog}
        aria-label={t("Review experiment")}
        onCancel={(e) => {
          if (busy) e.preventDefault();
        }}
      >
        <h2>{summary ? name(s!.experiment) : t("Review experiment")}</h2>
        {summary && s && (
          <>
            <p>
              {label(modeNames[s.experiment.experimentMode])} · {remote ? "Remote" : "Mock"}
            </p>
            <Frozen groups={[s.groupA,s.groupB]}/>
            <dl className="facts">
              <dt>{t("Group A")}</dt>
              <dd>
                {name(s.groupA.harness)} · {name(s.groupA.model)}
                {remote && ` · ${t("Deep thinking")} ${thinkingSummary(s.groupA.model)}`}
              </dd>
              {s.groupB && (
                <>
                  <dt>{t("Group B")}</dt>
                  <dd>
                    {name(s.groupB.harness)} · {name(s.groupB.model)}
                    {remote && ` · ${t("Deep thinking")} ${thinkingSummary(s.groupB.model)}`}
                  </dd>
                </>
              )}
              <dt>{t("Model")}</dt>
              <dd>{remote ? models.join(" / ") : t("Offline Mock")}</dd>
              <dt>{l("Trace detail level","决策采集级别")}</dt>
              <dd>{s.experiment.traceDetailLevel==="detailed"?l("Detailed · includes private memory","详细 · 含私人记忆"):l("Basic","基础")}</dd>
              <dt>{t("Scenario")}</dt>
              <dd>
                {name(s.scenario)} · v{s.scenario.version}
              </dd>
              <dt>{t("Evaluation")}</dt>
              <dd>
                {name(s.evaluation)} · v{s.evaluation.version}
              </dd>
              <dt>{t("Players")}</dt>
              <dd>
                {s.scenario.playerCount} · {s.scenario.locale}
              </dd>
              <dt>{t("Seeds")}</dt>
              <dd>
                {s.experiment.seedCount} {t("from")} {s.experiment.seedStart}
              </dd>
              <dt>{t("Games")}</dt>
              <dd>
                {summary.gameCount} {t("games")} · {summary.pairCount} {t("pairs")}
              </dd>
              <dt>{t("Game concurrency")}</dt>
              <dd>{s.experiment.concurrency}</dd>
              {remote && (
                <>
                  <dt>{t("Request concurrency")}</dt>
                  <dd>{s.experiment.requestConcurrency ?? s.experiment.concurrency}</dd>
                </>
              )}
              <dt>{t("Max API calls")}</dt>
              <dd>{s.experiment.maxApiCalls.toLocaleString()}</dd>
              {summary.operation === "resume" && (
                <>
                  <dt>{t("Games to run")}</dt>
                  <dd>{summary.remainingGames}</dd>
                  <dt>{t("API budget")}</dt>
                  <dd>
                    {summary.reserved} {t("used")} · {s.experiment.maxApiCalls - summary.reserved} {t("left")}{" "}
                    · {summary.uncertain} {t("uncertain")}
                  </dd>
                </>
              )}
            </dl>
            {summary.warnings.map((w, i) => (
              <p key={i} className="warning">
                {message(w)}
              </p>
            ))}
            {remote ? (
              <>
                <p className="warning">
                  {t(
                    "Remote requests may cost money. Retries count toward the limit. Interrupted games restart from the beginning and may incur additional charges.",
                  )}
                </p>
                <Check
                  label={t("I authorize paid model requests within this call limit")}
                  value={accept}
                  onChange={setAccept}
                />
              </>
            ) : (
              <Offline />
            )}
          </>
        )}
        {error && <div role="alert">{error}</div>}
        {busy && <p role="status">{summary ? t("Starting…") : t("Checking configuration…")}</p>}
        <div className="row end">
          <button disabled={busy} onClick={() => dialog.current?.close()}>
            {t("Cancel")}
          </button>
          {summary && (
            <button
              className="primary"
              disabled={busy || (remote && !accept)}
              onClick={() => confirm(summary)}
            >
              {caption}
            </button>
          )}
        </div>
      </dialog>
    </>
  );
}
