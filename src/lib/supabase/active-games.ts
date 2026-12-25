import { isDeepStrictEqual } from "node:util";
import { command } from "./experience";
import { selectExperience } from "../ai/harness/experience/selection";
import { snapshotSchema } from "../ai/harness/experience/model";
import type { AiDecisionHttpRequest } from "../ai/schema";
import { resolveProductionHarnesses } from "../ai/harness/production";
import { decisionKindOf } from "../ai/orchestrator";
import { getLegalActions } from "../game/legal";
import { z } from "zod";
import { consumeWatchaCredit, readWatchaConfig, WatchaError } from "@/lib/credits/watcha";
import { parseActiveGameSnapshot, summarizeActiveGame, type ActiveGameEnvelope } from "@/lib/active-game/snapshot";
import { createSavedReviewSnapshot } from "@/lib/reviews";
import { projectReflection } from "@/lib/reflection-review";
import { toPlayerView, toSpectatorView } from "@/lib/game";
import { createSupabaseAdminClient } from "./route";
import { readMaxAiCallsPerGame } from "./quota";

export class ActiveGameError extends Error {
  constructor(readonly code: string, readonly status = 409, readonly retryAfter?: number) { super(code); }
}
export const handleSchema = z.object({ gameId: z.string().uuid(), writerId: z.string().uuid(), epoch: z.number().int().positive(), revision: z.number().int().nonnegative() });

type ServerEnvelope = ActiveGameEnvelope & { occupied: boolean; chargePending?: true };
type ChargeClaim = { claimId: string; idempotencyKey: string } | { retryAfter: number };

async function databaseCommand<T>(userId: string, operation: string, payload: unknown): Promise<T | null> {
  const { data, error } = await createSupabaseAdminClient().rpc("active_game_command", { p_user_id: userId, p_operation: operation, p_payload: payload });
  if (error) {
    const known = ["GAME_EXISTS", "GAME_GONE", "GAME_OCCUPIED", "GAME_CONFLICT", "WATCHA_PENDING", "NO_GAME_CREDITS", "AI_CALL_LIMIT_REACHED", "GAME_SESSION_CLOSED", "GAME_SESSION_NOT_FOUND"];
    const code = known.find(c => error.message.includes(c));
    if (code) throw new ActiveGameError(code, code === "GAME_GONE" ? 404 : code === "NO_GAME_CREDITS" ? 402 : code === "AI_CALL_LIMIT_REACHED" ? 429 : 409);
    console.error("[active-game] database operation failed", operation, error.code);
    throw new ActiveGameError("SAVE_UNAVAILABLE", 503);
  }
  return data;
}

export function activeGameCommand(userId: string, operation: string, payload: unknown = {}) {
  return databaseCommand<ServerEnvelope>(userId, operation, payload);
}

async function completePaidStart(userId: string, gameId: string, writerId: string): Promise<ServerEnvelope | null> {
  const config = readWatchaConfig();
  if (config.status !== "ready") throw new ActiveGameError("WATCHA_PENDING", 503);

  const claim = await databaseCommand<ChargeClaim>(userId, "watcha_claim", { gameId, entitlementId: config.entitlementId });
  if (!claim) return null;
  if ("retryAfter" in claim) throw new ActiveGameError("WATCHA_PENDING", 503, claim.retryAfter);

  let result: Awaited<ReturnType<typeof consumeWatchaCredit>>;
  try {
    result = await consumeWatchaCredit(config, userId, claim.idempotencyKey);
  } catch (error) {
    const retryAfter = error instanceof WatchaError ? error.retryAfter : undefined;
    if (retryAfter !== undefined) {
      await databaseCommand(userId, "watcha_defer", { gameId, claimId: claim.claimId, retryAfter }).catch(() => null);
    }
    throw new ActiveGameError("WATCHA_PENDING", 503, retryAfter);
  }

  const envelope = await activeGameCommand(userId, "watcha_settle", { gameId, writerId, claimId: claim.claimId, result }).catch(() => {
    throw new ActiveGameError("WATCHA_PENDING", 503);
  });
  if (result === "insufficient") throw new ActiveGameError("NO_GAME_CREDITS", 402);
  if (!envelope?.snapshot.gameSessionId) throw new ActiveGameError("WATCHA_PENDING", 503);
  return envelope;
}

