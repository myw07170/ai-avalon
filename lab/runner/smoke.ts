import { readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { createConfig, createGame, createRng, makePlaceholderPersonas } from "@/lib/game";
import { createMockAiClient } from "@/lib/ai/mock";
import { runGame, type DecisionRecord } from "@/lib/ai/orchestrator";
import { HISTORY_PRESETS, MEMORY_PRESETS } from "@/lib/ai/harness/presets";

function localProvider() {
  try {
    const config = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
    return parseEnv(config).LAB_LLM_PROVIDER;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
  }
}

export async function runSmoke() {
  const provider = process.env.LAB_LLM_PROVIDER ?? localProvider() ?? "mock";
  if (provider !== "mock") throw new Error("Phase 3.0 only supports LAB_LLM_PROVIDER=mock.");

  const started = performance.now();
  const seed = 42;
  const playerCount = 5;
  const rng = createRng(seed);
  const state = createGame({
    config: createConfig(playerCount, { seed }),
    humanSeat: null,
    personas: makePlaceholderPersonas(playerCount),
    rng,
  });
  const records: DecisionRecord[] = [];
  const final = await runGame({
    state, rng, locale: "zh",
    client: createMockAiClient(rng),
    harness: {
      context: HISTORY_PRESETS.hybrid.harness.context,
      memory: MEMORY_PRESETS.reflective_hybrid.harness.memory,
    },
    hooks: { onDecision(record) { records.push(record); } },
  });
  if (final.phase !== "GAME_OVER" || !final.winner || !final.winReason) {
    throw new Error("Smoke game did not reach a legal ending.");
  }

  const summary = {
    seed, playerCount, harnessId: "lab-smoke-v1",
    winner: final.winner,
    missionResults: final.missionHistory.map(m => m.succeeded ? "success" : "failure"),
    decisionCount: records.length,
    autoActionCount: records.filter(r => r.auto).length,
    fallbackCount: records.filter(r => r.result.fallback).length,
    rescuedActionCount: records.filter(r => r.rescued).length,
    executionTimeMs: Math.round(performance.now() - started),
  };
  // Only the summary is printable. The test compares these projections in memory.
  return {
    summary,
    replay: {
      events: final.log,
      actions: records.map(r => r.action),
      missions: final.missionHistory,
      winner: final.winner,
      reason: final.winReason,
    },
  };
}
