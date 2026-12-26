import { z } from "zod";
import type { Database } from "./database";
import type { UsagePage, UsageRow } from "../core/runs";
import { idSchema } from "../core/presets";
import { InvalidConfig } from "../core/resolve";

const instant = z.iso.datetime({ offset: true }).transform((v) => new Date(v).toISOString());
const query = z.strictObject({
  groupBy: z.enum(["experiment", "run", "model", "provider", "globalModel"]).default("experiment"),
  runId: z.uuid().optional(),
  experimentId: idSchema.optional(),
  from: instant.optional(),
  to: instant.optional(),
  page: z.coerce.number().int().min(0).max(10000000).default(0),
});

const metrics = {
  reserved: "count(*)",
  calls: "count(*) FILTER(WHERE uncertain=0)",
  uncertain: "coalesce(sum(uncertain),0)",
  retries: "count(*) FILTER(WHERE c.attemptIndex>0 AND uncertain=0)",
  failures: "count(*) FILTER(WHERE c.status IN ('failed','timeout'))",
  timedOut: "count(*) FILTER(WHERE c.errorCategory='timeout')",
  cancelled: "count(*) FILTER(WHERE c.status='cancelled')",
  interrupted: "count(*) FILTER(WHERE c.status='interrupted' AND uncertain=0)",
  inFlight: "count(*) FILTER(WHERE c.status='running')",
  extraAttemptReservations: "count(*) FILTER(WHERE a.attemptIndex>0)",
  input: "sum(inputTokens)",
  output: "sum(outputTokens)",
  total: "sum(totalTokens)",
  inputKnown: "count(inputTokens)",
  outputKnown: "count(outputTokens)",
  totalKnown: "count(totalTokens)",
  completeKnown:
    "count(*) FILTER(WHERE inputTokens IS NOT NULL AND outputTokens IS NOT NULL AND totalTokens IS NOT NULL)",
};
const totals = Object.entries(metrics)
  .map(([k, v]) => v + " AS " + k)
  .join(", ");
const sums = Object.keys(metrics)
  .map((k) =>
    ["input", "output", "total"].includes(k) ? `sum(m.${k}) AS ${k}` : `coalesce(sum(m.${k}),0) AS ${k}`,
  )
  .join(", ");

// Aggregate calls before joining games. A model row describes consumption within its parent runs.
// Date filters select activity and bound call totals. Plan sizes always describe whole matching runs.
export function usage(db: Database, input: unknown): UsagePage {
  const q = query.parse(input);
  const from = q.from ?? "",
    to = q.to ?? "Z";
  if (from >= to) throw new InvalidConfig("Choose a valid time range.");
  const provider = q.groupBy === "provider",
    global = q.groupBy === "globalModel" || provider,
    models = q.groupBy === "model" || global,
    byRun = q.groupBy === "run" || (models && !!q.runId);
  const args: string[] = [from, to];
  const filters = [];
  if (q.experimentId) {
    filters.push("r.experimentId=?");
    args.push(q.experimentId);
  }
  if (q.runId) {
    filters.push("r.runId=?");
    args.push(q.runId);
  }
  if (q.from || q.to) {
    filters.push(`(m.runId IS NOT NULL OR (r.createdAt>=? AND r.createdAt<?)
      OR EXISTS(SELECT 1 FROM run_segments s WHERE s.runId=r.runId AND s.startedAt>=? AND s.startedAt<?)
      OR EXISTS(SELECT 1 FROM game_attempts a WHERE a.runId=r.runId AND a.startedAt>=? AND a.startedAt<?))`);
    args.push(from, to, from, to, from, to);
  }
  const rows = db.all<UsageRow>(
    `WITH m AS (
    SELECT c.runId,${models ? (provider ? "providerProfileId," : "providerProfileId,requestedModel,") : ""}${totals}
    FROM llm_calls c JOIN decisions d USING(decisionId) JOIN game_attempts a USING(gameAttemptId)
    WHERE c.startedAt>=? AND c.startedAt<? ${q.runId ? "AND c.runId=?" : ""}
    GROUP BY c.runId${models ? (provider ? ",providerProfileId" : ",providerProfileId,requestedModel") : ""}
  )
  SELECT ${global ? "NULL AS experimentId,NULL AS name" : "r.experimentId,r.name"}, max(r.maxApiCalls) AS budget, max(r.reserved) AS occupied,${byRun ? "r.runId" : "NULL"} AS runId,max(r.createdAt) AS createdAt,
    ${models ? (provider ? "m.providerProfileId,NULL AS requestedModel" : "m.providerProfileId,m.requestedModel") : "NULL AS providerProfileId,NULL AS requestedModel"},
    count(*) AS runs,sum(json_extract(r.snapshot,'$.experiment.seedCount')) AS seeds,sum(r.gameCount) AS planned,
    sum((SELECT count(*) FROM games g WHERE g.runId=r.runId AND g.status='completed')) AS completed,
    sum((SELECT count(*) FROM game_attempts a WHERE a.runId=r.runId)) AS gameAttempts,${sums}
    FROM runs r ${models ? "JOIN" : "LEFT JOIN"} m USING(runId)
    ${filters.length ? "WHERE " + filters.join(" AND ") : ""}
    GROUP BY ${global ? "m.providerProfileId" : "r.experimentId"}${byRun ? ",r.runId" : ""}${models && !provider ? ",m.providerProfileId,m.requestedModel" : ""}
    ORDER BY createdAt DESC,r.experimentId,runId,providerProfileId,requestedModel LIMIT 21 OFFSET ?`,
    ...args.slice(0, 2),
    ...(q.runId ? [q.runId] : []),
    ...args.slice(2),
    q.page * 20,
  );
  return { rows: rows.slice(0, 20), more: rows.length > 20 };
}
export function trend(db: Database, input: unknown) {
  const { from, to, zone } = z
    .strictObject({ from: instant.optional(), to: instant.optional(), zone: z.string().max(100).default("UTC") })
    .parse(input);
  if (from && to && from >= to) throw new InvalidConfig("Choose a valid time range.");
  let date: Intl.DateTimeFormat;
  try {
    date = new Intl.DateTimeFormat("sv-SE", { timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit" });
  } catch {
    throw new InvalidConfig("Invalid time zone.");
  }
  const bounds = [from ?? "", to ?? "Z"];
  const table =
    " FROM llm_calls c JOIN decisions d USING(decisionId) JOIN game_attempts a USING(gameAttemptId) WHERE c.startedAt>=? AND c.startedAt<?";
  const summary = db.one<UsageRow>("SELECT " + totals + table, ...bounds)!;
  const days = new Map<string, number>();
  for (const r of db.all<{ time: string; n: number }>(
    "SELECT substr(c.startedAt,1,16) time,count(*) n" + table + " GROUP BY time ORDER BY time",
    ...bounds,
  )) {
    const day = date.format(new Date(r.time + ":00Z"));
    days.set(day, (days.get(day) ?? 0) + r.n);
  }
  return { summary, days: Array.from(days, ([day, reserved]) => ({ day, reserved })) };
}