export async function startActiveGame(userId: string, raw: unknown) {
  const input = z.object({ snapshot: z.unknown(), writerId: z.string().uuid() }).parse(raw);
  const snapshot = parseActiveGameSnapshot(input.snapshot);
  if (snapshot.checkpoint.state.phase !== "SETUP" || snapshot.checkpoint.batch || snapshot.decisions.length || snapshot.gameSessionId) throw new ActiveGameError("INVALID_SAVE", 400);
  if (snapshot.checkpoint.experience && !isDeepStrictEqual(snapshot.checkpoint.experience.configs,
    resolveProductionHarnesses(snapshot.checkpoint.state.players.length).map(c=>c.experience))) throw new ActiveGameError("INVALID_SAVE",400);
  const config = readWatchaConfig();
  const payload = { ...input, snapshot, aiCallLimit: readMaxAiCallsPerGame(), ...(config.status === "ready" && { watchaEntitlementId: config.entitlementId }) };
  let envelope;
  try {
    envelope = await activeGameCommand(userId, "start", payload);
  } catch (error) {
    if (config.status === "unavailable" && error instanceof ActiveGameError && error.code === "NO_GAME_CREDITS") {
      throw new ActiveGameError("WATCHA_UNAVAILABLE", 503);
    }
    throw error;
  }
  if (!envelope?.chargePending) return envelope;
  return await completePaidStart(userId, snapshot.gameId, input.writerId) ?? await activeGameCommand(userId, "start", payload);
}

export async function activeSummary(userId: string) {
  const envelope = await activeGameCommand(userId, "read");
  if (!envelope) return null;
  try {
    return { ...summarizeActiveGame(parseActiveGameSnapshot(envelope.snapshot), envelope.occupied), ...(envelope.chargePending && { chargePending: true as const }) };
  }
  catch {
    return { gameId: envelope.handle.gameId, compatible: false, occupied: envelope.occupied, ...(envelope.chargePending && { chargePending: true as const }) };
  }
}

export async function resumeActiveGame(userId: string, raw: unknown) {
  const input = z.object({ gameId: z.string().uuid(), writerId: z.string().uuid(), takeover: z.boolean().default(false), backup: z.object({ snapshot: z.unknown(), handle: handleSchema }).optional() }).parse(raw);
  if (input.backup) input.backup.snapshot = parseActiveGameSnapshot(input.backup.snapshot);
  let envelope = await activeGameCommand(userId, "resume", input);
  if (envelope?.chargePending) {
    envelope = await completePaidStart(userId, input.gameId, input.writerId) ?? await activeGameCommand(userId, "resume", input);
  }
  if (!envelope) throw new ActiveGameError("GAME_GONE", 404);
  envelope.snapshot = parseActiveGameSnapshot(envelope.snapshot);
  return envelope;
}

export async function saveActiveGame(userId: string, raw: unknown) {
  const input = z.object({ handle: handleSchema, snapshot: z.unknown() }).parse(raw);
  const snapshot = parseActiveGameSnapshot(input.snapshot);
  return activeGameCommand(userId, "save", { ...input.handle, snapshot });
}

export async function finishActiveGame(userId: string, raw: unknown) {
  const handle = handleSchema.parse(raw);
  const current = await activeGameCommand(userId, "read");
  if (!current || current.handle.gameId !== handle.gameId) {
    // Only a previously completed request is accepted by this idempotent RPC path.
    return activeGameCommand(userId, "finish", handle);
  }
  const envelope = await activeGameCommand(userId, "verify", handle);
  if (!envelope) throw new ActiveGameError("GAME_GONE", 404);
  const snapshot = parseActiveGameSnapshot(envelope.snapshot);
  const state = snapshot.checkpoint.state;
  const view = snapshot.humanSeat === null ? toSpectatorView(state) : toPlayerView(state, snapshot.humanSeat);
  const review = createSavedReviewSnapshot({ view, decisions: snapshot.decisions, avatarSeed: snapshot.avatarSeed,
    reflection: projectReflection(view, snapshot.decisions, snapshot.checkpoint.memory) });
  if (!review) throw new ActiveGameError("INVALID_SAVE", 400);
  const result=await databaseCommand<{learningId?:string;learningUnavailable?:boolean}>(userId,"finish",{...handle,review});
  if(result?.learningId && !snapshot.model){
    try { (await import("./learning")).schedule(userId,result.learningId); }
    catch { /* The durable job remains runnable by Cron. */ }
  }
  return result;
}

