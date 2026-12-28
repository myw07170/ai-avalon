/**
 * 驱动层持有完整状态，用 assertLegal 复核 AI 候选动作后再交给引擎。
 * 浏览器经 remote.ts 调用模型服务，client.ts 留在服务端。
 */
import type { AiClient, AiDecisionRequest } from "./decision";
import {
  assertLegal,
  getAwaitingPlayerIds,
  getLegalActions,
  getSystemActions,
} from "../game/legal";
import { reduce } from "../game/reduce";
import { createRng } from "../game/rng";
import { toPlayerView } from "../game/view";
import {
  EngineError,
  type ActionType,
  type AiDecisionKind,
  type AiDecisionPayload,
  type AiDecisionResult,
  type GameAction,
  type GameState,
  type Persona,
  type Phase,
  type PlayerId,
  type PlayerView,
  type RngFn,
} from "../game/types";
import {
  hasDefaultContextSwitches,
  DEFAULT_HARNESS_CONFIG,
  usesRecent,
  historyCheckpointSchema,
  newHistoryCheckpoint,
  requestHarness,
  type HistoryCheckpoint,
  usesBeliefs,
  resolveGameHarnesses,
  resolveHarnessConfig,
  type HarnessConfig,
  type HarnessOverrides,
  type PlayerHarnessOverrides,
} from "./harness/config";
import { rolesToCounts } from "../game/config";
import { validateMemoryUpdate, type MemoryUpdate } from "./harness/belief";
import { checkMemoryLog, newMemoryCheckpoint, restoreMemory, type MemoryCheckpoint, type MemoryTrace } from "./harness/memory";
import { PROMPT_COPY } from "./prompt-copy";
import type { buildMemoryContext } from "./harness/memory-context";
import { buildHistoryContext, historyTrace, type HistoryTrace } from "./harness/history";
import { canReview } from "./harness/reflection";
import { references, selectExperience, type ExperienceCheckpoint, type ExperienceSelector, type ExperienceTrace } from "./harness/experience/selection";
import { defaults, snapshotSchema, type ExperienceSnapshot } from "./harness/experience/model";
import { selectSpeeches } from "./harness/history-selection";
import { createMockAiClient } from "./mock";
import { limitAiSpeech } from "./public-speech";
import { createRemoteAiClient } from "./remote";

/**
 * 一局的步数上限。撞上说明状态机在某处转不动了——
 * 这正是要抓的那类 bug，所以宁可抛错，也不要静静地空转。
 */
const MAX_STEPS = 5000;

const DEFAULT_MAX_RETRIES = 2;

// ---------------------------------------------------------------------------
// 动作 ↔ 决策种类
// ---------------------------------------------------------------------------

/**
 * 候选动作的类型 → 该问模型什么。
 *
 * **由动作类型反推，不由 phase 推**，这里不复制引擎的阶段规则。
 *
 * ACKNOWLEDGE 不在表里——查看身份不需要模型。系统动作（START_GAME / NEXT）
 * 也不在，它们不属于任何玩家。
 */
const ACTION_KIND: Partial<Record<ActionType, AiDecisionKind>> = {
  PROPOSE_TEAM: "TEAM_PROPOSAL",
  SPEAK: "SPEECH",
  CAST_VOTE: "VOTE",
  CAST_MISSION_CARD: "MISSION_CARD",
  ASSASSINATE: "ASSASSINATION",
};

/**
 * legal.ts 把候选**穷举完**了的那几种决策。
 *
 * 【这张表是 autoDecision 的安全前提，不要往里加东西】另外三种是**模板动作**：
 * PROPOSE_TEAM 不穷举 C(10,5)、SPEAK 不猜你要说什么，
 * 它们的 legalActions 长度**恒为 1**。把它们放进来，等于整局不再问模型任何问题。
 */
const ENUMERATED_KINDS: ReadonlySet<AiDecisionKind> = new Set<AiDecisionKind>([
  "VOTE",
  "MISSION_CARD",
  "ASSASSINATION",
]);

