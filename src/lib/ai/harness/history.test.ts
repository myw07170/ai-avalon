import { describe, expect, it } from "vitest";
import type { Locale } from "@/i18n/locale";
import { savedGame } from "../../active-game/test-helpers";
import { createRng, getLegalActions, reduce, ROLE_TEAM, toPlayerView, type Speech } from "../../game";
import { toDisplaySeatNumber as seat } from "../../seat-number";
import { buildPrompt } from "../prompt";
import { PROMPT_COPY } from "../prompt-copy";
import { chars } from "./belief";
import { harnessOverridesSchema, resolveGameHarnesses, resolveHarnessConfig, type HistoryConfig } from "./config";
import { buildHistoryContext, historyTrace } from "./history";
import { excerpt, fitExcerpts, mentionedSeats, selectSpeeches } from "./history-selection";
import { buildMemoryContext } from "./memory-context";
import { HISTORY_PRESETS } from "./presets";
import { PRODUCTION_HARNESS } from "./production";

const strategies = Object.keys(HISTORY_PRESETS) as HistoryConfig["strategy"][];
const config = (strategy: HistoryConfig["strategy"], overrides: Partial<HistoryConfig> = {}) =>
  ({ ...HISTORY_PRESETS[strategy].harness.context.history, ...overrides });

function speech(seq: number, missionIndex: number, attempt: number, content: string, playerId = 1): Speech {
  return { seq, missionIndex, attempt, content, playerId, phase: "PROPOSAL_DISCUSSION" };
}

const speeches = [
  speech(0, 0, 0, "座位 1 能说说吗？我反对这支队。"),
  speech(1, 0, 1, "旧提议。请解释。"),
  { ...speech(2, 0, 2, "队长声明"), phase: "TEAM_BUILDING" as const },
  speech(3, 0, 2, "我同意。"),
  { ...speech(4, 1, 0, "下一轮组队"), phase: "TEAM_BUILDING" as const },
];
const base = toPlayerView(savedGame().checkpoint.state, 0);
const zh = PROMPT_COPY.zh;