/** Active sessions require the current writer even if an old client omits the header. */
export async function verifyActiveGameRequest(userId: string, sessionId: string, header: string | null) {
  const envelope = await activeGameCommand(userId, "read");
  if (!envelope || envelope.snapshot.gameSessionId !== sessionId) return;
  let handle;
  try { handle = handleSchema.parse(JSON.parse(header ?? "null")); }
  catch { throw new ActiveGameError("GAME_CONFLICT"); }
  if (handle.gameId !== envelope.handle.gameId) throw new ActiveGameError("GAME_CONFLICT");
  await activeGameCommand(userId, "verify", handle);
}

/** Old review URLs cannot bypass the lease or leave an active save behind. */
export async function finishActiveGameFromReviewRequest(userId: string, sessionId: string, header: string | null): Promise<boolean> {
  const envelope = await activeGameCommand(userId, "read");
  if (!envelope || envelope.snapshot.gameSessionId !== sessionId) return false;
  await verifyActiveGameRequest(userId, sessionId, header);
  await finishActiveGame(userId, JSON.parse(header!));
  return true;
}

/** Lease verification and quota consumption share the same account transaction. */
export async function authorizeActiveGameAiCall(userId: string, sessionId: string, header: string | null, source: "user" | "platform", req?: AiDecisionHttpRequest): Promise<boolean> {
  const envelope = await activeGameCommand(userId, "read");
  if (!envelope || envelope.snapshot.gameSessionId !== sessionId) return false;
  let handle;
  try { handle = handleSchema.parse(JSON.parse(header ?? "null")); }
  catch { throw new ActiveGameError("GAME_CONFLICT"); }
  if (handle.gameId !== envelope.handle.gameId) throw new ActiveGameError("GAME_CONFLICT");
  const saved=envelope.snapshot;
  if (saved.checkpoint.experience) {
    const batch=saved.checkpoint.batch, seat=req?.view.selfId;
    if(!req || !batch || seat===undefined || !batch.seats.includes(seat) || seat===saved.humanSeat ||
      batch.turns[batch.seats.indexOf(seat)] || saved.locale!==req.locale) throw new ActiveGameError("GAME_CONFLICT");
    if(req.userLlmConfig){
      const {apiKey: _key,...settings}=req.userLlmConfig;
      if(!isDeepStrictEqual(settings,saved.model)) throw new ActiveGameError("GAME_CONFLICT");
    }
    const view=toPlayerView(batch.base,seat), legal=getLegalActions(batch.base,seat);
    const cfg=saved.checkpoint.experience.configs[seat]!;
    if(!legal[0] || decisionKindOf(legal[0])!==req.kind || !isDeepStrictEqual(view,req.view) ||
      !isDeepStrictEqual(legal,req.legalActions)) throw new ActiveGameError("GAME_CONFLICT");
    const frozen=snapshotSchema.parse(await command(userId,"frozen",{gameId:saved.gameId,role:view.selfRole,team:view.selfTeam}));
    const {items}=selectExperience(frozen,view,req.kind,cfg,saved.locale);
    if(!isDeepStrictEqual(req.experience??[],items) || (cfg.use && !isDeepStrictEqual(req.harness?.experience,cfg)))
      throw new ActiveGameError("GAME_CONFLICT");
  } else if(req?.experience) throw new ActiveGameError("GAME_CONFLICT");
  await activeGameCommand(userId, "authorize_ai", { ...handle, sessionId, source });
  return true;
}
