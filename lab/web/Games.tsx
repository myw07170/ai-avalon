import type { Inspection, searchGames } from "../server/inspect";
import type { Run } from "./Runs";
import {moduleLabel} from "./PromptEditor";
import { Select, ModelDetails } from "./shared";
import { name, label, t, l } from "./i18n";
import {
  useApi,
  Table,
  Badge,
  Filter,
  params,
  Pager,
  statusList,
  update,
  query,
  date,
  num,
  truth,
} from "./ui";
export function Games({ id, live }: { id: string; live: boolean }) {
  const q = params([
    "page",
    "seed",
    "pairId",
    "status",
    "winner",
    "reason",
    "group",
    "flag",
    "fallback",
    "rescue",
  ]);
  const base = "runs/" + id + "/games";
  const { value, status } = useApi<ReturnType<typeof searchGames>>(base + "/search?" + q, live ? 2500 : 0);
  return (
    <>
      <div className="filters">
        <Filter id="seed" title={t("Seed")} type="number" />
        <Filter id="pairId" title={t("Pair") + " ID"} />
        <Filter id="status" title={t("Status")} options={statusList} />
        <Filter id="winner" title={t("Winner")} options={["GOOD", "EVIL"]} />
        <Filter
          id="reason"
          title={t("Win reason")}
          options={["ASSASSINATION_HIT", "ASSASSINATION_MISS", "THREE_MISSIONS", "REJECT_LIMIT"]}
        />
        <Filter id="group" title={t("Winning group")} options={["A", "B"]} />
        {["fallback", "rescue"].map((k) => (
          <Filter key={k} id={k} title={label(k)} options={{ yes: t("Yes"), no: t("No") }} />
        ))}
        <Filter
          id="flag"
          title={t("Anomaly")}
          options={[
            "any",
            "retry",
            "fallback",
            "rescue",
            "missing",
            "uncertain",
            "uncommitted",
            "error",
            "observation",
          ]}
        />
        <a href={"#" + base}>{t("Reset filters")}</a>
      </div>
      {status}
      {value && (
        <section className="panel">
          <div className="bar">
            <h2>
              {t("Games")} · {value.total}
            </h2>
            <small>
              {t("Requests")} · {l("all attempts", "全部尝试")}
            </small>
          </div>
          <Table
            heads={[
              t("Game"),
              t("Seed"),
              t("Status"),
              t("Good") + " / " + t("Evil"),
              t("Winner"),
              t("Win reason"),
              t("Decisions"),
              t("Requests"),
              t("Anomaly"),
            ]}
            rows={value.items.map((g) => [
              <a href={"#" + base + "/" + g.gameId}>
                {g.gameId} ↗<small>{g.pairId}</small>
              </a>,
              g.seed,
              <Badge value={g.status} />,
              <>
                <b className="good">{g.good}</b> / <b className="evil">{g.evil}</b>
              </>,
              g.winner ? label(g.winner) + " · " + (g.winner === "GOOD" ? g.good : g.evil) : "—",
              label(g.winReason ?? g.failureReason ?? "—"),
              g.decisions,
              g.calls,
              g.flags.map(label).join(" · ") || "—",
            ])}
          />
          <Pager total={value.total} />
        </section>
      )}
    </>
  );
}
type Decision = Inspection["decisions"][number];
const seat = (id: number) => "#" + (id + 1);
function eventText({ event: e, content }: Inspection["timeline"][number]) {
  switch (e.kind) {
    case "GAME_STARTED":
      return t("Players") + " " + e.playerCount;
    case "LEADER_CHANGED":
      return l("Quest", "任务") + " " + (e.missionIndex + 1) + " · " + t("Leader") + " " + seat(e.leaderId);
    case "TEAM_PROPOSED":
      return seat(e.leaderId) + l(" proposes ", " 提议 ") + e.team.map(seat).join(" ");
    case "SPEECH":
      return (
        <>
          <strong>{seat(e.playerId)}</strong>　{content ?? l("Speech unavailable", "发言记录缺失")}
        </>
      );
    case "VOTE_RESOLVED":
      return Object.keys(e.votes).length ? (
        <>
          {e.approved ? l("Approved", "通过") : l("Rejected", "否决")}　
          {Object.entries(e.votes).map(([id, v]) => (
            <b className={v ? "good" : "evil"} key={id}>
              {seat(+id)} {v ? "✓" : "×"}　
            </b>
          ))}
        </>
      ) : (
        l("Forced pass · no ballot", "强制通过 · 未投票")
      );
    case "MISSION_RESOLVED":
      return (
        l("Quest ", "任务 ") +
        (e.missionIndex + 1) +
        (e.succeeded ? l(" succeeded", " 成功") : l(" failed", " 失败")) +
        " · " +
        l("Fail cards ", "失败票 ") +
        e.failCount
      );
    case "ASSASSINATION":
      return (
        seat(e.assassinId) +
        " → " +
        seat(e.targetId) +
        " · " +
        label(e.hit ? "ASSASSINATION_HIT" : "ASSASSINATION_MISS")
      );
    case "GAME_OVER":
      return label(e.winner) + " · " + label(e.reason);
  }
}
function actionText(a: NonNullable<Decision["committedAction"]>) {
  switch (a.type) {
    case "PROPOSE_TEAM":
      return a.team.map(seat).join(" ") + " · " + a.statement;
    case "SPEAK":
      return a.content;
    case "CAST_VOTE":
      return a.approve ? l("Approve", "赞成") : l("Reject", "否决");
    case "CAST_MISSION_CARD":
      return a.success ? l("Success card", "成功票") : l("Fail card", "失败票");
    case "ASSASSINATE":
      return l("Target ", "目标 ") + seat(a.targetId);
  }
}
function DecisionDetail({ d }: { d: Decision }) {
  const a = d.committedAction;
  return (
    <div className="detail">
      <code>{d.decisionId}</code>
      <p>
        {date(d.startedAt)} → {date(d.finishedAt)} · {d.errorCategory ?? label(d.status)} · {num(d.latencyMs)}{" "}
        ms
      </p>
      <p>
        {t("Action")}　
        {a ? (
          <>
            <b>{a.type}</b> · {actionText(a)}
          </>
        ) : d.commitIndex == null ? (
          t("Uncommitted")
        ) : (
          l("Protected or unavailable", "受保护或记录缺失")
        )}
      </p>
      <p>
        {t("fallback")} {truth(d.fallback)} · {t("rescue")} {truth(d.rescued)} ·{" "}
        {l("Legality checked", "合法性检查")} {truth(d.legalityChecked)}
      </p>
      {d.calls.length > 0 && (
        <Table
          heads={[
            t("Attempt"),
            t("Provider"),
            t("Model"),
            t("Status"),
            t("Error"),
            t("Input"),
            t("Output"),
            t("Total"),
            l("Cached","缓存"),l("Reasoning","推理"),l("Input estimate","输入估算"),l("Retry extra","重试增量"),
            t("Latency"),
          ]}
          rows={d.calls.map((c) => [
            <>
              {c.attemptIndex + 1}
              <small>{c.callId}</small>
            </>,
            c.providerProfileId,
            <>
              {c.requestedModel}
              <small>{c.actualModel}</small>
            </>,
            c.uncertain ? t("uncertain") : label(c.status),
            c.errorCategory ?? c.parseStatus,
            num(c.inputTokens),
            num(c.outputTokens),
            num(c.totalTokens) + (c.totalDerived ? " *" : ""),
            num(c.cachedTokens),num(c.reasoningTokens),num(c.estimatedInput),num(c.retryTokens),
            num(c.latencyMs) + " ms",
          ])}
        />
      )}
      {d.profile&&<details>
        <summary>{l("Prompt estimate","提示词估算")} · {num(d.profile.estimatedInput)} / {num(d.profile.targetTokens)} · {d.profile.tokenizer}</summary>
        <small>{l("Excess tokens","超出 Token")} {d.profile.excessTokens}</small>
        <Table heads={[l("Module","模块"),"Token",l("Trim reason","裁剪原因")]}
          rows={Array.from(new Set([...Object.keys(d.profile.modules),...Object.keys(d.profile.cuts)])).map(k=>[
            moduleLabel(k),num(Reflect.get(d.profile!.modules,k)),Reflect.get(d.profile!.cuts,k)??"—"
          ])}/>
      </details>}
      <div className="stats">
        {(
          [
            ["history", d.history],
            ["memory", d.memory],
            ["reflection", d.memory?.reflection],
            ["experience", d.experience],
          ] as const
        ).map(([k, obj]) => (
          <div key={k}>
            <h3>{label(k)}</h3>
            {obj ? (
              <>
                {Object.entries(obj)
                  .filter(([k]) => k !== "reflection")
                  .map(([key, v]) => (
                    <div key={key}>
                      <small>{label(key)}</small>{" "}
                      {typeof v === "boolean" ? truth(v) : v == null ? "N/A" : String(v)}
                    </div>
                  ))}
              </>
            ) : (
              "N/A"
            )}
          </div>
        ))}
      </div>
    </div>
  );
}
export function Inspector({ run, game, live }: { run: Run; game: string; live: boolean }) {
  const base = "runs/" + run.runId,
    link = "#" + base + "/games";
  const q = query();
  const { value: x, status } = useApi<Inspection>(
    base + "/inspect/" + game + "?" + params(["attempt"]),
    live ? 2000 : 0,
  );
  if (!x) return status;
  const { game: g, selected: a } = x;
  const winningGroup = g.winner === "GOOD" || g.winner === "EVIL" ? g.groupAssignment?.[g.winner] : undefined;
  const choice = q.get("decision"),
    filter = q.get("filter");
  const decisions = x.decisions.filter(
    (d) =>
      !filter ||
      (filter === "fallback"
        ? d.fallback
        : filter === "rescue"
          ? d.rescued
          : filter === "uncommitted"
            ? d.commitIndex == null
            : filter === "retry"
              ? d.calls.some((c) => c.attemptIndex > 0)
              : d.errorCategory || d.calls.some((c) => c.errorCategory || c.uncertain)),
  );
  return (
    <>
      {status}
      <section className="panel">
        <div className="bar">
          <h2>
            {t("Game Inspector")} · {game}
          </h2>
          {x.pair && (
            <a href={link + "/" + x.pair}>
              {t("Paired games")} · {x.pair} →
            </a>
          )}
        </div>
        <code>
          {run.runId} / {g.pairId ?? "—"} / {g.gameId}
        </code>
        <div className="row">
          <Badge value={g.status} />
          {g.winner && (
            <strong className={winningGroup}>
              {t("Winner")} · {label(g.winner)}
              {winningGroup && " · " + winningGroup}　{label(g.winReason ?? "—")}
            </strong>
          )}
          <b>
            {t("Seed")} {g.seed}
          </b>
          <span>
            {t("Leader")} {g.initialLeaderId == null ? "—" : seat(g.initialLeaderId)}
          </span>
          <span>
            {g.locale} · {name(run.snapshot.scenario)} v{run.snapshot.scenario.version}
          </span>
          <a href={"#" + base + "/configuration"}>{t("Configuration")} →</a>
        </div>
        <p>
          {t("Rules")} · {g.config?.missions.map((m) => m.teamSize + "/" + m.failsRequired).join(" · ")} (
          {l("team size / fail threshold", "队伍人数 / 失败阈值")}) · {t("Rejection limit")}{" "}
          {g.config?.maxRejects} · {t("Force pass on last attempt")} {truth(g.config?.forcePassOnLastAttempt)}
        </p>
        {g.visible ? (
          <Table
            heads={[t("Seat"), t("Role"), t("Factions"), t("Persona"), t("Group"), "Harness", t("Model")]}
            rows={g.players.map((p) => {
              const group = p.groupId === "A" ? run.snapshot.groupA : run.snapshot.groupB;
              return [
                p.seat,
                label(p.role),
                label(p.faction),
                <>
                  {g.seats.find((s) => s.playerId === p.playerId)?.name}
                  <small>{p.personaId}</small>
                </>,
                <b className={p.groupId}>{p.groupId}</b>,
                (group ? name(group.harness) : p.harnessPresetId) + " v" + p.harnessVersion,
                <>
                  {group ? name(group.model) : p.modelPresetId} v{p.modelVersion}
                  {group && <ModelDetails model={group.model} frozen />}
                </>,
              ];
            })}
          />
        ) : (
          <p className="warning">
            {l(
              "Identities and private actions are protected until the seed has finished and this game is complete.",
              "仅在本局完成且该种子全部对局结束后开放身份与已结算动作。",
            )}
          </p>
        )}
        {a && (
          <>
            <Select
              label={t("Attempt")}
              value={a.gameAttemptId}
              onChange={(attempt) => update({ attempt, decision: "" })}
            >
              {x.attempts.map((v) => (
                <option key={v.gameAttemptId} value={v.gameAttemptId}>
                  {v.attemptIndex == null ? "—" : v.attemptIndex + 1} · {label(v.status)} · {v.gameAttemptId}
                </option>
              ))}
            </Select>
            <p>
              {date(a.startedAt)} → {date(a.finishedAt)} · {a.errorCategory ?? label(a.status)}
            </p>
          </>
        )}
      </section>
      <div className="tabs">
        {[t("Timeline"), t("Decisions")].map((k, i) => (
          <button
            key={k}
            aria-pressed={Number(q.get("section")) === i}
            onClick={() => update({ section: i })}
          >
            {k} · {i ? x.decisions.length : x.timeline.length}
          </button>
        ))}
      </div>
      {q.get("section") !== "1" ? (
        <section className="panel timeline">
          {!x.timeline.length && t("No data")}
          {x.timeline.map((e) => (
            <div key={e.position} className={"event " + e.event.kind}>
              <code>{String(e.position + 1).padStart(2, "0")}</code>
              <div>{eventText(e)}</div>
            </div>
          ))}
        </section>
      ) : (
        <section className="panel">
          <Filter
            id="filter"
            title={t("Anomaly")}
            options={["fallback", "rescue", "retry", "error", "uncommitted"]}
          />
          <small>
            {l(
              "Commit · seat · decision · source · requests · latency. * Derived total.",
              "提交顺序 · 座位 · 决策 · 来源 · 请求 · 延迟。* 表示推导的总量。",
            )}
          </small>
          {!decisions.length && t("No data")}
          {decisions.map((d) => (
            <div key={d.decisionId}>
              <button
                className="decision"
                aria-expanded={choice === d.decisionId}
                onClick={() => update({ decision: choice === d.decisionId ? "" : d.decisionId })}
              >
                <code>{d.commitIndex == null ? t("Uncommitted") : d.commitIndex + 1}</code>
                <b>{d.playerId == null ? "—" : seat(d.playerId)}</b>
                <span>{label(d.kind ?? "—")}</span>
                <span>{label(d.source ?? "—")}</span>
                <span>
                  {d.calls.length} · {num(d.latencyMs)} ms
                </span>
                <span className="evil">
                  {[d.fallback && t("fallback"), d.rescued && t("rescue"), d.errorCategory]
                    .filter(Boolean)
                    .join(" ")}
                </span>
                <b>{choice === d.decisionId ? "−" : "+"}</b>
              </button>
              {choice === d.decisionId && <DecisionDetail d={d} />}
            </div>
          ))}
        </section>
      )}
    </>
  );
}