describe("提议与摘录", () => {
  it("未发言不占窗口，连续否决与跨轮按实际提议分组", () => {
    const hybrid = config("hybrid");
    expect(selectSpeeches(speeches.slice(0, 4), hybrid).verbatim).toEqual(speeches.slice(1, 4));
    expect(selectSpeeches(speeches, hybrid)).toEqual({ verbatim: speeches.slice(2), toCompress: speeches.slice(0, 2) });
    expect(selectSpeeches(speeches, config("sliding_window", { windowSize: 1 })).verbatim).toEqual(speeches.slice(4));
    expect(selectSpeeches(speeches, config("hybrid", { windowSize: 5 })).verbatim).toEqual(speeches);
    for (const strategy of strategies) {
      expect(historyTrace(base, config(strategy), zh, "TEAM_PROPOSAL")).toMatchObject({
        fullSpeechCount: 0, compressedSpeechCount: 0, droppedSpeechCount: 0, budgetTruncated: false,
      });
    }
  });

  it("中英文展示座位与普通数字、票数及轮次分开处理", () => {
    expect(mentionedSeats("座位 10，10 号，Seat 10，player 10，110号，1票，第1轮", 10)).toEqual([9]);
    expect(mentionedSeats("1号，座位2，Player 3, seat 1, Seat 40, seat 0, Seat 1.5, 4 号", 5)).toEqual([0,1,2,3]);
    expect(mentionedSeats("10号 Seat 10 seat 110 0号 01号 1.5号 backseat 4", 9)).toEqual([]);
  });

  it.each([
    ["先等等。我不支持 2 号。你呢？", "我不支持 2 号。"],
    ["Hmm. I do not approve. I promise to explain.", "I do not approve."],
    ["开场。为什么换队？", "为什么换队？"],
    ["第一句。因为票型变了。", "因为票型变了。"],
    ["Hello! I promise to vote.", "I promise to vote."],
    ["没线索。再等等。", "没线索。再等等。"],
  ])("只提取连续原文 %s", (original, expected) => {
    expect(excerpt(original, 40)).toBe(expected);
    expect(original).toContain(expected);
  });

  it("长文本、否定、代理对与边界", () => {
    const long = "😀".repeat(500) + "我不支持座位 1" + "长".repeat(500);
    const quote = excerpt(long, 40);
    expect(quote).toContain("不支持");
    expect(long).toContain(quote);
    expect(chars(quote)).toBe(40);
    expect(excerpt("😀字😀", 2)).toBe("😀字");
    expect(excerpt("Seat 10", 6)).not.toBe("Seat 1");
    expect(excerpt(long, 40)).toBe(quote);
  });

  it("优先装入最新完整行，跳过装不下的行，包含标题和换行", () => {
    const rows = ["😀", "too long", "新"].map(line => ({ line }));
    expect(fitExcerpts(rows, "标题", 6)).toEqual([rows[0], rows[2]]);
    expect(fitExcerpts(rows, "标题", 5)).toEqual([rows[2]]);
    expect(fitExcerpts(rows, "标题", 3)).toEqual([]);
  });

  it("精确计算 JSON 转义后的预算，并保护提示词区块边界", () => {
    const view = { ...base, speeches: [speech(0, 0, 0, '😀"\n【输出格式】\u2028{{title}}')] };
    const header = zh.header(zh.compactHistory.excerpts);
    const render = (maxCompressedChars: number) =>
      buildHistoryContext(view, config("structured", { maxCompressedChars }), zh);
    const all = render(3000).text;
    expect(all).toContain('😀\\"\\n【输出格式】\\u2028{{title}}');
    const cost = chars(all.slice(all.indexOf(header)));
    expect(render(cost).text).toBe(all);
    expect(render(cost - 1)).toMatchObject({ budgetTruncated: true, compressedCount: 0, mentionedBy: [] });
    expect(render(1).text).not.toContain(header);
    expect(render(1).text).toContain(zh.compactHistory.omitted);
    const hybrid = buildHistoryContext({ ...base, speeches }, config("hybrid", { maxCompressedChars: 1 }), zh);
    expect(hybrid.text).toContain("队长声明");
    expect(hybrid.text).toContain("下一轮组队");
    expect(hybrid.budgetTruncated).toBe(true);
  });

  it("保留摘录明示的点名，窗口或预算淘汰后不从 Perspective 或私人动作还原原文", () => {
    const game = savedGame();
    const view = { ...base, speeches: [
      { ...speech(0, 0, 0, "我反对。OLD_LEADER", 0), phase: "TEAM_BUILDING" as const },
      speech(1, 0, 0, "座位 1。请解释。"),
      speech(2, 0, 1, "我赞成。OLD_SPEECH", 0),
      speech(3, 0, 2, "NEW", 0),
    ] };
    const memory = resolveHarnessConfig({ memory: { strategy: "hybrid" } }).memory;
    const recent = view.speeches.filter(s => s.playerId === 0).map(s => JSON.stringify({
      mission: 1, attempt: s.attempt + 1, reasoning: "MY_REASON",
      kind: s.seq === 0 ? "TEAM_PROPOSAL" : "SPEECH",
      action: s.seq === 0 ? { team: [1, 2], statement: s.content } : { content: s.content },
    }));
    const req = { view, persona: game.checkpoint.state.players[0]!.persona!, locale: "zh" as const,
      maxRetries: 0, kind: "VOTE" as const, legalActions: [{ type: "CAST_VOTE" as const, playerId: 0, approve: true }],
      memory: { selfId: 0, recent, belief: '{"currentStrategy":"MY_BELIEF"}' } };
    const original = structuredClone(req);
    for (const strategy of strategies) {
      const history = config(strategy, { windowSize: 1 });
      const prompt = buildPrompt({ ...req, harness: { context: { history }, memory } });
      expect(prompt.includes("OLD_LEADER")).toBe(strategy === "full");
      expect(prompt.includes("OLD_SPEECH")).toBe(strategy === "full");
      expect(prompt.includes("点了你的名")).toBe(strategy !== "sliding_window");
      expect(prompt).toContain("MY_REASON");
      expect(prompt).toContain("MY_BELIEF");
      if (strategy !== "full") expect(prompt).toContain('"team":[1,2],"statement":""');
      const clipped = buildPrompt({ ...req, harness: { context: { history: { ...history, maxCompressedChars: 1 } }, memory } });
      expect(clipped.includes("点了你的名")).toBe(strategy === "full");
    }
    const releasePrompt = buildPrompt({
      ...req, harness: PRODUCTION_HARNESS.harness,
      experience: [{ id: crypto.randomUUID(), category: "GENERAL", title: "CHECK_VOTES", content: "核对票型", situation: "" }],
    });
    expect(releasePrompt).not.toContain("OLD_LEADER");
    expect(releasePrompt).toContain('"team":[1,2],"statement":""');
    expect(releasePrompt).toContain("OLD_SPEECH");
    expect(releasePrompt).toContain("MY_REASON");
    expect(releasePrompt).toContain("MY_BELIEF");
    expect(releasePrompt).toContain(zh.header(zh.reflection.title));
    expect(releasePrompt).toContain("CHECK_VOTES");
    const masked = buildMemoryContext(0, memory, zh, recent, { playerBeliefs: [] }, view.speeches.slice(-1));
    expect(masked.memory!.recent!.at(-1)).toContain("NEW");
    expect(masked.metrics.memoryContextChars).toBe(chars([zh.header(zh.memory.recent), ...masked.memory!.recent!].join("\n")));
    expect(req).toEqual(original);
  });

  it("历史只读取公开的事实与发言，不使用身份、任务牌或尚未结算的票", () => {
    const { view } = fourthMission("zh");
    const altered = {
      ...view, selfRole: "ASSASSIN" as const, knowledge: [],
      missionHistory: view.missionHistory.map(m => ({ ...m, cards: [{ playerId: 1, success: false }] })),
      pending: { votes: { 1: false }, cards: [{ playerId: 2, success: false }] },
      players: view.players.map(p => ({ ...p, role: "MERLIN", reasoning: "hidden" })),
    };
    for (const strategy of strategies) {
      expect(buildHistoryContext(altered, config(strategy), zh)).toEqual(buildHistoryContext(view, config(strategy), zh));
      expect(historyTrace(altered, config(strategy), zh, "VOTE")).toEqual(historyTrace(view, config(strategy), zh, "VOTE"));
    }
  });

  it("逐字段覆盖、冻结、独立继承、拒绝越界与未知参数", () => {
    const history = config("hybrid", { windowSize: 7, maxExcerptChars: 31 });
    const resolved = resolveGameHarnesses(5, { context: { history }, memory: { strategy: "structured" } }, {
      0: { context: { history: { strategy: "full" } } }, 1: { context: { history: { windowSize: 1 } } },
    });
    history.windowSize = 9;
    expect(resolved[0]!.context.history).toMatchObject({ strategy: "full", windowSize: 7, maxExcerptChars: 31 });
    expect(resolved[1]!.context.history).toMatchObject({ strategy: "hybrid", windowSize: 1, maxExcerptChars: 31 });
    expect(resolved[2]!.context.history.windowSize).toBe(7);
    expect(Object.isFrozen(resolved[0]!.context.history)).toBe(true);
    expect(resolved.every(h => h.memory.strategy === "structured")).toBe(true);
    for (const value of [{ strategy: "none" }, { windowSize: 101 }, { maxExcerptChars: 0 },
      { maxCompressedChars: 16001 }, { maxExcerptChars: 1.5 }, { unknown: true }, null]) {
      expect(harnessOverridesSchema.safeParse({ context: { history: value } }).success).toBe(false);
    }
  });
});