/** 没调用模型时填给复盘面板的 reasoning。面板据 record.auto 标注，不靠认这句话 */
const AUTO_REASONING = "本阵营在这一步只有一个合法动作，未调用模型";

/** 这个动作该问模型什么。返回 null 表示不需要问（目前只有 ACKNOWLEDGE） */
export function decisionKindOf(action: GameAction): AiDecisionKind | null {
  return ACTION_KIND[action.type] ?? null;
}

/**
 * 把模型的 payload 翻译成引擎能收的动作。
 *
 * 翻出来的东西**不保证合法**（zod 只管形状），调用方必须再过一遍 assertLegal。
 */
export function toGameAction<K extends AiDecisionKind>(
  kind: K,
  playerId: PlayerId,
  payload: AiDecisionPayload[K],
): GameAction {
  switch (kind) {
    case "TEAM_PROPOSAL": {
      // statement 必须一起带上：它是队长的公开选人说明，引擎会把它记成一条发言。
      // 早先这里只取 team，那段说明生成了却谁也看不见（详见 phases/teamBuilding.ts）
      const proposal = payload as AiDecisionPayload["TEAM_PROPOSAL"];
      return {
        type: "PROPOSE_TEAM",
        playerId,
        team: proposal.team,
        statement: proposal.statement,
      };
    }
    case "SPEECH":
      return { type: "SPEAK", playerId, content: (payload as AiDecisionPayload["SPEECH"]).content };
    case "VOTE":
      return { type: "CAST_VOTE", playerId, approve: (payload as AiDecisionPayload["VOTE"]).approve };
    case "MISSION_CARD":
      return {
        type: "CAST_MISSION_CARD",
        playerId,
        success: (payload as AiDecisionPayload["MISSION_CARD"]).success,
      };
    case "ASSASSINATION":
      return {
        type: "ASSASSINATE",
        playerId,
        targetId: (payload as AiDecisionPayload["ASSASSINATION"]).targetId,
      };
    default:
      // AiDecisionKind 加了新成员却忘了在这里翻译，会在这里炸
      throw new EngineError(`不认识的决策种类 ${String(kind)}`, "INTERNAL", { kind });
  }
}

// ---------------------------------------------------------------------------
// 对外类型
// ---------------------------------------------------------------------------

export interface HumanTurn {
  kind: AiDecisionKind;
  view: PlayerView;
  legalActions: GameAction[];
}

export interface DecisionRecord {
  experienceTrace?: ExperienceTrace;
  attempt?: number;
  memoryTrace?: MemoryTrace;
  attempts?: number;
  playerId: PlayerId;
  kind: AiDecisionKind;
  phase: Phase;
  missionIndex: number;
  /** 实际提交给引擎的动作 */
  action: GameAction;
  /** 模型的原始结果，供复盘读取私下分析，也保留裁剪或合法性兜底之前的输出。 */
  result: AiDecisionResult<AiDecisionKind>;
  /** 模型给的动作过不了 assertLegal，被换成了随机合法动作 */
  rescued: boolean;
  /**
   * 这一手没有调用模型：legal.ts 给的候选只有一个，问了也只有一个答案。
   * 与 fallback / rescued 是三件不同的事，复盘面板要分开标注。
   */
  auto: boolean;
  /**
   * client.decide 这一段的墙钟耗时（毫秒）。auto 决策恒为 0。
   *
   * 三个消费者：store 的自适应节奏（模型已经想了 15 秒就别再停 800ms）、
   * 复盘面板的耗时统计、real-game.test.ts 的打点。
   */
  latencyMs: number;
}

