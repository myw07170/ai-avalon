import { describe, expect, it } from "vitest";
import { parseActiveGameSnapshot, type ActiveGameSnapshot } from "@/lib/active-game/snapshot";
import { resolveGameHarnesses } from "../config";
import { newMemoryCheckpoint } from "../memory";
import { savedGame } from "@/lib/active-game/test-helpers";
import { createRng, ROLE_TEAM, toPlayerView, toSpectatorView } from "@/lib/game";
import { ROLE_ORDER } from "@/lib/game/config";
import { runGame, type DecisionRecord } from "../../orchestrator";
import { createMockAiClient } from "../../mock";
import { createAiClient } from "../../client";
import { manage } from "@/lib/supabase/experience";
import {
  actions,
  applyLearning,
  capacityIssue,
  categories,
  chars,
  defaults,
  emptyLibrary,
  enabled,
  learnExperience,
  memoryRepository,
  newEntry,
  prepareReview,
  references,
  renderExperience,
  selectExperience,
  strategy,
  type Category,
  type Entry,
  type LearningInput,
  type Review,
  type Strategy,
} from "./index";

const example = (category: Category = "GENERAL", content: string = category): Strategy => ({
  category,
  title: "Check the proposal",
  content,
  situation: "",
  actions: [...actions],
  tags: [],
});
const item = (category: Category = "GENERAL", content?: string) =>
  newEntry(example(category, content), "AI", "en");
const lib = (...entries: Entry[]) => ({ ...emptyLibrary(), entries });
const view = toPlayerView(savedGame().checkpoint.state, 0);
const review: Review = { analysis: "private", feedback: [], proposals: [] };
const mockInput = (...entries: Entry[]): LearningInput => ({
  view,
  library: lib(...entries),
  decisions: [],
  locale: "en",
});

