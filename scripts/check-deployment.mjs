import { randomUUID } from "node:crypto";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";

export async function checkDeployment(env) {
  if (env.VERCEL_ENV !== "production" || env.NEXT_PUBLIC_REQUIRE_AUTH !== "true") return;

  const url = env.NEXT_PUBLIC_SUPABASE_URL;
  const key = env.SUPABASE_SECRET_KEY ?? env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) throw new Error("Missing production Supabase URL or server key");
  if (!env.EXPERIENCE_CRON_SECRET?.trim()) throw new Error("Missing EXPERIENCE_CRON_SECRET");

  const db = createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const signal = AbortSignal.timeout(15000);
  const probe = { p_user_id: randomUUID(), p_operation: "read", p_payload: {} };
  function incompatible(name) {
    throw new Error(`Supabase check failed for ${name}. Verify access and 20261225010000_experience.sql and 20261228010000_manual_experience_learning.sql before deploying.`);
  }

  // The v5 migration renames the original RPC to active_game_base. The old
  // active_game_command alone also answers reads, but cannot freeze a library.
  for (const name of ["active_game_base", "active_game_command", "experience_command"]) {
    const { data, error } = await db.rpc(name, probe).abortSignal(signal);
    if (error) incompatible(name);
    if (name === "experience_command" &&
      (data?.revision !== 0 || !Array.isArray(data.entries) || data.entries.length || !data.generations)) {
      incompatible(name);
    }
  }
  const version = await db.rpc("experience_command", { ...probe, p_operation: "version" }).abortSignal(signal);
  if (version.error || version.data !== 2) incompatible("manual learning");
  const { error } = await db.from("experience_game_snapshots")
    .select("library", { head: true }).eq("user_id", probe.p_user_id).abortSignal(signal);
  if (error) incompatible("experience_game_snapshots");
  console.log("Supabase v5 game and experience checks passed.");
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await checkDeployment(process.env);
}
