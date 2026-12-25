import type { AiDecisionRequest } from "./decision";
import { describe, expect, it } from "vitest";
import enCopy from "@/data/avalon-prompt-copy.en.json";
import zhCopy from "@/data/avalon-prompt-copy.zh.json";
import type { Locale } from "@/i18n/locale";
import { ROLE_TEXT } from "@/i18n/roles";
import { createConfig } from "../game/config";
import { getAwaitingPlayerIds, getLegalActions } from "../game/legal";
import { createRng } from "../game/rng";
import { createGame, makePlaceholderPersonas } from "../game/setup";
import { toPlayerView } from "../game/view";
import {
  EngineError,
  createPending,
  type AiDecisionKind,
  type GameState,
  type MissionRecord,
  type PendingState,
  type Persona,
  type Player,
  type PlayerId,
  type ProposalRecord,
  type Role,
} from "../game/types";
import { simulateGame } from "../sim/random";
import { toDisplaySeatNumber } from "../seat-number";
import { decisionKindOf } from "./orchestrator";
import { DEFAULT_HARNESS_CONFIG } from "./harness/config";
import { buildPrompt } from "./prompt";
import { PROMPT_COPY, type SectionKey } from "./prompt-copy";
import { AI_SCHEMAS } from "./schema";

// ---------------------------------------------------------------------------
// 夹具
// ---------------------------------------------------------------------------

/**
 * 10 人局，坏人四种角色齐全（与 view.leak.test.ts 同一排布）。
 * 好人 0(梅林) 2 3(派西维尔) 5 8 9；坏人 1(莫甘娜) 4(莫德雷德) 6(奥伯伦) 7(刺客)。
 * 梅林座位 0 < 莫甘娜座位 1，所以派西维尔那条的升序断言在这局是"看不出差别"的——
 * 专门另建一局把两人的座位号倒过来。
 */
const TEN: Role[] = [
  "MERLIN",
  "MORGANA",
  "LOYAL_SERVANT",
  "PERCIVAL",
  "MORDRED",
  "LOYAL_SERVANT",
  "OBERON",
  "ASSASSIN",
  "LOYAL_SERVANT",
  "LOYAL_SERVANT",
];

/** 第 1 轮失败，失败票来自 1 号（莫甘娜）——这条来源绝不能出现在任何人的 prompt 里 */
const MISSION_0: MissionRecord = {
  missionIndex: 0,
  attempt: 0,
  leaderId: 0,
  team: [0, 1, 2],
  cards: [
    { playerId: 0, success: true },
    { playerId: 1, success: false },
    { playerId: 2, success: true },
  ],
  failCount: 1,
  succeeded: false,
};

const PROPOSAL_0: ProposalRecord = {
  missionIndex: 0,
  attempt: 0,
  leaderId: 0,
  team: [0, 1, 2],
  votes: { 0: true, 1: true, 2: true, 3: true, 4: true, 5: true, 6: false, 7: false, 8: false, 9: false },
  approved: true,
  forced: false,
};

/**
 * 人设里的自由文本。
 *
 * 【英文那份不是装饰】"en 的 prompt 里一个汉字都没有"那条断言会把
 * **数据里的**中文一起抓出来。夹具还用中文人设的话，那条断言会挂在
 * traits 上而不是挂在漏译上——报出来的位置全是假的。
 */
const ZH_PERSONA = { traits: ["谨慎", "话少"], speechStyle: "短句，先摆事实再下判断" };
const EN_PERSONA = {
  traits: ["cautious", "quiet"],
  speechStyle: "short sentences; facts first, verdict second",
};

const seatsOf = (
  roles: Role[],
  persona: { traits: string[]; speechStyle: string } = ZH_PERSONA,
): Player[] =>
  roles.map((role, id) => ({
    id,
    name: `P${id}`,
    role,
    isHuman: false,
    persona: { name: `P${id}`, ...persona },
  }));

function build(
  roles: Role[],
  patch: Partial<GameState> = {},
  pending: Partial<PendingState> = {},
  persona: { traits: string[]; speechStyle: string } = ZH_PERSONA,
): GameState {
  const base = createGame({
    config: createConfig(roles.length, { roles }),
    humanSeat: null,
    personas: makePlaceholderPersonas(roles.length),
    rng: createRng(5),
  });
  return {
    ...base,
    players: seatsOf(roles, persona),
    phase: "TEAM_BUILDING",
    currentLeaderId: 3,
    ...patch,
    pending: { ...createPending(), ...pending },
  };
}

function requirePersona(state: GameState, playerId: PlayerId): Persona {
  const persona = state.players.find((p) => p.id === playerId)?.persona;
  if (!persona) throw new Error(`座位 ${playerId} 没有人设`);
  return persona;
}

function makeReq<K extends AiDecisionKind>(
  state: GameState,
  playerId: PlayerId,
  kind: K,
  locale: Locale = "zh",
): AiDecisionRequest<K> {
  return {
    kind,
    view: toPlayerView(state, playerId),
    persona: requirePersona(state, playerId),
    legalActions: getLegalActions(state, playerId),
    maxRetries: 2,
    locale,
  };
}

const promptFor = <K extends AiDecisionKind>(
  state: GameState,
  playerId: PlayerId,
  kind: K,
  locale: Locale = "zh",
): string => buildPrompt(makeReq(state, playerId, kind, locale));

// ---------------------------------------------------------------------------
// 分节
// ---------------------------------------------------------------------------

/** 把 prompt 按【标题】切成段。测试全靠它做精确断言，而不是对整串做模糊 grep */
const HEADER_RE: Record<Locale, RegExp> = {
  zh: /^【(.+)】$/,
  en: /^## (.+)$/,
};

function sectionsOf(prompt: string, locale: Locale = "zh"): Map<string, string> {
  const result = new Map<string, string>();
  let current: string | null = null;
  const buffer: string[] = [];
  const flush = (): void => {
    if (current !== null) result.set(current, buffer.join("\n").trim());
    buffer.length = 0;
  };
  for (const line of prompt.split("\n")) {
    const header = HEADER_RE[locale].exec(line);
    if (header?.[1]) {
      flush();
      current = header[1];
    } else if (current !== null) {
      buffer.push(line);
    }
  }
  flush();
  return result;
}

const roleLabelsOf = (locale: Locale): string[] =>
  Object.values(ROLE_TEXT[locale]).map((text) => text.label);

const ALL_ROLE_LABELS = roleLabelsOf("zh");

/**
 * 这四段由 view 的结构化数据渲染而来，天然不该出现任何角色名。
 *
 * 剩下几段可以合法出现角色名：【游戏】【本局配置】是公开规则与公开构成，
 * 【你的身份】【你知道的】是本人该知道的，【本次决策】刺杀那条要点名梅林，
 * 【全场发言】是别人说的自由文本（"我觉得 3 号是梅林"不是泄漏，是玩游戏）。
 *
 * 泄漏一旦发生，几乎必然落在【历史】里——把任务票的投票人渲染出来是最典型的一种。
 */
const CLEAN_SECTION_KEYS: SectionKey[] = ["situation", "history", "persona", "output"];