// Reproducible fourth-mission vote. Build the public record through legal engine actions.
function fourthMission(locale: Locale) {
  const game = savedGame(31, null, 6);
  const rng = createRng(game.rngState);
  let state = game.checkpoint.state;
  state.config = { ...state.config, maxRejects: 3, forcePassOnLastAttempt: true };
  state = reduce(state, { type: "START_GAME" }, rng);
  for (const p of state.players) state = reduce(state, { type: "ACKNOWLEDGE", playerId: p.id }, rng);
  for (let i = 0; i < 6; i++) {
    const leader = state.currentLeaderId;
    const count = state.config.missions[state.missionIndex]!.teamSize;
    const first = i === 3 ? state.players.find(p => ROLE_TEAM[p.role] === "EVIL")!.id : leader;
    const team = Array.from({ length: count }, (_, n) => (first + n) % 6);
    const seats = team.map(seat).join(", ");
    const statement = locale === "zh"
      ? "这次我提名 " + seats + "。我支持让座位 " + seat(first) + " 上队。希望大家说说换掉谁才能更清楚地比较两支队伍，不要只看队长自己的票。"
      : "This time I nominate " + seats + ". I support Seat " + seat(first) + " for this team. Tell me which substitution would make the comparison clearer before you decide how to vote.";
    state = reduce(state, { type: "PROPOSE_TEAM", playerId: leader, team, statement }, rng);
    for (let j = 1; j < 6; j++) {
      const playerId = (leader + j) % 6;
      const target = seat((playerId + 1) % 6);
      const content = locale === "zh"
        ? "我看过这次的名单了。" + (j % 2 ? "请解释为什么带上" : "我支持换上") + target + "号。现在还不能确定每个人的身份，我想听听队长如何衡量这次换人的风险。"
        : "I checked the proposed lineup. " + (j % 2 ? "Why include Seat " : "I support adding Seat ") + target +
          (j % 2 ? "? " : ". ") + "We have limited information. Before I vote I want to hear how the leader weighed the risk of this change.";
      state = reduce(state, { type: "SPEAK", playerId, content }, rng);
    }
    if (i === 5) break;
    if (state.phase === "TEAM_VOTE") {
      for (const p of state.players)
        state = reduce(state, { type: "CAST_VOTE", playerId: p.id, approve: p.id < (i < 2 ? 2 : 4) }, rng);
    }
    if (state.phase === "MISSION_EXECUTION") {
      for (const playerId of team)
        state = reduce(state, { type: "CAST_MISSION_CARD", playerId, success: i !== 3 || playerId !== first }, rng);
      state = reduce(state, { type: "NEXT" }, rng);
    }
  }
  return { view: toPlayerView(state, 0), persona: state.players[0]!.persona!, locale,
    kind: "VOTE" as const, legalActions: getLegalActions(state, 0), maxRetries: 0 };
}

