import { useEffect, useRef, useState, type ComponentType } from "react";
import type { Inspection } from "../server/inspect";
import type { DecisionSnapshotV1 } from "../core/snapshot";
import { l, label, t } from "./i18n";
import { Filter, query, update, date, num, pct, truth, useApi, Table } from "./ui";
import { Json } from "./shared";
import { moduleLabel } from "./PromptEditor";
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

type Decision = Inspection["decisions"][number];
type Usage = ComponentType<{ d: Decision }>;
const seat = (v: number | null) => (v == null ? "—" : "#" + (v + 1));
export function timelineLinks(x: Inspection) {
  const links = new Map<number, Decision[]>();
  if (!x.game.visible || x.selected?.status !== "completed") return links;
  const actions = x.decisions.filter((d) => d.committedAction),
    speeches = actions.filter((d) => d.kind === "TEAM_PROPOSAL" || d.kind === "SPEECH");
  const proposals = actions.filter((d) => d.kind === "TEAM_PROPOSAL");
  let proposal = 0;
  for (const { position, event: e } of x.timeline) {
    let group: Decision[] = [];
    if (e.kind === "TEAM_PROPOSED") {
      group = proposals.slice(proposal, proposal + 1);
      proposal++;
    }
    if (e.kind === "SPEECH" && speeches[e.seq]?.playerId === e.playerId) group = [speeches[e.seq]!];
    if (e.kind === "ASSASSINATION") group = actions.filter((d) => d.kind === "ASSASSINATION");
    if (e.kind === "MISSION_RESOLVED")
      group = actions.filter((d) => d.kind === "MISSION_CARD" && d.missionIndex === e.missionIndex);
    if (e.kind === "VOTE_RESOLVED" && Object.keys(e.votes).length) {
      const leader = proposals[proposal - 1];
      if (leader && leader.proposalAttempt != null)
        group = actions.filter(
          (d) =>
            d.kind === "VOTE" &&
            d.missionIndex === leader.missionIndex &&
            d.proposalAttempt === leader.proposalAttempt,
        );
    }
    links.set(position, group);
  }
  return links;
}
function anomaly(d: Decision) {
  const flags = [];
  if (d.fallback) flags.push("fallback");
  if (d.rescued) flags.push("rescue");
  if (d.commitIndex == null) flags.push("uncommitted");
  if (d.calls.some((c) => c.attemptIndex > 0)) flags.push("retry");
  if (d.calls.some((c) => c.uncertain)) flags.push("uncertain");
  if (d.calls.some((c) => !c.usageComplete)) flags.push("missing");
  if (d.errorCategory || d.calls.some((c) => c.errorCategory || c.parseStatus?.startsWith("invalid")))
    flags.push("error");
  return flags;
}
function Copy({ text }: { text: string }) {
  const [copied, set] = useState(false);
  return (
    <button
      onClick={async () => {
        try {
          await navigator.clipboard.writeText(text);
          set(true);
          setTimeout(() => set(false), 1600);
        } catch {
          alert(l("Copy failed. Select the text manually.", "复制失败，请手动选择文本。"));
        }
      }}
    >
      {copied ? "✓" : l("Copy", "复制")}
    </button>
  );
}
function Memory({ trace }: { trace: DecisionSnapshotV1 }) {
  const p = trace.privateState!,
    before = p.before.beliefs,
    after = p.after?.beliefs;
  const people = [
    ...new Set([...before.playerBeliefs, ...(after?.playerBeliefs ?? [])].map((b) => b.playerId)),
  ];
  const percent = (n?: number) => (n == null ? "—" : pct(n));
  return (
    <>
      <h3>{l("Current strategy", "当前策略")}</h3>
      <p>
        {before.currentStrategy ?? "—"} → {after?.currentStrategy ?? "—"}
      </p>
      <Table
        heads={[
          t("Seat"),
          l("Evil probability", "坏人概率"),
          l("Trust", "信任度"),
          l("Confidence", "置信度"),
        ]}
        rows={people.map((id) => {
          const a = before.playerBeliefs.find((b) => b.playerId === id),
            b = after?.playerBeliefs.find((b) => b.playerId === id);
          return [
            seat(id) + (p.changedPlayers.includes(id) ? " Δ" : ""),
            ...(["evilProbability", "trust", "confidence"] as const).map(
              (k) => percent(a?.[k]) + " → " + percent(b?.[k]),
            ),
          ];
        })}
      />
      {after?.playerBeliefs.map((b) => (
        <details key={b.playerId}>
          <summary>
            {seat(b.playerId)} ·{" "}
            {b.roleHypotheses?.map((h) => label(h.role) + " " + percent(h.probability)).join(" · ") ||
              l("Judgment", "判断")}
          </summary>
          <p>
            {l("Evidence", "证据")}　{b.evidence?.join(" · ") ?? "—"}
          </p>
          <p>
            {l("Counterevidence", "反证")}　{b.counterEvidence?.join(" · ") ?? "—"}
          </p>
          {b.perceivedBy && <Json value={b.perceivedBy} />}
        </details>
      ))}
      {[
        [l("Before", "决策前"), p.before],
        [l("Request memory", "请求记忆"), p.context],
        [l("Applied update", "实际增量"), p.applied],
        [l("After", "提交后"), p.after],
      ].map(([title, data]) => (
        <details key={String(title)}>
          <summary>{String(title)}</summary>
          <Json value={data} />
        </details>
      ))}
    </>
  );
}
function Panel({
  d,
  trace,
  tab,
  Usage,
  x,
  traceStatus,use,
}: {
  use?:unknown;
  traceStatus?: string;
  d: Decision;
  trace: DecisionSnapshotV1 | null;
  tab: number;
  Usage: Usage;
  x: Inspection;
}) {
  const p = trace?.prompt,
    o = trace?.observation,
    v = o?.view,
    player = x.game.players.find((p) => p.playerId === d.playerId);
  const unavailable = (
    <p>
      {!x.game.visible || x.selected?.status !== "completed"
        ? l("Protected", "受保护")
        : d.auto
          ? l("Not applicable · automatic action", "不适用 · 自动动作")
          : l("Unavailable", "不可用")}
    </p>
  );
  const current = d.committedAction;
  switch (tab) {
    case 0:
      return (
        <>
          <div className="row">
            <strong>
              {seat(d.playerId)} {label(player?.role ?? "—")} · {label(player?.faction ?? "—")}{" "}
              {player?.groupId}
            </strong>
            <span className="badge">
              {label(d.kind ?? "—")} · {label(d.source ?? "—")}
            </span>
            <span>{label(trace?.status ?? traceStatus ?? d.status)}</span>
          </div>
          <p>
            {l("Round", "轮次")} {d.missionIndex == null ? "—" : d.missionIndex + 1} · {l("Proposal", "提议")}{" "}
            {d.proposalAttempt == null ? "—" : d.proposalAttempt + 1} · {l("Batch", "批次")}{" "}
            {d.batchIndex ?? "—"}
          </p>
          {v && (
            <p>
              {label(v.phase)} · {t("Leader")} {seat(v.currentLeaderId)} ·{" "}
              <b className="good">{v.goodScore}</b> / <b className="evil">{v.evilScore}</b> ·{" "}
              {l("Proposed team", "当前队伍")} {v.proposedTeam?.map(seat).join(" ") ?? "—"}
            </p>
          )}
          <p>
            {date(d.startedAt)} → {date(d.finishedAt)} · {num(d.latencyMs)} ms
          </p>
          <div className="spec">
            <strong>{t("Action")}</strong>　
            {current
              ? actionText(current)
              : d.commitIndex == null
                ? t("Uncommitted")
                : l("Protected or unavailable", "受保护或不可用")}
          </div>
          <p>{d.errorCategory ?? anomaly(d).map(label).join(" · ")}</p>
          <code>{d.decisionId}</code>
          {trace ? (
            <details>
              <summary>{t("Configuration")}</summary>
              <Json value={trace.config} />
            </details>
          ) : (
            unavailable
          )}
        </>
      );
    case 1:
      return o && v ? (
        <>
          <h3>{l("Role knowledge", "角色知识")}</h3>
          <Json value={v.knowledge} />
          <h3>{l("Legal actions", "合法动作")}</h3>
          <Json value={o.legalActions} />
          <details>
            <summary>
              {l("Visible history", "可见历史")} · {v.speeches.length}
            </summary>
            <Json
              value={{ speeches: v.speeches, missions: v.missionHistory, proposals: v.proposalHistory }}
            />
          </details>
          <details>
            <summary>PlayerView · {t("Rules")}</summary>
            <Json value={v} />
          </details>
        </>
      ) : (
        unavailable
      );
    case 2:
      return (
        <>
          {d.profile && (
            <p>
              {d.profile.tokenizer} · {num(d.profile.estimatedInput)} / {num(d.profile.targetTokens)} Token
            </p>
          )}
          {p ? (
            <>
              <div className="bar">
                <strong>
                  {p.simulated
                    ? l("Mock rendering · not sent", "模拟渲染 · 未发送")
                    : l("Sent prompt", "实际提示词")}
                </strong>
                <Copy text={p.text} />
              </div>
              <details>
                <summary>{l("Assembled prompt", "完整提示词")}</summary>
                <pre>{p.text}</pre>
              </details>
              {Object.entries(p.parts).map(([key, text]) => (
                <details key={key}>
                  <summary>
                    {moduleLabel(key)} · {num(Reflect.get(d.profile?.modules ?? {}, key))}{" "}
                    {Reflect.get(d.profile?.cuts ?? {}, key)}
                  </summary>
                  {text ? (
                    <>
                      <Copy text={text} />
                      <pre>{text}</pre>
                    </>
                  ) : (
                    <small>{l("Omitted", "未注入")}</small>
                  )}
                </details>
              ))}
              <details>
                <summary>{l("Visible and verbatim speech IDs", "可见与原文发言序号")}</summary>
                <Json value={{ visible: p.visible, verbatim: p.verbatim }} />
              </details>
              {trace.requests
                .filter((r) => r.feedback.length)
                .map((r) => (
                  <details key={r.attemptIndex}>
                    <summary>
                      {t("Attempt")} {r.attemptIndex + 1} · {l("Retry feedback", "重试反馈")}
                    </summary>
                    <Json value={r.feedback} />
                  </details>
                ))}
            </>
          ) : (
            unavailable
          )}
        </>
      );
    case 3:
      return trace?.privateState && trace.config.harness.memory.strategy !== "none" ? (
        <Memory trace={trace} />
      ) : trace?.config.harness.memory.strategy === "none" ? (
        <p>{l("Memory disabled", "记忆已关闭")}</p>
      ) : (
        unavailable
      );
    case 4:
      return (
        <>
          <h3>{l("Reflection", "反思")}</h3>
          {d.memory?.reflection ? (
            <Json
              value={{
                ...d.memory.reflection,
                prior: trace?.privateState?.before.reflection?.prior,
                prediction: trace?.privateState?.applied?.speechPrediction,
                feedback: trace?.privateState?.applied?.predictionFeedback ?? d.memory.reflection.feedback,
                reviewable: p?.reviewable,
              }}
            />
          ) : trace?.config.harness.memory.reflection === "none" ? (
            <small>{l("Disabled", "已关闭")}</small>
          ) : (
            unavailable
          )}
          <h3>{l("Experience", "经验")}</h3>
          {d.experience ? <Json value={use??trace?.experience ?? d.experience} /> : unavailable}
        </>
      );
    case 5:
      return (
        <>
          <p>
            {l("Legality checked", "合法性检查")} {truth(d.legalityChecked)} · {t("fallback")}{" "}
            {truth(d.fallback)} · {t("rescue")} {truth(d.rescued)}
          </p>
          {trace?.response ? (
            <>
              <h3>{l("Explicit reason", "显式理由")}</h3>
              <p>{trace.response.payload.reasoning}</p>
              <Json value={trace.response} />
            </>
          ) : (
            unavailable
          )}
          {d.calls.map((c) => (
            <details key={c.callId}>
              <summary>
                {t("Attempt")} {c.attemptIndex + 1} · {c.parseStatus ?? c.errorCategory ?? "—"}
              </summary>
              <Json value={trace?.requests.find((r) => r.attemptIndex === c.attemptIndex) ?? null} />
            </details>
          ))}
          <h3>{l("Committed action", "最终提交动作")}</h3>
          {current ? <Json value={current} /> : unavailable}
        </>
      );
    default:
      return (
        <>
          <p>
            {t("Requests")} {d.calls.length} · {num(d.latencyMs)} ms
          </p>
          <Usage d={d} />
        </>
      );
  }
}

