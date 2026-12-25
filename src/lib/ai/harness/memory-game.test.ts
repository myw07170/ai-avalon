import { describe, expect, it } from "vitest";
import { parseActiveGameSnapshot, summarizeActiveGame, type ActiveGameSnapshot } from "../../active-game/snapshot";
import { savedGame } from "../../active-game/test-helpers";
import { createRng, toSpectatorView, type AiDecisionKind } from "../../game";
import { createSavedReviewSnapshot } from "../../reviews";
import { createAiClient } from "../client";
import type { AiClient } from "../decision";
import { createMockAiClient } from "../mock";
import { aiDecisionRequestSchema } from "../schema";
import { runGame, type DecisionRecord } from "../orchestrator";
import { usesBeliefs, usesRecent } from "./config";
import { HISTORY_PRESETS, MEMORY_PRESETS } from "./presets";
import type { HistoryTrace } from "./history";
import { rewindMemory } from "./memory";

function response(body: unknown) {
  return Response.json({ choices: [{ message: {
    content: JSON.stringify(body), reasoning_content: "HIDDEN_PROVIDER_DATA",
  } }] });
}

describe("memory through the provider and engine", () => {
  const matrix = Object.values(HISTORY_PRESETS).flatMap(({ harness }) =>
    (["none", "sliding_window", "structured", "hybrid", "mixed", "reflective_structured", "reflective_hybrid"] as const).map(preset =>
      ({ history: harness.context.history, preset })));
  it.each(matrix)(
    "$history.strategy / $preset isolates all five kinds of decision", async ({ history, preset }) => {
      const game = savedGame(31);
      const state = game.checkpoint.state;
      const markers = new Map<number, string>();
      const seen = new Set<AiDecisionKind>();
      const records: DecisionRecord[] = [];
      const traces: HistoryTrace[] = [];
      let calls = 0;
      for (const p of state.players) p.persona = state.players[0]!.persona;
      const client: AiClient = {
        async decide(req) {
          const id = req.view.selfId;
          const strategy = req.harness?.memory?.strategy ?? "none";
          expect(req.harness?.context?.history?.strategy ?? "full").toBe(history.strategy);
          expect(traces.at(-1)).toMatchObject({ playerId: id, decisionKind: req.kind,
            historyStrategy: history.strategy, originalSpeechCount: req.view.speeches.length });
          expect(req.view).not.toHaveProperty("pending");
          expect(req.view.missionHistory.every(m => !("cards" in m))).toBe(true);
          if (history.strategy === "structured" && req.memory?.recent) {
            expect(req.memory.recent.join("")).not.toMatch(/public proposal|public speech/);
          }
          const marker = `private-${id}-${calls++}!`;
          const previous = markers.get(id);
          expect(aiDecisionRequestSchema.safeParse(JSON.parse(JSON.stringify(req))).success).toBe(true);
          const provider = createAiClient({
            provider: "fake", apiKey: "offline", baseUrl: "https://fake.invalid", model: "test",
            fetchFn: async (_, init) => {
              const { messages } = JSON.parse(String(init.body));
              expect(messages).toHaveLength(1);
              const prompt = messages[0].content as string;
              expect(prompt).not.toContain("HIDDEN_PROVIDER_DATA");
              expect(prompt.includes("memoryUpdate")).toBe(usesBeliefs(strategy));
              expect(prompt.includes("【你的近期私人记忆】")).toBe(!!previous && usesRecent(strategy));
              expect(prompt.includes("【你当前的个人认知】")).toBe(!!previous && usesBeliefs(strategy));
              if (previous) {
                expect(prompt.includes("reason-" + previous)).toBe(usesRecent(strategy));
                expect(prompt.includes("strategy-" + previous)).toBe(usesBeliefs(strategy));
              }
              for (const other of req.view.players) {
                if (other.id !== id) expect(prompt).not.toContain("private-" + other.id + "-");
              }
              const action = {
                TEAM_PROPOSAL: { team: Array.from({ length: req.view.currentMission.teamSize },
                  (_, n) => (n + req.view.missionIndex * 2) % 5 + 1), statement: "public proposal" },
                SPEECH: { content: "public speech", suspicions: [{ playerId: (id+1)%5+1, score: 0.55 }] },
                VOTE: { approve: true }, MISSION_CARD: { success: true }, ASSASSINATION: { targetId: 1 },
              }[req.kind];
              return response({ ...action, reasoning: "reason-" + marker,
                memoryUpdate: { currentStrategy: "strategy-" + marker } });
            },
          });
          if (req.kind === "VOTE" || req.kind === "MISSION_CARD") {
            expect(req.view.progress.submitted).toBe(0);
            await new Promise(resolve => setTimeout(resolve, 5 - id));
          }
          seen.add(req.kind);
          return provider.decide(req);
        },
      };
      const final = await runGame({
        state, client, rng: createRng(game.rngState), ...MEMORY_PRESETS[preset],
        harness: { context: { history }, memory: MEMORY_PRESETS[preset].harness.memory },
        hooks: { onHistoryTrace(trace) { traces.push(trace); }, onCheckpoint(cp, record) {
          if (record) {
            records.push(record);
            if (!record.auto) {
              markers.set(record.playerId, record.result.payload.reasoning.slice(7));
              expect(record.memoryTrace?.memoryUpdateStatus).toBe(
                usesBeliefs(record.memoryTrace!.memoryStrategy) ? "updated" : "not_applicable");
            }
          }
          expect(cp.memory!.committedCount).toBe(records.length);
        } },
      });
      expect(seen.size).toBe(5);
      expect(calls).toBe(records.filter(r => !r.auto).length);
      expect(traces).toHaveLength(calls);
      expect(JSON.stringify(traces)).not.toMatch(/private-|public speech|MERLIN|reasoning/);
      expect(JSON.stringify(final)).not.toContain("private-");
      const review = createSavedReviewSnapshot({ view: toSpectatorView(final), decisions: records, avatarSeed: 1 });
      expect(JSON.stringify(review)).not.toContain("strategy-private-");
      expect(JSON.stringify(review)).not.toContain("memoryUpdate");
    });

  it("rejects bad deltas independently, retries only bad actions, drops rescued and fallback results", async () => {
    const game = savedGame(15);
    const records: DecisionRecord[] = [];
    const calls = new Map<AiDecisionKind, number>();
    const prompts: string[] = [];
    const traces: HistoryTrace[] = [];
    const client: AiClient = {
      async decide(req) {
        let tries = 0;
        return createAiClient({
          provider: "fake", apiKey: "offline", baseUrl: "https://fake.invalid", model: "test",
          fetchFn: async (_, init) => {
            prompts.push(JSON.parse(String(init.body)).messages[0].content);
            const kind = req.kind;
            calls.set(kind, (calls.get(kind) ?? 0) + 1);
            const bad = { reasoning: "abandoned", memoryUpdate: { currentStrategy: "never-save" } };
            if (kind === "TEAM_PROPOSAL") return response({ ...bad, team: [1, 1], statement: "bad" });
            if (kind === "SPEECH") {
              if (req.view.selfId === 0) return response(bad);
              if (tries++ === 0) return response(bad);
              return response({ reasoning: "ok", content: "ok", memoryUpdate: { currentStrategy: "keep-this" } });
            }
            return response({ reasoning: "ok", approve: true, success: true, targetId: 1,
              ...(kind === "VOTE" ? { memoryUpdate: { owner: 4 } } : {}) });
          }, rng: createRng(7),
        }).decide(req);
      },
    };
    await runGame({ state: game.checkpoint.state, client, rng: createRng(game.rngState),
      ...MEMORY_PRESETS.hybrid, maxRetries: 1, hooks: { onHistoryTrace(t) { traces.push(t); },
        onCheckpoint(_, record) { if (record) records.push(record); } } });
    expect(traces).toHaveLength(records.filter(r => !r.auto).length);
    expect(prompts.length).toBeGreaterThan(traces.length);
    expect(prompts.join("")).not.toContain("never-save");
    expect(prompts.join("")).toContain("keep-this");
    expect(records.some(r => r.rescued)).toBe(true);
    expect(records.some(r => r.result.fallback)).toBe(true);
    expect(records.filter(r => r.rescued || r.result.fallback).every(r => r.memoryTrace?.memoryUpdateStatus === "discarded")).toBe(true);
    expect(records.some(r => r.memoryTrace?.memoryUpdateStatus === "missing")).toBe(true);
    const votes = records.filter(r => r.kind === "VOTE");
    expect(calls.get("VOTE")).toBe(votes.length);
    expect(votes.every(r => !r.result.fallback && r.memoryTrace?.memoryUpdateValidationFailed)).toBe(true);
  });
});

