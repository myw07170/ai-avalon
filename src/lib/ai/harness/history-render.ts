import type { PlayerId, PlayerView, PublicMissionRecord, PublicProposalRecord, Speech } from "../../game/types";
import { toDisplaySeatNumber as seat } from "../../seat-number";
import type { PromptCopy } from "../prompt-copy";
import { proposalKey } from "./history-selection";

/** 任务记录只有失败票的数量，没有投票者——rules.md §4.3 的最后一条 */
function missionLine(record: PublicMissionRecord, c: PromptCopy): string {
  return c.history.missionLine(
    c.nth(record.missionIndex),
    c.seat(record.leaderId),
    c.seatList(record.team),
    record.failCount,
    record.succeeded,
  );
}

function splitVotes(record: PublicProposalRecord) {
  const ids = Object.keys(record.votes).map(Number);
  return { approved: ids.filter(id => record.votes[id]), rejected: ids.filter(id => !record.votes[id]) };
}

function proposalLine(record: PublicProposalRecord, c: PromptCopy): string {
  const head = c.history.proposalHead(
    c.nth(record.missionIndex),
    record.attempt + 1,
    c.seat(record.leaderId),
    c.seatList(record.team),
  );
  if (record.forced) return c.history.proposalForced(head);
  const { approved, rejected } = splitVotes(record);
  return c.history.proposalResult(
    head,
    record.approved,
    c.seatList(approved),
    c.seatList(rejected),
  );
}

export function historySection(view: PlayerView, c: PromptCopy): string {
  const blocks: string[] = [];
  blocks.push(
    view.missionHistory.length === 0
      ? c.history.missionsEmpty
      : [
          c.history.missionsTitle,
          ...view.missionHistory.map((record) => missionLine(record, c)),
        ].join("\n"),
  );
  blocks.push(
    view.proposalHistory.length === 0
      ? c.history.proposalsEmpty
      : [
          c.history.proposalsTitle,
          ...view.proposalHistory.map((record) => proposalLine(record, c)),
        ].join("\n"),
  );
  return c.header(c.titles.history) + "\n" + blocks.join("\n");
}

/** 给发言标记提议序号，以区分同轮被否决前后的讨论。 */
function attemptLabel(speech: Speech, c: PromptCopy): string {
  return c.speeches.attempt(speech.attempt + 1);
}

/** 保留发言原文并标出模型所在座位的发言，防止模型把自己当作其他玩家。 */
function speechLine(speech: Speech, selfId: PlayerId, c: PromptCopy): string {
  const round = c.nth(speech.missionIndex);
  const seatText = c.seat(speech.playerId);
  const who = speech.playerId === selfId ? c.selfMark(seatText) : seatText;
  return c.speeches.line(
    round,
    attemptLabel(speech, c),
    c.phase[speech.phase],
    who,
    speech.content,
  );
}

export function speechSection(view: PlayerView, c: PromptCopy): string {
  if (view.speeches.length === 0) {
    return c.header(c.titles.speeches) + "\n" + c.speeches.empty;
  }
  return c.header(c.titles.speeches) + "\n" + view.speeches.map((speech) => speechLine(speech, view.selfId, c)).join("\n");
}

const list = (ids: readonly PlayerId[]) => ids.map(seat).join(",");

export function compactFacts(view: PlayerView, c: PromptCopy) {
  const f = c.compactHistory;
  const missions = view.missionHistory.map(m =>
    f.mission(proposalKey(m), seat(m.leaderId), list(m.team), m.failCount, m.succeeded));
  const proposals = view.proposalHistory.map(p => {
    const { approved, rejected } = splitVotes(p);
    const result = p.forced ? f.forced : f.votes(p.approved, list(approved), list(rejected));
    return f.proposal(proposalKey(p), seat(p.leaderId), list(p.team), result);
  });
  return [
    c.header(c.titles.history),
    missions.length ? c.history.missionsTitle : c.history.missionsEmpty, ...missions,
    proposals.length ? c.history.proposalsTitle : c.history.proposalsEmpty, ...proposals,
  ].join("\n");
}

export function quoteLine(speech: Speech, selfId: PlayerId, c: PromptCopy, text: string, mentions: PlayerId[] = []) {
  const label = speech.phase === "TEAM_BUILDING" ? c.compactHistory.leader : c.compactHistory.discussion;
  const number = String(seat(speech.playerId));
  const speaker = speech.playerId === selfId ? c.selfMark(number) : number;
  const quoted = JSON.stringify(text).replace(/\u2028/g, "\\u2028").replace(/\u2029/g, "\\u2029");
  return [proposalKey(speech), label, speaker, ...(mentions.length ? ["@" + list(mentions)] : []), quoted].join(" ");
}
