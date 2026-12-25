"use client";

/**
 * 开局设置：人数、座位、坏人配置、模型开关。
 *
 * 【这里不做计算】所有推导都在 setup-model.ts 里，本文件只负责把
 * previewSetup 的返回值画出来。那些函数因此能用 .ts 测试覆盖，
 * 不必为一屏表单引入 jsdom。
 */
import { useAtomValue, useSetAtom } from "jotai";
import { useState, type Dispatch, type SetStateAction } from "react";
import { useLocale, useMessages } from "@/i18n/useMessages";
import { MAX_PLAYABLE_PLAYERS, MIN_PLAYERS, type MissionConfig } from "@/lib/game";
import { cn } from "@/lib/utils";
import { assignPersonas } from "@/lib/persona-catalog";
import { createSeatAvatarSeed, PREVIEW_AVATAR_SEED } from "@/lib/seat-avatar";
import {
  aiModeAtom,
  beginGameAtom,
  recoveryCheckedAtom,
  recoverySummaryAtom,
  errorAtom,
  setRawErrorAtom,
  userLlmConfigAtom,
} from "@/store/game";
import { SetupControls } from "./SetupControls";
import { RecoveryCard } from "@/components/RecoveryBoundary";
import { SeatRing } from "@/components/table/SeatRing";
import {
  effectiveRolePreference,
  finalizeConfig,
  previewSetup,
  tallyRoles,
  withEvilOption,
  withHumanSeat,
  withPlayerCount,
  withSeat,
  withSpectator,
  type SetupDraft,
} from "./setup-model";

const PLAYER_COUNTS = Array.from(
  { length: MAX_PLAYABLE_PLAYERS - MIN_PLAYERS + 1 },
  (_, i) => MIN_PLAYERS + i,
);

import { useOptionalAuthSession } from "@/components/account/AuthGate";
interface SetupScreenProps {
  draft: SetupDraft;
  onDraftChange: Dispatch<SetStateAction<SetupDraft>>;
}