describe("memory lifecycle", () => {
  it("legacy saves remain none and new games never inherit a prior player's memory", async () => {
    const legacy = savedGame(21);
    for (const checkpoint of [undefined, legacy.checkpoint, undefined]) {
      const rng = createRng(legacy.rngState);
      const mock = createMockAiClient(rng);
      const seen = new Set<number>();
      const client: AiClient = { async decide(req) {
        if (!seen.has(req.view.selfId) || checkpoint) expect(req.memory).toBeUndefined();
        if (checkpoint) expect(req.harness?.memory).toBeUndefined();
        seen.add(req.view.selfId);
        return mock.decide(req);
      } };
      await runGame({ state: legacy.checkpoint.state, rng, client, checkpoint, ...MEMORY_PRESETS.hybrid });
      expect(seen.size).toBe(5);
    }
  });
  it.each([2, 3, 4] as const)("restores v%i returned and partially committed votes exactly once after JSON roundtrip", async version => {
    const snapshots = new Map<string, ActiveGameSnapshot>();
    const game = savedGame(21);
    const records: DecisionRecord[] = [];
    const rng = createRng(game.rngState);
    const traces: HistoryTrace[] = [];
    const history = version === 3 ? HISTORY_PRESETS.hybrid.harness.context.history : HISTORY_PRESETS.full.harness.context.history;
    const final = await runGame({
      state: game.checkpoint.state, rng, client: createMockAiClient(rng), isolatedRng: true,
      clientForTurn: createMockAiClient, harness: {
        memory: (version === 4 ? MEMORY_PRESETS.reflective_hybrid : MEMORY_PRESETS.hybrid).harness.memory, context: { history } },
      harnessByPlayer: version === 3 ? { 1: { context: { history: { strategy: "sliding_window", windowSize: 1 } } } } : {},
      hooks: { onHistoryTrace(t) { traces.push(t); }, onCheckpoint(checkpoint, record) {
        if (record) records.push(record);
        const batch = checkpoint.batch;
        const key = !batch ? checkpoint.state.phase :
          batch.base.phase + "-" + batch.cursor + "-" + batch.turns.filter(Boolean).length;
        if (snapshots.has(key)) return;
        const raw = JSON.stringify({ ...game, schemaVersion: version, checkpoint, decisions: records, rngState: rng.getState() });
        snapshots.set(key, parseActiveGameSnapshot(JSON.parse(raw)));
      } },
    });
    const expected = snapshots.get("GAME_OVER")!.checkpoint.memory!;
    expect(traces).toHaveLength(records.filter(d => !d.auto).length);
    for (const t of traces) {
      expect(t.historyStrategy).toBe(version === 3 && t.playerId === 1 ? "sliding_window" : history.strategy);
    }
    expect(expected.deltas.length).toBeGreaterThan(0);
    const baselineRng = createRng(game.rngState);
    expect(await runGame({ state: game.checkpoint.state, rng: baselineRng, client: createMockAiClient(baselineRng),
      isolatedRng: true, clientForTurn: createMockAiClient })).toEqual(final);
    expect(baselineRng.getState()).toBe(rng.getState());
    for (const key of ["TEAM_VOTE-0-1", "TEAM_VOTE-0-5", "TEAM_VOTE-1-5"]) {
      const saved = snapshots.get(key)!;
      expect(saved.checkpoint.batch!.turns.some(turn => turn?.pendingUpdate)).toBe(true);
      expect(JSON.stringify(summarizeActiveGame(saved))).not.toContain("memory");
      const restored = createRng(saved.rngState);
      const decisions = [...saved.decisions];
      const remaining: HistoryTrace[] = [];
      const pending = saved.checkpoint.batch!.turns.slice(saved.checkpoint.batch!.cursor)
        .filter(t => t?.record && !t.record.auto).length;
      const resumed = await runGame({ state: saved.checkpoint.state, checkpoint: saved.checkpoint,
        committedDecisions: saved.decisions, ...HISTORY_PRESETS.structured, rng: restored,
        client: createMockAiClient(restored), clientForTurn: createMockAiClient, isolatedRng: true,
        hooks: { onHistoryTrace(t) { remaining.push(t); }, onCheckpoint(cp, r) {
          expect(cp.history).toEqual(saved.checkpoint.history);
          if (r) decisions.push(r);
          if (cp.state.phase === "GAME_OVER") expect(cp.memory).toEqual(expected);
        } },
      });
      expect(resumed).toEqual(final);
      expect(remaining).toEqual(traces.slice(saved.decisions.filter(d => !d.auto).length + pending));
      expect(restored.getState()).toBe(rng.getState());
      expect(decisions.map(d => d.memoryTrace)).toEqual(records.map(d => d.memoryTrace));
    }
    const tampered = structuredClone(snapshots.get("TEAM_VOTE-1-5")!);
    tampered.checkpoint.memory!.deltas[0]!.playerId = 999;
    expect(() => parseActiveGameSnapshot(tampered)).toThrow();
    const rewind = rewindMemory(expected, 1);
    expect(rewind.deltas).toEqual(expected.deltas.slice(0, 1));
    expect(rewind.committedCount).toBe(1);
  });

  it("provider failure never commits a decision", async () => {
    const game = savedGame();
    const statuses: string[] = [];
    const traces: HistoryTrace[] = [];
    await expect(runGame({ state: game.checkpoint.state, rng: createRng(42),
      client: { async decide() { throw new Error("offline"); } },
      ...MEMORY_PRESETS.structured, hooks: {
        onCheckpoint(cp) { expect(cp.memory!.committedCount).toBe(0); },
        onHistoryTrace(trace) { traces.push(trace); },
        onMemoryTrace(trace) { statuses.push(trace.memoryUpdateStatus); },
      } })).rejects.toThrow("offline");
    expect(statuses).toEqual(["discarded"]);
    expect(traces).toHaveLength(1);
  });

  it("abort before reduce only reports a discarded update", async () => {
    const game = savedGame();
    const controller = new AbortController();
    const rng = createRng(31);
    const statuses: string[] = [];
    await expect(runGame({ state: game.checkpoint.state, signal: controller.signal, rng, client: createMockAiClient(rng),
      ...MEMORY_PRESETS.hybrid, hooks: {
        onDecision() { controller.abort(); },
        onCheckpoint(cp) { expect(cp.memory!.deltas).toEqual([]); },
        onMemoryTrace(trace) { statuses.push(trace.memoryUpdateStatus); },
      } })).rejects.toThrow();
    expect(statuses).toEqual(["discarded"]);
  });
});
