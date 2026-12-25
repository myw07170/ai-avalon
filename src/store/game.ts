"use client";

/**
 * 游戏驱动与 UI 投影。组件通过派生 atom 读取受限视角，完整状态留在驱动层。
 * 私有 atom 持有 AI 心证、玩家提交及暂停和中止句柄，公开入口负责检查权限与时机。
 */
import { atom } from "jotai";
import type { Getter, Setter } from "jotai/vanilla";
import {
  EngineError,
  canStartAssassination,
  createGame,
  createRng,
  makePlaceholderPersonas,
  reduce,
  toPlayerView,
  toSpectatorView,
  type AiDecisionKind,
  type GameAction,
  type GameConfig,
  type GameState,
  type Persona,
  type AnyView,
  type PlayerId,
  type PlayerView,
  type RngFn,
  type Role,
  type SpeechPhase,
  type ActionProblem,
  type EngineErrorCode,
  type TeamConstraint,
} from "@/lib/game";
import { localeAtom } from "@/i18n/locale-atom";
import { MESSAGES, type Messages } from "@/i18n/messages";
import { AiError, type AiErrorCode } from "@/lib/ai/errors";
import { createMockAiClient } from "@/lib/ai/mock";
import type { AiClient } from "@/lib/ai/decision";
import { resolveProductionHarnesses } from "@/lib/ai/harness/production";
import { newHistoryCheckpoint } from "@/lib/ai/harness/config";
import { newMemoryCheckpoint, rewindMemory } from "@/lib/ai/harness/memory";
import {
  runGame,
  type DecisionRecord,
  type HumanTurn,
} from "@/lib/ai/orchestrator";
import { createRemoteAiClient } from "@/lib/ai/remote";
import type { UserLlmConfig } from "@/lib/ai/user-config";
import { PREVIEW_AVATAR_SEED } from "@/lib/seat-avatar";
import { createSavedReviewSnapshot, reviewDecision } from "@/lib/reviews";
import { projectReflection } from "@/lib/reflection-review";
import { GAME_REVIEWS_CHANGED_EVENT } from "@/lib/credits/events";
import { GAME_CREDITS_CHANGED_EVENT } from "@/lib/credits/events";
import { ActiveGamePersistence, SaveError } from "@/lib/active-game/client";
import { InvalidActiveGameSnapshot, parseActiveGameSnapshot, type ActiveGameSnapshot, type ActiveGameSummary, type RunCheckpoint } from "@/lib/active-game/snapshot";
import type { StatefulRng } from "@/lib/game/rng";
import { isClientAuthRequired } from "@/lib/supabase/config";
import { SpeechPlayer, VOICE_STORAGE_KEY } from "@/lib/tts/playback";

import { defaults as experienceDefaults, type ExperienceSnapshot } from "@/lib/ai/harness/experience/model";
const experienceLibraryAtom = atom<ExperienceSnapshot | undefined>(undefined);
export const learningSessionAtom = atom<string | null>(null);
const persistenceAtom = atom<ActiveGamePersistence | null>(null);
const persistenceOwnerAtom = atom<string | undefined>(undefined);
const checkpointAtom = atom<RunCheckpoint | null>(null);
const activeGameIdAtom = atom<string | null>(null);
const gameLocaleAtom = atom<"zh" | "en">("zh");
const gameAiModeAtom = atom<AiMode>("mock");
export const recoverySummaryAtom = atom<ActiveGameSummary | null>(null);
export const recoveryCheckedAtom = atom(false);
export const recoveryBusyAtom = atom(false);
export const recoveryErrorCodeAtom = atom<string | null>(null);
export const recoveryErrorAtom = atom(get => {
  const code = get(recoveryErrorCodeAtom);
  const copy = MESSAGES[get(localeAtom)].recovery;
  if (!code) return null;
  if (code === "GAME_OCCUPIED") return copy.occupied;
  if (code === "GAME_CONFLICT") return copy.lost;
  if (code === "GAME_GONE") return copy.gone;
  if (code === "GAME_EXISTS") return copy.exists;
  if (code === "INVALID_SAVE") return copy.invalid;
  if (code === "LOCAL_UNAVAILABLE") return copy.localUnavailable;
  if (code === "API_KEY_REQUIRED") return copy.apiKeyRequired;
  if (code === "NO_GAME_CREDITS") return copy.noCredits;
  if (code === "WATCHA_PENDING") return copy.chargePending;
  if (code === "WATCHA_UNAVAILABLE") return MESSAGES[get(localeAtom)].auth.paidCreditsUnavailable;
  return copy.saveFailed;
});

function reportSaveError(set: Setter, error: unknown) {
  set(recoveryErrorCodeAtom, error instanceof SaveError ? error.code : error instanceof InvalidActiveGameSnapshot ? "INVALID_SAVE" : "SAVE_UNAVAILABLE");
  if (error instanceof SaveError && error.code === "NO_GAME_CREDITS") window.dispatchEvent(new Event(GAME_CREDITS_CHANGED_EVENT));
}

/** The full snapshot stays private to the driver, never a component-readable atom. */
function snapshotOf(get: Getter): ActiveGameSnapshot {
  const state = get(gameStateAtom)!;
  const config = get(gameUserLlmConfigAtom);
  const model = config ? (({ apiKey: _key, ...rest }) => rest)(config) : null;
  // Raw provider prompts grow with the transcript and are not used by the UI.
  // Keep reasoning/actions for review without filling browser storage with N copies.
  const compact = (record: DecisionRecord): DecisionRecord => ({
    ...record, result: { payload: record.result.payload, fallback: record.result.fallback },
  });
  const checkpoint = get(checkpointAtom) ?? { state, batch: null };
  return {
    schemaVersion: checkpoint.experience ? 5 : checkpoint.memory?.configs.some(c => c.reflection === "social_v1") ? 4 :
      checkpoint.history ? 3 : checkpoint.memory ? 2 : 1,
    gameId: get(activeGameIdAtom)!, gameSessionId: get(gameSessionIdAtom), savedAt: new Date().toISOString(),
    checkpoint: { ...checkpoint, batch: checkpoint.batch ? {
      ...checkpoint.batch, turns: checkpoint.batch.turns.map(turn => turn ? { ...turn, record: turn.record ? compact(turn.record) : null } : null),
    } : null }, decisions: get(decisionsAtom).map(compact),
    presentedState: get(presentedStateAtom) ?? undefined,
    rngState: (get(rngAtom) as StatefulRng).getState(), humanSeat: get(mySeatAtom), avatarSeed: get(seatAvatarSeedAtom),
    locale: get(gameLocaleAtom), aiMode: get(gameAiModeAtom), model,
    paused: get(pauseStateAtom), revealedSeats: [...get(revealedSeatsAtom)], paceMs: get(paceMsAtom),
  };
}

