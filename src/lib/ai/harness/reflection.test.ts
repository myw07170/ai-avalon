import { describe, expect, it } from "vitest";
import { savedGame } from "../../active-game/test-helpers";
import { createRng, toPlayerView, toSpectatorView } from "../../game";
import { ROLE_ORDER } from "../../game/config";
import { projectReflection, forecastResult } from "../../reflection-review";
import { createSavedReviewSnapshot, isSavedReviewSnapshot } from "../../reviews";
import { describeReflections } from "@/components/review/reflection-model";
import { createAiClient } from "../client";
import { createMockAiClient } from "../mock";
import { type AiClient } from "../decision";
import { runGame, type DecisionRecord } from "../orchestrator";
import { buildPrompt } from "../prompt";
import { PROMPT_COPY } from "../prompt-copy";
import { aiDecisionRequestSchema } from "../schema";
import { applyMemoryUpdate, validateMemoryUpdate } from "./belief";
import { resolveGameHarnesses, resolveHarnessConfig } from "./config";
import { MEMORY_PRESETS } from "./presets";
import { canReview, checkVote, createReflection, reflectionPrompt } from "./reflection";
import { buildMemoryContext } from "./memory-context";
import type { MemoryCheckpoint } from "./memory";

const view = toPlayerView(savedGame(12).checkpoint.state, 0);
const social = MEMORY_PRESETS.reflective_structured;
const prediction = { playerId: 2, suspicion: "down" as const, approve: false, reason: "watch" };