export interface OrchestratorHooks {
  /** Observes prepared turns even if another seat fails before the batch commits. */
  onDecisionPrepared?: (record: Pick<DecisionRecord, "playerId" | "kind" | "auto" | "rescued" | "latencyMs"> &
    { fallback: boolean }) => void;
  onExperienceTrace?: (trace: ExperienceTrace & {playerId:PlayerId; kind:AiDecisionKind})=>void;
  onHistoryTrace?: (trace: HistoryTrace) => void;
  onMemoryTrace?: (trace: MemoryTrace & { playerId: PlayerId; decisionKind: AiDecisionKind }) => void;
  /** Durable boundary, including answers received before a concurrent batch commits. */
  onCheckpoint?: (checkpoint: RunCheckpoint, committed?: DecisionRecord) => void | Promise<void>;
  /** Wait before dispatching any requests for the prepared batch. */
  beforeBatch?: () => void | Promise<void>;
  /** 每次 reduce 并保存检查点后，驱动可以在此等待再进入下一步。 */
  onState?: (state: GameState) => void | Promise<void>;
  /** 每次 AI 决策后按提交顺序调用，并等待回调完成，以便驱动层控制节奏。 */
  onDecision?: (record: DecisionRecord) => void | Promise<void>;
}

export interface RunGameOptions {
  experienceSnapshot?: ExperienceSnapshot;
  experienceSelector?: ExperienceSelector;
  /** 非默认 Persona/Perspective 仅用于无存档实验。键为零基 PlayerId。 */
  harness?: HarnessOverrides;
  harnessByPlayer?: PlayerHarnessOverrides;
  checkpoint?: RunCheckpoint;
  /** Same snapshot as checkpoint. Only committed records may seed recent memory. */
  committedDecisions?: readonly DecisionRecord[];
  /** Reserve independent random streams before starting concurrent work. */
  isolatedRng?: boolean;
  clientForTurn?: (rng: RngFn) => AiClient;
  state: GameState;
  client: AiClient;
  rng: RngFn;
  /** 轮到人类玩家时被调用。全 AI 局不用传 */
  onHumanAction?: (turn: HumanTurn) => Promise<GameAction>;
  hooks?: OrchestratorHooks;
  /** 中途退出。玩家关掉页面后循环还在烧 token，是真会花钱的 */
  signal?: AbortSignal;
  maxRetries?: number;
  /** 开局固定 AI 提示词的语言，恢复时继续使用存档中的语言。 */
  locale?: "zh" | "en";
}

// ---------------------------------------------------------------------------
// 内部
// ---------------------------------------------------------------------------

function requirePersona(state: GameState, playerId: PlayerId): Persona {
  const persona = state.players.find((p) => p.id === playerId)?.persona;
  if (!persona) {
    throw new EngineError(`座位 ${playerId} 没有人设，无法构建决策请求`, "INTERNAL", {
      playerId,
    });
  }
  return persona;
}

function isHuman(state: GameState, playerId: PlayerId): boolean {
  return state.players.find((p) => p.id === playerId)?.isHuman === true;
}

/** 一个人的一次行动：可能不需要模型、可能来自人类、可能来自 AI */
export interface Turn {
  pendingUpdate?: MemoryUpdate;
  action: GameAction;
  record: DecisionRecord | null;
}

export interface RunCheckpoint {
  experience?: ExperienceCheckpoint;
  history?: HistoryCheckpoint;
  memory?: MemoryCheckpoint;
  state: GameState;
  batch: {
    base: GameState;
    seats: PlayerId[];
    turns: Array<Turn | null>;
    cursor: number;
    seeds?: number[];
  } | null;
}