export const initializeRecoveryAtom = atom(null, async (get, set, owner: string | null) => {
  const ownerKey = owner ?? "local";
  if (get(persistenceOwnerAtom) === ownerKey) return;
  get(persistenceAtom)?.pagehide();
  set(resetGameAtom);
  set(userLlmConfigAtom, null);
  set(persistenceOwnerAtom, ownerKey);
  set(recoveryCheckedAtom, false);
  set(recoveryBusyAtom, false);
  set(recoverySummaryAtom, null);
  set(recoveryErrorCodeAtom, null);
  const persistence = new ActiveGamePersistence(owner);
  set(persistenceAtom, persistence);
  persistence.onLost = (code) => {
    if (get(persistenceAtom) !== persistence) return;
    get(abortAtom)?.abort();
    set(closeAssassinationPromptAtom);
    set(skipSpeechAtom);
    set(recoveryErrorCodeAtom, code);
    set(runStatusAtom, get(gameStateAtom)?.phase === "GAME_OVER" ? "finished" : "error");
    void set(refreshRecoveryAtom);
  };
  persistence.onLocalFailure = () => set(recoveryErrorCodeAtom, "LOCAL_UNAVAILABLE");
  await set(refreshRecoveryAtom);
});

export const refreshRecoveryAtom = atom(null, async (get, set) => {
  const persistence = get(persistenceAtom);
  if (!persistence) return;
  try {
    const summary = await persistence.summary();
    if (get(persistenceAtom) !== persistence) return;
    set(recoverySummaryAtom, summary);
    set(recoveryCheckedAtom, true);
  } catch (error) { if (get(persistenceAtom) === persistence) reportSaveError(set, error); }
});

export const disposeRecoveryAtom = atom(null, (get, set) => {
  get(persistenceAtom)?.pagehide();
  set(resetGameAtom);
  get(speechPlayerAtom)?.close();
  set(speechPlayerAtom, null);
  set(userLlmConfigAtom, null);
  set(persistenceAtom, null);
  set(persistenceOwnerAtom, undefined);
  set(recoveryBusyAtom, false);
  set(recoveryCheckedAtom, false);
  set(recoverySummaryAtom, null);
});

/** UI start: durable initial deal and quota charge precede any play. */
export const beginGameAtom = atom(null, async (get, set, input: CreateGameInput) => {
  if (get(recoveryBusyAtom) || !get(recoveryCheckedAtom) || get(recoverySummaryAtom)) return;
  const persistence = get(persistenceAtom);
  if (!persistence) return;
  set(recoveryBusyAtom, true);
  set(recoveryErrorCodeAtom, null);
  try {
    set(createGameAtom, input);
    if (!get(gameStateAtom)) return;
    const envelope = await persistence.start(parseActiveGameSnapshot(snapshotOf(get)));
    if (get(persistenceAtom) !== persistence) return;
    set(gameSessionIdAtom, envelope.snapshot.gameSessionId);
    set(experienceLibraryAtom,envelope.library);
    window.dispatchEvent(new Event(GAME_CREDITS_CHANGED_EVENT));
  } catch (error) {
    if (get(persistenceAtom) !== persistence) return;
    set(resetGameAtom);
    reportSaveError(set, error);
    await set(refreshRecoveryAtom);
  } finally { if (get(persistenceAtom) === persistence) set(recoveryBusyAtom, false); }
});

export const resumeSavedGameAtom = atom(null, async (get, set, input: { gameId: string; takeover?: boolean; apiKey?: string }) => {
  if (get(recoveryBusyAtom)) return;
  const persistence = get(persistenceAtom);
  if (!persistence) return;
  const chargePending = get(recoverySummaryAtom)?.chargePending;
  // Resume can do network I/O before entering the game loop. Unlock from the click.
  set(unlockVoiceAtom);
  set(recoveryBusyAtom, true);
  set(recoveryErrorCodeAtom, null);
  try {
    get(abortAtom)?.abort();
    const { snapshot, library } = await persistence.resume(input.gameId, input.takeover ?? false);
    if (get(persistenceAtom) !== persistence) return;
    if (snapshot.model && !input.apiKey?.trim()) {
      await persistence.release();
      throw new SaveError("API_KEY_REQUIRED");
    }
    set(resetGameAtom);
    set(experienceLibraryAtom,library);
    set(activeGameIdAtom, snapshot.gameId);
    set(gameSessionIdAtom, snapshot.gameSessionId);
    set(gameStateAtom, snapshot.checkpoint.state);
    set(presentedStateAtom, snapshot.presentedState ?? null);
    set(checkpointAtom, snapshot.checkpoint);
    set(decisionsAtom, snapshot.decisions);
    set(rngAtom, () => createRng(snapshot.rngState));
    set(mySeatAtom, snapshot.humanSeat);
    set(seatAvatarSeedStateAtom, snapshot.avatarSeed);
    set(gameLocaleAtom, snapshot.locale);
    set(gameAiModeAtom, snapshot.aiMode);
    set(gameUserLlmConfigAtom, snapshot.model ? { ...snapshot.model, apiKey: input.apiKey!.trim() } : null);
    set(pauseStateAtom, snapshot.paused);
    set(revealedSeatsAtom, new Set(snapshot.revealedSeats));
    set(paceMsAtom, snapshot.paceMs);
    set(recoverySummaryAtom, null);
    if (chargePending) window.dispatchEvent(new Event(GAME_CREDITS_CHANGED_EVENT));
    if (snapshot.checkpoint.state.phase === "GAME_OVER") {
      set(runStatusAtom, "finished");
      await set(retryFinishAtom);
    } else {
      set(runStatusAtom, "ready");
      if (snapshot.checkpoint.state.phase !== "SETUP") void set(runGameAtom);
    }
  } catch (error) { if (get(persistenceAtom) === persistence) { reportSaveError(set, error); await set(refreshRecoveryAtom); } }
  finally { if (get(persistenceAtom) === persistence) set(recoveryBusyAtom, false); }
});

export const saveAndExitAtom = atom(null, async (get, set) => {
  if (get(recoveryBusyAtom)) return;
  const persistence = get(persistenceAtom);
  if (!persistence || !get(gameStateAtom)) { set(resetGameAtom); return; }
  set(recoveryBusyAtom, true);
  get(abortAtom)?.abort();
  set(skipSpeechAtom);
  try {
    await persistence.save(snapshotOf(get));
    await persistence.flush();
    await persistence.release();
    if (get(persistenceAtom) !== persistence) return;
    set(resetGameAtom);
    await set(refreshRecoveryAtom);
  } catch (error) { if (get(persistenceAtom) === persistence) { reportSaveError(set, error); set(runStatusAtom, "error"); await set(refreshRecoveryAtom); } }
  finally { if (get(persistenceAtom) === persistence) set(recoveryBusyAtom, false); }
});

export const abandonSavedGameAtom = atom(null, async (get, set, gameId: string) => {
  if (get(recoveryBusyAtom)) return;
  const msg = MESSAGES[get(localeAtom)].recovery;
  if (!window.confirm(msg.confirmAbandon)) return;
  const persistence = get(persistenceAtom);
  set(recoveryBusyAtom, true);
  get(abortAtom)?.abort();
  set(skipSpeechAtom);
  try {
    await persistence?.abandon(gameId);
    if (get(persistenceAtom) !== persistence) return;
    set(resetGameAtom);
    set(recoveryErrorCodeAtom, null);
    await set(refreshRecoveryAtom);
  } catch (error) { if (get(persistenceAtom) === persistence) { reportSaveError(set, error); set(runStatusAtom, "error"); await set(refreshRecoveryAtom); } }
  finally { if (get(persistenceAtom) === persistence) set(recoveryBusyAtom, false); }
});