/**
 * 【从语料表里取段名，不手抄】手抄一份英文段名的话，改段名不会让测试变红，
 * 只会让那一段静默地掉出泄漏扫描——而那正是这条断言唯一要防的事。
 */
const cleanSections = (locale: Locale): string[] =>
  CLEAN_SECTION_KEYS.map((key) => PROMPT_COPY[locale].titles[key]);

const CLEAN_SECTIONS = cleanSections("zh");

/**
 * 同样不该出现角色名，但**允许缺席**的段。
 *
 * 【你的视角】没有角度可给时整段不渲染（空段落只会稀释注意力），
 * 所以它不能进 CLEAN_SECTIONS——那张表里的段一旦缺席就算泄漏事故。
 */
const OPTIONAL_CLEAN_SECTIONS = [PROMPT_COPY.zh.titles.perspective];

const ALL_KINDS: AiDecisionKind[] = [
  "TEAM_PROPOSAL",
  "SPEECH",
  "VOTE",
  "MISSION_CARD",
  "ASSASSINATION",
];

// ---------------------------------------------------------------------------
// 信息隔离
// ---------------------------------------------------------------------------

describe("信息隔离", () => {
  it("【当前局势】【历史】【你的人设】【输出格式】四段里不出现任何角色名", () => {
    const state = build(TEN, {
      phase: "TEAM_BUILDING",
      missionIndex: 1,
      goodScore: 0,
      evilScore: 1,
      missionHistory: [MISSION_0],
      proposalHistory: [PROPOSAL_0],
    });

    for (const player of state.players) {
      // TEAM_PROPOSAL 的决策段不读 legalActions，所以非队长也能建，正好用来遍历全部身份
      const sections = sectionsOf(promptFor(state, player.id, "TEAM_PROPOSAL"));
      for (const name of OPTIONAL_CLEAN_SECTIONS) {
        // 可以缺席；出现了就得和其他干净段一样不含角色名
        const body = sections.get(name);
        if (body === undefined) continue;
        for (const label of ALL_ROLE_LABELS) {
          expect(body, `座位 ${player.id} 的【${name}】里出现了「${label}」`).not.toContain(
            label,
          );
        }
      }
      for (const name of CLEAN_SECTIONS) {
        const body = sections.get(name);
        expect(body, `缺了【${name}】段`).toBeDefined();
        for (const label of ALL_ROLE_LABELS) {
          expect(body, `座位 ${player.id} 的【${name}】里出现了「${label}」`).not.toContain(
            label,
          );
        }
      }
    }
  });

  it("【你知道的】与 view.knowledge 逐条对得上", () => {
    const state = build(TEN, { phase: "TEAM_BUILDING", currentLeaderId: 0 });
    for (const player of state.players) {
      const view = toPlayerView(state, player.id);
      const body = sectionsOf(promptFor(state, player.id, "SPEECH")).get("你知道的") ?? "";

      if (view.knowledge.length === 0) {
        expect(body, `座位 ${player.id}`).toContain("你没有额外身份视野");
        // 空知识的人，这一段里连座位号都不该有
        expect(body, `座位 ${player.id}`).not.toMatch(/座位 \d/);
        continue;
      }

      // 期望值在测试里独立算一遍，不复用实现里的渲染函数
      for (const item of view.knowledge) {
        if (item.kind === "IS_EVIL") {
          expect(body).toContain(`座位 ${toDisplaySeatNumber(item.playerId)} 是坏人`);
        } else {
          expect(body).toContain(
            `座位 ${toDisplaySeatNumber(item.playerIds[0])} 和 座位 ${toDisplaySeatNumber(item.playerIds[1])} 中`,
          );
        }
      }
      // 条数也要对得上，多一条就是凭空多知道了一个人
      expect(body.split("\n").filter((l) => l.startsWith("- "))).toHaveLength(
        view.knowledge.length,
      );
    }
  });

  it("派西维尔看到的两个座位号按升序渲染", () => {
    // 梅林在 5 号、莫甘娜在 1 号：若实现按 [梅林, 莫甘娜] 渲染，这里就会看到 5 在前
    const roles: Role[] = [
      "LOYAL_SERVANT",
      "MORGANA",
      "PERCIVAL",
      "LOYAL_SERVANT",
      "ASSASSIN",
      "MERLIN",
    ];
    const state = build(roles, { phase: "TEAM_BUILDING", currentLeaderId: 2 });
    const body = sectionsOf(promptFor(state, 2, "SPEECH")).get("你知道的") ?? "";
    expect(body).toContain("座位 2 和 座位 6 中");
    expect(body).not.toContain("座位 6 和 座位 2 中");
  });

  it.each([
    { locale: "zh", first: "2 号的票很难解释", humanSpeech: "我觉得 4 号是梅林。{{who}} $&" },
    { locale: "en", first: "Seat 2's vote is hard to explain", humanSpeech: "I think Seat 4 is Merlin. {{who}} $&" },
  ] as const)("$locale 提示词原样保留真人发言，即使内容像模板", ({ locale, first, humanSpeech }) => {
    const state = build(TEN, {
      phase: "TEAM_BUILDING",
      speeches: [
        {
          seq: 0,
          playerId: 3,
          phase: "PROPOSAL_DISCUSSION",
          missionIndex: 0,
          attempt: 0,
          content: first,
        },
        {
          seq: 1,
          playerId: 7,
          phase: "PROPOSAL_DISCUSSION",
          missionIndex: 0,
          attempt: 0,
          content: humanSpeech,
        },
      ],
    });
    state.players[7]!.isHuman = true;
    const body = sectionsOf(promptFor(state, 3, "TEAM_PROPOSAL", locale), locale)
      .get(PROMPT_COPY[locale].titles.speeches) ?? "";
    const lines = body.split("\n").filter((l) => l.startsWith("- "));
    expect(lines).toHaveLength(2);
    expect(lines[0]).toContain(first);
    // 别人在发言里点名"梅林"是玩游戏，不是泄漏——这一段刻意不在 CLEAN_SECTIONS 里
    expect(lines[1]?.endsWith(humanSpeech)).toBe(true);
  });

  /**
   * 【自己那几条要标出来】几十行清一色"座位 N："，而"你是座位几"只在【你的身份】里
   * 说过一次，隔着整份 prompt。真跑出来的症状是模型跟着满场一起怀疑自己：
   * seed 52848 那局的莫甘娜（座位 0）到刺杀阶段直接说"我现在最怀疑的是座0"，
   * 全场的刀最后就递到了她自己头上。
   */
  it("【全场发言】里自己那条标了（你），别人那条不标", () => {
    const speeches = [
      { seq: 0, playerId: 3, phase: "PROPOSAL_DISCUSSION", missionIndex: 0, attempt: 0, content: "甲" },
      { seq: 1, playerId: 7, phase: "PROPOSAL_DISCUSSION", missionIndex: 0, attempt: 0, content: "乙" },
    ] as const;
    const state = build(TEN, { phase: "TEAM_BUILDING", speeches: [...speeches] });

    const asThree = sectionsOf(promptFor(state, 3, "TEAM_PROPOSAL")).get("全场发言") ?? "";
    expect(asThree).toContain("座位 4（你）：甲");
    expect(asThree).toContain("座位 8：乙");

    // 换个人看，标记必须跟着换——写死成某个座位是最容易犯的错
    const asSeven = sectionsOf(promptFor(state, 7, "TEAM_PROPOSAL")).get("全场发言") ?? "";
    expect(asSeven).toContain("座位 8（你）：乙");
    expect(asSeven).toContain("座位 4：甲");
  });

  /**
   * 一轮里被否决两次，就有三批发言堆在【全场发言】里。
   * 不标"第几次提议"，模型分不清哪句话是冲着哪个队伍说的。
   */
  it("组队与提议讨论的发言标出第几次提议", () => {
    const state = build(TEN, {
      phase: "TEAM_BUILDING",
      speeches: [
        {
          seq: 0,
          playerId: 3,
          phase: "TEAM_BUILDING",
          missionIndex: 0,
          attempt: 1,
          content: "这次我带 1、2、3、5",
        },
        {
          seq: 1,
          playerId: 7,
          phase: "PROPOSAL_DISCUSSION",
          missionIndex: 0,
          attempt: 1,
          content: "换掉 5 号我就同意",
        },
        {
          seq: 2,
          playerId: 7,
          phase: "PROPOSAL_DISCUSSION",
          missionIndex: 0,
          attempt: 1,
          content: "这支队伍仍然有问题",
        },
      ],
    });
    const lines = (sectionsOf(promptFor(state, 3, "TEAM_PROPOSAL")).get("全场发言") ?? "")
      .split("\n")
      .filter((l) => l.startsWith("- "));

    expect(lines[0]).toContain("第 1 轮第 2 次提议 队长组队 座位 4");
    expect(lines[1]).toContain("第 1 轮第 2 次提议 提议讨论 座位 8");
    expect(lines[2]).toContain("第 1 轮第 2 次提议 提议讨论 座位 8");
  });
});