export function SetupScreen({ draft, onDraftChange }: SetupScreenProps) {
  const session=useOptionalAuthSession();
  const [starting, setStarting] = useState(false);
  const aiMode = useAtomValue(aiModeAtom);
  const userLlmConfig = useAtomValue(userLlmConfigAtom);
  const createGame = useSetAtom(beginGameAtom);
  const recoveryChecked = useAtomValue(recoveryCheckedAtom);
  const recoverySummary = useAtomValue(recoverySummaryAtom);
  const setRawError = useSetAtom(setRawErrorAtom);
  const storeError = useAtomValue(errorAtom);
  const msg = useMessages();
  // 开局时按界面语言解析同一组双语条目，之后随 Persona 一起锁进本局。
  const locale = useLocale();

  const preview = previewSetup(draft);
  const seated = draft.humanSeat !== null;
  const roleTallies = tallyRoles(preview.roles);
  const hasNotices = preview.errors.length > 0 || preview.warnings.length > 0;

  /**
   * 开局。落座与观战走同一条路——差别只有 humanSeat 是不是 null，
   * 人设来自随代码发布的静态库；用户手选优先，其余座位用独立随机源补齐。
   * 它不推进引擎 RNG，所以选择人设不会改变同一 seed 下的发牌与首任队长。
   */
  async function start() {
    if (starting) return;

    // 【种子在点击时才取】放进 useState 初值会让 SSR 与 hydration 对不上。
    // 不显式传的话 createConfig 的缺省 seed 是 0，每一局发的牌完全一样。
    const config = finalizeConfig(draft, createSeatAvatarSeed());
    // 头像 seed 与发牌 seed 完全独立。
    const avatarSeed = createSeatAvatarSeed();
    const humanSeat = draft.humanSeat;

    const personas = assignPersonas({
      playerCount: config.playerCount,
      humanSeat,
      selections: draft.personaSelections,
      locale,
      seed: config.seed,
    });

    setStarting(true);
    try {
      await createGame({
        config,
        avatarSeed,
        humanSeat,
        preferredHumanRole:
          humanSeat === null ? null : effectiveRolePreference(draft, preview.roles),
        personas,
        userLlmConfig: aiMode === "remote" ? userLlmConfig : null,
      });
    } catch (error) {
      setRawError(error instanceof Error ? error.message : msg.setup.startRemoteFailed);
    } finally {
      setStarting(false);
    }
  }

  return (
    <main className="mx-auto flex w-full max-w-7xl min-w-0 flex-1 flex-col gap-4 px-4 py-5 sm:gap-6 sm:px-8 sm:py-7">
      <header>
        <h1 className="font-display text-3xl tracking-[var(--track-2)] sm:text-4xl">
          {msg.ui.lobby}
        </h1>
      </header>

      <RecoveryCard />
      <div className="grid min-w-0 gap-5 xl:grid-cols-[minmax(0,1.15fr)_minmax(0,1fr)] xl:items-start">
        <section aria-label={msg.ui.seats} className="lobby-table flex min-w-0 flex-col gap-4 p-3.5 sm:p-5">
          <Field label={msg.setup.playerCount}>
            <div role="radiogroup" aria-label={msg.setup.playerCount} className="grid grid-cols-5 gap-1.5 sm:gap-2">
              {PLAYER_COUNTS.map((count) => (
                <Choice
                  key={count}
                  checked={count === draft.playerCount}
                  onSelect={() => onDraftChange((d) => withPlayerCount(d, count))}
                  className="tabular min-h-11 py-2.5 text-sm"
                >
                  {count}
                </Choice>
              ))}
            </div>
          </Field>

          <SeatRing
            count={draft.playerCount}
            avatarSeed={PREVIEW_AVATAR_SEED}
            marks={draft.humanSeat === null ? [] : [{ id: draft.humanSeat, tone: "self" }]}
            onSelect={(id) => onDraftChange((d) => withHumanSeat(d, id))}
            seatLabel={(id, mark) =>
              mark.tone === "self" ? msg.setup.seatAriaSelf(id) : msg.setup.seatAria(id)
            }
            center={
              <div className="tabular flex justify-center gap-3 text-sm sm:flex-col sm:gap-1">
                <p className="text-loyal">{msg.setup.goodCount(preview.split.good)}</p>
                <p className="text-mordred">{msg.setup.evilCount(preview.split.evil)}</p>
              </div>
            }
            tabletopClassName="max-w-[27rem]"
          />

          <p className="text-center text-xs leading-relaxed text-muted">
            {draft.humanSeat === null
              ? msg.setup.seatHintIdle
              : msg.setup.seatHintSeated(draft.humanSeat)}
          </p>
          <div className="mx-auto flex w-full max-w-sm flex-wrap justify-center gap-2">
            <button
              type="button"
              onClick={start}
              disabled={!preview.canStart || starting || !recoveryChecked || recoverySummary !== null}
              className="ui-button ui-button-primary flex-1 whitespace-nowrap font-display text-base tracking-[var(--track-1)]"
            >
              {starting ? msg.setup.starting : seated ? msg.setup.submit : msg.setup.spectate}
            </button>
            <button
              type="button"
              onClick={() => onDraftChange((d) => (d.humanSeat === null ? withSeat(d) : withSpectator(d)))}
              className="ui-button"
            >
              {seated ? msg.setup.standUp : msg.setup.sitDown}
            </button>
          </div>
          {session && aiMode==="remote" && userLlmConfig && <p className="text-xs leading-relaxed text-muted">
            {msg.experience.cost} {draft.playerCount+(seated?0:1)} · {msg.experience.charged}
          </p>}
          {!seated && aiMode === "remote" && (
            <Notice tone="warning">{msg.setup.spectateCostNote}</Notice>
          )}
          {storeError && <Notice tone="error">{storeError}</Notice>}
        </section>

        <section aria-label={msg.ui.configuration} className="min-w-0 space-y-5 border-t border-ink-line pt-5 xl:border-t-0 xl:pt-1">
          <h2 className="font-display text-lg tracking-[var(--track-1)]">{msg.ui.configuration}</h2>
          <SetupControls draft={draft} onDraftChange={onDraftChange} roles={preview.roles} />

          {preview.freeEvilSlots > 0 && (
            <Field label={msg.setup.freeEvilSlots(preview.freeEvilSlots)}>
              <div
                role="radiogroup"
                aria-label={msg.setup.freeEvilAria}
                className="grid grid-cols-3 gap-2"
              >
                {preview.evilOptions.map((option, index) => (
                  <Choice
                    key={option.join("+")}
                    checked={index === draft.evilOptionIndex}
                    onSelect={() => onDraftChange((d) => withEvilOption(d, index))}
                    className="min-h-11 min-w-0 whitespace-nowrap px-1 py-2.5 text-xs sm:px-2"
                  >
                    {option.map((role) => msg.roles[role].label).join(" +")}
                  </Choice>
                ))}
              </div>
              <ul className="mt-3 space-y-1.5">
                {dedupe(preview.selectedEvil).map((role) => (
                  <li key={role} className="text-xs leading-relaxed text-muted">
                    <span className="text-mordred">{msg.roles[role].label}</span>
                    {msg.gameOver.opinionLine("", msg.roles[role].ability)}
                  </li>
                ))}
              </ul>
            </Field>
          )}

          <Field label={msg.setup.rolesField}>
            <ul className="flex flex-wrap gap-2">
              {roleTallies.map((entry) => (
                <li
                  key={entry.role}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-xs",
                    entry.team === "GOOD"
                      ? "border-loyal-line text-loyal"
                      : "border-mordred-line text-mordred",
                  )}
                >
                  {msg.roles[entry.role].label}
                  {entry.count > 1 && <span className="tabular"> ×{entry.count}</span>}
                </li>
              ))}
            </ul>
          </Field>

          <Field label={msg.setup.missionsField}>
            <MissionTable missions={preview.missions} />
          </Field>

          {hasNotices && (
            <div className="flex flex-col gap-3 border-t border-ink-line pt-5">
              {preview.errors.map((issue) => (
                <Notice key={issue.code} tone="error">
                  {msg.configIssue[issue.code](issue.params)}
                </Notice>
              ))}
              {preview.warnings.map((issue) => (
                <Notice key={issue.code} tone="warning">
                  {msg.setup.balanceNote(msg.configIssue[issue.code](issue.params))}
                </Notice>
              ))}
            </div>
          )}
        </section>
      </div>
    </main>
  );
}