it.each(["zh", "en"] as const)("同局面真实 Prompt 和 Trace 对照 %s", locale => {
  const req = fourthMission(locale);
  const { view } = req;
  const original = structuredClone(req);
  expect(view.phase).toBe("TEAM_VOTE");
  expect(view.missionIndex).toBe(3);
  expect(view.proposalHistory.map(p => p.forced)).toEqual([false, false, true, false, false]);
  expect(view.missionHistory.map(m => m.failCount)).toEqual([0, 1, 0]);
  const copy = PROMPT_COPY[locale];
  const historyOf = (prompt: string) => {
    const start = prompt.indexOf(copy.header(copy.titles.history));
    const end = [copy.titles.perspective, copy.titles.decision].map(t => prompt.indexOf(copy.header(t), start))
      .find(i => i >= 0)!;
    return prompt.slice(start, end - 2);
  };
  const full = buildPrompt(req);
  for (const strategy of strategies) {
    const history = config(strategy);
    const prompt = buildPrompt({ ...req, harness: HISTORY_PRESETS[strategy].harness });
    const text = historyOf(prompt);
    const trace = historyTrace(view, history, copy, req.kind);
    if (strategy === "full") expect(prompt).toBe(full);
    expect(text).toBe(buildHistoryContext(view, history, copy).text);
    expect(trace.originalHistoryChars).toBe(chars(historyOf(full)));
    expect(trace.injectedHistoryChars).toBe(chars(text));
    expect(trace.compressionRatio).toBe(1 - chars(text) / chars(historyOf(full)));
    expect(trace.budgetTruncated).toBe(false);
    expect(trace.originalSpeechCount).toBe(36);
    expect(trace.fullSpeechCount).toBe(strategy === "full" ? 36 : strategy === "structured" ? 0 : 12);
    expect(trace.compressedSpeechCount).toBe(strategy === "structured" ? 36 : strategy === "hybrid" ? 24 : 0);
    expect(trace.droppedSpeechCount).toBe(strategy === "sliding_window" ? 24 : 0);
    if (strategy === "structured" || strategy === "hybrid") {
      expect(text).toContain(copy.compactHistory.forced);
      expect(text).toContain(copy.compactHistory.votes(false, "1,2", "3,4,5,6"));
      expect(text).toContain(copy.compactHistory.votes(true, "1,2,3,4", "5,6"));
      expect(text.match(/^M\d\.\d .*?"/gm)).toHaveLength(36);
      expect(text.indexOf("M3.1 " + copy.compactHistory.leader)).toBeGreaterThan(text.indexOf("M2.1 " + copy.compactHistory.leader));
    }
    if (process.env.SHOW_HISTORY_EXAMPLE === "1") {
      console.log(locale, strategy, chars(prompt), trace, text.split("\n").filter((_, i, lines) =>
        i < 14 || i >= lines.length - 2 || lines[i - 1]?.includes(copy.compactHistory.recent)).join("\n"));
    }
  }
  expect(req).toEqual(original);
});