async function takeTurn(
  state: GameState,
  playerId: PlayerId,
  options: RunGameOptions,
  harness?: HarnessConfig,
  readMemory?: (view: PlayerView, verbatim?: Readonly<PlayerView["speeches"]>) => ReturnType<typeof buildMemoryContext>,
): Promise<Turn> {
  const legalActions = getLegalActions(state, playerId);
  const first = legalActions[0];
  if (!first) {
    // getAwaitingPlayerIds 说轮到他了，getLegalActions 却给不出动作，两者分叉了
    throw new EngineError(
      `${state.phase} 阶段轮到座位 ${playerId}，却没有任何合法动作`,
      "INTERNAL",
      { phase: state.phase, playerId },
    );
  }

  const kind = decisionKindOf(first);
  // 查看身份不需要模型，也不需要人类点确认之外的任何东西
  if (kind === null) return { action: first, record: null };

  const view = toPlayerView(state, playerId);

  if (isHuman(state, playerId)) {
    if (!options.onHumanAction) {
      throw new EngineError(
        `座位 ${playerId} 是人类玩家，但没有提供 onHumanAction`,
        "INTERNAL",
        { playerId, phase: state.phase },
      );
    }
    // 人类的动作不进 DecisionRecord：那份记录是给复盘面板看 AI 心证的
    return { action: await options.onHumanAction({ kind, view, legalActions }), record: null };
  }

  // 【只有一个答案的问题不必去问】好人在车上时 legal.ts 根本不给 success: false
  // （prompt.ts 的【输出格式】还要专门钉一句"没有第二个选择"）。这一手在真实模型上
  // 是十几秒的纯等待，而答案在候选列表里已经写死了。
  //
  // 规则判断没有搬家：仍然只由 legal.ts 说了算，这里只是数了一下候选个数。
  // 人类玩家不走这条——面板要把"为什么只有一个按钮"解释给他看（components/README.md）。
  if (ENUMERATED_KINDS.has(kind) && legalActions.length === 1) {
    return { action: first, record: autoRecord(state, playerId, kind, first) };
  }

  const history = (harness ?? DEFAULT_HARNESS_CONFIG).context.history;
  const personal = readMemory?.(view, harness && usesRecent(harness.memory.strategy) && history.strategy !== "full"
    ? selectSpeeches(view.speeches, history).verbatim : undefined);
  const chosen = harness?.experience?.use && options.experienceSnapshot ?
    selectExperience(options.experienceSnapshot,view,kind,harness.experience,options.locale??"zh",options.experienceSelector) : undefined;
  const request: AiDecisionRequest<AiDecisionKind> = {
    kind,
    view,
    persona: requirePersona(state, playerId),
    ...(harness ? { harness: requestHarness(harness) } : {}),
    ...(chosen?.items.length ? {experience:chosen.items} : {}),
    ...(personal?.memory ? { memory: personal.memory } : {}),
    legalActions,
    maxRetries: options.maxRetries ?? DEFAULT_MAX_RETRIES,
    // 【全项目唯一一处构造 AiDecisionRequest 的生产代码】远端走
    // remote.ts 的 JSON.stringify(req)，locale 就此免费随行到 /api/ai
    locale: options.locale ?? "zh",
  };
  options.hooks?.onHistoryTrace?.(historyTrace(view, history, PROMPT_COPY[request.locale], kind));
  const startedAt = performance.now();
  const answer = await options.client.decide(request).catch(error => {
    if (personal) options.hooks?.onMemoryTrace?.({
      ...personal.metrics, playerId, decisionKind: kind,
      memoryUpdateStatus: "discarded", memoryUpdateValidationFailed: false,
    });
    throw error;
  });
  const { memoryUpdate, memoryUpdateValidationFailed, usedExperienceIds, invalidExperienceIds, ...result } = answer;
  const latencyMs = Math.round(performance.now() - startedAt);

  const wanted = toGameAction(kind, playerId, result.payload);
  const { action, rescued } = await ensureLegal(state, request, wanted, options.rng);
  const structured = usesBeliefs(harness?.memory.strategy ?? "none");
  const discarded = result.fallback || rescued;
  const pendingUpdate = structured && !discarded && !memoryUpdateValidationFailed && memoryUpdate !== undefined
    ? validateMemoryUpdate(memoryUpdate, view, false, harness?.memory.reflection === "social_v1", kind) : undefined;
  if (pendingUpdate?.predictionFeedback) {
    const prior = personal?.memory?.reflection?.prior;
    const visible = buildHistoryContext(view, history, PROMPT_COPY[request.locale]).visible;
    if (!prior || !canReview(prior, view, visible)) delete pendingUpdate.predictionFeedback;
  }
  const invalid = !!memoryUpdateValidationFailed || (memoryUpdate !== undefined && !pendingUpdate && !discarded);
  const memoryTrace: MemoryTrace | undefined = personal && {
    ...personal.metrics,
    memoryUpdateValidationFailed: structured && invalid,
    memoryUpdateStatus: !structured ? "not_applicable" : discarded ? "discarded" :
      invalid ? "invalid" : pendingUpdate ? "pending" : "missing",
  };
  // Keep only the attempt count when debug would contain a private prompt or delta.
  const attempts = result.debug?.attempts;
  if (chosen || (harness && harness.memory.strategy !== "none")) delete result.debug;
  const checked = references(usedExperienceIds, chosen?.injected ?? []);
  const experienceTrace = chosen && {eligible:chosen.eligible, injected:chosen.injected, chars:chosen.chars,
    used: discarded ? [] : checked.used, invalid:checked.invalid || !!invalidExperienceIds};
  const attempt = kind === "MISSION_CARD" ? view.proposalHistory.at(-1)?.attempt :
    kind === "ASSASSINATION" ? undefined : view.rejectCount;

  return {
    action,
    ...(pendingUpdate ? { pendingUpdate } : {}),
    record: {
      ...(experienceTrace && {experienceTrace}),
      ...(memoryTrace ? { memoryTrace, attempt, attempts } : {}),
      playerId,
      kind,
      phase: state.phase,
      missionIndex: state.missionIndex,
      action,
      result,
      rescued,
      auto: false,
      latencyMs,
    },
  };
}

