import { createConfig, createGame, createRng, ROLE_TEAM, type PlayerId, type Persona } from "@/lib/game";
import { assignPersonas, PERSONA_CATALOG } from "@/lib/persona-catalog";
import { resolveGameHarnesses } from "@/lib/ai/harness/config";
import { InvalidConfig, settings, type Resolution } from "./resolve";
import type { Model } from "./presets";

export type ModelRouter = (selfId: PlayerId) => Readonly<Model>;

// Trusted driver only. Nothing here is attached to an AiDecisionRequest.
export function* planGames(resolution: Resolution, limit = resolution.snapshot.experiment.seedCount) {
  if (resolution.errors.length) throw new InvalidConfig(resolution.errors.join(" "));
  const { experiment, scenario, groupA, groupB } = resolution.snapshot;
  const { playerCount, locale } = scenario;
  const personaIds = new Map<Persona, string>(PERSONA_CATALOG.map(p => [p[locale], p.id]));
  for (let offset = 0; offset < Math.min(limit, experiment.seedCount); offset++) {
    const seed = experiment.seedStart + offset;
    const pairId = groupB ? "pair-" + seed : null;
    for (let round = 0; round < (groupB ? 2 : 1); round++) {
      const rng = createRng(seed);
      const personas = assignPersonas({ playerCount, humanSeat: null, locale, seed });
      const config = createConfig(playerCount, { ...scenario, seed });
      const state = createGame({ config, humanSeat: null, personas: structuredClone(personas), rng });
      const good = groupB && round ? "B" : "A";
      const evil = groupB && !round ? "B" : "A";
      const seats = state.players.map(player => {
        const faction = ROLE_TEAM[player.role];
        const groupId = faction === "GOOD" ? good : evil;
        const group = groupId === "A" ? groupA : groupB!;
        return { playerId: player.id, seat: player.id + 1, role: player.role, faction, groupId,
          personaId: personaIds.get(personas[player.id]!)!, name: player.name,
          harnessPresetId: group.harness.id, modelPresetId: group.model.id };
      });
      const byPlayer = Object.fromEntries(seats.map(s =>
        [s.playerId, settings(s.groupId === "A" ? groupA.harness : groupB!.harness)]));
      const harnesses = resolveGameHarnesses(playerCount, undefined, byPlayer);
      const modelFor: ModelRouter = id => {
        if (!seats[id]) throw new InvalidConfig("Unknown seat.");
        return seats[id].groupId === "A" ? groupA.model : groupB!.model;
      };
      const preview = { gameId: "game-" + seed + "-" + (round + 1), pairId, seed, locale,
        good, evil, initialLeader: state.currentLeaderId + 1, seats };
      const promptFor = (id:number) => (seats[id]!.groupId === "A" ? groupA : groupB!).harness.prompt;
      yield { preview, state, rng, harnesses, modelFor, promptFor };
    }
  }
}
export type Preview = ReturnType<typeof previewPlan>;
export function previewPlan(resolution: Resolution) {
  return Array.from(planGames(resolution, 3), game => game.preview);
}
