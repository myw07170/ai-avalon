import type { PlayerId, Speech } from "../../game/types";
import { fromDisplaySeatNumber } from "../../seat-number";
import type { HistoryConfig } from "./config";
import { chars } from "./belief";

export function proposalKey({ missionIndex, attempt }: Pick<Speech, "missionIndex" | "attempt">) {
  return `M${missionIndex + 1}.${attempt + 1}`;
}

/** The engine appends the leader's statement and then the discussion in seq order. */
export function selectSpeeches(speeches: readonly Speech[], config: HistoryConfig) {
  const { strategy, windowSize } = config;
  if (strategy === "full") return { verbatim: speeches, toCompress: [] };
  if (strategy === "structured") return { verbatim: [], toCompress: speeches };
  const proposals = new Set<string>();
  let start = speeches.length;
  while (start > 0) {
    proposals.add(proposalKey(speeches[start - 1]!));
    if (proposals.size > windowSize) break;
    start--;
  }
  return {
    verbatim: speeches.slice(start),
    toCompress: strategy === "hybrid" ? speeches.slice(0, start) : [],
  };
}

const seatPattern = /(?:座位|\b(?:seat|player))\s*([1-9]\d*)(?![\da-z]|\.\d)|(?<![\d.])([1-9]\d*)\s*号/giu;

export function mentionedSeats(text: string, count: number): PlayerId[] {
  const ids = new Set<PlayerId>();
  for (const match of text.matchAll(seatPattern)) {
    const id = fromDisplaySeatNumber(Number(match[1] ?? match[2]));
    if (id >= 0 && id < count) ids.add(id);
  }
  return [...ids];
}

// Cues select a quote only. They never produce a stance, target or interpretation.
const cue = /支持|赞成|同意|反对|否决|质疑|怀疑|解释|因为|承诺|保证|为什么|为何|我会|\b(?:support|approve|agree|oppose|reject|disagree|doubt|suspect|question|why|explain|because|promise|commit|i will)\b/iu;

export function excerpt(text: string, limit: number) {
  const sentence = text.match(/[^。！？!?；;\n.]+[。！？!?；;.]*/gu)?.find(s => cue.test(s));
  const source = sentence?.trim() || text;
  const points = Array.from(source);
  if (points.length <= limit) return source;
  const hit = sentence && cue.exec(source);
  const end = hit ? chars(source.slice(0, hit.index + hit[0].length)) : 0;
  // Keep a contiguous quote with context before a late cue (including negations).
  const start = end <= limit ? 0 : Math.min(points.length - limit, end - Math.ceil(limit * 0.65));
  let stop = start + limit;
  if (/\d/.test(points[stop] ?? "")) {
    while (stop > start && /\d/.test(points[stop - 1]!)) stop--;
  }
  return points.slice(start, stop).join("");
}

/** Charge exactly the rendered header, one newline per row, and the escaped rows. */
export function fitExcerpts<T extends { line: string }>(rows: readonly T[], header: string, limit: number) {
  let remaining = limit - chars(header);
  const kept: T[] = [];
  for (let i = rows.length - 1; i >= 0; i--) {
    const row = rows[i]!;
    const cost = chars(row.line) + 1;
    if (cost > remaining) continue;
    remaining -= cost;
    kept.push(row);
  }
  return kept.reverse();
}
