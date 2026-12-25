import { z } from "zod";
import { MAX_PLAYERS } from "../../game/config";
import type { GameAction, PlayerId, PlayerView, Speech } from "../../game/types";
import { toDisplaySeatNumber as seat } from "../../seat-number";
import type { DecisionRecord } from "../orchestrator";
import type { PromptCopy } from "../prompt-copy";
import { chars, validateMemoryUpdate, type BeliefState } from "./belief";
import { usesBeliefs, usesRecent, type MemoryConfig } from "./config";
import { reflectionContextSchema, type ReflectionRead } from "./reflection";

// Only preselected, single-line JSON data crosses HTTP. Headers and instructions stay in the copy catalog.
const displaySeat = z.int().positive().max(MAX_PLAYERS);
const recentLine = z.strictObject({
  mission: z.int().min(1).max(5), attempt: z.int().positive().optional(),
  kind: z.enum(["TEAM_PROPOSAL", "SPEECH", "VOTE", "MISSION_CARD", "ASSASSINATION"]),
  reasoning: z.string(),
  action: z.union([
    z.strictObject({ team: z.array(displaySeat), statement: z.string() }),
    z.strictObject({ content: z.string() }), z.strictObject({ approve: z.boolean() }),
    z.strictObject({ success: z.boolean() }), z.strictObject({ targetId: displaySeat }),
  ]),
  suspicions: z.array(z.strictObject({ playerId: displaySeat, score: z.number().min(0).max(1) })).optional(),
});

function validLine(value: string, validate: (parsed: unknown) => boolean) {
  try {
    const data = JSON.parse(value);
    return JSON.stringify(data) === value && validate(data);
  } catch { return false; }
}
const jsonLine = z.string().min(1).max(32000);
export const memoryContextSchema = z.strictObject({
  selfId: z.int().nonnegative(),
  reflection: reflectionContextSchema.optional(),
  recent: z.array(jsonLine.refine(s => validLine(s, data => recentLine.safeParse(data).success))).min(1).max(100).optional(),
  belief: jsonLine.optional(),
});
export type MemoryContext = z.infer<typeof memoryContextSchema>;

/** Apply after memory selection. Only an exact public action still shown verbatim can carry its text. */
export function maskPastSpeech(data: MemoryContext, verbatim: readonly Speech[]): MemoryContext {
  if (!data.recent) return data;
  const recent = data.recent.map(line => {
    const entry: z.infer<typeof recentLine> = JSON.parse(line);
    const { action, kind, mission, attempt } = entry;
    if (!("statement" in action || "content" in action)) return line;
    const phase = "statement" in action ? "TEAM_BUILDING" : "PROPOSAL_DISCUSSION";
    const text = "statement" in action ? action.statement : action.content;
    if (!text || verbatim.some(s => s.playerId === data.selfId && s.phase === phase &&
      kind === (s.phase === "TEAM_BUILDING" ? "TEAM_PROPOSAL" : "SPEECH") &&
      s.missionIndex + 1 === mission && s.attempt + 1 === attempt && s.content === text)) return line;
    if ("statement" in action) action.statement = "";
    else action.content = "";
    return JSON.stringify(entry);
  });
  return { ...data, recent };
}

export function validBeliefLine(line: string, view: PlayerView, social = false) {
  return validLine(line, data => {
    const update = validateMemoryUpdate(data, view, true, social);
    return !!update && !update.predictionFeedback && Object.values(update).some(v => Array.isArray(v) ? v.length > 0 : !!v) &&
      !update.playerBeliefs?.some(p => "remove" in p);
  });
}

function actionSummary(action: GameAction) {
  switch (action.type) {
    case "PROPOSE_TEAM": return { team: action.team.map(seat), statement: action.statement };
    case "SPEAK": return { content: action.content };
    case "CAST_VOTE": return { approve: action.approve };
    case "CAST_MISSION_CARD": return { success: action.success };
    case "ASSASSINATE": return { targetId: seat(action.targetId) };
  }
}

export function eligible(record: DecisionRecord) {
  return !record.auto && !record.rescued && !record.result.fallback;
}

export function recentEntry(record: DecisionRecord, count: number) {
  const { payload } = record.result;
  const suspicions = "suspicions" in payload ? payload.suspicions?.filter(s =>
    Number.isInteger(s.playerId) && s.playerId >= 0 && s.playerId < count && s.playerId !== record.playerId &&
    s.score >= 0 && s.score <= 1).slice(0, count - 1).map(s => ({ playerId: seat(s.playerId), score: s.score })) : undefined;
  return JSON.stringify({
    mission: record.missionIndex + 1,
    attempt: record.attempt === undefined ? undefined : record.attempt + 1,
    kind: record.kind, reasoning: payload.reasoning, action: actionSummary(record.action),
    suspicions: suspicions?.length ? suspicions : undefined,
  });
}

