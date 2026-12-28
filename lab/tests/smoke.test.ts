import { expect, it } from "vitest";
import { runSmoke } from "../runner/smoke";

it("finishes a five-seat Mock game with the shared harness", async () => {
  const { summary, replay } = await runSmoke();
  expect(summary).toMatchObject({
    seed: 42, playerCount: 5, harnessId: "lab-smoke-v1", fallbackCount: 0, rescuedActionCount: 0,
  });
  expect(replay.events[0]).toEqual({ kind: "GAME_STARTED", playerCount: 5 });
  expect(replay.events.at(-1)).toEqual({ kind: "GAME_OVER", winner: summary.winner, reason: replay.reason });
  expect(["GOOD", "EVIL"]).toContain(summary.winner);
  expect(summary.decisionCount).toBeGreaterThan(0);
  expect(summary.decisionCount).toBe(replay.actions.length);
  expect(summary.autoActionCount).toBeLessThan(summary.decisionCount);
  expect(summary.missionResults).toHaveLength(replay.missions.length);
  process.stdout.write(JSON.stringify(summary, null, 2) + "\n");
});
