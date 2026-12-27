/**
 * 从当前 AI 的 PlayerView 构建提示词。措辞来自双语语料，段落由 SectionKey 标识。
 * 按段测试保护公开历史和局势中的身份隔离。
 */
import type { AiDecisionRequest } from "./decision";
import { ROLE_TEXT, type RoleText } from "@/i18n/roles";
import { ROLE_ORDER, countEvil } from "../game/config";
import { resolveHarnessConfig, usesBeliefs } from "./harness/config";
import { maskPastSpeech, renderMemory } from "./harness/memory-context";
import { buildHistoryContext } from "./harness/history";
import { reflectionPrompt } from "./harness/reflection";
import { buildPerspective } from "./perspective";
import { PROMPT_COPY, type PromptCopy, type SectionKey } from "./prompt-copy";
import {
  EngineError,
  ROLE_META,
  type AiDecisionKind,
  type GameAction,
  type Knowledge,
  type Persona,
  type PlayerId,
  type PlayerView,
  type Role,
} from "../game/types";

type AnyRequest = AiDecisionRequest<AiDecisionKind>;

interface Copy {
  c: PromptCopy;
  roles: Record<Role, RoleText>;
}

const copyOf = (req: AnyRequest): Copy => ({
  c: PROMPT_COPY[req.locale],
  roles: ROLE_TEXT[req.locale],
});

// ---------------------------------------------------------------------------
// 小工具
// ---------------------------------------------------------------------------

const section = ({ c }: Copy, key: SectionKey, body: string): string =>
  `${c.header(c.titles[key])}\n${body}`;

/** 正文里回指另一段。段名分语言，所以不能写死 */
const refTo = ({ c }: Copy, key: SectionKey): string => c.ref(c.titles[key]);

/** 只保留某一类候选动作。写成显式谓词，不依赖 TS 对 filter 的类型推断 */
function actionsOfType<T extends GameAction["type"]>(
  actions: readonly GameAction[],
  type: T,
): Array<Extract<GameAction, { type: T }>> {
  return actions.filter(
    (action): action is Extract<GameAction, { type: T }> => action.type === type,
  );
}

// ---------------------------------------------------------------------------
// 各段
// ---------------------------------------------------------------------------

function rulesSection(view: PlayerView, copy: Copy): string {
  return section(copy, "rules", copy.c.rules(view.maxRejects));
}

function setupSection(view: PlayerView, copy: Copy): string {
  const { c, roles } = copy;
  const present = ROLE_ORDER.filter((role) => view.roleComposition[role] > 0);
  // 好人/坏人的人数直接从构成表里数，不去查 TEAM_SPLIT——
  // 查表要处理"人数不在表里"的分支，而那种状态根本走不到这里（配置层已经拦了）。
  // countEvil 与 deduction.ts 共用，不在两处各数一遍
  const evilCount = countEvil(view.roleComposition);
  const composition = present.map((role) =>
    c.setup.compositionItem(roles[role].label, view.roleComposition[role]),
  );
  // 【每行都标阵营】原先只有能力描述，通篇没有一句话说"梅林是好人"。
  // 刺客因此缺一个硬锚点：刺杀是在**好人**里找梅林，而他连"梅林属于哪一边"都没被明确告知过。
  // team 字段 ROLE_META 里现成的，不另建映射表
  const abilities = present.map((role) =>
    c.setup.abilityLine(
      roles[role].label,
      ROLE_META[role].team === "GOOD" ? c.good : c.evil,
      roles[role].ability,
    ),
  );
  const missions = view.missionConfigs.map((mission, index) =>
    c.setup.missionItem(c.nth(index), mission.teamSize, mission.failsRequired),
  );

  return section(
    copy,
    "setup",
    [
      c.setup.split(view.players.length, view.players.length - evilCount, evilCount),
      // 角色构成是开局公开信息（rules.md §3.2），所有人拿到的完全一样
      c.setup.composition(composition),
      c.setup.abilitiesTitle,
      ...abilities,
      c.setup.missions(missions),
      c.setup.rejectLimit(view.maxRejects),
    ].join("\n"),
  );
}