/** Replace UI reset calls; the internal reset remains a non-destructive cleanup. */
export const restartGameAtom = atom(null, async (get, set) => {
  const id = get(persistenceAtom)?.envelope?.handle.gameId;
  if (id) await set(abandonSavedGameAtom, id);
  else { set(resetGameAtom); await set(refreshRecoveryAtom); }
});

async function continueLearning(id:string,apiKey:string) {
  // One bounded batch per request. The key never enters a durable queue.
  try {
    for(let i=0;i<10;i++) {
      const response=await fetch("/api/game-sessions/"+id+"/learning/continue",{
        method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({apiKey}),
      });
      if(!response.ok || !(await response.json()).more) break;
    }
  } catch { /* The review panel offers continuation. */ }
}
export const retryFinishAtom = atom(null, async (get, set) => {
  const persistence = get(persistenceAtom);
  if (!persistence?.envelope || get(gameStateAtom)?.phase !== "GAME_OVER") return;
  try {
    const id = get(gameSessionIdAtom), model = get(gameUserLlmConfigAtom);
    const learn = get(checkpointAtom)?.experience?.configs.some(c=>c.learn);
    await persistence.finish();
    if (id && learn && get(persistenceAtom) === persistence && get(gameSessionIdAtom)===id) {
      set(learningSessionAtom,id);
      if (model) void continueLearning(id,model.apiKey);
    }
    if (get(persistenceAtom) !== persistence) return;
    set(recoveryErrorCodeAtom, null);
    window.dispatchEvent(new Event(GAME_REVIEWS_CHANGED_EVENT));
  } catch (error) { if (get(persistenceAtom) === persistence) reportSaveError(set, error); }
});

// ---------------------------------------------------------------------------
// 全知状态与视角
// ---------------------------------------------------------------------------

/** 全知状态。只有本文件的驱动层能写，组件一律不读 */
export const gameStateAtom = atom<GameState | null>(null);

/** A checkpoint of what the UI has seen, present only while AI speeches are queued. */
const presentedStateAtom = atom<GameState | null>(null);
const visibleStateAtom = atom(get => get(presentedStateAtom) ?? get(gameStateAtom));
const queuedSpeechCountAtom = atom(get => {
  const presented = get(presentedStateAtom);
  return presented ? get(gameStateAtom)!.speeches.length - presented.speeches.length : 0;
});

/** 人类玩家的座位号，null 表示全 AI 观战局 */
export const mySeatAtom = atom<PlayerId | null>(null);

/**
 * 纯 UI 的头像 seed。写入口保持私有，组件只能读；它与决定发牌的 config.seed
 * 没有任何关系，因此不会成为绕过 PlayerView 重建身份的侧门。
 */
const seatAvatarSeedStateAtom = atom(PREVIEW_AVATAR_SEED);
export const seatAvatarSeedAtom = atom((get) => get(seatAvatarSeedStateAtom));

/**
 * 从当前座位投影视角，观战时使用独立的 SpectatorView。未建局时返回 null。
 * 观战身份由 revealedRolesAtom 按翻牌状态公开。
 */
export const viewAtom = atom<AnyView | null>((get) => {
  const state = get(visibleStateAtom);
  if (!state) return null;
  const seat = get(mySeatAtom);
  return seat === null ? toSpectatorView(state) : toPlayerView(state, seat);
});

/** 这一局有没有人坐在桌上。没有对局时为 false */
export const isSpectatingAtom = atom(
  (get) => get(gameStateAtom) !== null && get(mySeatAtom) === null,
);

// ---------------------------------------------------------------------------
// 运行状态
// ---------------------------------------------------------------------------

/** ready 留出建局后的翻牌时间。循环启动后会自动提交 ACKNOWLEDGE，迅速推进身份揭示。 */
export type RunStatus = "idle" | "ready" | "running" | "interrupted" | "finished" | "error";

export const runStatusAtom = atom<RunStatus>("idle");

/** 文案函数与参数由同一个 code 选定，类型断言集中在这一处。 */
function renderActionProblem(msg: Messages, problem: ActionProblem): string {
  const render = msg.actionProblem[problem.code] as (p: ActionProblem) => string;
  return render(problem);
}

/** 保存错误来源，以便切换语言时重新生成提示。引擎与模型的诊断原文只写入日志。 */
type ErrorSource =
  | { kind: "action"; problem: ActionProblem }
  | { kind: "engine"; code: EngineErrorCode }
  | { kind: "ai"; code: AiErrorCode }
  | { kind: "raw"; text: string };

const errorSourceAtom = atom<ErrorSource | null>(null);

export const setRawErrorAtom = atom(null, (_get, set, text: string) => {
  set(errorSourceAtom, { kind: "raw", text });
});

export const errorAtom = atom<string | null>((get) => {
  const src = get(errorSourceAtom);
  if (!src) return null;

  const msg = MESSAGES[get(localeAtom)];
  switch (src.kind) {
    case "action":
      return renderActionProblem(msg, src.problem);
    case "engine":
      // code 仍然拼在后面：出问题时那串大写字母是唯一能拿去搜代码的东西
      return `${msg.engineError[src.code]}（${src.code}）`;
    case "ai":
      return `${msg.aiError[src.code]}（${src.code}）`;
    case "raw":
      return src.text;
  }
});

// ---------------------------------------------------------------------------
// 私有：AI 心证、人类动作桥、中止句柄
// ---------------------------------------------------------------------------

const EMPTY_DECISIONS: readonly DecisionRecord[] = Object.freeze([]);

/**
 * 【重大泄漏源，不导出】record.result.payload.reasoning 是 AI 的私密心证
 * （"我是莫甘娜，所以要保这个人"）。对局进行中任何组件读到它都等于开天眼。
 * 复盘面板走 reviewDecisionsAtom。
 */
const decisionsAtom = atom<DecisionRecord[]>([]);

interface PendingTurn {
  turn: HumanTurn;
  resolve: (action: GameAction) => void;
}

/** 【不导出】resolve 是绕过 validateHumanAction 的后门 */
const pendingTurnAtom = atom<PendingTurn | null>(null);

/** 【不导出】中止只经由 resetGameAtom */
const abortAtom = atom<AbortController | null>(null);

/** 暂停句柄留在私有 atom。写入函数值时用一层闭包，防止 Jotai 把它当作 updater。 */
const pauseStateAtom = atom(false);
const gateAtom = atom<(() => void) | null>(null);
// Concurrent AI answers can reach the checkpoint hook while the dialog is open.
// They share one release signal. Only the spectator's explicit pause is persisted.
const assassinationPromptAtom = atom<{ closed: Promise<void>; close: () => void } | null>(null);
export const assassinationPromptOpenAtom = atom(get => !!get(assassinationPromptAtom));
export const canStartAssassinationAtom = atom(get => {
  const state = get(visibleStateAtom);
  const seat = get(mySeatAtom);
  const status = get(runStatusAtom);
  return (status === "running" || status === "interrupted") && state !== null &&
    seat !== null && canStartAssassination(state, seat);
});

