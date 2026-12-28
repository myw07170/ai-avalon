import { afterEach, expect, it, vi } from "vitest";
import { checkDeployment } from "../../../scripts/check-deployment.mjs";

const env = {
  VERCEL_ENV: "production",
  NEXT_PUBLIC_REQUIRE_AUTH: "true",
  NEXT_PUBLIC_SUPABASE_URL: "https://example.invalid",
  SUPABASE_SECRET_KEY: "server-only",
  EXPERIENCE_CRON_SECRET: "cron-only",
};

afterEach(() => vi.unstubAllGlobals());

it("skips local, preview and unauthenticated builds", async () => {
  const fetcher = vi.fn();
  vi.stubGlobal("fetch", fetcher);
  await checkDeployment({});
  await checkDeployment({ ...env, VERCEL_ENV: "preview" });
  await checkDeployment({ ...env, NEXT_PUBLIC_REQUIRE_AUTH: "false" });
  expect(fetcher).not.toHaveBeenCalled();
});

it("blocks a missing secret or a legacy database without leaking server details", async () => {
  const fetcher = vi.fn(async () => Response.json({ message: env.SUPABASE_SECRET_KEY }, { status: 404 }));
  vi.stubGlobal("fetch", fetcher);
  await expect(checkDeployment({ ...env, EXPERIENCE_CRON_SECRET: "" })).rejects.toThrow("EXPERIENCE_CRON_SECRET");
  expect(fetcher).not.toHaveBeenCalled();
  const result = checkDeployment(env);
  await expect(result).rejects.toThrow("20261225010000_experience.sql");
  await expect(result).rejects.not.toThrow(env.SUPABASE_SECRET_KEY);
});

it("only reads a random account and checks the frozen snapshot table", async () => {
  const reads: string[] = [];
  const fetcher = vi.fn(async (url: string, init: RequestInit) => {
    const { pathname, searchParams } = new URL(url);
    if (init.method === "HEAD") {
      expect(pathname).toBe("/rest/v1/experience_game_snapshots");
      expect(searchParams.get("user_id")).toBe("eq." + reads[0]);
      return new Response(null);
    }
    const body = JSON.parse(String(init.body));
    if (body.p_operation === "version") return Response.json(2);
    expect(body.p_operation).toBe("read");
    reads.push(body.p_user_id);
    return Response.json(pathname.endsWith("/experience_command")
      ? { revision: 0, entries: [], generations: {} } : null);
  });
  vi.stubGlobal("fetch", fetcher);
  await checkDeployment(env);
  expect(reads).toHaveLength(3);
  expect(new Set(reads).size).toBe(1);
  expect(fetcher).toHaveBeenCalledTimes(5);
});

it("blocks a missing library even if every RPC returns HTTP 200", async () => {
  vi.stubGlobal("fetch", async () => Response.json(null));
  await expect(checkDeployment(env)).rejects.toThrow("experience_command");
});