function identitySection(view: PlayerView, copy: Copy, includePersona: boolean): string {
  const { c, roles } = copy;
  const meta = roles[view.selfRole];
  const self = view.players.find((p) => p.id === view.selfId);
  if (!self) {
    // toPlayerView 保证 selfId 一定在 players 里，取不到只可能是有人手搓了一个 view
    throw new EngineError(`视角里没有自己的座位 ${view.selfId}`, "INTERNAL", {
      selfId: view.selfId,
    });
  }
  const lines = [
    c.identity.line(
      c.seat(view.selfId),
      includePersona ? self.name : null,
      meta.label,
      view.selfTeam === "GOOD" ? c.good : c.evil,
    ),
    c.identity.ability(meta.ability),
    c.roleGuide(view.selfRole),
    // 角色名就印在上面这几行里，模型最容易顺手把它复述进公开发言，所以在源头标一次
    c.identity.secret,
  ];
  // 好人不能投失败票是引擎级硬约束（legal.ts 不给这个选项，reduce 里还有第二道保险）。
  // 只在决策那一刻说不够——首次真实对局里好人仍然试了 4 次，所以在身份处再钉一次
  if (view.selfTeam === "GOOD") lines.push(c.identity.goodCannotFail);
  return section(copy, "identity", lines.join("\n"));
}

/** 保留派西维尔候选座位的升序，避免通过排列暴露真实身份。 */
function knowledgeLine(item: Knowledge, { c, roles }: Copy): string {
  if (item.kind === "IS_EVIL") return c.knowledge.isEvil(c.seat(item.playerId));
  const [a, b] = item.playerIds;
  return c.knowledge.merlinOrMorgana(
    c.seat(a),
    c.seat(b),
    roles.MERLIN.label,
    roles.MORGANA.label,
  );
}

function knowledgeSection(view: PlayerView, copy: Copy): string {
  if (view.knowledge.length === 0) {
    return section(copy, "knowledge", copy.c.knowledge.none);
  }
  return section(
    copy,
    "knowledge",
    view.knowledge.map((item) => knowledgeLine(item, copy)).join("\n"),
  );
}

function personaSection(persona: Persona, copy: Copy): string {
  const { c } = copy;
  const lines = [
    c.persona.name(persona.name),
    c.persona.traits(persona.traits),
    c.persona.speechStyle(persona.speechStyle),
  ];
  // 隐藏画像才是让五个人说出不同话的那部分：形容词不改变模型关注什么，
  // "最先看票型"和"最先看语气"会（见 types.ts 的 PersonaMind）
  if (persona.mind) {
    lines.push(
      c.persona.reasoningStyle(persona.mind.reasoningStyle),
      c.persona.speechLengthHabit(persona.mind.speechLengthHabit),
      c.persona.pressureStyle(persona.mind.pressureStyle),
      c.persona.mistakePattern(persona.mind.mistakePattern),
    );
  }
  lines.push(c.persona.stayInCharacter);
  return section(copy, "persona", lines.join("\n"));
}

function situationSection(view: PlayerView, copy: Copy): string {
  const { c } = copy;
  const lines = [
    c.situation.phase(
      c.phase[view.phase],
      c.nth(view.missionIndex),
      view.missionConfigs.length,
    ),
    c.situation.score(view.goodScore, view.evilScore),
  ];
  // 刺杀阶段任务已经打完了，再报队长和队伍规模只会让模型分神
  if (view.phase !== "ASSASSINATION") {
    lines.push(
      c.situation.leader(c.seat(view.currentLeaderId), view.rejectCount, view.maxRejects),
      c.situation.missionShape(
        view.currentMission.teamSize,
        view.currentMission.failsRequired,
      ),
    );
  }
  if (view.proposedTeam) {
    lines.push(c.situation.proposedTeam(c.seatList(view.proposedTeam)));
  }
  if (view.speakingOrder.length > 0) {
    lines.push(c.situation.speakingOrder(c.seatList(view.speakingOrder)));
  }
  return section(copy, "situation", lines.join("\n"));
}

// ---------------------------------------------------------------------------
// 本次决策
// ---------------------------------------------------------------------------

/** 视角只提供事实和公开范围，空视角省略整段。 */
function perspectiveSection(view: PlayerView, copy: Copy, mentions?: PlayerId[]): string | null {
  const { c } = copy;
  const hints = buildPerspective(view, c, mentions);
  if (hints.length === 0) return null;
  return section(
    copy,
    "perspective",
    [c.perspective.lead, ...hints.map((hint) => c.perspective.item(hint))].join("\n"),
  );
}

