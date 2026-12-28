import { z } from "zod";
import { gameSchema, decisionSchema, runSchema } from "./research";
import { snapshotSchema, actionSchema, type DecisionSnapshotV1 } from "./snapshot";

const number = z.int().nonnegative(),
  playerId = number,
  team = z.array(number),
  s = z.string();
export const event = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal("GAME_STARTED"), playerCount: number }),
  z.object({ kind: z.literal("LEADER_CHANGED"), leaderId: number, missionIndex: number }),
  z.object({ kind: z.literal("TEAM_PROPOSED"), leaderId: number, team, attempt: number }),
  z.object({ kind: z.literal("SPEECH"), seq: number, playerId }),
  z.object({
    kind: z.literal("VOTE_RESOLVED"),
    approved: z.boolean(),
    votes: z.record(z.string().regex(/^\d+$/), z.boolean()),
    rejectCount: number,
  }),
  z.object({
    kind: z.literal("MISSION_RESOLVED"),
    missionIndex: number,
    succeeded: z.boolean(),
    failCount: number,
  }),
  z.object({ kind: z.literal("ASSASSINATION"), assassinId: number, targetId: number, hit: z.boolean() }),
  z.object({ kind: z.literal("GAME_OVER"), winner: z.string(), reason: z.string() }),
]);

const mission = z.strictObject({
  missionIndex: number,
  attempt: number,
  leaderId: number,
  team,
  failCount: number,
  succeeded: z.boolean(),
});
const result = z.strictObject({
  winner: z.enum(["GOOD", "EVIL"]).nullable(),
  winReason: z.enum(["THREE_MISSIONS", "ASSASSINATION_HIT", "ASSASSINATION_MISS", "REJECT_LIMIT"]).nullable(),
  missionHistory: z.array(mission),
});
export const gameArchiveSchema = z.strictObject({
  schemaVersion: z.literal(1),
  archiveId: s.regex(/^[a-f0-9]{64}$/),
  source: z.strictObject({
    runId: z.uuid(),
    experimentId: s,
    gameId: s.regex(/^game-\d+-[12]$/),
    gameAttemptId: s.nullable(),
    gitCommit: s.nullable(),
    dirty: z.boolean().nullable(),
    build: s.nullable(),
    rng: s.nullable(),
    schemaVersion: number,
    snapshot: runSchema.shape.snapshot.extend({ schemaVersion: z.literal(1) }),
  }),
  groundTruth: gameSchema.pick({ players: true, seats: true, assassination: true }).strict(),
  review: z.strictObject({
    game: gameSchema
      .omit({
        players: true,
        seats: true,
        assassination: true,
        legalAssassinationTargets: true,
        rngState: true,
      })
      .strict(),
    selected: z
      .strictObject({
        gameAttemptId: s,
        runId: s,
        gameId: s,
        attemptIndex: number.nullable(),
        startedAt: s,
        finishedAt: s.nullable(),
        status: z.literal("completed"),
        errorCategory: s.nullable(),
        result: result.nullable(),
      })
      .nullable(),
    timeline: z.array(z.strictObject({ position: number, event, content: s.nullable() })),
    decisions: z.array(decisionSchema.extend({ committedAction: actionSchema.nullable() }).strict()),
  }),
});
export type GameArchiveV1 = z.infer<typeof gameArchiveSchema>;
export const annotationSchema = z.strictObject({
  favorite: z.boolean(),
  note: s.max(8000),
  tags: z.array(s.trim().min(1).max(80)).max(100),
});
export const packageSchema = z.strictObject({
  format: z.literal("avalon-game-v1"),
  scope: z.enum(["review", "detailed"]),
  archive: gameArchiveSchema,
  snapshots: z.array(snapshotSchema),
  annotations: annotationSchema,
  checksum: s,
});
export type ArchivePackage = z.infer<typeof packageSchema>;
export type LearningSource = {
  archiveId: string;
  runId: string;
  gameId: string;
  gameAttemptId: string | null;
  decisionId?: string;
  playerId?: number;
  mode: "public" | "private";
  status: "not_started" | "pending" | "completed" | "failed";
};
export const capabilitiesSchema = z.strictObject({
  schemaVersion: z.literal(1),
  publicReview: z.boolean(),
  total: number,
  privateReview: number,
  contextReplay: number,
  promptReplay: number,
  harnessComparison: number,
  publicLearning: z.boolean(),
  privateLearning: number,
  reasons: z.array(s),
});
export type GameCapabilitiesV1 = z.infer<typeof capabilitiesSchema>;
export function scenarios(t: DecisionSnapshotV1 | null) {
  const context = !!t?.observation && t.status === "committed" && !t.redacted;
  const memory = context && !!t?.privateState?.after && t.config.harness.memory.strategy !== "none";
  return {
    contextReplay: context,
    promptReplay: context && !!t?.prompt,
    harnessComparison: context && !!t?.observation?.persona && !!t.privateState,
    privateReview: memory,
    privateLearning: memory && !!t?.response && !t.response.fallback,
  };
}