// ---------------------------------------------------------------------------
// 与 schema / legal 不分叉
// ---------------------------------------------------------------------------

describe("与 schema 不分叉", () => {
  const state = build(TEN, { phase: "TEAM_BUILDING", currentLeaderId: 3 });

  for (const kind of ALL_KINDS) {
    it(`${kind} 的输出示例能通过 AI_SCHEMAS[${kind}]`, () => {
      const body = sectionsOf(promptFor(state, 3, kind)).get("输出格式") ?? "";
      const example = body.split("\n").find((line) => line.startsWith("{"));
      expect(example, "【输出格式】里没有以 { 开头的示例行").toBeDefined();
      expect(() => AI_SCHEMAS[kind].parse(JSON.parse(example ?? ""))).not.toThrow();
    });
  }
});

describe("合法选项只从 legalActions 渲染", () => {
  /** 座位 2 是忠臣、座位 1 是莫甘娜，两人都在队伍里 */
  const missionState = build(
    TEN,
    { phase: "MISSION_EXECUTION", proposedTeam: [1, 2, 3] },
    { cards: [] },
  );

  it("好人的任务票决策段里根本不出现「失败」这个选项", () => {
    const body = sectionsOf(promptFor(missionState, 2, "MISSION_CARD")).get("本次决策") ?? "";
    expect(body).toContain("成功（success = true）");
    expect(body).not.toContain("失败（success = false）");
    expect(body).toContain("这是你唯一的合法选项");
  });

  it("坏人的任务票决策段里两个选项都在", () => {
    const body = sectionsOf(promptFor(missionState, 1, "MISSION_CARD")).get("本次决策") ?? "";
    expect(body).toContain("成功（success = true）");
    expect(body).toContain("失败（success = false）");
    expect(body).not.toContain("这是你唯一的合法选项");
  });

  it("刺杀的可选目标与 legalActions 完全一致", () => {
    const state = build(TEN, { phase: "ASSASSINATION", goodScore: 3 });
    const body = sectionsOf(promptFor(state, 7, "ASSASSINATION")).get("本次决策") ?? "";
    // 候选目标必须与 legalActions 逐一对上：少一个是漏掉合法动作，
    // 多一个是凭空造了一个引擎会拒绝的选项。
    // 【标注可以加，删减不行】已知队友要标出来，但仍然逐个列全——
    // legalActions 是合法性的唯一权威，规则允许刺客指任何人（rules.md §4.5）
    const targets = getLegalActions(state, 7).map((action) =>
      action.type === "ASSASSINATE" ? action.targetId : -1,
    );
    expect(targets).toEqual(state.players.map((p) => p.id));

    const listed = [...body.matchAll(/^- 座位 (\d+)/gm)].map((m) => Number(m[1]));
    expect(listed).toEqual(targets.map(toDisplaySeatNumber));
  });

  /**
   * 两局真实对局走到刺杀，两局的刺客都刺了自己的队友（seed 94938 与 52848），
   * 白送掉已经到手的胜局。引擎侧的主因在 phases/assassination.ts 修掉了，
   * 这几条钉的是 prompt 侧的排除标注。
   */
  it("刺杀候选里，已知的队友和自己都被标注出来", () => {
    const state = build(TEN, { phase: "ASSASSINATION", goodScore: 3 });
    const body = sectionsOf(promptFor(state, 7, "ASSASSINATION")).get("本次决策") ?? "";

    // 刺客（显示为座位 8）看得见莫甘娜(2) 与莫德雷德(5)
    expect(body).toContain("- 座位 2（你已知的坏人，不可能是梅林）");
    expect(body).toContain("- 座位 5（你已知的坏人，不可能是梅林）");
    expect(body).toContain("- 座位 8（你自己，不可能是梅林）");
    expect(body).toContain("梅林属于好人阵营");
  });

  /**
   * 【最要紧的一条】排除名单只能来自 view.knowledge，不能来自"本局坏人是谁"。
   *
   * 奥伯伦（座位 6）是坏人，但刺客不认识他（rules.md §3.3 的双向盲区），
   * 所以他必须**照常出现在可考虑的目标里、不带任何标注**。
   * 拿全局坏人名单去算排除项，等于让刺客凭空认出奥伯伦——那是一次货真价实的信息泄漏。
   */
  it("刺客不认识的奥伯伦不会被标成队友", () => {
    const state = build(TEN, { phase: "ASSASSINATION", goodScore: 3 });
    const sections = sectionsOf(promptFor(state, 7, "ASSASSINATION"));
    const body = sections.get("本次决策") ?? "";

    // 先确认前提：奥伯伦确实不在刺客的 knowledge 里
    expect(sections.get("你知道的") ?? "").not.toContain("座位 7");
    // 于是候选里他就是干干净净的一行
    expect(body).toContain("- 座位 7\n");
    expect(body).not.toContain("座位 7（");
  });

  it("刺杀的输出格式里再钉一次排除项，且不出现角色名", () => {
    const state = build(TEN, { phase: "ASSASSINATION", goodScore: 3 });
    const body = sectionsOf(promptFor(state, 7, "ASSASSINATION")).get("输出格式") ?? "";
    expect(body).toContain("targetId 请从其余合法候选中选一个座位编号；座位 2、5、8 是你自己或已知坏人，必须排除");
    // 【输出格式】属于"干净段"，一个角色名都不许有——整局那条断言钝得有道理
    expect(body).not.toContain("梅林");
  });

  it("强制通过的提议在历史里注明未投票", () => {
    // forcePassOnLastAttempt 变体下 votes 是空的，照常规写法渲染会印出"同意：无；反对：无"
    const state = build(TEN, {
      phase: "TEAM_BUILDING",
      missionIndex: 1,
      proposalHistory: [{ ...PROPOSAL_0, forced: true, votes: {} }],
    });
    const body = sectionsOf(promptFor(state, 3, "TEAM_PROPOSAL")).get("历史") ?? "";
    expect(body).toContain("强制通过（未投票）");
    expect(body).not.toContain("同意：无");
  });

  /**
   * 【本组钉住的是一个设计决定，不是一段代码】
   *
   * 曾经有一版把结论算好塞进 prompt（"这 3 人里至少 2 个坏人""2、3 号必然清白"），
   * 技术上没错，设计上错得离谱：推论人手一份，讨论就退化成装饰了。
   * 现在 prompt 只给**方法**（失败票只可能来自坏人），本局的结论必须由模型自己推、
   * 自己在发言里说出来。下面几条防的就是后人又顺手把答案塞回去。
   */
  it("规则段写明失败票数意味着什么——这是方法，不是本局情报", () => {
    const body = sectionsOf(promptFor(build(TEN), 3, "TEAM_PROPOSAL")).get("游戏") ?? "";

    expect(body).toContain("好人只能交成功票，坏人可交成功或失败");
    expect(body).toContain("两张失败票说明队内至少两名坏人，无法据此指认具体哪两席");
    // 反向也要说，否则模型会把成功记录当免罪符
    expect(body).toContain("成功的任务里也可能有坏人");
  });

  it("整份 prompt 里不出现任何算好的本局结论", () => {
    // 3 人队 2 张失败票，正是"至少 2 个坏人、任挑 2 人必带坏人"那种局面
    const state = build(TEN, {
      phase: "TEAM_BUILDING",
      missionIndex: 1,
      missionHistory: [{ ...MISSION_0, failCount: 2, cards: [] }],
    });

    for (const kind of ALL_KINDS) {
      const prompt = promptFor(state, 3, kind);
      expect(prompt, kind).not.toContain("推理线索");
      expect(prompt, kind).not.toContain("至少有 2 个坏人");
      expect(prompt, kind).not.toContain("必然都是好人");
      expect(prompt, kind).not.toContain("必然至少带上");
    }
  });

  it("组队、投票、提议讨论三处只说去哪儿看，不给结论", () => {
    const proposing = sectionsOf(promptFor(build(TEN), 3, "TEAM_PROPOSAL")).get("本次决策") ?? "";
    const voting =
      sectionsOf(
        promptFor(build(TEN, { phase: "TEAM_VOTE", proposedTeam: [0, 1, 2] }), 3, "VOTE"),
      ).get("本次决策") ?? "";
    const speaking =
      sectionsOf(
        promptFor(
          build(TEN, { phase: "PROPOSAL_DISCUSSION", proposedTeam: [0, 1, 2] }, {
            speakingOrder: [3, 4, 5, 6, 7, 8, 9, 0, 1, 2],
            speakerIndex: 0,
          }),
          3,
          "SPEECH",
        ),
      ).get("本次决策") ?? "";

    expect(proposing).toContain("组队前看【历史】");
    expect(voting).toContain("先看【历史】，对照当前队伍保留或换掉了哪些旧队成员");
    expect(speaking).toContain("优先使用与当前队有关的一条公开记录");
  });

  /**
   * 底线规则的三条新增项，全部抄自参考项目 wolfcha，各治一个我们真跑出来的毛病。
   * 尤其是场外话术那条：首两局里几乎每条发言都是"里程碑/分工/可验证的进度"。
   */
  it("发言规则里禁场外话术、禁编造、要求立场连贯", () => {
    const body = sectionsOf(promptFor(build(TEN), 3, "SPEECH")).get("本次决策") ?? "";

    expect(body).toContain("避免职业类比、场外信息和项目管理术语");
    expect(body).toContain("说清具体座位、队伍或票型");
    expect(body).toContain("未发言的玩家、尚未揭晓的投票和匿名任务票归属都不能编造");
    expect(body).toContain("公开立场要能接上自己之前的发言和投票");
    // 但不能变成"不许改口"——拿到新信息就该改
    expect(body).toContain("若这次立场变了，说明");
  });

  describe("发言顺序感", () => {
    const discussing = (speakerIndex: number, order: PlayerId[] = [3, 4, 5, 6, 7, 8, 9, 0, 1, 2]) =>
      sectionsOf(
        promptFor(
          build(
            TEN,
            { phase: "PROPOSAL_DISCUSSION", missionHistory: [MISSION_0] },
            { speakingOrder: order, speakerIndex },
          ),
          order[speakerIndex] as PlayerId,
          "SPEECH",
        ),
      ).get("本次决策") ?? "";

    it("第一个开口的人不能假装后面的玩家已经发言", () => {
      const body = discussing(0);
      expect(body).toContain("你是第 1/10 个发言");
      expect(body).toContain("别假装后面的玩家已经发言");
    });

    it("中间的人拿到已发言与未发言两份名单", () => {
      const body = discussing(3);
      expect(body).toContain("你是第 4/10 个发言");
      expect(body).toContain("已发言：座位 4、5、6");
      expect(body).toContain("还没发言：座位 8、9、10、1、2、3");
    });

    it("最后一个被告知别再等别人说", () => {
      const body = discussing(9);
      expect(body).toContain("你是第 10/10 个发言");
      expect(body).toContain("最后一个发言的人");
      expect(body).toContain("这一轮讨论之后就进入表决");
    });

    /**
     * 提议讨论的游标从 1 起步——队长那一次已经被选人说明占掉了。
     * 渲染成"你是第 1 个"就会和【全场发言】里已经有队长那条自相矛盾。
     */
    it("提议讨论里第一个讨论发言者是第 2 个，已发言名单含队长", () => {
      const body =
        sectionsOf(
          promptFor(
            build(
              TEN,
              { phase: "PROPOSAL_DISCUSSION", currentLeaderId: 3, proposedTeam: [0, 1, 2] },
              { speakingOrder: [3, 4, 5, 6, 7, 8, 9, 0, 1, 2], speakerIndex: 1 },
            ),
            4,
            "SPEECH",
          ),
        ).get("本次决策") ?? "";

      expect(body).toContain("你是第 2/10 个发言");
      expect(body).toContain("已发言：座位 4");
    });
  });

  describe("【你的视角】", () => {
    it("有角度可给时渲染，且只陈述事实", () => {
      const state = build(TEN, {
        phase: "PROPOSAL_DISCUSSION",
        proposedTeam: [0, 1, 2],
        missionHistory: [MISSION_0],
      });
      const body = sectionsOf(promptFor(state, 0, "SPEECH")).get("你的视角") ?? "";

      expect(body).toContain("你在待表决的队伍里");
      expect(body).toContain("你上过 1 的任务队");
      // 红线：只给事实，不给结论。perspective.test.ts 里有完整的一组反向断言
      expect(body).not.toContain("可疑");
      expect(body).not.toContain("至少有");
    });

    it("没有角度可给时整段不出现，不写「暂无」占位", () => {
      const prompt = promptFor(build(TEN), 3, "TEAM_PROPOSAL");
      expect(prompt).not.toContain("【你的视角】");
    });
  });

  it("人设带隐藏画像时，把它渲染进【你的人设】", () => {
    const state = build(TEN);
    const seat = state.players[3];
    const withMind = {
      ...state,
      players: state.players.map((p) =>
        p.id === 3 && p.persona
          ? {
              ...p,
              persona: {
                ...p.persona,
                mind: {
                  reasoningStyle: "最先看票型",
                  speechLengthHabit: "平时很短",
                  pressureStyle: "会先反问",
                  mistakePattern: "容易被带",
                },
              },
            }
          : p,
      ),
    };
    expect(seat).toBeTruthy();
    const body = sectionsOf(promptFor(withMind, 3, "SPEECH")).get("你的人设") ?? "";

    expect(body).toContain("最先看票型");
    expect(body).toContain("容易被带");
  });

  it("五个 kind 都能建出非空的【本次决策】段", () => {
    for (const kind of ALL_KINDS) {
      const body = sectionsOf(promptFor(missionState, 1, kind)).get("本次决策");
      expect(body, kind).toBeTruthy();
    }
  });
});