// ---------------------------------------------------------------------------
// 任务表
// ---------------------------------------------------------------------------

function MissionTable({ missions }: { missions: MissionConfig[] }) {
  const msg = useMessages();
  const hasDoubleFail = missions.some((m) => m.failsRequired > 1);

  return (
    <div>
      <ol className="flex gap-2">
        {missions.map((mission, index) => (
          <li
            key={index}
            className="mission-cell min-w-0 flex-1 py-2.5 text-center"
          >
            <p className="text-[11px] tracking-[var(--track-1)] text-muted">
              {msg.common.round(index + 1)}
            </p>
            <p className="tabular mt-1 text-xl">
              {mission.teamSize}
              {mission.failsRequired > 1 && (
                <span className="text-mordred" aria-hidden>
                  ✳
                </span>
              )}
            </p>
          </li>
        ))}
      </ol>
      <p className="mt-3 text-xs text-muted">
        {msg.setup.missionsNote}
        {hasDoubleFail && ` ${msg.setup.doubleFailNote}`}
      </p>
    </div>
  );
}

// ---------------------------------------------------------------------------
// 小件
// ---------------------------------------------------------------------------

function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <section>
      <h2 className="mb-2.5 text-xs font-medium text-muted">{label}</h2>
      {children}
    </section>
  );
}

/**
 * 单选项。
 *
 * 用 role="radio" 而不是 aria-pressed：这几组都是互斥单选，
 * 读屏软件要能报出"3 选 2"，切换按钮报不出来。
 */
function Choice({
  checked,
  onSelect,
  className,
  children,
}: {
  checked: boolean;
  onSelect: () => void;
  className?: string;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={checked}
      onClick={onSelect}
      className={cn(
        "ui-press rounded-lg border transition-colors",
        checked
          ? "ui-selected border-brass bg-brass-soft text-vellum"
          : "border-ink-line bg-ink-raised text-muted hover:border-muted hover:text-vellum",
        className,
      )}
    >
      {children}
    </button>
  );
}

function Notice({
  tone,
  children,
}: {
  tone: "error" | "warning";
  children: React.ReactNode;
}) {
  return (
    <p
      role={tone === "error" ? "alert" : undefined}
      className={cn(
        "rounded-lg border px-4 py-3 text-sm leading-relaxed",
        tone === "error"
          ? "border-mordred-line bg-mordred-soft text-mordred"
          : "border-brass-line bg-brass-soft text-brass",
      )}
    >
      {children}
    </p>
  );
}

/** 「爪牙 + 爪牙」只需要说明一次 */
function dedupe<T>(items: readonly T[]): T[] {
  return [...new Set(items)];
}
