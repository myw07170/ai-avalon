import { DatabaseSync, type SQLInputValue, type StatementSync } from "node:sqlite";
import { lstatSync } from "node:fs";
import { join } from "node:path";
import { checkDir } from "./store";
import { InvalidConfig } from "../core/resolve";

export const schemaV1 = `
CREATE TABLE experiments (experimentId TEXT PRIMARY KEY, name TEXT, createdAt TEXT, source TEXT);
CREATE TABLE runs (
  runId TEXT PRIMARY KEY, experimentId TEXT REFERENCES experiments, snapshot TEXT NOT NULL,
  gitCommit TEXT, dirty INTEGER, build TEXT, schemaVersion INTEGER, rng TEXT, sourceId TEXT REFERENCES runs,
  name TEXT, executionMode TEXT, experimentMode TEXT, models TEXT, gameCount INTEGER, pairCount INTEGER,
  concurrency INTEGER, maxApiCalls INTEGER, reserved INTEGER DEFAULT 0,
  status TEXT, reason TEXT, createdAt TEXT, startedAt TEXT, finishedAt TEXT, elapsedMs INTEGER DEFAULT 0
);
CREATE TABLE submissions (token TEXT PRIMARY KEY, operation TEXT, sourceId TEXT, runId TEXT REFERENCES runs);
CREATE TABLE pairs (
  runId TEXT REFERENCES runs, pairId TEXT, seed INTEGER, gameIds TEXT, groupAssignments TEXT,
  status TEXT, reason TEXT, PRIMARY KEY(runId,pairId)
);
CREATE TABLE games (
  runId TEXT REFERENCES runs, gameId TEXT, pairId TEXT, seed INTEGER, status TEXT,
  opening TEXT, good TEXT, evil TEXT, startedAt TEXT, finishedAt TEXT, failureReason TEXT,
  cancelledByUser INTEGER DEFAULT 0, winner TEXT, winReason TEXT, missionResults TEXT,
  assassination TEXT, legalAssassinationTargets TEXT, PRIMARY KEY(runId,gameId),
  FOREIGN KEY(runId,pairId) REFERENCES pairs
);
CREATE INDEX games_status ON games(runId,status);
CREATE INDEX games_pair ON games(runId,pairId);
CREATE TABLE players (
  runId TEXT, gameId TEXT, playerId INTEGER, seat INTEGER, role TEXT, faction TEXT, personaId TEXT,
  groupId TEXT, harnessPresetId TEXT, modelPresetId TEXT, PRIMARY KEY(runId,gameId,playerId),
  FOREIGN KEY(runId,gameId) REFERENCES games
);
CREATE TABLE game_attempts (
  gameAttemptId TEXT PRIMARY KEY, runId TEXT, gameId TEXT, status TEXT, startedAt TEXT,
  finishedAt TEXT, errorCategory TEXT, FOREIGN KEY(runId,gameId) REFERENCES games
);
CREATE INDEX attempts_run ON game_attempts(runId,gameId);
CREATE TABLE decisions (
  decisionId TEXT PRIMARY KEY, gameAttemptId TEXT REFERENCES game_attempts, playerId INTEGER, kind TEXT,
  status TEXT, commitIndex INTEGER, data TEXT, UNIQUE(gameAttemptId,commitIndex)
);
CREATE TABLE llm_calls (
  callId TEXT PRIMARY KEY, runId TEXT REFERENCES runs, decisionId TEXT REFERENCES decisions,
  attemptIndex INTEGER, providerProfileId TEXT, requestedModel TEXT, actualModel TEXT,
  startedAt TEXT, finishedAt TEXT, latencyMs REAL, status TEXT, errorCategory TEXT,
  inputTokens INTEGER, outputTokens INTEGER, totalTokens INTEGER, totalDerived INTEGER,
  uncertain INTEGER DEFAULT 0, UNIQUE(decisionId,attemptIndex)
);
CREATE INDEX calls_run ON llm_calls(runId);
CREATE TABLE game_events (
  gameAttemptId TEXT REFERENCES game_attempts, position INTEGER, event TEXT, PRIMARY KEY(gameAttemptId,position)
);
CREATE TABLE run_events (id INTEGER PRIMARY KEY, runId TEXT REFERENCES runs, time TEXT, message TEXT);
CREATE INDEX events_run ON run_events(runId,id);
CREATE TABLE run_summaries (runId TEXT PRIMARY KEY REFERENCES runs, data TEXT);
PRAGMA user_version=1;`;