/**
 * 没问模型的那一手也要进 DecisionRecord —— 复盘面板要的是一条**连续**的事件流，
 * 中间缺一格会让人以为那个座位没投票。
 *
 * payload 由动作反推（而不是反过来），所以它与实际提交的动作天然一致，
 * 不存在"记录里写的和交上去的不是一回事"这种可能。debug 留空：没有 prompt 也没有原文。
 */
function autoRecord(
  state: GameState,
  playerId: PlayerId,
  kind: AiDecisionKind,
  action: GameAction,
): DecisionRecord {
  return {
    playerId,
    kind,
    phase: state.phase,
    missionIndex: state.missionIndex,
    action,
    result: {
      payload: autoPayload(kind, action),
      fallback: false,
    },
    rescued: false,
    auto: true,
    latencyMs: 0,
  };
}

/** 把唯一那个合法动作翻回 payload。ENUMERATED_KINDS 之外的 kind 走不到这里 */
function autoPayload(
  kind: AiDecisionKind,
  action: GameAction,
): AiDecisionPayload[AiDecisionKind] {
  if (kind === "VOTE" && action.type === "CAST_VOTE") {
    return { reasoning: AUTO_REASONING, approve: action.approve };
  }
  if (kind === "MISSION_CARD" && action.type === "CAST_MISSION_CARD") {
    return { reasoning: AUTO_REASONING, success: action.success };
  }
  if (kind === "ASSASSINATION" && action.type === "ASSASSINATE") {
    return { reasoning: AUTO_REASONING, targetId: action.targetId };
  }
  // ENUMERATED_KINDS 与 ACTION_KIND 分叉了，只可能是本文件自己的 bug
  throw new EngineError(`${kind} 不该走自动决策`, "INTERNAL", { kind, action: action.type });
}

/**
 * 最后一道闸：模型给的动作过不了 assertLegal 就换掉。
 *
 * 换成 mock 给的动作，而不是自己现选一个——理由与 client.ts 的兜底一样：
 * mock 只从 legalActions 里挑，好人的兜底票天然不会是失败票，
 * 这条引擎级硬约束不需要在这里再实现一遍。
 */
async function ensureLegal(
  state: GameState,
  request: AiDecisionRequest<AiDecisionKind>,
  wanted: GameAction,
  rng: RngFn,
): Promise<{ action: GameAction; rescued: boolean }> {
  try {
    assertLegal(state, wanted);
    return { action: wanted, rescued: false };
  } catch (error) {
    if (!(error instanceof EngineError)) throw error;
    const { payload } = await createMockAiClient(rng).decide(request);
    return { action: toGameAction(request.kind, request.view.selfId, payload), rescued: true };
  }
}