// ---------------------------------------------------------------------------
// 发言长度与角色提醒
// ---------------------------------------------------------------------------

describe("不许自曝身份", () => {
  // 首次真实对局里，刺客在公开发言里说"作为刺客，我会观察……"，梅林说"作为梅林……"。
  // view 给的信息是对的，是 prompt 没说清楚这段话谁能看见
  const state = build(TEN, { phase: "PROPOSAL_DISCUSSION", proposedTeam: [1, 2, 3] });

  it("会公开的两种决策都带上公开发言约束", () => {
    for (const kind of ["SPEECH", "TEAM_PROPOSAL"] as const) {
      const source = kind === "SPEECH" ? state : build(TEN, { currentLeaderId: 3 });
      const body = sectionsOf(promptFor(source, 3, kind)).get("本次决策") ?? "";
      expect(body, kind).toContain("公开发言会被全桌看到");
      expect(body, kind).toContain("把真实角色、开局视野和已知身份留在私下");
      // 抽象规则对弱模型不够用，反例是实测之后补的
      expect(body, kind).toContain("避免说「作为梅林」「我是刺客」");
    }
  });

  it("**不**禁止撒谎和冒充——莫甘娜冒充梅林是这个游戏的玩法", () => {
    // 把约束写成"不许撒谎"会当场毁掉莫甘娜和派西维尔的整条对局线，
    // 和"不许自曝"只差一个字，效果差一整局
    const body = sectionsOf(promptFor(state, 1, "SPEECH")).get("本次决策") ?? "";
    expect(body).toContain("允许试探、虚张声势和伪装角色");
  });

  it("不公开的决策不带这段，别白烧 token", () => {
    const voteState = build(TEN, { phase: "TEAM_VOTE", proposedTeam: [1, 2, 3] });
    const body = sectionsOf(promptFor(voteState, 3, "VOTE")).get("本次决策") ?? "";
    expect(body).not.toContain("公开发言会被全桌看到");
  });

  it("每个座位、每种决策的身份段都标明了这几行是私有的", () => {
    for (const player of state.players) {
      for (const kind of ["SPEECH", "VOTE"] as const) {
        const body = sectionsOf(promptFor(state, player.id, kind)).get("你的身份") ?? "";
        expect(body, `${player.id} ${kind}`).toContain("以上身份与视野供你私下判断");
      }
    }
  });
});