export const schemaV2 = `
ALTER TABLE run_events ADD COLUMN status TEXT;
ALTER TABLE run_events ADD COLUMN reason TEXT;
CREATE TABLE run_segments (
  segmentId INTEGER PRIMARY KEY, runId TEXT NOT NULL REFERENCES runs,
  startedAt TEXT NOT NULL, baseMs INTEGER NOT NULL, endedAt TEXT, elapsedMs INTEGER, status TEXT, reason TEXT
);
CREATE UNIQUE INDEX segment_active ON run_segments(runId) WHERE status IS NULL;
CREATE INDEX segments_run ON run_segments(runId,segmentId);
ALTER TABLE pairs ADD COLUMN openingValid INTEGER;
ALTER TABLE game_attempts ADD COLUMN attemptIndex INTEGER;
ALTER TABLE game_attempts ADD COLUMN result TEXT;
ALTER TABLE llm_calls ADD COLUMN usageComplete INTEGER;
CREATE TABLE harness_observations (
  decisionId TEXT PRIMARY KEY REFERENCES decisions, history TEXT, memory TEXT, experience TEXT
);
CREATE INDEX runs_status ON runs(status);
CREATE INDEX runs_experiment ON runs(experimentId,createdAt);
CREATE INDEX games_order ON games(runId,seed,gameId);
CREATE INDEX pairs_status ON pairs(runId,status);
CREATE UNIQUE INDEX attempts_order ON game_attempts(runId,gameId,attemptIndex);
-- These keys are exact existing relationships. They allow a rowid range scan within one run.
ALTER TABLE decisions ADD COLUMN ownerRunId TEXT REFERENCES runs;
ALTER TABLE game_events ADD COLUMN ownerRunId TEXT REFERENCES runs;
UPDATE decisions SET ownerRunId=(SELECT runId FROM game_attempts a WHERE a.gameAttemptId=decisions.gameAttemptId);
UPDATE game_events SET ownerRunId=(SELECT runId FROM game_attempts a WHERE a.gameAttemptId=game_events.gameAttemptId);
CREATE INDEX decisions_run ON decisions(ownerRunId);
CREATE INDEX game_events_run ON game_events(ownerRunId);
CREATE INDEX attempts_pages ON game_attempts(runId);
CREATE INDEX games_pages ON games(runId);
CREATE INDEX pairs_pages ON pairs(runId);
CREATE INDEX decisions_status ON decisions(gameAttemptId,status);
CREATE INDEX calls_time ON llm_calls(startedAt,runId);
CREATE INDEX calls_group ON llm_calls(runId,providerProfileId,requestedModel,startedAt);
PRAGMA user_version=2;`;
export const schemaV3 = `
ALTER TABLE llm_calls ADD COLUMN parseStatus TEXT;
CREATE TABLE evaluations (
  runId TEXT PRIMARY KEY REFERENCES runs, revision INTEGER NOT NULL, version TEXT NOT NULL,
  status TEXT NOT NULL, data TEXT, error TEXT
);
CREATE TABLE evaluation_pairs (
  runId TEXT REFERENCES evaluations ON DELETE CASCADE, seed INTEGER NOT NULL, data TEXT NOT NULL,
  PRIMARY KEY(runId,seed)
);
CREATE TABLE exports (exportId TEXT PRIMARY KEY, status TEXT NOT NULL, data TEXT NOT NULL);
CREATE INDEX decisions_attempt ON decisions(gameAttemptId);
PRAGMA user_version=3;`;
export const schemaV4 = `
-- Preserve the pre-profiler result before Research rebuilds its versioned cache.
CREATE TABLE evaluations_v3 AS SELECT * FROM evaluations WHERE status='ready';
CREATE TABLE evaluation_pairs_v3 AS SELECT * FROM evaluation_pairs WHERE runId IN (SELECT runId FROM evaluations_v3);
ALTER TABLE harness_observations ADD COLUMN profile TEXT;
ALTER TABLE llm_calls ADD COLUMN cachedTokens INTEGER;
ALTER TABLE llm_calls ADD COLUMN reasoningTokens INTEGER;
ALTER TABLE llm_calls ADD COLUMN estimatedInput INTEGER;
ALTER TABLE llm_calls ADD COLUMN retryTokens INTEGER;
PRAGMA user_version=4;`;
export const schemaV7 = `
CREATE TABLE experience_libraries(id TEXT PRIMARY KEY, name TEXT, description TEXT, updated TEXT, data BLOB);
CREATE TABLE experience_history(library TEXT, revision INTEGER, time TEXT, reason TEXT, data BLOB, PRIMARY KEY(library,revision));
CREATE TABLE experience_snapshots(id TEXT PRIMARY KEY,library TEXT, name TEXT, created TEXT, hash TEXT, data BLOB);
CREATE INDEX experience_origin ON experience_snapshots(library,hash);
CREATE TABLE learning_jobs(id TEXT PRIMARY KEY, fingerprint TEXT, created TEXT, status TEXT, target TEXT, config BLOB);
CREATE TABLE learning_sources(job TEXT REFERENCES learning_jobs, archive TEXT, PRIMARY KEY(job,archive));
CREATE INDEX learning_by_archive ON learning_sources(archive);
CREATE TABLE learning_steps(job TEXT REFERENCES learning_jobs, seq INTEGER, status TEXT, error TEXT, result TEXT, PRIMARY KEY(job,seq));
CREATE TABLE learning_calls(id TEXT PRIMARY KEY,job TEXT,seq INTEGER,time TEXT,status TEXT,inputReserve INTEGER,outputReserve INTEGER,input INTEGER,output INTEGER,elapsed INTEGER);
CREATE INDEX learning_by_job ON learning_calls(job,seq);
CREATE TABLE learning_candidates(id TEXT PRIMARY KEY,job TEXT,seq INTEGER,status TEXT,data TEXT,reason TEXT);
CREATE INDEX candidates_by_job ON learning_candidates(job,seq);
CREATE TABLE learning_submissions(token TEXT PRIMARY KEY,job TEXT);
CREATE TABLE experience_uses(id TEXT PRIMARY KEY,run TEXT, snapshot TEXT, data TEXT);
CREATE INDEX experience_by_run ON experience_uses(run);
`;
export const migrations = [schemaV1,schemaV2,schemaV3,schemaV4,`
CREATE TABLE game_library (
 archiveId TEXT PRIMARY KEY,runId TEXT NOT NULL,gameId TEXT NOT NULL,gameAttemptId TEXT,seed INTEGER,
 experimentId TEXT,name TEXT,mode TEXT,execution TEXT,level TEXT,finishedAt TEXT,playerCount INTEGER,
 locale TEXT,roles TEXT,models TEXT,harnesses TEXT,winner TEXT,reason TEXT,rounds INTEGER,decisions INTEGER,
 calls INTEGER,tokens INTEGER,known INTEGER,estimated INTEGER,duration INTEGER,source INTEGER NOT NULL,
 UNIQUE(runId,gameId)
);
CREATE INDEX library_date ON game_library(finishedAt DESC,archiveId);
CREATE INDEX library_experiment ON game_library(experimentId,execution);
CREATE TABLE game_archives(archiveId TEXT PRIMARY KEY REFERENCES game_library ON DELETE CASCADE, data BLOB NOT NULL);
CREATE TABLE library_exclusions(archiveId TEXT PRIMARY KEY REFERENCES game_library ON DELETE CASCADE);
CREATE TABLE game_annotations(archiveId TEXT PRIMARY KEY REFERENCES game_library ON DELETE CASCADE,
 favorite INTEGER NOT NULL DEFAULT 0, note TEXT NOT NULL DEFAULT '');
CREATE TABLE game_tags(archiveId TEXT REFERENCES game_library ON DELETE CASCADE,tag TEXT,PRIMARY KEY(archiveId,tag));
CREATE INDEX library_tag ON game_tags(tag);
CREATE TABLE trace_blobs(hash TEXT PRIMARY KEY,data BLOB NOT NULL);
CREATE TABLE decision_snapshots(runId TEXT,gameId TEXT,attempt TEXT,decisionId TEXT,status TEXT,playerId INTEGER,
 observation TEXT REFERENCES trace_blobs,privateState TEXT REFERENCES trace_blobs,prompt TEXT REFERENCES trace_blobs,
 config TEXT REFERENCES trace_blobs,data TEXT,capabilities TEXT,PRIMARY KEY(runId,gameId,attempt,decisionId));
CREATE TABLE export_runs(exportId TEXT REFERENCES exports ON DELETE CASCADE,runId TEXT,PRIMARY KEY(exportId,runId));
CREATE INDEX exports_run ON export_runs(runId);
CREATE TABLE cleanup_jobs(exportId TEXT PRIMARY KEY,files TEXT);
CREATE TABLE run_lineage(child TEXT PRIMARY KEY REFERENCES runs ON DELETE CASCADE,original TEXT);
`,`
CREATE TABLE replay_sets(id TEXT PRIMARY KEY, family TEXT, version INTEGER, name TEXT, frozen INTEGER, hidden INTEGER DEFAULT 0,
 created TEXT, hash TEXT, options TEXT, summary TEXT, UNIQUE(family,version));
CREATE TABLE replay_sources(dataset TEXT REFERENCES replay_sets ON DELETE CASCADE, archiveId TEXT, runId TEXT, hash TEXT, data BLOB,PRIMARY KEY(dataset,archiveId));
CREATE INDEX replay_source ON replay_sources(runId);
CREATE TABLE replay_samples(dataset TEXT REFERENCES replay_sets ON DELETE CASCADE, key TEXT, archiveId TEXT, meta TEXT, PRIMARY KEY(dataset,key));
CREATE TABLE replay_answers(dataset TEXT,key TEXT,data TEXT,PRIMARY KEY(dataset,key),FOREIGN KEY(dataset,key) REFERENCES replay_samples ON DELETE CASCADE);
CREATE TABLE replay_presets(id TEXT PRIMARY KEY,version INTEGER,data TEXT);
CREATE TABLE replay_runs(id TEXT PRIMARY KEY, dataset TEXT REFERENCES replay_sets, status TEXT, created TEXT, elapsed INTEGER DEFAULT 0,
 reason TEXT, revision INTEGER DEFAULT 0, reserved INTEGER DEFAULT 0, snapshot BLOB, evaluation BLOB);
CREATE TABLE replay_submissions(token TEXT PRIMARY KEY, run TEXT REFERENCES replay_runs);
CREATE TABLE replay_tasks(run TEXT REFERENCES replay_runs, key TEXT, arm INTEGER, rep INTEGER, status TEXT, data TEXT, PRIMARY KEY(run,key,arm,rep));
CREATE TABLE replay_checkpoints(run TEXT REFERENCES replay_runs,key TEXT,arm INTEGER,rep INTEGER,data BLOB,PRIMARY KEY(run,key,arm,rep));
CREATE TABLE replay_steps(id TEXT PRIMARY KEY,run TEXT REFERENCES replay_runs,key TEXT,arm INTEGER,rep INTEGER,phase TEXT,profile TEXT,elapsed REAL,status TEXT);
CREATE INDEX replay_step_run ON replay_steps(run);
CREATE TABLE replay_calls(id TEXT PRIMARY KEY,step TEXT REFERENCES replay_steps,data TEXT);
CREATE INDEX replay_step_call ON replay_calls(step);
CREATE TABLE replay_events(run TEXT REFERENCES replay_runs,time TEXT,message TEXT);
`,schemaV7];