// ---------------------------------------------------------------------------
// 主循环
// ---------------------------------------------------------------------------

/** 用同一循环处理系统动作、单人动作和并发批次，直到终局。 */
export async function runGame(options: RunGameOptions): Promise<GameState> {
  const { rng, hooks, signal, locale = "zh" } = options;
  let state = options.checkpoint?.state ?? options.state;
  const explicit = options.harness !== undefined || options.harnessByPlayer !== undefined;
  const requested = explicit ? resolveGameHarnesses(state.players.length, options.harness, options.harnessByPlayer) : undefined;
  if ((options.checkpoint || hooks?.onCheckpoint) && requested?.some(config => !hasDefaultContextSwitches(config))) {
    throw new Error("非默认 Persona 和 Perspective 仅支持不读取或保存检查点的对局");
  }
  const saved = options.checkpoint ? structuredClone(options.checkpoint.memory) :
    requested ? newMemoryCheckpoint(requested) : undefined;
  const records = options.committedDecisions ?? [];
  if (saved) checkMemoryLog(saved, records, state.players.length, rolesToCounts(state.config.roles),
    state.players.find(p => p.isHuman)?.id ?? null);
  const history = options.checkpoint ? historyCheckpointSchema.optional().parse(options.checkpoint.history) :
    requested && newHistoryCheckpoint(requested);
  if (history && (!saved || history.configs.length !== state.players.length)) throw new Error("Invalid history checkpoint");
  if (options.experienceSnapshot) options = {...options,experienceSnapshot:snapshotSchema.parse(options.experienceSnapshot)};
  const experience = options.checkpoint ? options.checkpoint.experience :
    requested?.some(c=>c.experience?.use || c.experience?.learn) ? {
      ref:String(options.experienceSnapshot?.revision??0), configs:requested.map(c=>c.experience??defaults)
    } : undefined;
  if (experience?.configs.some(c=>c.use) && (!options.experienceSnapshot ||
    (options.checkpoint && /^\d+$/.test(experience.ref) && String(options.experienceSnapshot.revision)!==experience.ref)))
    throw new Error("Missing or inconsistent experience snapshot");
  const harnesses = options.checkpoint ? saved?.configs.map((memory, id) =>
    resolveHarnessConfig({ experience:experience?.configs[id], memory, context: { history: history?.configs[id] } })) : requested;
  const memory = saved && restoreMemory(saved, records);
  let batch = options.checkpoint?.batch ? structuredClone(options.checkpoint.batch) : null;
  const checkpoint = (committed?: DecisionRecord) => {
    signal?.throwIfAborted();
    // Never hand hooks a batch that in-flight promises can subsequently mutate.
    return hooks?.onCheckpoint?.(structuredClone({
      state, batch, ...(experience && {experience}), ...(saved ? { memory: saved } : {}), ...(history ? { history } : {}),
    }), committed);
  };

  const trace = (record: DecisionRecord | null | undefined, discarded = false) => {
    if (record?.memoryTrace) hooks?.onMemoryTrace?.({
      ...record.memoryTrace, playerId: record.playerId, decisionKind: record.kind,
      ...(discarded ? { memoryUpdateStatus: "discarded" as const } : {}),
    });
  };

  try {
    for (let step = 0; state.phase !== "GAME_OVER"; step += 1) {
      signal?.throwIfAborted();

      if (step >= MAX_STEPS) {
        throw new EngineError(
          `跑了 ${MAX_STEPS} 步还没结束，停在 ${state.phase}`,
          "INTERNAL",
          { phase: state.phase, step },
        );
      }

      const awaiting = getAwaitingPlayerIds(state);

      if (awaiting.length === 0) {
        const systemAction = getSystemActions(state)[0];
        if (!systemAction) {
          throw new EngineError(
            `${state.phase} 阶段既无人可动，也没有系统动作——状态机卡住了`,
            "INTERNAL",
            { phase: state.phase },
          );
        }
        state = reduce(state, systemAction, rng);
        await checkpoint();
        await hooks?.onState?.(state);
        continue;
      }

      // 并发决策。map 是同步跑完的，所以 rng 的消耗顺序就是座位序，确定性不受影响
      batch ??= { base: state, seats: awaiting, turns: awaiting.map(() => null), cursor: 0,
        ...(options.isolatedRng ? { seeds: awaiting.map(() => Math.floor(rng() * 4294967296)) } : {}) };
      const currentBatch = batch;
      await checkpoint();
      await hooks?.beforeBatch?.();
      signal?.throwIfAborted();
      // Observe every answer immediately, even when a human is still choosing.
      let accepting = true;
      await Promise.all(currentBatch.seats.map(async (playerId, index) => {
        if (currentBatch.turns[index]) return;
        const turnRng = currentBatch.seeds ? createRng(currentBatch.seeds[index]!) : rng;
        const turn = await takeTurn(currentBatch.base, playerId, {
          ...options, rng: turnRng, client: options.clientForTurn?.(turnRng) ?? options.client,
        }, harnesses?.[playerId], memory && ((view, verbatim) => memory.read(playerId, view, PROMPT_COPY[locale], verbatim)));
        if (turn.record && hooks?.onDecisionPrepared) {
          const { playerId, kind, auto, rescued, latencyMs, result } = turn.record;
          hooks.onDecisionPrepared({ playerId, kind, auto, rescued, latencyMs, fallback: result.fallback });
        }
        if (!accepting || signal?.aborted) trace(turn.record, true);
        signal?.throwIfAborted();
        if (!accepting) return;
        currentBatch.turns[index] = turn;
        await checkpoint();
      })).catch(error => { accepting = false; throw error; });

      // 按座位序逐个落地。即使在并发阶段，UI 收到的也是一条有序的事件流
      while (currentBatch.cursor < currentBatch.turns.length) {
        signal?.throwIfAborted();
        const turn = currentBatch.turns[currentBatch.cursor]!;
        // 已恢复的待提交动作也经过这里。真人动作没有决策记录。
        const action = turn.record ? limitAiSpeech(turn.action, locale) : turn.action;
        const record = turn.record && action !== turn.action ? { ...turn.record, action } : turn.record;
        if (record) await hooks?.onDecision?.(record);
        signal?.throwIfAborted();
        state = reduce(state, action, rng);
        if (action !== turn.action && turn.pendingUpdate) delete turn.pendingUpdate.speechPrediction;
        if (record) memory?.commit(record, turn.pendingUpdate);
        delete turn.pendingUpdate;
        currentBatch.cursor += 1;
        if (currentBatch.cursor === currentBatch.turns.length) batch = null;
        await checkpoint(record ?? undefined);
        if(record?.experienceTrace) hooks?.onExperienceTrace?.({...structuredClone(record.experienceTrace),playerId:record.playerId,kind:record.kind});
        trace(record);
        await hooks?.onState?.(state);
      }
    }

    return state;
  } finally {
    if (batch) for (const turn of batch.turns.slice(batch.cursor)) trace(turn?.record, true);
  }
}

// ---------------------------------------------------------------------------
// client 的选择
// ---------------------------------------------------------------------------

/**
 * 浏览器该用哪个 AiClient。
 *
 * 服务端的 `LLM_PROVIDER` 浏览器读不到，所以另有一个公开开关
 * `NEXT_PUBLIC_AI_MODE`（不含密钥，会被打进浏览器包）。
 *
 * **默认 mock 是刻意的**：不会因为忘了配开关就悄悄开始花钱。
 *
 * 【必须写成字面量】Next 只在构建时替换 `process.env.NEXT_PUBLIC_XXX` 这种写法，
 * 先解构 process.env 或用变量做下标**都不会被内联**，浏览器里拿到的会是 undefined。
 */
export function resolveAiClient(rng: RngFn): AiClient {
  return process.env.NEXT_PUBLIC_AI_MODE === "remote"
    ? createRemoteAiClient()
    : createMockAiClient(rng);
}