describe("好人不能投失败票，说三遍", () => {
  const missionState = build(
    TEN,
    { phase: "MISSION_EXECUTION", proposedTeam: [1, 2, 3] },
    { cards: [] },
  );

  it("好人的身份段就钉了一次，不用等到轮到他出票", () => {
    // 首次真实对局里好人试了 4 次失败票（合法性兜底 7.5%），
    // 只在【本次决策】那一刻说来不及——那时模型已经想好要破坏了
    const body = sectionsOf(promptFor(missionState, 2, "MISSION_CARD")).get("你的身份") ?? "";
    expect(body).toContain("若你上队执行任务，必须交成功票");
  });

  it("坏人的身份段里没有这句", () => {
    const body = sectionsOf(promptFor(missionState, 1, "MISSION_CARD")).get("你的身份") ?? "";
    expect(body).not.toContain("若你上队执行任务，必须交成功票");
  });

  it("输出格式段是最后读到的，那里再钉一次", () => {
    const body = sectionsOf(promptFor(missionState, 2, "MISSION_CARD")).get("输出格式") ?? "";
    expect(body).toContain("success 只能填 true");
  });

  it("坏人的输出格式段不钉——他两种票都能出", () => {
    const body = sectionsOf(promptFor(missionState, 1, "MISSION_CARD")).get("输出格式") ?? "";
    expect(body).not.toContain("只能填");
  });

  it("那句话的值取自 legalActions，不是写死的 true", () => {
    // 好人的唯一合法值本来就是 true，拿真实局面去断言"只能填 true"是**验不出**写死的——
    // 所以这里手搓一个"唯一合法值是 false"的假请求。engine 造不出这种局面，
    // 但 buildPrompt 的契约就是"照 legalActions 渲染"，喂什么就该说什么
    const req = makeReq(missionState, 2, "MISSION_CARD");
    const body =
      sectionsOf(
        buildPrompt({
          ...req,
          legalActions: [{ type: "CAST_MISSION_CARD", playerId: 2, success: false }],
        }),
      ).get("输出格式") ?? "";
    expect(body).toContain("success 只能填 false");
  });
});

describe("发言长度", () => {
  const state = build(TEN, { phase: "TEAM_BUILDING", currentLeaderId: 3 });

  it.each([
    ["TEAM_PROPOSAL", "2–3 句", "2–3 sentences"],
    ["SPEECH", "1–3 句", "1–3 sentences"],
  ] as const)("为 %s 提供本回合的中英文句数要求", (kind, zh, en) => {
    expect(promptFor(state, 3, kind, "zh")).toContain(zh);
    expect(promptFor(state, 3, kind, "en")).toContain(en);
  });

  it("整个 prompt 里不出现任何字数区间", () => {
    // 刻意用句子数而非字数：中文模型对字数感知很差，卡字数只会推高 fallback 率。
    // 这条钉住这个决定不被后人"顺手改回 80-150 字"
    for (const kind of ALL_KINDS) {
      const prompt = promptFor(state, 3, kind);
      expect(prompt, kind).not.toMatch(/\d+\s*[-–~至到]\s*\d+\s*字/);
      expect(prompt, kind).not.toContain("字数");
    }
  });
});

