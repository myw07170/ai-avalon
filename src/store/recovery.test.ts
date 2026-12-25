import { createStore } from "jotai";
import { beforeEach, afterEach, describe, expect, it, vi } from "vitest";
import { MemoryStorage, savedGame } from "@/lib/active-game/test-helpers";
import { createConfig, createGame, createRng, makePlaceholderPersonas } from "@/lib/game";
import { resolveGameHarnesses } from "@/lib/ai/harness/config";
import { MEMORY_PRESETS } from "@/lib/ai/harness/presets";
import * as production from "@/lib/ai/harness/production";
import { parseActiveGameSnapshot } from "@/lib/active-game/snapshot";
import { localeAtom } from "@/i18n/locale-atom";
import {
  initializeRecoveryAtom, disposeRecoveryAtom, beginGameAtom, recoverySummaryAtom, recoveryCheckedAtom, revealAllSeatsAtom,
  openAssassinationPromptAtom, confirmEarlyAssassinationAtom,
  recoveryErrorAtom, aiModeAtom, runStatusAtom, gameStateAtom, runGameAtom, humanTurnAtom,
  saveAndExitAtom, resumeSavedGameAtom, submitActionAtom, userLlmConfigAtom, revealAtom,
  reviewDecisionsAtom, liveDecisionsAtom, paceMsAtom, togglePauseAtom, pausedAtom, advanceSpeechAtom, nextSpeechAtom, viewAtom,
} from "./game";

let storage: MemoryStorage;
let store: ReturnType<typeof createStore>;
const key = "avalon:active-game:v1:local";
const tick = () => new Promise(resolve => setTimeout(resolve, 0));
beforeEach(() => {
  storage = new MemoryStorage(); store = createStore();
  vi.stubGlobal("window", { localStorage: storage, dispatchEvent: vi.fn(), confirm: () => true });
  vi.stubGlobal("navigator", {});
});
afterEach(() => { store.set(disposeRecoveryAtom); vi.unstubAllGlobals(); });
async function start(humanSeat: number | null = 0) {
  await store.set(initializeRecoveryAtom, null);
  store.set(aiModeAtom, "mock"); store.set(paceMsAtom, 0);
  await store.set(beginGameAtom, { config: createConfig(5, { seed: 23 }), humanSeat, avatarSeed: 44 });
  expect(store.get(recoveryErrorAtom)).toBeNull();
  expect(store.get(runStatusAtom)).toBe("ready");
}

