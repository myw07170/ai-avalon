import { createHash } from "node:crypto";
import { deflateRawSync, inflateRawSync } from "node:zlib";
import type { Database } from "./database";
import { snapshotSchema, forbidden, type DecisionSnapshotV1 } from "../core/snapshot";
import { scenarios } from "../core/archive";
import { InvalidConfig } from "../core/resolve";

export const compress = (v: unknown) => deflateRawSync(JSON.stringify(v), { level: 3 });
export const decompress = (b: Uint8Array) => JSON.parse(inflateRawSync(b).toString()) as unknown;
export const digest = (v: unknown) => createHash("sha256").update(JSON.stringify(v)).digest("hex");
function blob(db: Database, value: unknown) {
  if (value == null) return null;
  const hash = digest(value);
  if (!db.one("SELECT 1 FROM trace_blobs WHERE hash=?", hash))
    db.write("INSERT INTO trace_blobs VALUES(?,?)", hash, compress(value));
  return hash;
}
export function persistSnapshot(db: Database, runId: string, gameId: string, trace: DecisionSnapshotV1) {
  const { observation, privateState, prompt, config, status, ...rest } = trace;
  db.write(
    `INSERT INTO decision_snapshots VALUES(?,?,?,?,?,?,?,?,?,?,?,?)
 ON CONFLICT(runId,gameId,attempt,decisionId) DO UPDATE SET status=excluded.status,privateState=excluded.privateState,
 prompt=excluded.prompt,data=excluded.data,capabilities=excluded.capabilities WHERE decision_snapshots.status IN ('started','prepared')`,
    runId,
    gameId,
    trace.gameAttemptId,
    trace.decisionId,
    status,
    trace.playerId,
    blob(db, observation),
    blob(db, privateState),
    blob(db, prompt),
    blob(db, config),
    JSON.stringify(rest),
    JSON.stringify(scenarios(trace)),
  );
}
export function collectBlobs(db: Database) {
  db.write(`DELETE FROM trace_blobs WHERE hash NOT IN (
 SELECT observation FROM decision_snapshots WHERE observation IS NOT NULL UNION SELECT privateState FROM decision_snapshots WHERE privateState IS NOT NULL
 UNION SELECT prompt FROM decision_snapshots WHERE prompt IS NOT NULL UNION SELECT config FROM decision_snapshots)`);
}
export function loadSnapshot(
  db: Database,
  runId: string,
  gameId: string,
  attempt: string,
  decisionId: string,
) {
  const row = db.one<{
    data: string;
    status: string;
    observation: string;
    privateState: string;
    prompt: string;
    config: string;
    playerId: number;
  }>(
    "SELECT * FROM decision_snapshots WHERE runId=? AND gameId=? AND attempt=? AND decisionId=?",
    runId,
    gameId,
    attempt,
    decisionId,
  );
  if (!row) return null;
  const read = (key: string) => {
    if (!key) return null;
    const value = decompress(
      db.one<{ data: Uint8Array }>("SELECT data FROM trace_blobs WHERE hash=?", key)!.data,
    );
    if (digest(value) !== key) throw new InvalidConfig("Corrupt snapshot.");
    return value;
  };
  const trace = snapshotSchema.parse({
    ...JSON.parse(row.data),
    status: row.status,
    observation: read(row.observation),
    privateState: read(row.privateState),
    prompt: read(row.prompt),
    config: read(row.config),
  });
  if (
    forbidden(trace) ||
    trace.decisionId !== decisionId ||
    trace.gameAttemptId !== attempt ||
    trace.playerId !== row.playerId ||
    (trace.observation && trace.observation.view.selfId !== trace.playerId)
  )
    throw new InvalidConfig("Invalid snapshot.");
  return trace;
}