function blocks(data: MemoryContext, copy: PromptCopy) {
  const recent = data.recent ? copy.header(copy.memory.recent) + "\n" + data.recent.join("\n") : "";
  const prior = data.reflection?.prior;
  const belief = [
    prior ? copy.header(copy.reflection.prior) + "\n" + JSON.stringify(prior) : "",
    data.belief ? copy.header(copy.memory.belief) + "\n" + data.belief : "",
  ].filter(Boolean).join("\n\n");
  return { recent, belief, body: [recent, belief].filter(Boolean).join("\n\n") };
}

export function renderMemory(data: MemoryContext, config: MemoryConfig, selfId: PlayerId, copy: PromptCopy) {
  const { recent, belief, body } = blocks(data, copy);
  if ((!body && !data.reflection) || selfId !== data.selfId ||
    (data.reflection && config.reflection !== "social_v1") ||
    (recent && (!usesRecent(config.strategy) || data.recent!.length > config.windowSize || chars(recent) > config.maxRecentChars)) ||
    (belief && (!usesBeliefs(config.strategy) || chars(belief) > config.maxBeliefChars)) ||
    chars(body) > config.maxMemoryChars) return null;
  return body ? copy.memory.guide + "\n\n" + body : copy.memory.guide;
}

/** Keep the strategy first, then complete player judgments, questions and notes. */
function fitBelief(state: BeliefState, limit: number) {
  const fields: Record<string, unknown> = {};
  let truncated = false;
  const tryAdd = (key: string, value: unknown) => {
    if (chars(JSON.stringify({ ...fields, [key]: value })) <= limit) fields[key] = value;
    else truncated = true;
  };
  if (state.currentStrategy) tryAdd("currentStrategy", state.currentStrategy);
  for (const p of state.playerBeliefs) {
    const prior = (fields.playerBeliefs ?? []) as unknown[];
    tryAdd("playerBeliefs", [...prior, { ...p, playerId: seat(p.playerId) }]);
  }
  if (state.openQuestions) tryAdd("openQuestions", state.openQuestions);
  if (state.roleNotes) tryAdd("roleNotes", state.roleNotes);
  return { body: Object.keys(fields).length ? JSON.stringify(fields) : undefined, truncated };
}

export function buildMemoryContext(selfId: PlayerId, config: MemoryConfig, copy: PromptCopy,
  entries: readonly string[], state: BeliefState, verbatim?: readonly Speech[],
  reflection?: ReflectionRead) {
  const data: MemoryContext = { selfId };
  let truncated = false;
  if (usesBeliefs(config.strategy)) {
    const budget = Math.min(config.maxBeliefChars, config.maxMemoryChars);
    if (reflection) {
      data.reflection = reflection.context;
      if (chars(blocks(data, copy).belief) > budget) {
        delete data.reflection.prior;
        truncated = true;
      }
      const rank = (id: number) => {
        const index = reflection.priority.indexOf(id);
        return index === -1 ? Infinity : index;
      };
      state = { ...state, playerBeliefs: [...state.playerBeliefs].sort((a, b) => rank(a.playerId) - rank(b.playerId)) };
    }
    const reserved = data.reflection?.prior ? chars(blocks(data, copy).belief) + 2 : 0;
    const fitted = fitBelief(state, budget - reserved - chars(copy.header(copy.memory.belief)) - 1);
    if (fitted.body) data.belief = fitted.body;
    truncated ||= fitted.truncated;
  }
  const available = usesRecent(config.strategy) ? entries.length : 0;
  if (available) {
    const reserved = data.belief || data.reflection?.prior ? chars(blocks(data, copy).belief) + 2 : 0;
    let remaining = Math.min(config.maxRecentChars, config.maxMemoryChars - reserved) - chars(copy.header(copy.memory.recent));
    const recent: string[] = [];
    for (const line of entries.slice(-config.windowSize).reverse()) {
      const cost = chars(line) + 1;
      if (cost > remaining) continue;
      remaining -= cost;
      recent.unshift(line);
    }
    if (recent.length) data.recent = recent;
    truncated ||= recent.length < available;
  }
  const memory = verbatim ? maskPastSpeech(data, verbatim) : data;
  const body = blocks(memory, copy).body;
  return {
    memory: body || data.reflection ? memory : undefined,
    metrics: {
      ...(reflection ? { reflection: reflection.trace } : {}),
      memoryStrategy: config.strategy, memoryWindowSize: config.windowSize,
      availableMemoryEntries: available, injectedMemoryEntries: data.recent?.length ?? 0,
      memoryContextChars: chars(body), memoryTruncated: truncated,
    },
  };
}