export const openAssassinationPromptAtom = atom(null, (get, set) => {
  if (!get(canStartAssassinationAtom) || get(assassinationPromptAtom) || get(recoveryBusyAtom)) return;
  let close!: () => void;
  const closed = new Promise<void>(resolve => { close = resolve; });
  set(assassinationPromptAtom, { closed, close });
  get(speechPlayerAtom)?.setPaused(true);
});

export const closeAssassinationPromptAtom = atom(null, (get, set) => {
  const prompt = get(assassinationPromptAtom);
  if (!prompt) return;
  set(assassinationPromptAtom, null);
  prompt.close();
  get(speechPlayerAtom)?.setPaused(get(pauseStateAtom));
  get(gateAtom)?.();
});

/** 发牌与决策使用同一随机源，以支持确定性重放。写入函数值时用一层闭包。 */
const rngAtom = atom<RngFn | null>(null);

// ---------------------------------------------------------------------------
// 派生：组件的全部入口
// ---------------------------------------------------------------------------

/** 合法动作由驱动层按当前状态生成。 */
export const humanTurnAtom = atom<HumanTurn | null>(
  (get) => get(pendingTurnAtom)?.turn ?? null,
);

export const isMyTurnAtom = atom<boolean>((get) => get(pendingTurnAtom) !== null);

/** 公开座位、决策种类和计时信息。载荷与 AI 心证留在私有状态中。 */
export interface Thinking {
  /** 只在 UI 驱动层内用于并发请求归位，不含任何对局信息 */
  key: string;
  playerId: PlayerId;
  kind: AiDecisionKind;
  /** Date.now()。组件自己按 1 秒一跳算已等了多久 */
  startedAt: number;
}

const EMPTY_THINKING: readonly Thinking[] = Object.freeze([]);

export const thinkingAtom = atom<readonly Thinking[]>(EMPTY_THINKING);

/** 终局复盘的公开面。非 GAME_OVER 恒为 null */
export const revealAtom = atom<PlayerView["reveal"]>(
  (get) => get(viewAtom)?.reveal ?? null,
);

/** 从公开视角恢复可选座位和队伍人数。组队的 legalActions 只提供模板。 */
export const teamConstraintAtom = atom<TeamConstraint | null>((get) => {
  const view = get(viewAtom);
  if (!view) return null;
  return {
    teamSize: view.currentMission.teamSize,
    candidateIds: view.players.map((p) => p.id),
  };
});

/** 只在引擎通过 view.reveal 公开终局信息后提供 AI 心证。 */
export const reviewReflectionAtom = atom(get => {
  const view = get(viewAtom);
  if (!view?.reveal) return undefined;
  return projectReflection(view, get(decisionsAtom), get(checkpointAtom)?.memory);
});

export const reviewDecisionsAtom = atom<readonly DecisionRecord[]>((get) => {
  if (get(viewAtom)?.reveal == null) return EMPTY_DECISIONS;
  return get(decisionsAtom).map(reviewDecision);
});

/** 实时心证仅供全 AI 观战使用。MindPanel 再按已翻开的座位过滤显示。 */
export const liveDecisionsAtom = atom<readonly DecisionRecord[]>((get) => {
  if (get(mySeatAtom) !== null) return EMPTY_DECISIONS;
  const records = get(decisionsAtom);
  const queued = get(queuedSpeechCountAtom);
  return (queued ? records.slice(0, -queued) : records).map(reviewDecision);
});

// ---------------------------------------------------------------------------
// 观战：暂停
// ---------------------------------------------------------------------------

/** 循环是不是被按停了。只读——推进循环的能力不交给组件 */
export const pausedAtom = atom((get) => get(pauseStateAtom) || get(assassinationPromptOpenAtom));

/** 继续时同时释放挂起的决策，否则等待中的 Promise 会一直阻塞循环。 */
export const togglePauseAtom = atom(null, (get, set) => {
  const paused = get(pauseStateAtom);
  set(pauseStateAtom, !paused);
  get(speechPlayerAtom)?.setPaused(!paused);
  if (paused) get(gateAtom)?.();
  void set(persistPreferencesAtom);
});

interface ActiveSpeech {
  gameId: string;
  seq: number;
  playerId: PlayerId;
  phase: SpeechPhase;
  status: "loading" | "playing";
}

const voicePreferenceAtom = atom(true);
const speechPlayerAtom = atom<SpeechPlayer | null>(null);
const speechTaskAtom = atom<{ controller: AbortController; speech: ActiveSpeech | null } | null>(null);
const voiceUnavailableStateAtom = atom(false);

export const voiceEnabledAtom = atom(get => get(voicePreferenceAtom));
export const activeSpeechAtom = atom(get => get(speechTaskAtom)?.speech ?? null);
export const voiceUnavailableAtom = atom(get => get(voiceUnavailableStateAtom));

export const hydrateVoiceAtom = atom(null, (_get, set) => {
  try {
    set(voicePreferenceAtom, window.localStorage.getItem(VOICE_STORAGE_KEY) !== "off");
  } catch {
    // The in-memory preference is still available when storage is blocked.
  }
});

const unlockVoiceAtom = atom(null, (get, set) => {
  if (typeof window === "undefined" || !get(voicePreferenceAtom)) return;
  const player = get(speechPlayerAtom) ?? new SpeechPlayer();
  player.setPaused(get(pausedAtom));
  player.unlock();
  set(speechPlayerAtom, player);
});

export const skipSpeechAtom = atom(null, get => {
  get(speechTaskAtom)?.controller.abort();
});

export const toggleVoiceAtom = atom(null, (get, set) => {
  const enabled = !get(voicePreferenceAtom);
  set(voicePreferenceAtom, enabled);
  set(voiceUnavailableStateAtom, false);
  if (enabled) set(unlockVoiceAtom);
  else set(skipSpeechAtom);
  try {
    window.localStorage.setItem(VOICE_STORAGE_KEY, enabled ? "on" : "off");
  } catch {
    // Keep the setting for the current tab.
  }
});

function nextDiscussionSpeaker(state: GameState) {
  if (state.phase !== "PROPOSAL_DISCUSSION") return undefined;
  return state.players.find(player => player.id === state.pending.speakingOrder[state.pending.speakerIndex]);
}

function requiresSpeechAdvance(state: GameState) {
  const previous = state.speeches.at(-1);
  return nextDiscussionSpeaker(state)?.isHuman === false &&
    state.players.find(player => player.id === previous?.playerId)?.isHuman === false;
}