import { createDataset } from "./Replay";
export function Decisions({ x, path, Usage }: { x: Inspection; path: string; Usage: Usage }) {
  const q = query(),
    players = x.game.players;
  const matches = (k: string, v: unknown) => !q.get(k) || q.get(k) === String(v);
  const list = x.decisions.filter((d) => {
    const p = players.find((p) => p.playerId === d.playerId);
    return (
      matches("player", d.playerId) &&
      matches("role", p?.role) &&
      matches("group", p?.groupId) &&
      matches("kind", d.kind) &&
      matches("round", d.missionIndex == null ? null : d.missionIndex + 1) &&
      (!q.get("filter") || anomaly(d).includes(q.get("filter")!))
    );
  });
  const index = Math.max(
      0,
      list.findIndex((d) => d.decisionId === q.get("decision")),
    ),
    current = list[index];
  const full = q.get("full") === "1",
    tab = Number(q.get("tab")) || 0;
  const ref = useRef<HTMLDivElement>(null);
  const selected = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const button = selected.current,
      parent = button?.parentElement;
    if (!button || !parent) return;
    const offset = button.getBoundingClientRect().top - parent.getBoundingClientRect().top;
    if (offset < 0 || offset + button.offsetHeight > parent.clientHeight) parent.scrollTop += offset;
  }, [current?.decisionId, full, index]);
  const request = current
    ? new URLSearchParams({ decision: current.decisionId, attempt: current.gameAttemptId })
    : null;
  const { value, status } = useApi<{
    decision: Decision;
    trace: DecisionSnapshotV1 | null;
    traceStatus?: string;use?:unknown;
  }>(request ? path + "?" + request : undefined);
  const same = (dir: number) => {
    for (let i = index + dir; list[i]; i += dir) if (list[i]?.playerId === current?.playerId) return list[i];
  };
  function go(d?: Decision) {
    if (d) update({ decision: d.decisionId });
  }
  const tabs = [
    t("Overview"),
    l("Context", "上下文"),
    "Prompt",
    l("Memory & Beliefs", "记忆与认知"),
    l("Reflection & Experience", "反思与经验"),
    l("Response & Validation", "输出与校验"),
    t("Usage"),
  ];
  useEffect(() => {
    if (ref.current) ref.current.scrollTop = 0;
    if (full) {
      const exit = (e: KeyboardEvent) => {
        if (e.key === "Escape") update({ full: "" });
      };
      window.addEventListener("keydown", exit);
      return () => window.removeEventListener("keydown", exit);
    }
  }, [full, current?.decisionId, tab]);
  const fields = { player: "", role: "", round: "", kind: "", group: "", filter: "" };
  return (
    <section className={"panel inspector" + (full ? " expanded" : "")}>
      <div className="bar">
        <h2>
          {l("Decision Inspector", "决策检查器")} · {list.length}
        </h2>
        {current && current.commitIndex != null && x.game.visible && x.selected?.status === "completed" && (
          <button
            onClick={() =>
              createDataset({
                decision: current.decisionId,
                ...(path.startsWith("game-library/")
                  ? { selection: { ids: [path.split("/")[1]] } }
                  : { run: x.game.runId, game: x.game.gameId, attempt: current.gameAttemptId }),
              })
            }
          >
            {l("Add to Replay Dataset", "添加到回放数据集")}
          </button>
        )}
        <button onClick={() => update({ full: full ? "" : 1 })}>
          {full ? l("Exit full screen", "退出全屏") : l("Full screen", "全屏")}
        </button>
      </div>
      <div className="filters">
        <Filter
          id="player"
          title={t("Seat")}
          options={Object.fromEntries(players.map((p) => [p.playerId, seat(p.playerId)]))}
        />
        <Filter id="role" title={t("Role")} options={[...new Set(players.map((p) => p.role))]} />
        <Filter id="round" title={l("Round", "轮次")} options={["1", "2", "3", "4", "5"]} />
        <Filter
          id="kind"
          title={t("Action")}
          options={[...new Set(x.decisions.flatMap((d) => (d.kind ? [d.kind] : [])))]}
        />
        <Filter id="group" title={t("Group")} options={[...new Set(players.map((p) => p.groupId))]} />
        <Filter
          id="filter"
          title={t("Anomaly")}
          options={["fallback", "rescue", "retry", "error", "uncommitted", "missing", "uncertain"]}
        />
        <button onClick={() => update(fields)}>{t("Reset filters")}</button>
      </div>
      {!current ? (
        t("No data")
      ) : (
        <div className="decisionSplit">
          <div className="decisionList">
            {list.map((d, i) => (
              <button
                className="decision"
                ref={index === i ? selected : null}
                key={d.decisionId}
                aria-expanded={index === i}
                onClick={() => go(d)}
              >
                <code>{d.commitIndex == null ? "—" : d.commitIndex + 1}</code>
                <span>
                  <b>
                    {seat(d.playerId)} · {label(d.kind ?? "—")}
                  </b>
                  <small>
                    {l("Round", "轮次")} {d.missionIndex == null ? "—" : d.missionIndex + 1} ·{" "}
                    {label(d.source ?? "—")}
                  </small>
                </span>
                <span>
                  {num(d.latencyMs)} ms<small className="evil">{anomaly(d).map(label).join(" ")}</small>
                </span>
              </button>
            ))}
          </div>
          <div className="detail" ref={ref}>
            <div className="row">
              <button disabled={!index} onClick={() => go(list[index - 1])}>
                ← {l("Previous", "上一条")}
              </button>
              <b>
                {index + 1} / {list.length}
              </b>
              <button disabled={!list[index + 1]} onClick={() => go(list[index + 1])}>
                {l("Next", "下一条")} →
              </button>
              {current.playerId != null && (
                <>
                  <button disabled={!same(-1)} onClick={() => go(same(-1))}>
                    ← {seat(current.playerId)}
                  </button>
                  <button disabled={!same(1)} onClick={() => go(same(1))}>
                    {seat(current.playerId)} →
                  </button>
                </>
              )}
            </div>
            <div className="tabs">
              {tabs.map((title, i) => (
                <button key={i} aria-pressed={tab === i} onClick={() => update({ tab: i })}>
                  {title}
                </button>
              ))}
            </div>
            {status}
            {value?.trace?.redacted && (
              <p className="warning">{l("Sensitive fields redacted", "敏感字段已脱敏")}</p>
            )}
            {value && (
              <Panel
                key={current.decisionId}
                d={value.decision}
                use={value.use} traceStatus={value.traceStatus}
                x={x}
                trace={value.trace}
                tab={tab}
                Usage={Usage}
              />
            )}
          </div>
        </div>
      )}
    </section>
  );
}
