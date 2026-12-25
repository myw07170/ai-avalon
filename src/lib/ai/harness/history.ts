import type { AiDecisionKind, PlayerId, PlayerView, Speech } from "../../game/types";
import type { PromptCopy } from "../prompt-copy";
import { chars } from "./belief";
import type { HistoryConfig } from "./config";
import { compactFacts, historySection, quoteLine, speechSection } from "./history-render";
import { excerpt, fitExcerpts, mentionedSeats, selectSpeeches } from "./history-selection";

export interface HistoryTrace {
  playerId: PlayerId;
  decisionKind: AiDecisionKind;
  historyStrategy: HistoryConfig["strategy"];
  historyWindowSize: number;
  originalSpeechCount: number;
  fullSpeechCount: number;
  compressedSpeechCount: number;
  droppedSpeechCount: number;
  originalHistoryChars: number;
  injectedHistoryChars: number;
  compressionRatio: number;
  budgetTruncated: boolean;
}

function fullText(view: PlayerView, copy: PromptCopy) {
  return historySection(view, copy) + "\n\n" + speechSection(view, copy);
}

/** One shared representation for the prompt, mention hints and optional diagnostics. */
export function buildHistoryContext(view: PlayerView, config: HistoryConfig, copy: PromptCopy) {
  const { verbatim, toCompress } = selectSpeeches(view.speeches, config);
  if (config.strategy === "full") {
    return { text: fullText(view, copy), verbatim, visible: verbatim, compressedCount: 0, budgetTruncated: false, mentionedBy: undefined };
  }

  const c = copy.compactHistory;
  const header = copy.header(c.excerpts);
  const rows = toCompress.map(speech => {
    const mentions = mentionedSeats(speech.content, view.players.length);
    const quote = excerpt(speech.content, config.maxExcerptChars);
    return { speech, mentions, line: quoteLine(speech, view.selfId, copy, quote, mentions) };
  });
  const kept = fitExcerpts(rows, header, config.maxCompressedChars);
  const budgetTruncated = kept.length < rows.length;
  const facts = config.strategy === "sliding_window" ? historySection(view, copy) : compactFacts(view, copy);
  const speakers = new Set<PlayerId>();
  const rememberMention = (s: Speech, ids: PlayerId[]) => {
    if (s.missionIndex === view.missionIndex && s.playerId !== view.selfId && ids.includes(view.selfId))
      speakers.add(s.playerId);
  };
  const guide = [c.guide];
  if (kept.length) guide.push(c.mentions);
  if (kept.length + verbatim.length < view.speeches.length) guide.push(c.omitted);
  if (!view.speeches.length) guide.push(copy.speeches.empty);
  const sections = [facts, guide.join("\n")];
  if (kept.length) {
    for (const row of kept) rememberMention(row.speech, row.mentions);
    sections.push([header, ...kept.map(r => r.line)].join("\n"));
  }
  if (verbatim.length) {
    const lines = verbatim.map(s => {
      rememberMention(s, mentionedSeats(s.content, view.players.length));
      return quoteLine(s, view.selfId, copy, s.content);
    });
    sections.push([copy.header(c.recent), ...lines].join("\n"));
  }
  return {
    text: sections.join("\n\n"), verbatim,
    visible: [...kept.map(({ speech: { seq, playerId, missionIndex, attempt } }) =>
      ({ seq, playerId, missionIndex, attempt })), ...verbatim],
    compressedCount: kept.length, budgetTruncated,
    mentionedBy: [...speakers].sort((a, b) => a - b),
  };
}

/** Only run when observed. Do not publish the rendered strings or the speaker set. */
export function historyTrace(view: PlayerView, config: HistoryConfig, copy: PromptCopy,
  decisionKind: AiDecisionKind): HistoryTrace {
  const result = buildHistoryContext(view, config, copy);
  const injectedHistoryChars = chars(result.text);
  const originalHistoryChars = config.strategy === "full" ? injectedHistoryChars : chars(fullText(view, copy));
  return {
    playerId: view.selfId, decisionKind, historyStrategy: config.strategy, historyWindowSize: config.windowSize,
    originalSpeechCount: view.speeches.length, fullSpeechCount: result.verbatim.length,
    compressedSpeechCount: result.compressedCount,
    droppedSpeechCount: view.speeches.length - result.verbatim.length - result.compressedCount,
    originalHistoryChars, injectedHistoryChars, compressionRatio: 1 - injectedHistoryChars / originalHistoryChars,
    budgetTruncated: result.budgetTruncated,
  };
}
