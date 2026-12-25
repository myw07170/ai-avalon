"use client";

import { useMemo, useState } from "react";
import { useLocale, useMessages } from "@/i18n/useMessages";
import { ROLE_TEXT } from "@/i18n/roles";
import type { PlayerBelief } from "@/lib/ai/harness/belief";
import type { DecisionRecord } from "@/lib/ai/orchestrator";
import type { AnyView, Role } from "@/lib/game";
import { forecastResult, type ReflectionEntry, type ReflectionReview } from "@/lib/reflection-review";
import { describeReflections } from "./reflection-model";

const percent = (value?: number) => value === undefined ? "—" : Math.round(value * 100) + "%";

function Judgment({ before, after, id, role }: {
  before?: PlayerBelief; after?: PlayerBelief; id: number; role: Role;
}) {
  const msg = useMessages();
  const c = msg.reflection;
  const names = ROLE_TEXT[useLocale()];
  const rows: Array<[string, string, string]> = [];
  const add = (label: string, a?: number, b?: number) => {
    if (a !== b) rows.push([label, percent(a), percent(b)]);
  };
  function roles(a?: PlayerBelief["roleHypotheses"], b?: PlayerBelief["roleHypotheses"], prefix = "") {
    const keys = new Set([...(a ?? []), ...(b ?? [])].map(h => h.role));
    for (const key of keys) add(prefix + names[key].label,
      a?.find(h => h.role === key)?.probability, b?.find(h => h.role === key)?.probability);
  }
  add(c.trust, before?.trust, after?.trust);
  add(c.evil, before?.evilProbability, after?.evilProbability);
  roles(before?.roleHypotheses, after?.roleHypotheses);
  add(c.confidence, before?.confidence, after?.confidence);
  add(c.suspects, before?.perceivedBy?.evilProbability, after?.perceivedBy?.evilProbability);
  roles(before?.perceivedBy?.roleHypotheses, after?.perceivedBy?.roleHypotheses, c.impression + " · ");
  add(c.perspective + " · " + c.confidence, before?.perceivedBy?.confidence, after?.perceivedBy?.confidence);
  return <div className="space-y-2 py-3 text-sm">
    <p className="font-medium">{msg.seat.short(id)} <span className="text-muted">· {c.actual} {names[role].label}</span></p>
    {!after ? <p>{c.removed}</p> : <>
      {rows.map(([label, a, b]) => <div key={label} className="flex flex-wrap justify-between gap-x-4">
        <span>{label}</span><span className="tabular-nums">{before && <span className="text-muted">{a} → </span>}{b}</span>
      </div>)}
      {[[c.evidence, after.evidence], [c.counter, after.counterEvidence],
        [c.perspective, after.perceivedBy?.evidence]].map(([label, lines]) =>
        Array.isArray(lines) && lines.length > 0 && <p key={String(label)} className="leading-relaxed">
          <span className="text-muted">{label} · </span>{lines.join(" / ")}
        </p>)}
    </>}
  </div>;
}

function Forecast({ event, record, view }: { event: ReflectionEntry; record: DecisionRecord; view: AnyView }) {
  const msg = useMessages();
  const names = ROLE_TEXT[useLocale()];
  const c = msg.reflection;
  const p = event.forecast!;
  const result = forecastResult(view, record, event);
  const action = record.action;
  const vote = (approve: boolean) => approve ? c.approve : c.reject;
  return <div className="my-2 space-y-1 rounded-lg bg-ink p-3 text-sm leading-relaxed">
    <p className="font-medium text-brass">{c.forecast} · {msg.seat.short(p.playerId)}</p>
    <p><span className="text-muted">{c.statement} · </span>
      {action.type === "SPEAK" ? action.content : action.type === "PROPOSE_TEAM" && action.statement}</p>
    <p>{p.reason}</p>
    {p.suspicion && <p>{c.suspicion} · {c[p.suspicion]}</p>}
    {p.role && <p>{c.impression} · {names[p.role].label}</p>}
    {p.approve !== undefined && <p className="flex flex-wrap gap-x-4">
      <span>{c.expected} · {vote(p.approve)}</span>
      <span>{c.observed} · {result === "unknown" ? "—" : vote(result === "hit" ? p.approve : !p.approve)}</span>
      <strong>{c[result]}</strong>
    </p>}
    {(p.role || p.suspicion || event.reaction) && <p>{c.response} · {c[event.reaction?.outcome ?? "unknown"]}
      {event.reaction && " · " + event.reaction.evidence}</p>}
  </div>;
}

