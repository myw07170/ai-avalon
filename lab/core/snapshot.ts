import { z } from "zod";
import { ROLE_ORDER } from "@/lib/game";
import { aiDecisionKindSchema, AI_SCHEMAS } from "@/lib/ai/schema";
import { memoryUpdateSchema, playerBeliefSchema } from "@/lib/ai/harness/belief";
import { memoryContextSchema } from "@/lib/ai/harness/memory-context";
import { reflectionContextSchema } from "@/lib/ai/harness/reflection";
import { schemas } from "./presets";

const n = z.int().nonnegative(),
  id = n.max(9),
  ids = z.array(id),
  s = z.string(),
  b = z.boolean();
const mission = z.strictObject({ teamSize: n, failsRequired: n });
const round = { missionIndex: n, attempt: n };
const proposal = { ...round, leaderId: id, team: ids };
const role = z.enum(ROLE_ORDER);
const viewSchema = z.strictObject({
  selfId: id,
  selfRole: role,
  selfTeam: z.enum(["GOOD", "EVIL"]),
  reveal: z.null(),
  knowledge: z.array(
    z.discriminatedUnion("kind", [
      z.strictObject({ kind: z.literal("IS_EVIL"), playerId: id }),
      z.strictObject({ kind: z.literal("MERLIN_OR_MORGANA"), playerIds: z.tuple([id, id]) }),
    ]),
  ),
  phase: z.enum(["TEAM_BUILDING", "PROPOSAL_DISCUSSION", "TEAM_VOTE", "MISSION_EXECUTION", "ASSASSINATION"]),
  missionIndex: n,
  currentLeaderId: id,
  rejectCount: n,
  maxRejects: n,
  players: z.array(z.strictObject({ id, name: s, isHuman: b })),
  roleComposition: z.record(role, n),
  missionConfigs: z.array(mission),
  currentMission: mission,
  proposedTeam: ids.nullable(),
  proposalHistory: z.array(
    z.strictObject({ ...proposal, votes: z.record(s.regex(/^\d+$/), b), approved: b, forced: b }),
  ),
  missionHistory: z.array(z.strictObject({ ...proposal, failCount: n, succeeded: b })),
  speeches: z.array(
    z.strictObject({
      ...round,
      seq: n,
      playerId: id,
      phase: z.enum(["TEAM_BUILDING", "PROPOSAL_DISCUSSION"]),
      content: s,
    }),
  ),
  goodScore: n,
  evilScore: n,
  awaitingPlayerIds: ids,
  speakingOrder: ids,
  progress: z.strictObject({ submitted: n, required: n }),
  selfSubmitted: b,
});
export const actionSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("PROPOSE_TEAM"), playerId: id, team: ids, statement: s }),
  z.strictObject({ type: z.literal("SPEAK"), playerId: id, content: s }),
  z.strictObject({ type: z.literal("CAST_VOTE"), playerId: id, approve: b }),
  z.strictObject({ type: z.literal("CAST_MISSION_CARD"), playerId: id, success: b }),
  z.strictObject({ type: z.literal("ASSASSINATE"), playerId: id, targetId: id }),
]);
const persona = z.strictObject({
  name: s,
  traits: z.array(s),
  speechStyle: s,
  avatar: s.optional(),
  mind: z
    .strictObject({
      reasoningStyle: s,
      speechLengthHabit: s,
      pressureStyle: s,
      mistakePattern: s,
    })
    .optional(),
});
const state = z.strictObject({
  beliefs: z.strictObject({
    playerBeliefs: z.array(playerBeliefSchema),
    currentStrategy: s.optional(),
    openQuestions: z.array(s).optional(),
    roleNotes: z.array(s).optional(),
  }),
  recent: z.array(s),
  reflection: reflectionContextSchema.optional(),
});
const modules = z.enum([
  "rules",
  "setup",
  "identity",
  "knowledge",
  "persona",
  "situation",
  "facts",
  "speeches",
  "perspective",
  "memory",
  "reflection",
  "experience",
  "decision",
  "output",
]);
const payload = z.union([
  AI_SCHEMAS.TEAM_PROPOSAL,
  AI_SCHEMAS.SPEECH,
  AI_SCHEMAS.VOTE,
  AI_SCHEMAS.MISSION_CARD,
  AI_SCHEMAS.ASSASSINATION,
]);
export const lifecycle = z.enum(["started", "prepared", "committed", "discarded", "failed", "interrupted"]);
export const snapshotSchema = z.strictObject({
  schemaVersion: z.literal(1),
  decisionId: s,
  gameAttemptId: s,
  playerId: id,
  kind: aiDecisionKindSchema,
  startedAt: s,
  batchIndex: n.nullable(),
  proposalAttempt: n.nullable(),
  status: lifecycle,
  redacted: b,
  observation: z
    .strictObject({
      view: viewSchema,
      legalActions: z.array(actionSchema).nonempty(),
      persona: persona.nullable(),
      locale: z.enum(["zh", "en"]),
    })
    .nullable(),
  config: z.strictObject({
    model: schemas.models,
    harness: schemas.harnesses,
    execution: z.enum(["mock", "remote", "auto"]),
  }),
  privateState: z
    .strictObject({
      before: state,
      context: memoryContextSchema.nullable(),
      after: state.nullable(),
      applied: memoryUpdateSchema.nullable(),
      changedPlayers: ids,
    })
    .nullable(),
  prompt: z
    .strictObject({
      text: s,
      parts: z.record(modules, s.nullable()),
      simulated: b,
      verbatim: z.array(n),
      visible: z.array(n),
      reviewable: b,
    })
    .nullable(),
  requests: z.array(z.strictObject({ attemptIndex: n, feedback: z.array(s), output: payload.nullable() })),
  response: z
    .strictObject({ payload, proposed: memoryUpdateSchema.nullable(), invalidUpdate: b, fallback: b })
    .nullable(),
  experience: z
    .strictObject({ eligible: z.array(s), injected: z.array(s), used: z.array(s), invalid: b })
    .nullable(),
});
export type DecisionSnapshotV1 = z.infer<typeof snapshotSchema>;
export type SeatMemory = z.infer<typeof state>;

// Free text is never a channel for provider-only reasoning, credentials or HTTP diagnostics.
export function forbidden(value: unknown) {
  return /<\/?(?:think|thinking|reasoning)(?:\s|>)|reasoning_content|chain_of_thought|\b(?:authorization|proxy-authorization|(?:lab_)?\w*base_url|x-api-key)\b[\\"]*\s*[:=]|\bBearer\s+\S+|\bsk-[\w-]{10,}|\b[\w]*api[_ -]?key[\\"]*\s*[:=]/i.test(
    JSON.stringify(value),
  );
}