describe("角色专属提醒", () => {
  const state = build(TEN, { phase: "TEAM_BUILDING", currentLeaderId: 3 });

  it("梅林的身份指南要求用公开证据引导，并提醒莫德雷德的盲区", () => {
    const merlin = sectionsOf(promptFor(state, 0, "SPEECH")).get("你的身份") ?? "";
    const servant = sectionsOf(promptFor(state, 9, "SPEECH")).get("你的身份") ?? "";
    expect(merlin).toContain("用私有视野在心里筛队，但公开发言要让别人能沿着公开证据得出相近结论");
    expect(merlin).toContain("没看到某席是坏人，仍要留意他是否可能是莫德雷德");
    expect(servant).not.toContain("用私有视野在心里筛队，但公开发言要让别人能沿着公开证据得出相近结论");
    expect(servant).toContain("开局没有额外的身份视野");
  });

  it.each([
    { locale: "zh", seats: "座位 1 和 座位 2 中", protection: "避免把两人绑定、公开二选一", risk: "刺客可能认识莫甘娜" },
    { locale: "en", seats: "Seat 1 and Seat 2", protection: "Avoid linking the pair, presenting them as an either-or", risk: "The Assassin may know Morgana" },
  ] as const)("$locale 的候选座位和保护提醒只进入派西维尔的私有段落", ({ locale, seats, protection, risk }) => {
    const titles = PROMPT_COPY[locale].titles;
    const percival = sectionsOf(promptFor(state, 3, "TEAM_PROPOSAL", locale), locale);
    expect(percival.get(titles.knowledge)).toContain(seats);
    expect(percival.get(titles.identity)).toContain(protection);
    expect(percival.get(titles.identity)).toContain(risk);

    for (const [title, body] of percival) {
      if (title !== titles.identity) expect(body, title).not.toContain(protection);
      if (title !== titles.knowledge) expect(body, title).not.toContain(seats);
    }
    for (const { id } of state.players.filter((player) => player.role !== "PERCIVAL")) {
      const other = sectionsOf(promptFor(state, id, "TEAM_PROPOSAL", locale), locale);
      expect(other.get(titles.identity), `seat ${id}`).not.toContain(protection);
      expect(other.get(titles.knowledge), `seat ${id}`).not.toContain(seats);
    }
  });

  it.each(["zh", "en"] as const)("%s 的八种角色分别收到对应的玩法指南", (locale) => {
    const minionState = build(TEN.map((role) => role === "OBERON" ? "MINION" : role));
    const guides = (locale === "zh" ? zhCopy : enCopy).roles;
    const seen = new Set<Role>();

    for (const game of [state, minionState]) {
      for (const { id, role } of game.players) {
        if (seen.has(role)) continue;
        seen.add(role);
        const sections = sectionsOf(promptFor(game, id, "SPEECH", locale), locale);
        const identity = sections.get(PROMPT_COPY[locale].titles.identity);
        const guide = guides[role].guide;
        expect(guide.trim(), role).not.toBe("");
        expect(identity?.split("\n"), role).toContain(guide);
      }
    }

    expect([...seen].sort()).toEqual(Object.keys(guides).sort());
  });
});

describe("回应先前公开发言", () => {
  const cases = [
    {
      locale: "zh",
      question: "座位 4，你上次为什么投反对？",
      mention: "座位 4 在这支队伍里。",
      discussion: "有人对你提出当前提议相关的问题时，先简短回一句",
      mentionOnly: "否则直接表明倾向，或问一个会影响投票的问题",
      proposal: "先解决当前队伍最有分量的公开质疑",
      noQuestion: "开局证据少时，可以明确说你准备观察什么",
    },
    {
      locale: "en",
      question: "Seat 4, why did you vote against the last team?",
      mention: "Seat 4 is on the team.",
      discussion: "If someone asked you a question about this proposal, answer it briefly first",
      mentionOnly: "Otherwise, say which way you are leaning or ask one question",
      proposal: "Address the strongest public objection to your lineup",
      noQuestion: "Early on, when evidence is thin, say what you want to learn from the lineup",
    },
  ] as const;

  it.each(cases)("$locale 讨论提示保留真人原话，并区分具体质疑与点名", ({ locale, question, mention, discussion, mentionOnly }) => {
    const titles = PROMPT_COPY[locale].titles;
    for (const content of [question, mention]) {
      const state = build(TEN, {
        phase: "PROPOSAL_DISCUSSION",
        currentLeaderId: 0,
        proposedTeam: [0, 2, 3],
        speeches: [{ seq: 0, playerId: 2, phase: "PROPOSAL_DISCUSSION", missionIndex: 0, attempt: 0, content }],
      }, { speakingOrder: TEN.map((_, id) => id), speakerIndex: 3 });
      state.players[2]!.isHuman = true;
      const sections = sectionsOf(promptFor(state, 3, "SPEECH", locale), locale);
      const decision = sections.get(titles.decision);
      expect(sections.get(titles.speeches)).toContain(content);
      expect(decision).toContain(discussion);
      expect(decision).toContain(mentionOnly);
    }
  });

  it.each(cases)("$locale 队长说明可接住相关质疑，开局没有发言时说明想观察什么", ({ locale, question, proposal, noQuestion }) => {
    const copy = PROMPT_COPY[locale];
    const opening = sectionsOf(promptFor(build(TEN), 3, "TEAM_PROPOSAL", locale), locale);
    expect(opening.get(copy.titles.speeches)).toBe(copy.speeches.empty);
    expect(opening.get(copy.titles.decision)).toContain(noQuestion);

    const repeat = build(TEN, {
      rejectCount: 1,
      speeches: [{ seq: 0, playerId: 2, phase: "PROPOSAL_DISCUSSION", missionIndex: 0, attempt: 0, content: question }],
    });
    repeat.players[2]!.isHuman = true;
    const sections = sectionsOf(promptFor(repeat, 3, "TEAM_PROPOSAL", locale), locale);
    expect(sections.get(copy.titles.speeches)).toContain(question);
    expect(sections.get(copy.titles.decision)).toContain(proposal);
  });
});

// ---------------------------------------------------------------------------
// 纯函数
// ---------------------------------------------------------------------------