/** 发言次序来自公开进度。组队说明占用队长的位置，讨论从第二位开始。 */
function speakOrderLines(view: PlayerView, { c }: Copy): string[] {
  const { speakingOrder, progress } = view;
  if (speakingOrder.length === 0) return [];

  const spoken = speakingOrder.slice(0, progress.submitted);
  const pending = speakingOrder.slice(progress.submitted + 1);
  const lines = [
    c.decision.speakOrder.position(progress.submitted + 1, progress.required),
  ];

  if (spoken.length === 0) {
    lines.push(c.decision.speakOrder.first);
  } else {
    lines.push(c.decision.speakOrder.spoken(c.seatList(spoken), c.seatList(pending)));
  }
  if (pending.length === 0 && spoken.length > 0) {
    lines.push(c.decision.speakOrder.last);
  }
  return lines;
}

// ---------------------------------------------------------------------------
// 刺杀环节
//
// 两局真实对局走到刺杀，两局的刺客都刺了**自己的队友**，白送掉已经到手的胜局。
// 引擎侧的主因（推测发言进不了视角）在 phases/assassination.ts 修掉了；
// 语料侧补的那两句（merlinIsGood / whatMerlinLooksLike）在 prompt-copy 里：
// 模型知道"座位 X 是坏人"，却没人告诉它"所以 X 不可能是梅林"。
// 知识在【你知道的】段，决策在几百字之外，中间隔着几十条发言——
// 与当初"好人试图打失败票"完全同型，解法也照搬：**在模型最后读到的地方再钉一次**。
// ---------------------------------------------------------------------------

/** 只从当前玩家的 knowledge 推导可排除的刺杀目标，避免暴露互不知晓的奥伯伦。 */
function knownEvilSeats(view: PlayerView): PlayerId[] {
  return view.knowledge.flatMap((item) => (item.kind === "IS_EVIL" ? [item.playerId] : []));
}

/** 刺杀阶段用：目标逐行列出并就地标注，删减一个都不行 */
function annotatedTargets(
  view: PlayerView,
  targets: readonly PlayerId[],
  { c, roles }: Copy,
): string {
  const evil = new Set(knownEvilSeats(view));
  const merlin = roles.MERLIN.label;
  return targets
    .map((id) => {
      const seatText = c.seat(id);
      if (id === view.selfId) return c.decision.assassination.targetSelf(seatText, merlin);
      if (evil.has(id)) return c.decision.assassination.targetKnownEvil(seatText, merlin);
      return c.decision.assassination.targetPlain(seatText);
    })
    .join("\n");
}