export function ReflectionPanel({ view, decisions, events }: {
  view: AnyView; decisions: readonly DecisionRecord[]; events: ReflectionReview;
}) {
  const msg = useMessages();
  const c = msg.reflection;
  const names = ROLE_TEXT[useLocale()];
  const observers = [...new Set(events.map(e => decisions[e.decision]!.playerId))].sort((a, b) => a - b);
  const [selected, select] = useState(observers[0]!);
  const { timeline, leaders } = useMemo(() => describeReflections(events, decisions, selected),
    [events, decisions, selected]);
  if (!view.reveal || !timeline.length) return null;
  const roles = view.reveal.roles;
  return <section className="ui-panel min-w-0 space-y-4 p-5 [overflow-wrap:anywhere]">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <h2 className="text-lg font-medium">{c.title}</h2>
      <label className="flex min-w-0 flex-wrap items-center gap-2 text-sm text-muted">{c.observer}
        <select className="min-h-11 max-w-full rounded-lg border border-ink-line bg-ink px-3 text-vellum"
          value={selected} onChange={e => select(Number(e.target.value))}>
          {observers.map(id => <option key={id} value={id}>{msg.seat.short(id)} · {names[roles[id]!].label}</option>)}
        </select>
      </label>
    </div>
    <p className="text-sm text-muted">{c.hint}</p>
    {leaders.some(([, candidates]) => candidates.length > 0) && <div className="space-y-2">
      <h3 className="text-sm font-medium">{c.lead}</h3>
      <div className="grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {leaders.map(([mission, candidates]) => <div key={mission} className="rounded-lg bg-ink p-3 text-sm">
          <p className="text-muted">{mission < 0 ? c.beforeStrike : msg.common.round(mission + 1)}</p>
          <p className="text-brass">{candidates.map(p => msg.seat.short(p.playerId) + " · " + percent(p.probability)).join(" / ") || "—"}</p>
        </div>)}
      </div>
    </div>}
    <ol key={selected} className="max-h-[65vh] space-y-4 overflow-y-auto pr-2" tabIndex={0} aria-label={c.guess}>
      {timeline.map(({ event, record, changes, all }) => <li key={event.decision} className="border-l-2 border-brass-line pl-4">
        {event.afterMission && <p className="mb-1 text-sm text-muted">{c.afterMission(event.afterMission)}</p>}
        <h3 className="font-medium text-brass">{[msg.common.round(record.missionIndex + 1),
          event.attempt === undefined ? "" : msg.track.attempt(event.attempt + 1), msg.gameOver.kind[record.kind]].filter(Boolean).join(" · ")}</h3>
        {!changes.length && !event.forecast && <p className="mt-2 text-sm text-muted">{c.maintained}</p>}
        <div className="grid gap-x-8 md:grid-cols-2">{changes.map(change =>
          <Judgment key={change.id} {...change} role={roles[change.id]!} />)}</div>
        {event.forecast && <Forecast event={event} record={record} view={view} />}
        {!!all.length && <details><summary className="min-h-11 cursor-pointer py-3 text-sm text-muted hover:text-vellum">
          {c.full} ({all.length})</summary>
          <div className="grid gap-x-8 md:grid-cols-2">{all.map(p =>
            <Judgment key={p.playerId} id={p.playerId} after={p} role={roles[p.playerId]!} />)}</div>
        </details>}
      </li>)}
    </ol>
  </section>;
}