describe.each(["zh", "en"] as const)("Harness · %s", locale => {
  const titles = PROMPT_COPY[locale].titles;
  const phases = {
    TEAM_PROPOSAL: "TEAM_BUILDING", SPEECH: "PROPOSAL_DISCUSSION", VOTE: "TEAM_VOTE",
    MISSION_CARD: "MISSION_EXECUTION", ASSASSINATION: "ASSASSINATION",
  } as const;

  it.each(ALL_KINDS)("%s 仅改变明确关闭的上下文", kind => {
    const state = build(TEN, {
      phase: phases[kind], currentLeaderId: kind === "SPEECH" ? 0 : 7, missionIndex: 1,
      proposedTeam: kind === "TEAM_PROPOSAL" || kind === "ASSASSINATION" ? null : [0, 1, 2, 7],
      missionHistory: [MISSION_0], proposalHistory: [PROPOSAL_0],
      speeches: [{ seq: 0, playerId: 0, phase: "TEAM_BUILDING", missionIndex: 0,
        attempt: 0, content: "public-original" }],
    }, kind === "SPEECH" ? { speakingOrder: [0, 7], speakerIndex: 1 } : {});
    const name = "unique-persona-name";
    const mind = {
      reasoningStyle: "private-reasoning", speechLengthHabit: "private-length",
      pressureStyle: "private-pressure", mistakePattern: "private-mistake",
    };
    state.players[7]!.name = name;
    state.players[7]!.persona = { name, traits: ["unique-trait"], speechStyle: "unique-style", mind };
    const request = makeReq(state, 7, kind, locale);
    expect(request.legalActions.length).toBeGreaterThan(0);
    const original = buildPrompt(request);
    expect(buildPrompt({ ...request, harness: DEFAULT_HARNESS_CONFIG })).toBe(original);
    const baseline = sectionsOf(original, locale);
    expect(baseline.has(titles.perspective)).toBe(true);
    expect(baseline.get(titles.speeches)).toContain("public-original");
    for (const includePersona of [true, false]) {
      for (const includePerspective of [true, false]) {
        const context = { includePersona, includePerspective };
        const prompt = buildPrompt({ ...request, harness: { context } });
        const expected = new Map(baseline);
        if (!includePerspective) expected.delete(titles.perspective);
        if (!includePersona) {
          expected.delete(titles.persona);
          const marker = locale === "zh" ? '「unique-persona-name」' : ', "unique-persona-name"';
          expected.set(titles.identity, baseline.get(titles.identity)!.replace(marker, ""));
        }
        expect([...sectionsOf(prompt, locale)]).toEqual([...expected]);
        for (const token of [name, "unique-trait", "unique-style", ...Object.values(mind)]) {
          expect(prompt.includes(token), token).toBe(includePersona);
        }
      }
    }
    expect(buildPrompt(request)).toBe(original);
  });

  it("无可用视角时不留下标题或空白，公开发言不按人设名改写", () => {
    const request = makeReq(build(TEN, {
      speeches: [{ seq: 0, playerId: 0, phase: "TEAM_BUILDING", missionIndex: 0,
        attempt: 0, content: "P3?" }],
    }), 3, "TEAM_PROPOSAL", locale);
    const original = buildPrompt(request);
    expect(sectionsOf(original, locale).has(titles.perspective)).toBe(false);
    expect(buildPrompt({ ...request, harness: { context: { includePerspective: false } } })).toBe(original);
    const hidden = buildPrompt({ ...request, harness: { context: { includePersona: false } } });
    expect(sectionsOf(hidden, locale).get(titles.speeches)).toContain("P3?");
  });
});

describe("纯函数", () => {
  const state = build(TEN, { phase: "TEAM_BUILDING", currentLeaderId: 3 });

  it("同一个 req 两次结果完全相同", () => {
    const req = makeReq(state, 3, "TEAM_PROPOSAL");
    expect(buildPrompt(req)).toBe(buildPrompt(req));
  });

  it("不改动传入的 req", () => {
    const req = makeReq(state, 3, "TEAM_PROPOSAL");
    const before = JSON.stringify(req);
    buildPrompt(req);
    expect(JSON.stringify(req)).toBe(before);
  });

  it("手搓出来的、自己不在 players 里的 view 抛 INTERNAL", () => {
    const req = makeReq(state, 3, "TEAM_PROPOSAL");
    const broken = { ...req, view: { ...req.view, selfId: 99 } };
    expect(() => buildPrompt(broken)).toThrow(EngineError);
  });
});

// ---------------------------------------------------------------------------
// 整局
// ---------------------------------------------------------------------------

/**
 * 在真实对局产出的每一个中间状态上建 prompt，而不是只验手工摆出来的局面。
 *
 * 借 sim/random.ts 的随机策略驱动引擎，prompt 只在旁边搭一次——
 * 这样这组断言不依赖 AI 层的任何东西，引擎怎么走都能覆盖到。
 * 内层不用 expect：几十万次断言的开销全在框架上，先收集违规、最后统一断言。
 */
describe("整局", () => {
  it("每一步、每个待行动玩家的 prompt 都不在干净段里泄漏身份", () => {
    const leaks: string[] = [];
    const kindsSeen = new Set<AiDecisionKind>();
    let longest = 0;

    for (let seed = 0; seed < 20; seed += 1) {
      simulateGame(5 + (seed % 6), seed, {
        onStep: (state) => {
          for (const playerId of getAwaitingPlayerIds(state)) {
            const first = getLegalActions(state, playerId)[0];
            if (!first) continue;
            const kind = decisionKindOf(first);
            // ROLE_REVEAL 的 ACKNOWLEDGE 不需要模型，没有对应的决策种类
            if (!kind) continue;
            kindsSeen.add(kind);

            const prompt = promptFor(state, playerId, kind);
            longest = Math.max(longest, prompt.length);
            const sections = sectionsOf(prompt);
            const where = `seed ${seed} ${state.phase} 座位 ${playerId}`;

            for (const name of OPTIONAL_CLEAN_SECTIONS) {
              const body = sections.get(name);
              if (body === undefined) continue;
              for (const label of ALL_ROLE_LABELS) {
                if (body.includes(label)) leaks.push(`${where}：【${name}】出现了「${label}」`);
              }
            }

            for (const name of CLEAN_SECTIONS) {
              const body = sections.get(name);
              if (body === undefined) {
                leaks.push(`${where}：缺了【${name}】段`);
                continue;
              }
              for (const label of ALL_ROLE_LABELS) {
                if (body.includes(label)) leaks.push(`${where}：【${name}】里出现了「${label}」`);
              }
            }
          }
        },
      });
    }

    expect(leaks).toEqual([]);
    // 顺带确认这一趟确实覆盖到了全部五种决策
    expect(kindsSeen.size).toBe(ALL_KINDS.length);
    // 长度上界。120 局（6 种人数）实测最长 13001 字符，取 16000 留一点余量。
    // 撞到它说明该考虑截断历史了——但那是届时的决定，不是现在就写进实现的容错
    expect(longest).toBeLessThan(16000);
  });

  /**
   * 英文那一遍只跑 5 个种子，中文那遍保持 20 个。
   *
   * 【不是偷懒，是分工】上面那条要为 120 局里每个待行动者建 prompt，
   * 翻倍会明显拖慢 `pnpm test`。而这两遍验的是**同一套结构**——
   * 干净段是哪几段、段头切不切得出来，与语言无关，中文那遍已经穷举过了。
   * 英文这遍要验的只是"换了语料之后那套结构没塌"，5 个种子足够。
   */
  it("en 也不在干净段里泄漏身份", () => {
    const leaks: string[] = [];
    const enLabels = roleLabelsOf("en");
    const enClean = cleanSections("en");
    const enOptional = [PROMPT_COPY.en.titles.perspective];

    for (let seed = 0; seed < 5; seed += 1) {
      simulateGame(5 + (seed % 6), seed, {
        onStep: (state) => {
          for (const playerId of getAwaitingPlayerIds(state)) {
            const first = getLegalActions(state, playerId)[0];
            if (!first) continue;
            const kind = decisionKindOf(first);
            if (!kind) continue;

            const sections = sectionsOf(promptFor(state, playerId, kind, "en"), "en");
            const where = `seed ${seed} ${state.phase} 座位 ${playerId}`;

            for (const name of enOptional) {
              const body = sections.get(name);
              if (body === undefined) continue;
              for (const label of enLabels) {
                if (body.includes(label)) leaks.push(`${where}：${name} 出现了 ${label}`);
              }
            }

            for (const name of enClean) {
              const body = sections.get(name);
              if (body === undefined) {
                leaks.push(`${where}：缺了 ${name} 段`);
                continue;
              }
              for (const label of enLabels) {
                if (body.includes(label)) leaks.push(`${where}：${name} 里出现了 ${label}`);
              }
            }
          }
        },
      });
    }

    expect(leaks).toEqual([]);
  });
});