/** 从 legalActions 渲染候选项。好人的任务票只列出成功。 */
function decisionSection(req: AnyRequest, copy: Copy): string {
  const { c, roles } = copy;
  const { view, legalActions } = req;
  const d = c.decision;

  switch (req.kind) {
    case "TEAM_PROPOSAL":
      return section(
        copy,
        "decision",
        [
          d.team.lead(view.currentMission.teamSize, c.nth(view.missionIndex)),
          d.team.candidates(c.seatList(view.players.map((p) => p.id))),
          d.team.noDuplicate,
          d.team.reviewHistory(refTo(copy, "history")),
          d.team.statement,
          d.team.statementIsSpeech,
          c.publicSpeechRules,
        ].join("\n"),
      );

    case "SPEECH":
      return section(
        copy,
        "decision",
        [
          d.speech.proposal,
          ...speakOrderLines(view, copy),
          d.speech.requirement,
          d.speech.freedom,
          c.publicSpeechRules,
        ].join("\n"),
      );

    case "VOTE": {
      const options = actionsOfType(legalActions, "CAST_VOTE").map((action) =>
        action.approve ? d.vote.approve : d.vote.reject,
      );
      return section(
        copy,
        "decision",
        [
          d.vote.lead(c.seatList(view.proposedTeam ?? [])),
          d.vote.reviewHistory(refTo(copy, "history")),
          d.vote.options(options),
          d.vote.rule,
        ].join("\n"),
      );
    }

    case "MISSION_CARD": {
      const options = actionsOfType(legalActions, "CAST_MISSION_CARD").map((action) =>
        action.success ? d.mission.success : d.mission.fail,
      );
      const lines = [d.mission.lead, d.mission.options(options)];
      // 好人只有一个选项。说明白"这是你唯一的选项"，比让模型自己发现要省一次无效尝试。
      // 首次真实对局里好人仍然试了 4 次失败票，所以这里连"填了会怎样"一起写死
      if (options.length === 1) {
        lines.push(d.mission.onlyOption, d.mission.cannotFail);
      }
      return section(copy, "decision", lines.join("\n"));
    }

    case "ASSASSINATION": {
      const targets = actionsOfType(legalActions, "ASSASSINATE").map((a) => a.targetId);
      return section(
        copy,
        "decision",
        [
          d.assassination.lead(roles.MERLIN.label),
          c.merlinIsGood(roles.MERLIN.label),
          // 目标逐个列全并就地标注，**不做删减**：legalActions 是合法性的唯一权威
          // （与本文件"合法选项一律从 legalActions 渲染"同源）。规则允许刺任何人，
          // 刺错是策略失误不是非法操作，引擎不该替刺客把队友摘掉
          d.assassination.targets(annotatedTargets(view, targets, copy)),
          c.whatMerlinLooksLike,
        ].join("\n"),
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 输出格式
// ---------------------------------------------------------------------------

function outputSection(req: AnyRequest, copy: Copy, update: boolean): string {
  const { c } = copy;
  const extra = req.kind === "SPEECH" ? c.output.suspicions : "";

  /** 在输出格式中重申来自 legalActions 的唯一合法值。 */
  const cards =
    req.kind === "MISSION_CARD"
      ? actionsOfType(req.legalActions, "CAST_MISSION_CARD")
      : [];
  const only = cards.length === 1 ? cards[0] : undefined;
  const forced = only ? c.output.forcedSuccess(only.success) : "";

  /** 在输出格式中再次列出当前视角已知的刺杀排除项。 */
  const banned =
    req.kind === "ASSASSINATION"
      ? [...knownEvilSeats(req.view), req.view.selfId].sort((a, b) => a - b)
      : [];
  // 【这句话里不能出现角色名】"不在干净段里泄漏身份"那条测试把【输出格式】划进了干净段，
  // 写"不可能是梅林"会当场炸 8 条。那条断言钝得有道理——**它不该为一句措辞让路**，
  // 而这里不提角色名一样说得清楚
  const noSelfHit = banned.length > 0 ? c.output.bannedTargets(c.seatList(banned)) : "";

  const fields = c.outputExamples[req.kind];
  const example = JSON.stringify(req.harness?.memory?.reflection === "social_v1"
    ? { memoryUpdate: {}, ...fields } : update ? { ...fields, memoryUpdate: {} } : fields);
  const protocol = update ? "\n" + c.memory.update(ROLE_ORDER.filter(role => req.view.roleComposition[role] > 0)) : "";
  return section(
    copy,
    "output",
    `${c.output.lead(example)}\n${c.reasoningLength}${extra}${forced}${noSelfHit}${protocol}`,
  );
}

// ---------------------------------------------------------------------------
// 入口
// ---------------------------------------------------------------------------

/** 双语提示词使用同一段落结构。完整历史的长度与身份边界由测试覆盖。 */
import { renderExperience, validContext } from "./harness/experience/selection";
export type PromptParts = ReturnType<typeof buildPromptParts>;
export function buildPromptParts(req: AnyRequest, options: {
  copy?: PromptCopy;
  history?: ReturnType<typeof buildHistoryContext>;
} = {}) {
  const { context: { includePersona, includePerspective, history }, memory, experience } = resolveHarnessConfig(req.harness);
  const copy = copyOf(req);
  if (options.copy) copy.c = options.copy;
  const { view } = req;
  const context = options.history ?? buildHistoryContext(view, history, copy.c);
  // Also enforce the boundary for direct calls and HTTP requests that bypass runGame.
  const personal = req.memory && (history.strategy !== "full" || context.verbatim.length !== view.speeches.length) ? maskPastSpeech(req.memory, context.verbatim) : req.memory;
  return {
    rules: rulesSection(view, copy),
    setup: setupSection(view, copy),
    identity: identitySection(view, copy, includePersona),
    knowledge: knowledgeSection(view, copy),
    persona: includePersona ? personaSection(req.persona, copy) : null,
    situation: situationSection(view, copy),
    facts: context.facts,
    speeches: context.speeches,
    perspective: includePerspective ? perspectiveSection(view, copy, context.mentionedBy) : null,
    memory: personal ? renderMemory(personal, memory, view.selfId, copy.c) : null,
    reflection: memory.reflection === "social_v1" ? reflectionPrompt(view, req.kind, copy.c,
      personal?.selfId === view.selfId ? personal.reflection : undefined, context.visible) : null,
    experience: req.experience && validContext(req.experience, view, experience, req.locale) ? renderExperience(req.experience, req.locale) : null,
    decision: decisionSection(req, copy),
    output: outputSection(req, copy, usesBeliefs(memory.strategy)),
  };
}

export function joinPrompt(parts: PromptParts): string {
  return Object.values(parts).filter(part => part !== null).join("\n\n");
}

export function buildPrompt<K extends AiDecisionKind>(req: AiDecisionRequest<K>): string {
  return joinPrompt(buildPromptParts(req));
}