export const nextSpeechAtom = atom(get => {
  const status = get(runStatusAtom);
  const state = get(visibleStateAtom);
  if (!state || (status !== "running" && status !== "interrupted") || !requiresSpeechAdvance(state)) return null;
  return {
    seq: state.speeches.length,
    enabled: get(queuedSpeechCountAtom) > 0 && !get(speechTaskAtom) && !get(pausedAtom) && !get(recoveryBusyAtom),
  };
});

const presentSpeechAtom = atom(null, async (get, set, seq: number) => {
  const state = get(visibleStateAtom);
  const gameId = get(activeGameIdAtom);
  const queued = get(queuedSpeechCountAtom);
  if (!state || !gameId || !queued || state.speeches.length !== seq || get(speechTaskAtom) || get(pausedAtom)) return;

  // While the engine is ahead, the last decisions are exactly the queued speeches.
  const { action } = get(decisionsAtom).at(-queued)!;
  const next = reduce(state, action, createRng(0));
  const speech = next.speeches.at(-1)!;
  const text = speech.content.trim();
  const player = get(speechPlayerAtom);
  const controller = new AbortController();
  const active: ActiveSpeech | null = player && text && get(voicePreferenceAtom) && !get(voiceUnavailableStateAtom)
    ? { gameId, seq, playerId: speech.playerId, phase: speech.phase, status: "loading" }
    : null;
  set(speechTaskAtom, { controller, speech: active });
  set(presentedStateAtom, queued > 1 ? next : null);

  const persistence = get(persistenceAtom);
  try {
    if (persistence?.envelope) await persistence.save(snapshotOf(get));
    if (active && player && !controller.signal.aborted) {
      const cloudHandle = isClientAuthRequired ? persistence?.envelope?.handle ?? null : null;
      const completed = await player.play({
        gameId, seq, playerId: speech.playerId, avatarSeed: get(seatAvatarSeedAtom),
        text, locale: get(gameLocaleAtom), cloudHandle,
      }, controller.signal, () => {
        if (get(speechTaskAtom)?.controller === controller && !controller.signal.aborted) {
          set(speechTaskAtom, { controller, speech: { ...active, status: "playing" } });
        }
      }).catch(() => false);
      if (!controller.signal.aborted) set(voiceUnavailableStateAtom, !completed);
    }
  } catch (error) {
    if (get(speechTaskAtom)?.controller === controller && !get(recoveryBusyAtom)) {
      get(abortAtom)?.abort();
      set(runStatusAtom, "error");
      reportSaveError(set, error);
      void set(refreshRecoveryAtom);
    }
  } finally {
    if (get(speechTaskAtom)?.controller === controller) {
      set(speechTaskAtom, null);
      get(gateAtom)?.();
    }
  }
});

export const advanceSpeechAtom = atom(null, (get, set, seq: number) => {
  const next = get(nextSpeechAtom);
  if (next?.enabled && next.seq === seq) {
    set(unlockVoiceAtom);
    return set(presentSpeechAtom, seq);
  }
});

// ---------------------------------------------------------------------------
// 观战：翻牌
// ---------------------------------------------------------------------------

const NO_SEATS: ReadonlySet<PlayerId> = Object.freeze(new Set<PlayerId>());

/** 观战默认盖住所有身份，观战者可逐座翻开。 */
export const revealedSeatsAtom = atom<ReadonlySet<PlayerId>>(NO_SEATS);

/** 翻一张牌 / 扣回去。不存在的座位静默忽略，与 withHumanSeat 同口径 */
export const toggleSeatAtom = atom(null, (get, set, seat: PlayerId) => {
  const view = get(viewAtom);
  if (!view || !view.players.some((p) => p.id === seat)) return;

  const next = new Set(get(revealedSeatsAtom));
  if (!next.delete(seat)) next.add(seat);
  set(revealedSeatsAtom, next);
  void set(persistPreferencesAtom);
});

/** 全部翻开 / 全部盖上 */
export const revealAllSeatsAtom = atom(null, (get, set) => {
  const view = get(viewAtom);
  if (!view) return;
  set(revealedSeatsAtom, new Set(view.players.map((p) => p.id)));
  void set(persistPreferencesAtom);
});

export const hideAllSeatsAtom = atom(null, (_get, set) => {
  set(revealedSeatsAtom, NO_SEATS);
  void set(persistPreferencesAtom);
});

/** 集中提供已翻开的观战身份。落座局返回 null。 */
export const revealedRolesAtom = atom<Record<PlayerId, Role> | null>((get) => {
  const view = get(viewAtom);
  if (!view || view.selfId !== null) return null;

  const revealed = get(revealedSeatsAtom);
  const roles: Record<PlayerId, Role> = {};
  for (const [id, role] of Object.entries(view.roles)) {
    if (revealed.has(Number(id))) roles[Number(id)] = role;
  }
  return roles;
});

// ---------------------------------------------------------------------------
// 设置：mock 开关与节奏
// ---------------------------------------------------------------------------

export type AiMode = "mock" | "remote";

/** 客户端环境变量使用字面量属性访问，供 Next.js 在构建时内联。 */
export const DEFAULT_AI_MODE: AiMode =
  process.env.NEXT_PUBLIC_AI_MODE === "mock" ? "mock" : "remote";

/** SetupScreen 的 mock 开关。在点「开始」之前改都有效 */
export const aiModeAtom = atom<AiMode>(DEFAULT_AI_MODE);

/** 用户本次浏览器会话自带的 LLM 配置。只存在内存里，刷新页面即清空。 */
export const userLlmConfigAtom = atom<UserLlmConfig | null>(null);

/** 非发言决策的基准停顿。设 0 时直接提交。 */
export const DEFAULT_PACE_MS = 800;

const paceStateAtom = atom(DEFAULT_PACE_MS);
export const paceMsAtom = atom(
  get => get(paceStateAtom),
  (_get, set, value: number) => { set(paceStateAtom, value); void set(persistPreferencesAtom); },
);

/** 投票批次会逐条执行 onDecision。缩短单票停顿，避免延迟随人数线性累积。 */
const PACE_WEIGHT: Record<AiDecisionKind, number> = {
  TEAM_PROPOSAL: 1,
  SPEECH: 1,
  ASSASSINATION: 1.5,
  VOTE: 0.15,
  MISSION_CARD: 0.15,
};

/** 从预设停顿扣除模型请求耗时，避免在慢请求后再次等待。 */
function paceOf(base: number, kind: AiDecisionKind, latencyMs: number): number {
  return Math.max(0, Math.round(base * PACE_WEIGHT[kind]) - latencyMs);
}

const SUBMISSION_PROGRESS_CADENCE_WEIGHT: Partial<Record<AiDecisionKind, number>> = {
  VOTE: 0.15,
  MISSION_CARD: 0.15,
};