// ---------------------------------------------------------------------------
// 快照
// ---------------------------------------------------------------------------

/**
 * 三个代表性视角。任何人改 prompt 的结构或措辞都会炸——
 * 这不是为了拦住改动，是为了逼着改的人**读一遍 diff**：
 * prompt 是唯一能靠"读起来像在教模型作弊"发现问题的地方，自动化测不出语气。
 */
describe("快照", () => {
  const rich = build(TEN, {
    phase: "TEAM_BUILDING",
    missionIndex: 1,
    currentLeaderId: 3,
    rejectCount: 1,
    goodScore: 0,
    evilScore: 1,
    missionHistory: [MISSION_0],
    proposalHistory: [PROPOSAL_0],
    speeches: [
      {
        seq: 0,
        playerId: 3,
        phase: "PROPOSAL_DISCUSSION",
        missionIndex: 0,
        attempt: 0,
        content: "2 号的票很难解释",
      },
    ],
  });

  it("梅林在组队阶段的完整 prompt", () => {
    expect(promptFor({ ...rich, currentLeaderId: 0 }, 0, "TEAM_PROPOSAL")).toMatchSnapshot();
  });

  it("忠臣在提议讨论的完整 prompt", () => {
    const state = build(
      TEN,
      { phase: "PROPOSAL_DISCUSSION", proposedTeam: [0, 1, 2] },
      { speakingOrder: [3, 4, 5, 6, 7, 8, 9, 0, 1, 2], speakerIndex: 6 },
    );
    expect(promptFor(state, 9, "SPEECH")).toMatchSnapshot();
  });

  it("刺客在刺杀阶段的完整 prompt", () => {
    const state = build(TEN, { phase: "ASSASSINATION", goodScore: 3 });
    expect(promptFor(state, 7, "ASSASSINATION")).toMatchSnapshot();
  });

  /*
   * 英文那三份是**新增的 it**，不是把上面三条包进 describe.each。
   *
   * 【为什么这一点很要紧】vitest 按完整测试名给快照做键。用 .each 会把 zh 那三个键
   * 全部改名、原有条目全部作废，diff 变成删 239 行 + 加 480 行——正好摧毁
   * 快照存在的那个理由（逼改的人读一遍 diff）。分开写，改英文语料时
   * 中文那三份的 diff 恒为零，一眼就看得出你动没动到中文那侧。
   */
  const richEn = build(
    TEN,
    {
      phase: "TEAM_BUILDING",
      missionIndex: 1,
      currentLeaderId: 3,
      rejectCount: 1,
      goodScore: 0,
      evilScore: 1,
      missionHistory: [MISSION_0],
      proposalHistory: [PROPOSAL_0],
      speeches: [
        {
          seq: 0,
          playerId: 3,
          phase: "PROPOSAL_DISCUSSION",
          missionIndex: 0,
          attempt: 0,
          content: "Seat 2's vote is hard to explain",
        },
      ],
    },
    {},
    EN_PERSONA,
  );

  it("梅林在组队阶段的完整 prompt（en）", () => {
    expect(
      promptFor({ ...richEn, currentLeaderId: 0 }, 0, "TEAM_PROPOSAL", "en"),
    ).toMatchSnapshot();
  });

  it("忠臣在提议讨论的完整 prompt（en）", () => {
    const state = build(
      TEN,
      { phase: "PROPOSAL_DISCUSSION", proposedTeam: [0, 1, 2] },
      { speakingOrder: [3, 4, 5, 6, 7, 8, 9, 0, 1, 2], speakerIndex: 6 },
      EN_PERSONA,
    );
    expect(promptFor(state, 9, "SPEECH", "en")).toMatchSnapshot();
  });

  it("刺客在刺杀阶段的完整 prompt（en）", () => {
    const state = build(
      TEN,
      { phase: "ASSASSINATION", goodScore: 3 },
      {},
      EN_PERSONA,
    );
    expect(promptFor(state, 7, "ASSASSINATION", "en")).toMatchSnapshot();
  });
});

// ---------------------------------------------------------------------------
// 英文语料
// ---------------------------------------------------------------------------

describe("英文语料", () => {
  /**
   * 【漏译的唯一症状就是这个】比逐条断言英文措辞便宜得多，也难骗得多：
   * 逐条断言只能证明"我写的那几条没错"，这一条证明的是"哪一条都没漏"。
   *
   * 夹具必须也是英文的（EN_PERSONA + 英文发言），否则它会挂在**数据**上，
   * 报出来的位置是假的。
   */
  it("en 的 prompt 里一个汉字都没有", () => {
    const CJK = /[　-〿一-鿿＀-￯]/;
    const state = build(
      TEN,
      {
        phase: "TEAM_BUILDING",
        missionIndex: 1,
        goodScore: 1,
        evilScore: 1,
        missionHistory: [MISSION_0],
        proposalHistory: [PROPOSAL_0],
        speeches: [
          {
            seq: 0,
            playerId: 3,
            phase: "PROPOSAL_DISCUSSION",
            missionIndex: 0,
            attempt: 0,
            content: "Seat 2 has some explaining to do",
          },
        ],
      },
      {},
      EN_PERSONA,
    );

    const offenders: string[] = [];
    for (const kind of ALL_KINDS) {
      for (const playerId of getAwaitingPlayerIds(state)) {
        const prompt = promptFor(state, playerId, kind, "en");
        for (const line of prompt.split("\n")) {
          if (CJK.test(line)) offenders.push(`${kind} / 座位 ${playerId}：${line}`);
        }
      }
    }
    expect(offenders).toEqual([]);
  });

  /**
   * 【与中文那条同源】发言和 reasoning 刻意写句子数不写字数：
   * 卡字数换来的是模型给出 40 或 300，而这类非致命违规会推高 fallback 率。
   * 英文语料里同样不许出现字数区间。
   */
  it("en 也不出现字数区间", () => {
    const state = build(TEN, { phase: "TEAM_BUILDING" }, {}, EN_PERSONA);
    for (const kind of ALL_KINDS) {
      const prompt = promptFor(state, state.currentLeaderId, kind, "en");
      expect(prompt).not.toMatch(/\d+\s*[-–~]\s*\d+\s*(words|characters|chars)/i);
      expect(prompt.toLowerCase()).not.toContain("word count");
    }
  });

  it("段头能被切出来，且十一个段名互不相同", () => {
    // sectionsOf 的 en 正则要是写错了，上面两条会在一个空 Map 上安静地通过
    const state = build(TEN, { phase: "TEAM_BUILDING" }, {}, EN_PERSONA);
    const sections = sectionsOf(
      promptFor(state, state.currentLeaderId, "TEAM_PROPOSAL", "en"),
      "en",
    );
    expect(sections.size).toBeGreaterThan(8);
    for (const title of cleanSections("en")) {
      expect([...sections.keys()]).toContain(title);
    }
  });
});
