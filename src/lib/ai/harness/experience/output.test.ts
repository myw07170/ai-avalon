import { describe, expect, it } from "vitest";
import { savedGame } from "@/lib/active-game/test-helpers";
import { createRng, ROLE_TEAM, toSpectatorView } from "@/lib/game";
import { createMockAiClient } from "../../mock";
import { runGame } from "../../orchestrator";
import {
  emptyLibrary, enabled, parsePlanOutput, parseReviewOutput, planSchema, prepareCuration,
  preparePublicReview, prepareReview, reviewSchema, type LearningInput, type OutputIssue,
} from "./index";

const empty = { analysis: "private", proposals: [], feedback: [] };
const proposal = {
  title: "Compare votes", content: "Ask for the reason behind a changed vote.",
  situation: "", category: "GENERAL", tags: [], actions: ["SPEECH"],
};
const id = crypto.randomUUID();
const feedback = { id, verdict: "SUPPORTED", reason: "Public evidence" };
const parse = (raw: unknown, issues: OutputIssue[] = []) =>
  parseReviewOutput(raw, ["GENERAL", "GOOD", "MERLIN"], new Set([id]), {
    onReject: (issue) => issues.push(issue),
    isPrivate: (text) => text.includes("private"),
  });

describe("learning output contract", () => {
  it.each(["zh", "en"] as const)("provides valid %s examples and restricts the review to the seat", async (locale) => {
    const game = savedGame(42);
    const rng = createRng(game.rngState);
    const final = await runGame({ state: game.checkpoint.state, rng, client: createMockAiClient(rng) });
    const view = toSpectatorView(final);
    const input: LearningInput = { view, locale, library: emptyLibrary(), decisions: [] };
    for (const player of view.players) {
      const role = view.reveal!.roles[player.id]!;
      const { messages, parse } = prepareReview(input, player.id, enabled);
      const system = messages[0]!.content;
      expect(system).toContain('"category":' + JSON.stringify(["GENERAL", ROLE_TEAM[role], role]));
      expect(system).toContain('"feedback":[]');
      const example = JSON.parse(system.split("\n").find((line) => line.startsWith('{"analysis"'))!);
      expect(parse(example)).toEqual(reviewSchema.parse(example));
      expect(parse(empty)).toEqual(empty);
    }
    for (const messages of [prepareCuration(input, [], enabled, false), preparePublicReview(locale, {}, enabled)]) {
      const line = messages[0]!.content.split("\n").find((s) => s.startsWith('{"operations"'));
      expect(planSchema.parse(JSON.parse(line!)).operations[0]?.op).toBe("ADD");
    }
  });

  it("retains valid findings, reports safe paths and never forwards the rejected text", () => {
    const issues: OutputIssue[] = [];
    const result = parse({
      ...empty,
      feedback: [feedback, { ...feedback, id: crypto.randomUUID() }, { ...feedback, reason: "private" }],
      proposals: [{ ...proposal, tags: ["SECRET"] }, proposal, { ...proposal, category: "EVIL" }],
    }, issues);
    expect(result).toEqual({ ...empty, feedback: [feedback], proposals: [proposal] });
    expect(issues).toEqual([
      { code: "INVALID_SCOPE", path: "$.feedback[1].id" },
      { code: "PRIVACY", path: "$.feedback[2].reason" },
      { code: "INVALID_ENUM", path: "$.proposals[0].tags[0]" },
      { code: "INVALID_SCOPE", path: "$.proposals[2].category" },
    ]);
  });

  it.each([
    [{ actions: "VOTE" }, "INVALID_FORMAT", ".actions"],
    [{ tags: ["FIRST", "LATE"] }, "INVALID_FORMAT", ".tags"],
    [{ content: "Vote against player 3" }, "PRIVACY", ".content"],
    [{ situation: "private" }, "PRIVACY", ".situation"],
    [{ content: "a".repeat(321) }, "INVALID_FORMAT", ".content"],
    [{ secretField: "hidden" }, "INVALID_FORMAT", ""],
  ] as const)("fails when no supplied item survives (%j)", (bad, code, suffix) => {
    const issues: OutputIssue[] = [];
    expect(() => parse({ ...empty, proposals: [{ ...proposal, ...bad }] }, issues)).toThrow(code);
    expect(issues).toEqual([{ code, path: "$.proposals[0]" + suffix }]);
  });

  it("keeps top-level structure, required fields and item limits strict", () => {
    for (const raw of [{}, { ...empty, analysis: "" }, { ...empty, extra: 1 },
      { ...empty, feedback: null }, { ...empty, proposals: Array(4).fill(proposal) },
      { ...empty, feedback: Array(91).fill(feedback) }]) {
      expect(() => parse(raw)).toThrow("INVALID_FORMAT");
    }
  });

  it("rejects invalid curation operations as a whole and restricts public reviews to three additions", () => {
    const add = { op: "ADD", value: proposal, reason: "General evidence" };
    const parse = (...operations: unknown[]) => parsePlanOutput({ operations }, true, (s) => s.includes("private"));
    expect(parse(add)).toEqual({ operations: [add] });
    expect(() => parse(add, { ...add, reason: "private" })).toThrow("PRIVACY");
    expect(() => parse(add, { ...add, op: "SECRET" })).toThrow("INVALID_ENUM");
    expect(() => parse(add, { op: "REMOVE", id, reason: "Unsupported" })).toThrow("INVALID_SCOPE");
    expect(() => parse(add, add, add, add)).toThrow("INVALID_FORMAT");
  });
});