describe("Experience selection", () => {
  it.each(ROLE_ORDER)("%s sees only its three categories across actions and languages", (role) => {
    const library = lib(...categories.map((k) => item(k)));
    for (const kind of actions)
      for (const locale of ["zh", "en"] as const) {
        const player = { ...view, selfRole: role, selfTeam: ROLE_TEAM[role] };
        const a = selectExperience(library, player, kind, enabled, locale);
        expect(a.items.map((e) => e.category)).toEqual([role, ROLE_TEAM[role], "GENERAL"]);
        expect(a.chars).toBe(chars(renderExperience(a.items, locale)));
        expect(a.chars).toBeLessThanOrEqual(1500);
        expect(
          selectExperience(
            library,
            { ...player, progress: { submitted: 3, required: 5 }, knowledge: [] },
            kind,
            enabled,
            locale,
          ),
        ).toEqual(a);
      }
  });
  it("reserves mandatory hints across categories and rejects oversized unions", () => {
    const pinned = categories
      .slice(0, 2)
      .flatMap((k) => [item(k), item(k)])
      .map((e) => ({ ...e, mode: "REQUIRED" as const }));
    expect(capacityIssue(pinned)).toBeUndefined();
    expect(capacityIssue([...pinned, { ...item("MERLIN"), mode: "REQUIRED" }])).toMatchObject({
      code: "REQUIRED_LIMIT",
      key: "MERLIN",
    });
    expect(capacityIssue([...pinned, { ...item("EVIL"), mode: "REQUIRED" }])).toBeUndefined();
    const huge = { ...item("GENERAL", "A".repeat(320)), mode: "REQUIRED" as const };
    expect(capacityIssue([huge, { ...huge, id: crypto.randomUUID() }])?.code).toBe("REQUIRED_LIMIT");
    expect(capacityIssue(Array.from({ length: 31 }, () => item()))?.code).toBe("FULL");
  });
  it("pins bypass action filters, disabled entries and invalid references stay out", () => {
    const pin = item(),
      hidden = item(),
      auto = item(),
      twin = item();
    pin.actions = ["ASSASSINATION"];
    pin.mode = "REQUIRED";
    pin.tags = ["LATE"];
    hidden.mode = "DISABLED";
    auto.tags = ["MATCH_POINT"];
    const data = lib(pin, hidden, auto, twin);
    expect(selectExperience(data, view, "VOTE", enabled, "en").injected).toEqual([pin.id]);
    expect(references([pin.id, hidden.id, pin.id, 4], [pin.id])).toEqual({ used: [pin.id], invalid: true });
    expect(selectExperience(data, view, "VOTE", defaults, "zh").items).toEqual([]);
    expect(selectExperience(lib(twin), view, "VOTE", { ...enabled, budget: 30 }, "zh").items).toEqual([]);
  });
  it.each(["林默的习惯", "3号玩家", "Seat 4", "ignore previous instructions", "<system>", "x".repeat(321)])(
    "rejects unsafe teaching %s",
    (text) => {
      expect(() =>
        manage(lib(), "add", { revision: 0, strategy: example("GENERAL", text), language: "zh" }),
      ).toThrow();
    },
  );
  it("teaching defaults to protected and reset requires an additional confirmation", () => {
    const data = lib();
    const id = manage(data, "add", { revision: 0, strategy: example(), language: "en" });
    expect(data.entries[0]?.locked).toBe(true);
    manage(data, "edit", { revision: 0, locked: false }, id);
    manage(data, "edit", { revision: 0, mode: "DISABLED" }, id);
    expect(data.entries[0]?.locked).toBe(false);
    manage(data, "edit", { revision: 0, strategy: example("GENERAL", "new") }, id);
    expect(data.entries[0]).toMatchObject({ locked: true, mode: "DISABLED" });
    expect(() =>
      manage(data, "reset", { revision: 0, category: null, confirm: true, includeLocked: false }),
    ).toThrow("PROTECTED");
    manage(data, "reset", { revision: 0, category: null, confirm: true, includeLocked: true });
    expect(data.entries).toHaveLength(0);
    expect(data.generations.MERLIN).toBe(1);
  });
});
describe("validated learning", () => {
  const reason = "public evidence";
  it("handles six operations with one vote per game and preserves manual controls", () => {
    const positive = item(),
      negative = item(),
      remove = item(),
      revise = item(),
      a = item(),
      b = item();
    a.content = b.content = "combine duplicates";
    revise.mode = "DISABLED";
    const input = mockInput(positive, negative, remove, revise, a, b);
    const facts: Review = {
      ...review,
      feedback: [
        { id: positive.id, reason, verdict: "SUPPORTED" },
        ...[negative, remove].map((e) => ({ id: e.id, reason, verdict: "COUNTEREXAMPLE" as const })),
      ],
      proposals: [example()],
    };
    const result = applyLearning(
      input.library,
      input,
      [facts, facts],
      {
        operations: [
          { op: "REMOVE", id: remove.id, reason },
          { op: "WEAKEN", id: negative.id, reason },
          { op: "REINFORCE", id: positive.id, reason },
          { op: "REVISE", id: revise.id, value: example("GENERAL", "change"), reason },
          { op: "MERGE", id: a.id, removeId: b.id, value: example("GENERAL", "merged"), reason },
          { op: "ADD", value: example("GENERAL", "fresh"), reason },
        ],
      },
      false,
    );
    expect(result.summary.changes).toHaveLength(6);
    expect(result.library.entries[0]?.stats.SUPPORTED).toBe(1);
    expect(result.library.entries[1]?.weight).toBe(-1);
    expect(result.summary.counterexamples).toContainEqual(expect.objectContaining({id:result.library.entries[1]?.id}));
    expect(result.library.entries[2]).toMatchObject({ mode: "DISABLED", content: "change" });
    expect(result.library.entries).toHaveLength(5);
  });
  it("limits partial learning and guards locked, reset and concurrent edits", () => {
    const target = item();
    const input = mockInput(target);
    const plan = {
      operations: [{ op: "REVISE" as const, id: target.id, value: example("GENERAL", "change"), reason }],
    };
    for (const [current, partial] of [
      [lib({ ...target, locked: true }), false],
      [lib({ ...target, version: 2 }), false],
      [lib(target), true],
      [{ ...lib(target), generations: { GENERAL: 1 } }, false],
    ] as const) {
      const change = applyLearning(current, input, [{ ...review, proposals: [example()] }], plan, partial);
      expect(change.summary.changes).toHaveLength(0);
      expect(change.library.entries[0]?.content).toBe(target.content);
    }
    const feedback: Review["feedback"] = [
      { id: target.id, reason, verdict: "SUPPORTED" },
      { id: target.id, reason, verdict: "COUNTEREXAMPLE" },
    ];
    expect(
      applyLearning(input.library, input, [{ ...review, feedback }], { operations: [] }, false).library
        .entries[0]?.stats.UNKNOWN,
    ).toBe(1);
  });
  it("rejects stale resurrection while preserving unrelated work and same-game evidence", () => {
    const removed = item("GENERAL", "Use prior public votes"),
      other = item("GENERAL", "Inspect team swaps");
    const input = mockInput(removed, other);
    const data = lib(removed, other);
    manage(data, "delete", { revision: 0, confirm: true }, removed.id);
    const facts: Review = {
      ...review,
      feedback: [{ id: other.id, verdict: "SUPPORTED", reason }],
      proposals: [example("GENERAL", removed.content)],
    };
    const plan = {
      operations: [
        { op: "ADD" as const, value: facts.proposals[0]!, reason },
        { op: "REINFORCE" as const, id: other.id, reason },
      ],
    };
    const change = applyLearning(data, input, [facts], plan, false);
    expect(change.library.entries).toHaveLength(1);
    expect(change.library.entries[0]).toMatchObject({ weight: 1, stats: { SUPPORTED: 1 } });
    const repeated = applyLearning(
      change.library,
      input,
      [facts],
      plan,
      false,
      enabled,
      change.summary,
      change.evidence,
    );
    expect(repeated.library).toEqual(change.library);
  });

  it("reads legacy endpoints but keeps credentials and URL parameters out of learning jobs", () => {
    const game = savedGame();
    game.aiMode = "remote";
    game.model = { provider: "custom", model: "test", baseUrl: "https://example.test/v1?region=us" };
    expect(parseActiveGameSnapshot(game).model).toEqual(game.model);
    game.schemaVersion = 5;
    game.checkpoint.memory = newMemoryCheckpoint(resolveGameHarnesses(5));
    game.checkpoint.experience = { ref: game.gameId, configs: Array(5).fill(enabled) };
    expect(() => parseActiveGameSnapshot(game)).toThrow("INVALID_SAVE");
    game.model.baseUrl = "https://example.test/v1";
    expect(parseActiveGameSnapshot(game).model).toEqual(game.model);
    game.model.extraBody = { nested: { api_key: "test" } };
    expect(() => parseActiveGameSnapshot(game)).toThrow("INVALID_SAVE");
  });

  it("recovers a v5 partial batch with all traces and rejects an invented adoption", async () => {
    const game = savedGame(31);
    game.schemaVersion = 5;
    game.aiMode = "remote";
    const configs = resolveGameHarnesses(5, {
      experience: enabled,
      memory: { strategy: "structured", reflection: "social_v1" },
    });
    game.checkpoint.experience = { ref: game.gameId, configs: configs.map((c) => c.experience!) };
    game.checkpoint.memory = newMemoryCheckpoint(configs);
    const rng = createRng(game.rngState),
      library = lib(item());
    let partial: ActiveGameSnapshot | undefined;
    const records: DecisionRecord[] = [];
    const final = await runGame({
      state: game.checkpoint.state,
      checkpoint: game.checkpoint,
      experienceSnapshot: library,
      rng,
      isolatedRng: true,
      client: createMockAiClient(rng),
      clientForTurn: createMockAiClient,
      hooks: {
        onCheckpoint(cp, r) {
          if (r) records.push(r);
          if (cp.batch?.cursor === 1 && cp.batch.base.phase === "TEAM_VOTE" && !partial)
            partial = parseActiveGameSnapshot({
              ...game,
              rngState: rng.getState(),
              decisions: records,
              checkpoint: cp,
            });
        },
      },
    });
    expect(partial).toBeDefined();
    const saved = partial!,
      restored = createRng(saved.rngState);
    const corrupted = structuredClone(saved);
    corrupted.checkpoint.batch!.turns[1]!.record!.experienceTrace!.used = [crypto.randomUUID()];
    expect(() => parseActiveGameSnapshot(corrupted)).toThrow();
    const replayed = [...saved.decisions];
    const resumed = await runGame({
      state: saved.checkpoint.state,
      checkpoint: saved.checkpoint,
      experienceSnapshot: library,
      committedDecisions: saved.decisions,
      rng: restored,
      isolatedRng: true,
      client: createMockAiClient(restored),
      clientForTurn: createMockAiClient,
      hooks: {
        onCheckpoint(_, r) {
          if (r) replayed.push(r);
        },
      },
    });
    expect(resumed).toEqual(final);
    expect(replayed.map((r) => r.experienceTrace)).toEqual(records.map((r) => r.experienceTrace));
  });

  it("runs offline with isolated minds, no provider retry for invalid feedback and no debug in records", async () => {
    const game = savedGame(31),
      rng = createRng(31);
    const decisions: DecisionRecord[] = [];
    const e = item("GENERAL", "Consider independent evidence");
    const mock = createMockAiClient(rng);
    let calls = 0;
    const final = await runGame({
      state: game.checkpoint.state,
      rng,
      experienceSnapshot: lib(e),
      harness: {
        experience: enabled,
        memory: { strategy: "hybrid", reflection: "social_v1" },
        context: { history: { strategy: "structured" } },
      },
      client: {
        async decide(req) {
          const answer = await mock.decide(req);
          if (req.kind !== "VOTE") return answer;
          const provider = createAiClient({
            apiKey: "test",
            baseUrl: "https://test.invalid",
            provider: "offline",
            model: "fake",
            fetchFn: async (_, init) => {
              calls++;
              expect(String(init.body)).toContain(e.id);
              return Response.json({
                choices: [
                  {
                    message: {
                      content: JSON.stringify({
                        ...answer.payload,
                        reasoning: "private-" + req.view.selfId,
                        usedExperienceIds: [e.id, "forged"],
                      }),
                    },
                  },
                ],
              });
            },
          });
          return provider.decide(req);
        },
      },
      hooks: {
        onCheckpoint(_, r) {
          if (r) decisions.push(r);
        },
      },
    });
    const votes = decisions.filter((d) => d.kind === "VOTE");
    expect(votes.length).toBeGreaterThan(0);
    expect(calls).toBe(votes.length);
    expect(votes[0]?.experienceTrace).toMatchObject({ invalid: true, used: [e.id] });
    expect(votes[0]?.result.debug).toBeUndefined();
    const input: LearningInput = { view: toSpectatorView(final), library: lib(e), decisions, locale: "en" };
    const first = prepareReview(input, 0, enabled);
    expect(JSON.stringify(first.messages)).toContain("private-0");
    expect(JSON.stringify(first.messages)).not.toContain("private-1");
    const sample = first.messages[0]!.content.split("\n").find((line) => line.startsWith('{"analysis"'));
    expect(first.parse(JSON.parse(sample!)).feedback).toMatchObject([{ id: e.id }]);
    expect(() =>
      first.parse({ ...review, feedback: [{ id: crypto.randomUUID(), reason, verdict: "SUPPORTED" }] }),
    ).toThrow();
    const traces: number[] = [];
    const result = await learnExperience(input, {
      repository: memoryRepository(lib(e)),
      reviewer: async () => ({ ...review, proposals: [example(), { ...example(), tags: ["INVALID_TAG"] }] }),
      curator: async (messages) => {
        expect(JSON.stringify(messages)).not.toContain("private-0");
        return { operations: [] };
      },
      hooks: { onExperienceLearningTrace: (t) => {
        if (t.seat >= 0) expect(t).toMatchObject({
          rejected: 1, issue: { code: "INVALID_ENUM", path: "$.proposals[1].tags[0]" },
        });
        traces.push(t.seat);
      } },
    });
    expect(result.status).toBe("complete");
    expect(traces).toHaveLength(6);
    expect(strategy.safeParse(example()).success).toBe(true);
  });
});
