import { beforeAll, it, expect } from "vitest";
import { createConfig, createGame, createRng, type AiDecisionKind } from "@/lib/game";
import { assignPersonas } from "@/lib/persona-catalog";
import type { AiDecisionRequest } from "@/lib/ai/decision";
import { runGame } from "@/lib/ai/orchestrator";
import { createMockAiClient } from "@/lib/ai/mock";
import { buildPrompt } from "@/lib/ai/prompt";
import { PROMPT_COPY } from "@/lib/ai/prompt-copy";
import { builtins } from "../config/builtins";
import { settings, resolveExperiment } from "../core/resolve";
import { preparePrompt, estimate } from "../runner/prompt";
import { actions, promptDefaults } from "../web/prompt-defaults";
import { promptSchema, type LabPromptConfig } from "../core/policy";

type Req = AiDecisionRequest<AiDecisionKind>;
const samples: { req: Req; seed: number }[] = [];
const modes: LabPromptConfig[] = (["standard", "action_aware"] as const).flatMap((contextStrategy) =>
  (["standard", "compact"] as const).map((expression) => ({ expression, contextStrategy })),
);
beforeAll(async () => {
  for (const locale of ["zh", "en"] as const)
    for (const seed of [42, 31, 1000, 1001]) {
      const rng = createRng(seed),
        playerCount = 5;
      const state = createGame({
        config: createConfig(playerCount, { seed }),
        humanSeat: null,
        rng,
        personas: structuredClone(assignPersonas({ playerCount, humanSeat: null, locale, seed })),
      });
      const mock = createMockAiClient(rng);
      await runGame({
        state,
        rng,
        locale,
        harness: settings(builtins.harnesses[3]!),
        client: {
          decide(req) {
            samples.push({ req: structuredClone(req), seed });
            return mock.decide(req);
          },
        },
      });
    }
});
it("benchmarks four modes against identical authorized inputs for each action and language", () => {
  const totals = [0, 0, 0, 0];
  for (const locale of ["zh", "en"])
    for (const kind of actions) {
      const candidates = samples
        .filter((s) => s.req.locale === locale && s.req.kind === kind)
        .sort((a, b) => a.req.view.speeches.length - b.req.view.speeches.length);
      expect(candidates.length).toBeGreaterThan(1);
      for (const [i, { req, seed }] of [candidates[0]!, candidates.at(-1)!].entries()) {
        const prepared = modes.map((m) => preparePrompt(req, m));
        const base = prepared[0]!;
        expect(base.text).toBe(buildPrompt(req));
        const c = PROMPT_COPY[req.locale];
        const counts = prepared.map(({ text, profile }, index) => {
          expect(estimate(text)).toBe(profile.estimatedInput);
          for (const key of [
            "rules",
            "setup",
            "identity",
            "knowledge",
            "situation",
            "decision",
            "output",
          ] as const)
            expect(text).toContain(c.header(c.titles[key]));
          expect(text).toContain("memoryUpdate");
          if (kind === "ASSASSINATION")
            for (const action of req.legalActions)
              if (action.type === "ASSASSINATE") expect(text).toContain("- " + c.seat(action.targetId));
          if (kind === "MISSION_CARD") expect(text).toContain("success");
          if (index >= 2 && kind === "MISSION_CARD") {
            expect(profile.modules.speeches).toBeUndefined();
            expect(profile.modules.persona).toBeUndefined();
          }
          totals[index]! += profile.estimatedInput;
          return profile.estimatedInput;
        });
        expect(counts[1]!).toBeLessThan(counts[0]!);
        if (kind === "MISSION_CARD" && i === 1) expect(counts[2]!).toBeLessThan(counts[0]! * 0.8);
        const report = prepared.map(({ profile: p }) => {
          const sum = Object.values(p.modules).reduce((n, v) => n + v, 0);
          return {
            tokens: p.estimatedInput,
            saved: counts[0]! - p.estimatedInput,
            percent: +(100 * (1 - p.estimatedInput / counts[0]!)).toFixed(1),
            excess: p.excessTokens,
            shares: Object.fromEntries(
              Object.entries(p.modules).map(([k, v]) => [k, +((100 * v) / sum).toFixed(1)]),
            ),
          };
        });
        if (import.meta.env.MODE === "token-benchmark")
          console.log(JSON.stringify({ locale, kind, seed, mandatoryChecks: true, report }));
        if (import.meta.env.MODE === "token-benchmark")
          console.log(
            [
              locale,
              kind,
              i ? "long" : "short",
              seed,
              ...counts,
              "excess",
              ...report.map((x) => x.excess),
            ].join(" "),
          );
      }
    }
  if (import.meta.env.MODE === "token-benchmark")
    console.log("standard / compact / action_aware / both", totals);
});
it("limits feedback, mentions and own verbatim actions to retained evidence", () => {
  const req = structuredClone(
    samples.find((s) => s.req.kind === "VOTE" && s.req.view.speeches[0]?.playerId === s.req.view.selfId)!.req,
  );
  const { view } = req,
    own = view.speeches[0]!,
    other = view.speeches[1]!;
  own.content = "own-boundary-marker";
  other.content = "untrusted-marker 座位 " + (view.selfId + 1);
  req.memory = {
    selfId: view.selfId,
    recent: [
      JSON.stringify({
        mission: 1,
        attempt: 1,
        kind: "TEAM_PROPOSAL",
        reasoning: "private",
        action: { team: [1, 2], statement: own.content },
      }),
    ],
    reflection: {
      first: false,
      afterMission: false,
      afterVote: false,
      prior: {
        mission: 1,
        attempt: 1,
        reviewed: false,
        prediction: { playerId: other.playerId + 1, reason: "test", suspicion: "up" },
      },
    },
  };
  expect(preparePrompt(req).reviewable).toBe(true);
  const config = { ...promptDefaults(), contextStrategy: "action_aware" as const };
  config.actionPolicies.VOTE.modules.speeches.enabled = false;
  const masked = preparePrompt(req, config);
  expect(masked.text).not.toMatch(/boundary-marker|untrusted-marker|predictionFeedback/);
  expect(masked.reviewable).toBe(false);
  expect(masked.history.mentionedBy).toEqual([]);
  expect(JSON.stringify(masked.profile)).not.toContain("private");
});
it("retains mandatory content under impossible targets and honors base switches", () => {
  const config = { ...promptDefaults(), contextStrategy: "action_aware" as const };
  for (const kind of actions) {
    const req = structuredClone(samples.find((s) => s.req.kind === kind)!.req);
    req.harness!.context = { ...req.harness!.context, includePersona: false, includePerspective: false };
    const policy = config.actionPolicies[kind];
    expect(preparePrompt(req, config).profile.modules.persona).toBeUndefined();
    policy.targetTokens = 1;
    const p = preparePrompt(req, config).profile;
    expect(p.overBudget).toBe(true);
    expect(p.excessTokens).toBe(p.estimatedInput - 1);
    expect(Object.keys(p.modules)).toEqual([
      "rules",
      "setup",
      "identity",
      "knowledge",
      "situation",
      "decision",
      "output",
    ]);
  }
  expect(estimate("<|endoftext|>")).toBeGreaterThan(0);
});
it("honors module caps and deterministic priority, including full history", () => {
  const req = structuredClone(
    samples.find((s) => s.req.kind === "SPEECH" && s.req.view.speeches.length >= 10)!.req,
  );
  req.harness!.context!.history = { ...req.harness!.context!.history, strategy: "full" };
  req.memory = undefined;
  expect(preparePrompt(req).text).toEqual(buildPrompt(req));
  const config = { ...promptDefaults(), contextStrategy: "action_aware" as const };
  const p = config.actionPolicies.SPEECH;
  p.targetTokens = 16000;
  p.modules.speeches.maxTokens = 1;
  p.modules.speeches.overflow = "drop_oldest";
  const narrow = preparePrompt(req, config);
  expect(narrow.history.visible).toHaveLength(0);
  expect(narrow.profile.cuts.speeches).toBe("module");
  expect(narrow.profile.modules.speeches).toBeUndefined();
  p.modules.speeches.maxTokens = 10000;
  p.modules.speeches.priority = 1;
  p.modules.speeches.overflow = "drop_module";
  const before = preparePrompt(req, config);
  expect(before.profile.modules.persona).toBeGreaterThan(0);
  p.targetTokens = before.profile.estimatedInput - 1;
  const after = preparePrompt(req, config);
  expect(after.profile.modules.speeches).toBeUndefined();
  expect(after.profile.modules.persona).toBe(before.profile.modules.persona);
  expect(after.profile.cuts.speeches).toBe("total");
});
it("keeps role knowledge, ballot privacy and the exact legal choice set", () => {
  for (const locale of ["zh", "en"] as const) {
    const c = PROMPT_COPY[locale];
    const vote = samples.find(
      (s) => s.req.locale === locale && s.req.kind === "VOTE" && s.req.view.selfRole === "PERCIVAL",
    )!.req;
    const card = structuredClone(
      samples.find((s) => s.req.locale === locale && s.req.kind === "MISSION_CARD")!.req,
    );
    card.legalActions = card.legalActions.filter((a) => a.type === "CAST_MISSION_CARD" && a.success);
    for (const m of modes) {
      const v = preparePrompt(vote, m).text;
      const knowledge = (s: string) => s.split(c.header(c.titles.knowledge))[1]!.split("\n\n")[0];
      expect(knowledge(v)).toBe(knowledge(buildPrompt(vote)));
      const injected = structuredClone(vote);
      Object.assign(injected.view, { votes: { private: "unsettled-ballot" }, otherMemory: "other-seat" });
      expect(preparePrompt(injected, m).text).toBe(v);
      const text = preparePrompt(card, m).text;
      expect(text).toContain(c.output.forcedSuccess(true));
      expect(text).not.toContain(c.decision.mission.fail);
    }
  }
});
it("differentiates only active policy overrides, with stable paths and frozen snapshots", () => {
  const catalog = structuredClone(builtins);
  const a = catalog.harnesses[0]!,
    b = catalog.harnesses[1]!;
  b.context = structuredClone(a.context);
  const e = {
    ...catalog.experiments[1]!,
    expectedDifferences: ["prompt.actionPolicies.MISSION_CARD.targetTokens"],
  };
  const policy = promptDefaults();
  policy.actionPolicies.MISSION_CARD.targetTokens = 1666;
  b.prompt = policy;
  expect(resolveExperiment(catalog, e).errors.length).toBeGreaterThan(0);
  a.prompt = { expression: "standard", contextStrategy: "action_aware" };
  b.prompt.contextStrategy = "action_aware";
  const result = resolveExperiment(catalog, e);
  expect(result.errors).toEqual([]);
  expect(result.diff.filter((d) => d.kind !== "display")).toEqual([
    { path: e.expectedDifferences[0], a: 1800, b: 1666, kind: "expected" },
  ]);
  expect(Object.isFrozen(result.snapshot.groupB!.harness.prompt!.actionPolicies!.MISSION_CARD)).toBe(true);
  expect(promptSchema.safeParse({ ...policy, privateText: "no" }).success).toBe(false);
});