export const now = () => new Date().toISOString();

export class Database {
  private db: DatabaseSync;
  private statements = new Map<string, StatementSync>();

  constructor(root: string) {
    const dir = join(root, "runs");
    checkDir(root);
    checkDir(dir);
    const path = join(dir, "lab.sqlite");
    for (const suffix of ["", "-wal", "-shm", "-journal"]) {
      const file = lstatSync(path + suffix, { throwIfNoEntry: false });
      if (file && (!file.isFile() || file.isSymbolicLink() || file.nlink !== 1))
        throw new InvalidConfig("Unsafe Lab database path.");
    }
    this.db = new DatabaseSync(path);
    try {
      // Acquire ownership before inspecting stale tasks. SQLite releases the lock on process death.
      this.db.exec("PRAGMA locking_mode=EXCLUSIVE; PRAGMA journal_mode=WAL; PRAGMA synchronous=FULL; PRAGMA foreign_keys=ON;");
      this.transaction(() => {
        const version = this.one<{ user_version: number }>("PRAGMA user_version")!.user_version;
        if (version < 0 || version > migrations.length) throw new InvalidConfig("Unsupported Lab database version.");
        for (let i = version; i < migrations.length; i++) {
          this.db.exec(migrations[i]!);
          this.db.exec("PRAGMA user_version=" + (i+1));
        }
      });
    } catch (error) {
      this.db.close();
      if (error instanceof InvalidConfig) throw error;
      throw new InvalidConfig("Cannot open Lab runs. Check permissions and close other Lab services using this directory.");
    }
  }

  private statement(sql: string) {
    if (!this.statements.has(sql)) this.statements.set(sql, this.db.prepare(sql));
    return this.statements.get(sql)!;
  }
  one<T>(sql: string, ...args: SQLInputValue[]) { return this.statement(sql).get(...args) as T | undefined; }
  all<T>(sql: string, ...args: SQLInputValue[]) { return this.statement(sql).all(...args) as T[]; }
  write(sql: string, ...args: SQLInputValue[]) { return this.statement(sql).run(...args).changes; }
  transaction<T>(fn: () => T): T {
    this.db.exec("BEGIN IMMEDIATE");
    try {
      const value = fn();
      this.db.exec("COMMIT");
      return value;
    } catch (error) {
      this.db.exec("ROLLBACK");
      throw error;
    }
  }
  event(runId: string, message: string, status: string | null = null, reason: string | null = null) {
    this.write("INSERT INTO run_events(runId,time,message,status,reason) VALUES (?,?,?,?,?)", runId, now(), message, status, reason);
  }
  close() { this.db.close(); }
}
