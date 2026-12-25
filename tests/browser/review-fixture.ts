import { createConfig, createGame, createRng, makePlaceholderPersonas, toPlayerView, toSpectatorView } from "../../src/lib/game";
import { createMockAiClient } from "../../src/lib/ai/mock";
import { runGame, type DecisionRecord } from "../../src/lib/ai/orchestrator";
import { createSavedReviewSnapshot } from "../../src/lib/reviews";
import { projectReflection } from "../../src/lib/reflection-review";
import type { MemoryCheckpoint } from "../../src/lib/ai/harness/memory";
import { MEMORY_PRESETS } from "../../src/lib/ai/harness/presets";

export async function reviewFixture(locale: "zh" | "en", spectator = false, noDecisions = false, social = false) {
  const rng = createRng(7);
  const state = createGame({ config: createConfig(9, { seed: 7 }), humanSeat: null, personas: makePlaceholderPersonas(9), rng });
  const decisions: DecisionRecord[] = [];
  let memory: MemoryCheckpoint | undefined;
  const final = await runGame({ state, client: createMockAiClient(rng), rng, locale,
    ...(social ? MEMORY_PRESETS.reflective_structured : {}),
    hooks: { onDecision: (record) => { decisions.push(record); },
      onCheckpoint: social ? cp => { memory = cp.memory; } : undefined } });
  const view = spectator ? toSpectatorView(final) : toPlayerView(final, 0);
  return createSavedReviewSnapshot({ view, decisions: noDecisions ? [] : decisions, avatarSeed: 17,
    reflection: projectReflection(view, decisions, memory) })!;
}
