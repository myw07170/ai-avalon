import { afterEach, expect, it, vi } from "vitest";
import { runSmoke } from "../runner/smoke";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

it("reproduces events, actions and results without network or product configuration", async () => {
  const fetch = vi.fn(() => { throw new Error("Unexpected network request"); });
  vi.stubGlobal("fetch", fetch);
  vi.stubEnv("LAB_LLM_PROVIDER", "mock");
  const first = await runSmoke();
  vi.stubEnv("NEXT_PUBLIC_AI_MODE", "remote");
  vi.stubEnv("NEXT_PUBLIC_REQUIRE_AUTH", "true");
  vi.stubEnv("LLM_PROVIDER", "openai");
  vi.stubEnv("LLM_API_KEY", "product-test-marker");
  vi.stubEnv("LAB_LLM_API_KEY", "lab-test-marker");
  const second = await runSmoke();
  expect(second.replay).toEqual(first.replay);
  expect(JSON.stringify(second)).not.toContain("test-marker");
  expect(fetch).not.toHaveBeenCalled();
});

it("rejects remote mode before the game starts", async () => {
  vi.stubEnv("LAB_LLM_PROVIDER", "remote");
  await expect(runSmoke()).rejects.toThrow("only supports LAB_LLM_PROVIDER=mock");
});