describe("social_v1", () => {
  it("requires beliefs and allows explicit per-seat opt out", () => {
    for (const strategy of ["none", "sliding_window"] as const) {
      expect(() => resolveHarnessConfig({ memory: { strategy, reflection: "social_v1" } })).toThrow();
    }
    const configs = resolveGameHarnesses(5, social.harness, { 2: { memory: { reflection: "none", strategy: "none" } } });
    expect(configs[1]!.memory).toMatchObject({ reflection: "social_v1", maxBeliefChars: 3000, maxMemoryChars: 4500 });
    expect(configs[2]!.memory.reflection).toBeUndefined();
  });

  it("keeps trust, alignment and second-order beliefs independent through reversals and deletion", () => {
    const raw = { playerBeliefs: [{ playerId: 2, trust: 0.1, evilProbability: 0.1,
      counterEvidence: ["doubt"], perceivedBy: { confidence: 0.5, evilProbability: 0.8 } }], speechPrediction: prediction };
    expect(validateMemoryUpdate(raw, view, true)).toBeUndefined();
    const update = validateMemoryUpdate(raw, view, true, true, "SPEECH")!;
    expect(update.speechPrediction?.playerId).toBe(1);
    const first = applyMemoryUpdate({ playerBeliefs: [] }, update);
    expect(first).not.toHaveProperty("speechPrediction");
    const changed = applyMemoryUpdate(first, { playerBeliefs: [{ playerId: 1, trust: 0.9, counterEvidence: [],
      perceivedBy: { evilProbability: 0.1 } }] });
    expect(changed.playerBeliefs[0]).toEqual({ playerId: 1, trust: 0.9, evilProbability: 0.1,
      perceivedBy: { confidence: 0.5, evilProbability: 0.1 } });
    expect(first.playerBeliefs[0]!.perceivedBy?.evilProbability).toBe(0.8);
    expect(applyMemoryUpdate(changed, { playerBeliefs: [{ playerId: 1, perceivedBy: null }] })
      .playerBeliefs[0]).not.toHaveProperty("perceivedBy");
    for (const bad of [{ trust: -1 }, { trust: 2 }, { perceivedBy: { evilProbability: 2 } },
      { counterEvidence: ["1","2","3"] }, { perceivedBy: { roleHypotheses: [{ role: "MORDRED", probability: 1 }] } }]) {
      expect(validateMemoryUpdate({ playerBeliefs: [{ playerId: 1, ...bad }] }, view, false, true)).toBeUndefined();
    }
    for (const bad of [{ playerId: 1 }, { playerId: 99 }, { role: "OBERON" }, { reason: "x".repeat(81) }]) {
      expect(validateMemoryUpdate({ speechPrediction: { ...prediction, ...bad } }, view, true, true, "SPEECH")).toBeUndefined();
    }
    expect(validateMemoryUpdate(raw, view, true, true, "VOTE")).toBeUndefined();
  });

  it("only matches visible later replies and the same settled proposal", () => {
    const prior = { mission: 1, attempt: 1, prediction, reviewed: false };
    const self = { playerId: 0, phase: "TEAM_BUILDING" as const, seq: 2, attempt: 0, missionIndex: 0, content: "test" };
    const reply = { ...self, playerId: 1, seq: 3 };
    const v = { ...view, speeches: [self, reply] };
    expect(canReview(prior, v, [])).toBe(false);
    expect(canReview(prior, v, [{ ...reply, seq: 1 }])).toBe(false);
    expect(canReview(prior, v, [reply])).toBe(true);
    expect(canReview({ ...prior, reviewed: true }, v, [reply])).toBe(false);
    const proposal = { missionIndex: 0, attempt: 0, team: [0, 1], leaderId: 0, approved: false, forced: false, votes: { 1: false } };
    expect(checkVote([proposal], 0, 1, 1, true)).toBe("pending");
    expect(checkVote([{ ...proposal, forced: true }], 0, 0, 1, true)).toBe("unknown");
    expect(checkVote([proposal], 0, 0, 1, false)).toBe("hit");
    expect(checkVote([proposal], 0, 0, 1, true)).toBe("miss");
  });

  it("preserves the pending forecast and current team before less recent entries when fitting", () => {
    const r = createReflection().read({ ...view, proposedTeam: [4] });
    r.context.prior = { mission: 1, attempt: 1, prediction, reviewed: false };
    const state = { playerBeliefs: [1,2,3,4].map(playerId => ({ playerId, evidence: ["x".repeat(80)] })) };
    const { memory, metrics } = buildMemoryContext(0, { ...social.harness.memory, maxBeliefChars: 390 },
      PROMPT_COPY.en, [], state, undefined, r);
    expect(metrics.memoryTruncated).toBe(true);
    expect(memory?.reflection?.prior).toBeDefined();
    expect(JSON.parse(memory!.belief!).playerBeliefs[0].playerId).toBe(5);
    expect(state.playerBeliefs[0]!.playerId).toBe(1);
  });

  it("reviews a successful two-fail mission with one sabotage using only public counts", () => {
    const v = toPlayerView(savedGame(8, null, 7).checkpoint.state, 0);
    const team = [0, 1, 2, 3];
    const mission = { missionIndex: 3, attempt: 0, team, leaderId: 0, failCount: 1, succeeded: true };
    const after = { ...v, missionIndex: 4, currentMission: v.missionConfigs[4]!, missionHistory: [mission] };
    const context = createReflection().read(after).context;
    expect(v.missionConfigs[3]!.failsRequired).toBe(2);
    expect(context.afterMission).toBe(true);
    expect(reflectionPrompt(after, "TEAM_PROPOSAL", PROMPT_COPY.zh, context, []))
      .toContain("成功也可能有失败票");
    expect(JSON.stringify(context)).not.toContain("cards");
  });

  it.each(["zh", "en"] as const)("selects a question by role and only mentions hidden Mordred when present (%s)", locale => {
    const copy = PROMPT_COPY[locale];
    const context = { first: false, afterMission: true, afterVote: true };
    for (const selfRole of ROLE_ORDER) {
      const prompt = reflectionPrompt({ ...view, selfRole }, "VOTE", copy, context, []);
      expect(prompt).toContain(copy.reflection.roles[selfRole]);
      expect(prompt).toContain(copy.reflection.mission);
      expect(prompt).not.toContain(copy.reflection.forecast);
    }
    expect(reflectionPrompt({ ...view, selfRole: "MERLIN", roleComposition: { ...view.roleComposition, MORDRED: 1 } },
      "SPEECH", copy, context, [])).toContain(copy.reflection.hidden);
  });

  it.each([5, 6, 7, 8, 9])("isolates mixed seats and reflects once per new mission on a %i player table", async count => {
    const game = savedGame(31, null, count);
    const rng = createRng(game.rngState);
    const mock = createMockAiClient(rng);
    const seen = new Map<number, number>();
    let calls = 0;
    const client: AiClient = { async decide(req) {
      const id = req.view.selfId;
      calls++;
      expect(aiDecisionRequestSchema.safeParse(JSON.parse(JSON.stringify(req))).success).toBe(true);
      if (id === 0) {
        expect(req.memory).toBeUndefined();
        expect(buildPrompt(req)).not.toContain("perceivedBy");
      } else {
        const focus = req.memory!.reflection!;
        const n = req.view.missionHistory.length;
        expect(focus.first).toBe(!seen.has(id));
        expect(focus.afterMission).toBe(n > (seen.get(id) ?? 0));
        seen.set(id, n);
        if (req.kind === "VOTE" && focus.prior) {
          expect(buildPrompt(req)).toContain(PROMPT_COPY[req.locale].reflection.result.pending);
        }
      }
      return mock.decide(req);
    } };
    const records: DecisionRecord[] = [];
    await runGame({ state: game.checkpoint.state, rng, client, ...social,
      harnessByPlayer: { 0: { memory: { strategy: "none", reflection: "none" } } },
      hooks: { onDecision(r) { records.push(r); } } });
    expect(calls).toBe(records.filter(r => !r.auto).length);
    expect(seen.size).toBe(count - 1);
    expect(records.some(r => r.memoryTrace?.reflection?.afterMission)).toBe(true);
  });

  it("binds forecast, visible feedback and final votes without exposing private strategy or clipped predictions", async () => {
    const game = savedGame(31);
    const records: DecisionRecord[] = [];
    let memory: MemoryCheckpoint | undefined;
    const client: AiClient = { async decide(req) {
      const { selfId, players, missionIndex } = req.view;
      const target = (selfId + 1) % players.length;
      const clip = req.kind === "SPEECH" && missionIndex === 0;
      const text = clip ? "x".repeat(200) : "ok";
      const speech = req.kind === "SPEECH" || req.kind === "TEAM_PROPOSAL";
      return createAiClient({ provider: "fake", apiKey: "offline", baseUrl: "https://fake.invalid", model: "test",
        fetchFn: async () => Response.json({ choices: [{ message: { content: JSON.stringify({
          content: text, statement: text, reasoning: "ok", approve: true, success: true, targetId: 1,
          team: players.slice(0, req.view.currentMission.teamSize).map(p => p.id + 1),
          memoryUpdate: {
            currentStrategy: "PRIVATE-STRATEGY", roleNotes: ["SECRET"],
            playerBeliefs: [{ playerId: target + 1, trust: (missionIndex + 1) / 6,
              roleHypotheses: [{ role: "MERLIN", probability: 0.5 }] }],
            ...(speech && { speechPrediction: { ...prediction, playerId: target + 1, reason: clip ? "clipped" : "keep" } }),
            ...(req.kind === "VOTE" && { predictionFeedback: { outcome: "supported", evidence: "reply" } }),
          },
        }) } }] }),
      }).decide(req);
    } };
    const final = await runGame({ state: game.checkpoint.state, rng: createRng(game.rngState), client, ...social,
      hooks: { onCheckpoint(cp, record) {
        if (record) records.push(record);
        memory = cp.memory;
        if (cp.state.phase !== "GAME_OVER") expect(projectReflection(toSpectatorView(cp.state), records, memory)).toBeUndefined();
      } } });
    const v = toSpectatorView(final);
    const events = projectReflection(v, records, memory)!;
    expect(events.some(e => e.reaction?.outcome === "supported")).toBe(true);
    expect(events.some(e => e.forecast && forecastResult(v, records[e.decision]!, e) === "miss")).toBe(true);
    expect(events.find(e => records[e.decision]!.kind === "ASSASSINATION")).toMatchObject({ afterMission: 3 });
    expect(records.find(r => r.kind === "ASSASSINATION")?.memoryTrace?.reflection?.afterMission).toBe(true);
    const review = createSavedReviewSnapshot({ view: v, decisions: records, reflection: events, avatarSeed: 1 })!;
    expect(isSavedReviewSnapshot(review)).toBe(true);
    expect(isSavedReviewSnapshot({ ...review, schemaVersion: 1 })).toBe(false);
    expect(isSavedReviewSnapshot({ ...review, schemaVersion: 1, reflection: undefined })).toBe(true);
    expect(isSavedReviewSnapshot({ ...review, reflection: [{ ...events[0], private: true }] })).toBe(false);
    expect(JSON.stringify(review)).not.toMatch(/PRIVATE-STRATEGY|SECRET|clipped|memoryTrace|memoryUpdate/);
    const model = describeReflections(events, records, 0);
    expect(model.timeline.every(t => t.record.playerId === 0)).toBe(true);
    expect(model.leaders[0]![1][0]!.playerId).toBe(1);
    expect(model.timeline.some(e => e.changes.some(c => c.before?.trust !== undefined))).toBe(true);
  });
});