describe("store recovery lifecycle", () => {
  it("pins the release history and reflective memory in local v4 games without account experience", async () => {
    await start();
    const snapshot = parseActiveGameSnapshot(JSON.parse(storage.getItem(key)!).snapshot);
    const configs = production.resolveProductionHarnesses(5);
    expect(snapshot.schemaVersion).toBe(4);
    expect(snapshot.checkpoint.experience).toBeUndefined();
    expect(snapshot.checkpoint.history?.configs).toEqual(configs.map(config => config.context.history));
    expect(snapshot.checkpoint.memory?.configs).toEqual(configs.map(config => config.memory));
  });

  it.each([3, 4])("restores v%i personal deltas independently of new defaults and spectator reveals", async version => {
    const release = vi.spyOn(production, "resolveProductionHarnesses");
    if (version === 3) {
      release.mockImplementationOnce(count => resolveGameHarnesses(count, {
        memory: MEMORY_PRESETS.hybrid.harness.memory, context: { history: { strategy: "hybrid", windowSize: 3 } },
      }, { 1: { context: { history: { strategy: "structured" } } } }));
    }
    try {
      await start(null);
    } finally {
      release.mockRestore();
    }
    const read = () => parseActiveGameSnapshot(JSON.parse(storage.getItem(key)!).snapshot);
    const run = store.set(runGameAtom);
    await vi.waitFor(() => expect(store.get(nextSpeechAtom)?.enabled).toBe(true));
    store.set(togglePauseAtom);
    const before = read();
    expect(before.schemaVersion).toBe(version);
    if (version === 3) {
      expect(before.checkpoint.history?.configs[1]).toMatchObject({ strategy: "structured", windowSize: 3 });
    } else {
      expect(before.checkpoint.history?.configs[1]).toMatchObject({ strategy: "hybrid", windowSize: 2 });
      expect(before.checkpoint.memory?.configs.every(config => config.reflection === "social_v1")).toBe(true);
    }
    expect(before.checkpoint.memory?.configs.every(config => config.strategy === "hybrid")).toBe(true);
    expect(before.checkpoint.memory!.deltas.length).toBeGreaterThan(0);
    store.set(revealAllSeatsAtom);
    await store.set(saveAndExitAtom);
    await run;
    const after = read();
    expect(after.revealedSeats).toHaveLength(5);
    expect(after.checkpoint.memory).toEqual(before.checkpoint.memory);
    expect(after.checkpoint.history).toEqual(before.checkpoint.history);
    expect(JSON.stringify(after)).not.toContain('"debug"');
    store.set(disposeRecoveryAtom);
    store = createStore();
    await store.set(initializeRecoveryAtom, null);
    await store.set(resumeSavedGameAtom, { gameId: after.gameId });
    expect(read().checkpoint.memory).toEqual(after.checkpoint.memory);
    expect(read().checkpoint.history).toEqual(before.checkpoint.history);
    expect(JSON.stringify(store.get(liveDecisionsAtom))).not.toContain("roleNotes");
    expect(JSON.stringify(store.get(liveDecisionsAtom))).not.toContain("memoryTrace");
    await store.set(saveAndExitAtom);
  });
  it("restores the same deal and waiting human action without exposing private information", async () => {
    await start();
    const gameId = JSON.parse(storage.getItem(key)!).snapshot.gameId;
    const run = store.set(runGameAtom);
    for (let n = 0; n < 300 && !store.get(humanTurnAtom); n++) {
      const next = store.get(nextSpeechAtom);
      if (next?.enabled) await store.set(advanceSpeechAtom, next.seq);
      await tick();
    }
    const turn = store.get(humanTurnAtom)!;
    expect(turn).not.toBeNull();
    await store.set(saveAndExitAtom);
    await run;
    expect(store.get(runStatusAtom)).toBe("idle");
    expect(store.get(recoverySummaryAtom)?.gameId).toBe(gameId);
    const savedState = JSON.parse(storage.getItem(key)!).snapshot.checkpoint.state;
    await store.set(resumeSavedGameAtom, { gameId });
    for (let n = 0; n < 300 && !store.get(humanTurnAtom); n++) await tick();
    expect(store.get(gameStateAtom)).toEqual(savedState);
    expect(store.get(humanTurnAtom)?.kind).toBe(turn.kind);
    expect(store.get(reviewDecisionsAtom)).toEqual([]);
    expect(store.get(liveDecisionsAtom)).toEqual([]);
    expect(store.get(revealAtom)).toBeNull();
    store.set(submitActionAtom, store.get(humanTurnAtom)!.legalActions[0]!);
    await tick();
    expect(store.get(recoveryErrorAtom)).toBeNull();
  });
  it("preserves ready state across a fresh store and clears secrets on owner changes", async () => {
    await start();
    const before = store.get(gameStateAtom);
    store.set(userLlmConfigAtom, { provider: "openai", model: "test", apiKey: "secret" });
    store.set(disposeRecoveryAtom);
    expect(store.get(userLlmConfigAtom)).toBeNull();
    store = createStore();
    await store.set(initializeRecoveryAtom, null);
    expect(store.get(recoveryCheckedAtom)).toBe(true);
    expect(store.get(runStatusAtom)).toBe("idle");
    await store.set(resumeSavedGameAtom, { gameId: store.get(recoverySummaryAtom)!.gameId });
    expect(store.get(runStatusAtom)).toBe("ready");
    expect(store.get(gameStateAtom)).toEqual(before);
    expect(storage.getItem(key)).not.toContain("secret");
  });
  it("keeps paused spectator games stopped after restore and preserves the original language", async () => {
    store.set(localeAtom, "en");
    await start(null);
    store.set(togglePauseAtom);
    await store.set(saveAndExitAtom);
    const gameId = store.get(recoverySummaryAtom)!.gameId;
    store.set(localeAtom, "zh");
    await store.set(resumeSavedGameAtom, { gameId });
    expect(store.get(pausedAtom)).toBe(true);
    const run = store.set(runGameAtom);
    await tick(); await tick();
    expect(store.get(gameStateAtom)?.phase).toBe("SETUP");
    expect(JSON.parse(storage.getItem(key)!).snapshot.locale).toBe("en");
    store.set(togglePauseAtom);
    for (let n = 0; n < 400 && store.get(runStatusAtom) === "running"; n++) {
      const next = store.get(nextSpeechAtom);
      if (next?.enabled) await store.set(advanceSpeechAtom, next.seq);
      await tick();
    }
    expect(store.get(runStatusAtom)).toBe("finished");
    await run;

    expect(storage.getItem(key)).toBeNull();
  });
  it.each([3, 4])("keeps v%i history when an early assassination rewinds queued speech and memory", async version => {
    const deal = { config: createConfig(5, { seed: 23 }), preferredHumanRole: "ASSASSIN" as const,
      personas: makePlaceholderPersonas(4) };
    const leader = createGame({ ...deal, humanSeat: 0, rng: createRng(23) }).currentLeaderId;
    await store.set(initializeRecoveryAtom, null);
    store.set(aiModeAtom, "mock");
    store.set(paceMsAtom, 0);
    const release = vi.spyOn(production, "resolveProductionHarnesses").mockImplementationOnce(count =>
      resolveGameHarnesses(count, { context: { history: { strategy: "structured" } },
        memory: { strategy: "hybrid", reflection: version === 4 ? "social_v1" : "none" } }));
    try {
      await store.set(beginGameAtom, { ...deal, humanSeat: (leader + 2) % 5, avatarSeed: 44 });
    } finally { release.mockRestore(); }
    const run = store.set(runGameAtom);
    await vi.waitFor(() => expect(store.get(nextSpeechAtom)).toEqual({ seq: 1, enabled: true }));
    const read = () => parseActiveGameSnapshot(JSON.parse(storage.getItem(key)!).snapshot);
    const before = read();
    expect(before.schemaVersion).toBe(version);
    expect(before.decisions).toHaveLength(2);
    store.set(openAssassinationPromptAtom);
    const strike = store.set(confirmEarlyAssassinationAtom);
    await vi.waitFor(() => expect(store.get(humanTurnAtom)?.kind).toBe("ASSASSINATION"));
    const after = read();
    expect(after.checkpoint.history).toEqual(before.checkpoint.history);
    expect(after.checkpoint.memory?.committedCount).toBe(1);
    if (version === 4) {
      expect(before.checkpoint.memory!.deltas.filter(d => d.update.speechPrediction)).toHaveLength(2);
      expect(after.checkpoint.memory!.deltas.filter(d => d.update.speechPrediction)).toHaveLength(1);
    }
    expect(after.checkpoint.state.speeches).toHaveLength(1);
    await store.set(saveAndExitAtom);
    await Promise.all([run, strike]);
  });
  it("restores queued speeches before asking a human to speak", async () => {
    // The first two turns are AI seats, followed by the human seat.
    const leader = savedGame(23).checkpoint.state.currentLeaderId;
    await start((leader + 2) % 5);
    const run = store.set(runGameAtom);
    await vi.waitFor(() => expect(store.get(nextSpeechAtom)).toEqual({ seq: 1, enabled: true }));
    expect(store.get(humanTurnAtom)).toBeNull();
    const generated = store.get(gameStateAtom)!.speeches;
    expect(generated).toHaveLength(2);
    await store.set(saveAndExitAtom);
    await run;
    const gameId = store.get(recoverySummaryAtom)!.gameId;

    store.set(disposeRecoveryAtom);
    store = createStore();
    await store.set(initializeRecoveryAtom, null);
    await store.set(resumeSavedGameAtom, { gameId });
    await vi.waitFor(() => expect(store.get(nextSpeechAtom)?.enabled).toBe(true));
    expect(store.get(humanTurnAtom)).toBeNull();
    expect(store.get(viewAtom)?.speeches).toEqual(generated.slice(0, 1));
    await store.set(advanceSpeechAtom, 1);
    await vi.waitFor(() => expect(store.get(humanTurnAtom)?.kind).toBe("SPEECH"));
    expect(store.get(humanTurnAtom)?.view.speeches).toEqual(generated);
  });
});