function submissionProgressCadenceOf(base: number, kind: AiDecisionKind): number {
  return Math.max(0, Math.round(base * (SUBMISSION_PROGRESS_CADENCE_WEIGHT[kind] ?? 0)));
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

/**
 * 可中止的等待。中止时 **resolve 而非 reject**：
 * 循环的终止由 runGame 自己的 signal.throwIfAborted 负责，
 * 这里跟着抛只会多出一条没人接的拒绝。
 */
function sleep(ms: number, signal: AbortSignal): Promise<void> {
  if (ms <= 0 || signal.aborted) return Promise.resolve();
  return new Promise((resolve) => {
    const done = () => {
      clearTimeout(timer);
      signal.removeEventListener("abort", done);
      resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done, { once: true });
  });
}

/** The driver has one waiter, woken by resuming, completing a presentation, or aborting. */
async function waitWhileBlocked(set: Setter, signal: AbortSignal, blocked: () => boolean) {
  while (!signal.aborted && blocked()) {
    await new Promise<void>((resolve) => {
      const done = () => {
        signal.removeEventListener("abort", done);
        set(gateAtom, null);
        resolve();
      };
      set(gateAtom, () => done);
      signal.addEventListener("abort", done, { once: true });
    });
  }
  signal.throwIfAborted();
}

/** 为每个模型调用记录等待状态。并发批次中，每个请求只清理自己的条目。 */
let thinkingSeq = 0;

function withThinking(client: AiClient, set: ThinkingSetter): AiClient {
  return {
    async decide(req) {
      const startedAt = Date.now();
      const entry: Thinking = {
        key: `${req.view.selfId}:${req.kind}:${startedAt}:${thinkingSeq++}`,
        playerId: req.view.selfId,
        kind: req.kind,
        startedAt,
      };

      set(thinkingAtom, (prev) => [...prev, entry]);
      try {
        return await client.decide(req);
      } finally {
        set(thinkingAtom, (prev) => prev.filter((item) => item.key !== entry.key));
      }
    },
  };
}

/** 只用得上写 thinkingAtom 这一种能力，不把整个 setter 的宽签名拖进来 */
type ThinkingSetter = (
  atom: typeof thinkingAtom,
  value:
    | readonly Thinking[]
    | ((prev: readonly Thinking[]) => readonly Thinking[]),
) => void;

/** 引擎错误原文用于日志，界面按错误码本地化。 */
function sourceOfError(error: unknown): ErrorSource {
  if (error instanceof EngineError) {
    console.error("[store] 引擎异常：", error.code, error.message, error.context);
    return { kind: "engine", code: error.code };
  }
  if (error instanceof AiError) {
    // message 是运维信息（哪个环境变量、上游哪个状态码），玩家看不懂也帮不上忙
    console.error("[store] 模型层异常：", error.code, error.message, error.context);
    return { kind: "ai", code: error.code };
  }
  return { kind: "raw", text: error instanceof Error ? error.message : String(error) };
}

/**
 * 在提交给 reducer 前拦住无效操作，让循环保留在当前回合。
 * 可穷举动作与 legalActions 比对，组队和发言按模板校验载荷。
 */
function validateHumanAction(turn: HumanTurn, action: GameAction): ActionProblem | null {
  const { view, legalActions } = turn;
  const allowed = legalActions.map((a) => a.type);

  if (!allowed.includes(action.type)) {
    return { code: "WRONG_ACTION", got: action.type, allowed };
  }
  if (action.type === "START_GAME" || action.type === "NEXT") {
    // 系统动作不属于任何玩家，只由驱动循环推进
    return { code: "SYSTEM_ACTION", got: action.type };
  }
  if (action.playerId !== view.selfId) {
    return { code: "NOT_YOUR_SEAT", seat: action.playerId };
  }

  switch (action.type) {
    case "PROPOSE_TEAM": {
      const { teamSize } = view.currentMission;
      if (action.team.length !== teamSize) {
        return { code: "TEAM_SIZE", need: teamSize, got: action.team.length };
      }
      if (new Set(action.team).size !== action.team.length) {
        return { code: "TEAM_DUPLICATE" };
      }
      const seats = new Set(view.players.map((p) => p.id));
      const stranger = action.team.find((id) => !seats.has(id));
      if (stranger !== undefined) return { code: "SEAT_MISSING", seat: stranger };
      return null;
    }

    case "CAST_VOTE": {
      const ok = legalActions.some(
        (a) => a.type === "CAST_VOTE" && a.approve === action.approve,
      );
      return ok ? null : { code: "VOTE_NOT_OFFERED" };
    }

    // 好人的 legalActions 里没有 success: false（legal.ts 那条最要紧的分支）。
    // 放行的话 reduce 会抛 GOOD_CANNOT_FAIL，整局跟着炸
    case "CAST_MISSION_CARD": {
      const ok = legalActions.some(
        (a) => a.type === "CAST_MISSION_CARD" && a.success === action.success,
      );
      return ok ? null : { code: "GOOD_CANNOT_FAIL" };
    }

    case "ASSASSINATE": {
      const ok = legalActions.some(
        (a) => a.type === "ASSASSINATE" && a.targetId === action.targetId,
      );
      return ok ? null : { code: "BAD_TARGET", seat: action.targetId };
    }

    // 自由文本：引擎不校验内容，只校验轮没轮到你，上面已经查过了
    case "SPEAK":
    case "ACKNOWLEDGE":
      return null;
  }
}

// ---------------------------------------------------------------------------
// 人类动作提交
// ---------------------------------------------------------------------------

/** 无待处理回合时忽略重复或过期提交。 */
export const submitActionAtom = atom(null, (get, set, action: GameAction) => {
  const pending = get(pendingTurnAtom);
  if (!pending || get(assassinationPromptOpenAtom)) return;

  const problem = validateHumanAction(pending.turn, action);
  if (problem) {
    // 不 resolve：循环继续挂在这一步，玩家改一改再点
    set(errorSourceAtom, { kind: "action", problem });
    return;
  }

  set(errorSourceAtom, null);
  // 先清面板再放行。反过来的话，runGame 会在 UI 还显示着上一轮操作面板时继续推进
  set(pendingTurnAtom, null);
  pending.resolve(action);
});

// ---------------------------------------------------------------------------
// 开局：建局 -> 看身份 -> 起跑
// ---------------------------------------------------------------------------

export interface CreateGameInput {
  config: GameConfig;
  /** 独立 UI seed，同一局内所有 SeatRing 共用 */
  avatarSeed: number;
  /** null 表示全 AI 观战局 */
  humanSeat: PlayerId | null;
  /** 人类玩家偏好的角色；null/undefined 表示正常随机发牌 */
  preferredHumanRole?: Role | null;
  /** 远程模型局的服务端额度 session。mock 局为空 */
  gameSessionId?: string | null;
  /** 开局时锁定的用户自带 LLM 配置。之后改账户弹窗不影响当前局。 */
  userLlmConfig?: UserLlmConfig | null;
  /** 缺省只供测试与内部调用回退；正常 UI 始终从静态人设库传入完整数组 */
  personas?: Persona[];
}

const gameSessionIdAtom = atom<string | null>(null);
const gameUserLlmConfigAtom = atom<UserLlmConfig | null>(null);

/**
 * 建局，停在 SETUP。
 *
 * 同步函数：静态人设库的选择与随机补齐都在调用方完成。
 */
export const createGameAtom = atom(null, (_get, set, input: CreateGameInput) => {
  set(resetGameAtom);

  const { config, avatarSeed, humanSeat } = input;
  const rng = createRng(config.seed);
  const aiSeatCount =
    humanSeat === null ? config.playerCount : config.playerCount - 1;
  const personas = input.personas ?? makePlaceholderPersonas(aiSeatCount);

  try {
    const state = createGame({
      config,
      humanSeat,
      preferredHumanRole: input.preferredHumanRole ?? null,
      personas,
      rng,
    });
    set(gameStateAtom, state);
    set(activeGameIdAtom, crypto.randomUUID());
    set(gameLocaleAtom, _get(localeAtom));
    set(gameAiModeAtom, _get(aiModeAtom));
    const harnesses = resolveProductionHarnesses(config.playerCount);
    const configs = harnesses.map(c=>c.experience??experienceDefaults);
    const experience = _get(persistenceAtom)?.owner && _get(aiModeAtom)==="remote" && configs.some(c=>c.learn || c.use)
      ? {ref:_get(activeGameIdAtom)!,configs} : undefined;
    set(checkpointAtom, { state, batch: null, experience, memory: newMemoryCheckpoint(harnesses), history: newHistoryCheckpoint(harnesses) });
    set(mySeatAtom, humanSeat);
    set(gameSessionIdAtom, input.gameSessionId ?? null);
    set(gameUserLlmConfigAtom, input.userLlmConfig ?? null);
    set(seatAvatarSeedStateAtom, avatarSeed);
    set(rngAtom, () => rng);
    set(runStatusAtom, "ready");
  } catch (error) {
    // 配置非法（CONFIG_INVALID）在这里落地，不让异常穿透到 React 事件处理器
    set(errorSourceAtom, sourceOfError(error));
    set(runStatusAtom, "error");
  }
});

function isSpeechDecision(kind: AiDecisionKind) {
  return kind === "TEAM_PROPOSAL" || kind === "SPEECH";
}

const commitCheckpointAtom = atom(null, (get, set, checkpoint: RunCheckpoint, committed?: DecisionRecord) => {
  if (committed && isSpeechDecision(committed.kind)) set(presentedStateAtom, get(visibleStateAtom));
  set(checkpointAtom, checkpoint);
  set(gameStateAtom, checkpoint.state);
  if (committed) set(decisionsAtom, prev => [...prev, committed]);
  const persistence = get(persistenceAtom);
  if (persistence?.envelope) return persistence.save(snapshotOf(get));
});

/**
 * 起跑，一路跑到 GAME_OVER。
 *
 * 返回的 promise 在终局、出错或中止时结算。调用方不必等它。
 */
export const runGameAtom = atom(null, async (get, set) => {
  // 【统一闸门】React 19 的 StrictMode 会把 effect 跑两遍，玩家也会连点。
  // 只有 "ready" 能起跑，且下面立刻改成 "running"，第二次调用在这里就被挡回去
  if (get(runStatusAtom) !== "ready") return;

  const state = get(gameStateAtom);
  const rng = get(rngAtom);
  if (!state || !rng) {
    set(errorSourceAtom, { kind: "action", problem: { code: "NO_GAME" } });
    set(runStatusAtom, "error");
    return;
  }

  const controller = new AbortController();
  const { signal } = controller;
  set(abortAtom, controller);
  set(unlockVoiceAtom);
  set(runStatusAtom, "running");
  const paused = () => get(pausedAtom);
  const presentationPending = () => get(queuedSpeechCountAtom) > 0 || !!get(speechTaskAtom);
  const beforeNextStep = async (state: GameState) => {
    // After a resume, the opening of a segment can itself be waiting in the save.
    await waitWhileBlocked(set, signal, paused);
    const visible = get(visibleStateAtom)!;
    if (get(queuedSpeechCountAtom) > 0 && !requiresSpeechAdvance(visible)) {
      void set(presentSpeechAtom, visible.speeches.length);
    }
    // Only a consecutive AI speaker can use the engine state ahead of the display.
    if (nextDiscussionSpeaker(state)?.isHuman !== false) {
      await waitWhileBlocked(set, signal, () => paused() || presentationPending());
    }
  };

  // signal 必须传下去：不传的话「重开」只是让循环下一步不再开始，
  // 在途的那次请求仍在跑，服务端也仍在向 provider 要结果（见 remote.ts 的说明）
  const client: AiClient = withThinking(
    get(gameAiModeAtom) === "remote"
      ? createRemoteAiClient({
          signal,
          gameSessionId: get(gameSessionIdAtom),
          userLlmConfig: get(gameUserLlmConfigAtom),
          activeGameHeader: () => {
            const handle = get(persistenceAtom)?.envelope?.handle;
            return handle ? JSON.stringify(handle) : null;
          },
        })
      : createMockAiClient(rng),
    set,
  );
  let lastDecisionKind: AiDecisionKind | null = null;

  const onHumanAction = (turn: HumanTurn) =>
    new Promise<GameAction>((resolve, reject) => {
      if (signal.aborted) {
        reject(signal.reason);
        return;
      }
      // 【必须挂 abort】不挂的话，玩家点「重开」时这个 promise 永远不结算：
      // runGame 不 unwind、finally 不执行、监听器和控制器一起泄漏
      const onAbort = () => reject(signal.reason);
      signal.addEventListener("abort", onAbort, { once: true });
      set(pendingTurnAtom, {
        turn,
        resolve: (action) => {
          signal.removeEventListener("abort", onAbort);
          resolve(action);
        },
      });
    });

  try {
    await beforeNextStep(state);
    signal.throwIfAborted();
    const final = await runGame({
      state,
      checkpoint: get(checkpointAtom) ?? undefined,
      experienceSnapshot:get(experienceLibraryAtom),
      committedDecisions: get(decisionsAtom),
      isolatedRng: true,
      ...(get(gameAiModeAtom) === "mock" ? { clientForTurn: (turnRng: RngFn) => withThinking(createMockAiClient(turnRng), set) } : {}),
      client,
      rng,
      onHumanAction,
      signal,
      // 【开局取一次，之后不跟着界面变】玩家中途切语言，UI 立刻变，
      // 但 AI 仍然说开局那种语言——一份 transcript 不该说到一半换语言
      locale: get(gameLocaleAtom),
      hooks: {
        beforeBatch: () => waitWhileBlocked(set, signal, paused),
        onCheckpoint: async (checkpoint, committed) => {
          const prompt = get(assassinationPromptAtom);
          if (prompt) await prompt.closed;
          signal.throwIfAborted();
          if (get(abortAtom) !== controller) return;
          return set(commitCheckpointAtom, checkpoint, committed);
        },
        onState: async (next) => {
          signal.throwIfAborted();
          const kind = lastDecisionKind;
          lastDecisionKind = null;
          await beforeNextStep(next);
          const isIntermediateSubmission =
            (kind === "VOTE" && next.phase === "TEAM_VOTE") ||
            (kind === "MISSION_CARD" && next.phase === "MISSION_EXECUTION");
          if (!kind || !isIntermediateSubmission) return;
          return sleep(submissionProgressCadenceOf(get(paceMsAtom), kind), signal);
        },
        onDecision: async (record) => {
          if (!isSpeechDecision(record.kind)) await sleep(paceOf(get(paceMsAtom), record.kind, record.latencyMs), signal);
          await waitWhileBlocked(set, signal, paused);
          lastDecisionKind = record.kind;
        },
      },
    });
    signal.throwIfAborted();
    set(gameStateAtom, final);
    set(runStatusAtom, "finished");
    if (get(persistenceAtom)?.envelope) await set(retryFinishAtom);
    else await saveFinishedReview(get, set);
  } catch (error) {
    // 主动中止不是错误，不该在界面上弹红字。状态已由 resetGameAtom 归位
    if (signal.aborted) return;
    const prompt = get(assassinationPromptAtom);
    if (prompt) await prompt.closed;
    if (signal.aborted) return;
    if (error instanceof SaveError) reportSaveError(set, error);
    else set(errorSourceAtom, sourceOfError(error));
    const modelInterrupted = error instanceof AiError && [
      "CONFIG_MISSING", "PROVIDER_REJECTED", "PROVIDER_UNAVAILABLE", "PROVIDER_TIMEOUT",
    ].includes(error.code);
    // The lobby replaces the table on terminal errors. Let earlier speeches finish first.
    if (error instanceof AiError && !modelInterrupted && presentationPending()) {
      await waitWhileBlocked(set, signal, presentationPending).catch(() => {});
      if (signal.aborted) return;
    }
    controller.abort();
    if (!modelInterrupted) set(skipSpeechAtom);
    set(runStatusAtom, get(gameStateAtom)?.phase === "GAME_OVER" ? "finished" : modelInterrupted ? "interrupted" : "error");
    if (!modelInterrupted && get(persistenceAtom)) await set(refreshRecoveryAtom);
  } finally {
    // 只清理自己那一局。中途 reset 再开新局时，这段跑得比新局晚，
    // 不加这道判断会把新局的 pendingTurn 一起抹掉
    if (get(abortAtom) === controller) {
      set(abortAtom, null);
      set(pendingTurnAtom, null);
      set(thinkingAtom, EMPTY_THINKING);
    }
  }
});

export const confirmEarlyAssassinationAtom = atom(null, (get, set) => {
  const state = get(visibleStateAtom);
  const playerId = get(mySeatAtom);
  const rng = get(rngAtom);
  if (!state || playerId === null || !rng || !get(assassinationPromptOpenAtom) ||
      !get(canStartAssassinationAtom) || get(recoveryBusyAtom)) return;

  const next = reduce(state, { type: "START_ASSASSINATION", playerId }, rng);
  get(abortAtom)?.abort();
  set(skipSpeechAtom);
  set(speechTaskAtom, null);
  set(closeAssassinationPromptAtom);
  const queued = get(queuedSpeechCountAtom);
  if (queued) set(decisionsAtom, decisions => decisions.slice(0, -queued));
  set(presentedStateAtom, null);
  set(pendingTurnAtom, null);
  set(thinkingAtom, EMPTY_THINKING);
  set(errorSourceAtom, null);
  set(gameStateAtom, next);
  const { memory, history, experience } = get(checkpointAtom) ?? {};
  set(checkpointAtom, { state: next, batch: null, history, experience,
    ...(memory ? { memory: rewindMemory(memory, get(decisionsAtom).length) } : {}) });
  // The driver persists its new checkpoint before asking the assassin for a target.
  set(runStatusAtom, "ready");
  return set(runGameAtom);
});

/** Resume the existing checkpoint without dealing again or creating a session. */
export const retryAiTurnAtom = atom(null, async (get, set) => {
  if (get(runStatusAtom) !== "interrupted" || get(abortAtom) || get(recoveryBusyAtom)) return;
  set(errorSourceAtom, null);
  set(runStatusAtom, "ready");
  await set(runGameAtom);
});

async function saveFinishedReview(get: Getter, set: Setter): Promise<void> {
  const gameSessionId = get(gameSessionIdAtom);
  if (!gameSessionId) return;

  const msg = MESSAGES[get(localeAtom)];
  const snapshot = createSavedReviewSnapshot({
    view: get(viewAtom),
    decisions: get(reviewDecisionsAtom),
    reflection: get(reviewReflectionAtom),
    avatarSeed: get(seatAvatarSeedAtom),
  });
  if (!snapshot) return;

  try {
    const response = await fetch(`/api/game-sessions/${gameSessionId}/review`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ review: snapshot }),
    });
    if (!response.ok) {
      const body: unknown = await response.json().catch(() => null);
      const detail =
        typeof body === "object" &&
        body !== null &&
        "error" in body &&
        typeof body.error === "string"
          ? body.error
          : msg.history.saveFailed;
      throw new Error(detail);
    }
    if (typeof window !== "undefined") {
      window.dispatchEvent(new Event(GAME_REVIEWS_CHANGED_EVENT));
    }
  } catch (error) {
    console.error("[store] 保存复盘失败：", error);
    set(errorSourceAtom, {
      kind: "raw",
      text: error instanceof Error ? error.message : msg.history.saveFailed,
    });
  }
}

/** 回到开局前。跑着的循环会被中止，挂起的人类动作会被拒绝 */
export const resetGameAtom = atom(null, (get, set) => {
  get(abortAtom)?.abort();
  set(abortAtom, null);
  set(skipSpeechAtom);
  set(closeAssassinationPromptAtom);
  set(speechTaskAtom, null);
  set(voiceUnavailableStateAtom, false);
  get(speechPlayerAtom)?.setPaused(false);
  // 闸先放掉再清状态：abort 已经会 resolve 挂着的那一手，这里只是把旗子归位
  set(pauseStateAtom, false);
  set(gateAtom, null);
  set(revealedSeatsAtom, NO_SEATS);
  set(presentedStateAtom, null);
  set(gameStateAtom, null);
  set(mySeatAtom, null);
  set(seatAvatarSeedStateAtom, PREVIEW_AVATAR_SEED);
  set(pendingTurnAtom, null);
  set(decisionsAtom, []);
  set(thinkingAtom, EMPTY_THINKING);
  set(rngAtom, null);
  set(gameSessionIdAtom, null);
  set(gameUserLlmConfigAtom, null);
  set(experienceLibraryAtom,undefined);
  set(learningSessionAtom,null);
  set(checkpointAtom, null);
  set(activeGameIdAtom, null);
  set(runStatusAtom, "idle");
  set(errorSourceAtom, null);
});

const persistPreferencesAtom = atom(null, async (get, set) => {
  if (get(recoveryBusyAtom)) return;
  const persistence = get(persistenceAtom);
  if (!persistence?.envelope || !get(gameStateAtom)) return;
  try { await persistence.save(snapshotOf(get)); }
  catch (error) {
    if (get(persistenceAtom) !== persistence) return;
    reportSaveError(set, error);
    get(abortAtom)?.abort();
    set(skipSpeechAtom);
    set(runStatusAtom, "error");
    await set(refreshRecoveryAtom);
  }
});
