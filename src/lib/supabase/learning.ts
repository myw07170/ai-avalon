import { after } from "next/server";
import { learningLimits as limits } from "./learning-limits";
import { z } from "zod";
import {
  callProvider,
  extractJson,
  readProviderConfig,
  providerConfigFromUserConfig,
  type LlmProviderConfig,
} from "../ai/client";
import { AiError } from "../ai/errors";
import type { UserLlmConfig } from "../ai/user-config";
import { applyLearning, type LearningSummary } from "../ai/harness/experience/apply";
import {
  LearningOutputError,
  parsePlanOutput,
  planSchema,
  prepareCuration,
  prepareReview,
  preparePublicReview,
  recordRejection,
  type LearningInput,
  type LearningTrace,
  type Findings,
} from "../ai/harness/experience/learning";
import { enabled, type ExperienceSnapshot } from "../ai/harness/experience/model";
import { command, containsName, ExperienceError, experienceRoute, libraryRepository } from "./experience";

import { inputFor, loadSource, type LearningStatus, type Method } from "./learning-source";

type Step = { seat: number; attempt: number; claim: string; state: string; result: unknown };
interface Job {
  total: number;
  attempt: number;
  method: Method;
  additive: boolean;
  material: { library: ExperienceSnapshot; locale: "zh" | "en" };
  steps: Step[];
  summary: Partial<LearningSummary>;
  evidence: string[];
}

function price(model: string, input: number, output: number) {
  try {
    const rate = JSON.parse(process.env.EXPERIENCE_PRICES_USD ?? "{}")[model];
    if (Number.isFinite(rate?.input) && Number.isFinite(rate?.output) && rate.input >= 0 && rate.output >= 0)
      return (input * rate.input + output * rate.output) / 1e6;
  } catch {
    /* Unknown rates never block a decision. */
  }
}
async function execute(
  owner: string,
  id: string,
  runId: string,
  job: Job,
  input: LearningInput,
  replay: unknown,
  model: Omit<UserLlmConfig, "apiKey"> | undefined,
  step: Step,
  key: string | undefined,
  deadlineAt: number,
) {
  const { seat, claim } = step,
    start = Date.now();

  const metrics: LearningTrace & { sent?: boolean; model?: string; provider?: string } = {
    seat,
    latencyMs: 0,
  };
  let state = "failed",
    result: unknown;
  try {
    const config = enabled;
    const reviews = job.steps.filter((s) => s.seat >= 0 && s.state === "ok").map((s) => s.result as Findings);
    const reviewer = seat >= 0 ? prepareReview(input, seat, config) : null;
    const messages =
      job.method === "public"
        ? preparePublicReview(input.locale, replay, config)
        : (reviewer?.messages ??
          prepareCuration(
            input,
            reviews,
            config,
            reviews.length !== job.total || config.curator === "conservative",
          ));

    if (!!model !== !!key) throw new Error("SOURCE");
    const provider = model ? providerConfigFromUserConfig({ ...model, apiKey: key! }) : readProviderConfig();
    metrics.model = provider.model;
    metrics.provider = provider.provider;
    const settings: LlmProviderConfig = {
      ...provider,
      // Learning sends never follow redirects to a different endpoint.
      fetchFn: (url, init) => fetch(url, { ...init, redirect: "error" }),
      deadlineAt,
      timeoutMs: model ? 270000 : 54000,
      maxTokens: model ? provider.maxTokens : seat === -1 ? 4096 : 2048,
      onUsage({ input, output }) {
        Object.assign(metrics, { input, output, cost: price(provider.model, input, output) });
      },
    };
    if (!open() || Date.now() >= deadlineAt) return;
    if (!(await command(owner, "manual_sent", { id, seat, claim, runId, limits: limits() }))) return;
    metrics.sent = true;
    const raw = extractJson(await callProvider(settings, messages));
    if (raw === undefined) throw new LearningOutputError({ code: "INVALID_JSON", path: "$" });
    const names = input.view.players.map((p) => p.name);
    const isPrivate = (text: string) =>
      containsName(text, names) ||
      input.view.speeches.some((s) => s.content.length >= 20 && text.includes(s.content));
    if (reviewer) {
      const { feedback, proposals } = reviewer.parse(raw, {
        isPrivate,
        onReject: (issue) => recordRejection(metrics, issue),
      });
      result = { feedback, proposals };
    } else {
      result = parsePlanOutput(raw, job.method === "public", isPrivate);
    }
    state = "ok";
  } catch (e) {
    if (e instanceof LearningOutputError) {
      metrics.issue = e.issue;
      metrics.error = e.issue.code;
    } else if (e instanceof AiError) {
      metrics.error = e.code;
      const status = e.context?.status;
      if (typeof status === "number" && Number.isInteger(status) && status >= 400 && status < 600)
        metrics.httpStatus = status;
    } else if (e instanceof Error && e.message === "CONTEXT_LIMIT") metrics.error = "CONTEXT_LIMIT";
    else metrics.error = "LEARNING_INTERNAL";
    if (metrics.sent && (metrics.error === "PROVIDER_TIMEOUT" || metrics.error === "PROVIDER_UNAVAILABLE"))
      state = "unknown";
  }
  metrics.latencyMs = Date.now() - start;
  await command(owner, "manual_result", { id, runId, claim, seat, state, result, metrics });
}

const open = () => process.env.EXPERIENCE_LEARNING_ENABLED !== "false";

export async function runBatch(
  owner: string,
  id: string,
  key?: string,
  deadlineAt = Date.now() + 270000,
  expected?: string,
) {
  if (!open()) return false;
  const source = await loadSource(owner, id);
  const { status, parsed, info, model } = source;
  if (
    !parsed ||
    info.unavailable ||
    !status?.confirmedAt ||
    !status.method ||
    (expected && expected !== status.runId) ||
    !!key !== !!model
  )
    return false;
  const runId = status.runId;
  const job = await command<Job | null>(owner, "manual_claim", { id, runId, source: info.source });
  if (!job) return false;
  const input = inputFor(parsed, job.method, job.material.library, job.material.locale);
  const claimed = job.steps.filter((s) => s.state === "claimed");
  if (claimed.length) {
    await Promise.allSettled(
      claimed.map((s) => execute(owner, id, runId, job, input, parsed.replay, model, s, key, deadlineAt)),
    );
    return true;
  }
  const curator = job.steps.find((s) => s.seat === -1 && s.state === "ok");
  if (!curator) return false;
  const plan = planSchema.parse(curator.result);
  let reviews = job.steps.filter((s) => s.seat >= 0 && s.state === "ok").map((s) => s.result as Findings);
  const partial = reviews.length < job.total;
  if (job.method === "public" || job.additive) {
    plan.operations = plan.operations.filter((o) => o.op === "ADD");
    reviews =
      job.method === "public"
        ? [{ feedback: [], proposals: plan.operations.flatMap((o) => (o.op === "ADD" ? [o.value] : [])) }]
        : reviews.map((r) => ({ feedback: [], proposals: r.proposals }));
    input.decisions = [];
  }
  for (let i = 0; i < 3; i++) {
    const current = await libraryRepository(owner).read();
    const change = applyLearning(
      current,
      input,
      reviews,
      plan,
      partial,
      enabled,
      { changes: [], skipped: [], ...job.summary },
      job.evidence,
    );
    if ((await command(owner, "manual_apply", { id, runId, attempt: job.attempt, ...change })) !== false)
      return false;
  }
  // Only the database application remains. No model requests on contention.
  return true;
}

export async function runPlatform(owner: string, id: string, runId: string) {
  const end = Date.now() + 265000;
  for (let i = 0; i < 6 && end - Date.now() > 55000; i++)
    if (!(await runBatch(owner, id, undefined, end, runId))) break;
}
function schedule(owner: string, id: string, runId: string) {
  try {
    after(async () => {
      await runPlatform(owner, id, runId).catch(() => undefined);
    });
  } catch {
    /* Cron recovers confirmed work without a request lifecycle. */
  }
}
export async function runDue() {
  const due = await command<{ user_id: string; session_id: string; run_id: string }[]>(null, "manual_due");
  if (open()) await Promise.allSettled(due.map((j) => runPlatform(j.user_id, j.session_id, j.run_id)));
}

const selection = z.strictObject({
  id: z.uuid(),
  previous: z.uuid().nullable(),
  method: z.enum(["public", "detailed"]),
  again: z.boolean(),
  source: z.enum(["platform", "user"]),
});
const start = z.strictObject({
  requestId: z.uuid(),
  confirm: z.literal(true),
  locale: z.enum(["zh", "en"]),
  items: z.array(selection).min(1).max(3),
});
function distinct(ids: string[]) {
  if (ids.length > limits().batch || ids.length !== new Set(ids).size)
    throw new ExperienceError("INVALID", 400);
}

export async function confirmLearning(owner: string, raw: unknown, retry = false) {
  if (!open()) throw new ExperienceError("PAUSED", 503);
  const body = start.parse(raw);
  distinct(body.items.map((i) => i.id));
  const items = await Promise.all(
    body.items.map(async (item) => {
      const { info, status, parsed } = await loadSource(owner, item.id);
      if (
        !parsed ||
        info.unavailable ||
        info.source !== item.source ||
        (item.method === "detailed" && !parsed.detailed)
      )
        throw new ExperienceError("UNAVAILABLE");
      if (retry && (!status?.retryable || status.method !== item.method))
        throw new ExperienceError("CONFLICT");
      const seats = item.method === "public" ? [] : parsed.seats;
      const done = retry ? status!.steps.filter((s) => s.seat >= 0 && s.state === "ok").length : 0;
      return { ...item, seats, calls: seats.length - done + 1, retry, locale: body.locale };
    }),
  );
  const result = await command<string>(owner, "manual_start", {
    requestId: body.requestId,
    confirmed: true,
    items,
    limits: limits(),
  });
  if (result !== "OK" && result !== "DUPLICATE")
    throw new ExperienceError(result, ["RATE", "BUDGET"].includes(result) ? 429 : 409);
  const jobs = await Promise.all(
    items.map(async ({ id, source }) => {
      const status = await command<LearningStatus | null>(owner, "status", { id });
      if (!status) throw new ExperienceError("MISSING", 404);
      if (source === "platform" && result === "OK") schedule(owner, id, status.runId);
      return { id, source, runId: status.runId };
    }),
  );
  return { jobs, duplicate: result === "DUPLICATE" };
}

export function batchRoute(req: Request, operation: "preview" | "start") {
  return experienceRoute(req, async (owner) => {
    const raw = await req.json();
    if (operation === "start") return confirmLearning(owner, raw);
    const { ids } = z.strictObject({ ids: z.array(z.uuid()).min(1).max(3) }).parse(raw);
    distinct(ids);
    return {
      games: await Promise.all(ids.map(async (id) => (await loadSource(owner, id)).info)),
      remaining: await command<number>(owner, "remaining", { limits: limits() }),
      enabled: open(),
    };
  });
}

export function learningRoute(req: Request, id: string, operation: "status" | "retry" | "continue") {
  return experienceRoute(req, async (owner) => {
    z.uuid().parse(id);
    const { status, info, reports } = await loadSource(owner, id);
    if (operation === "status") {
      const entries = status?.summary.changes?.length ? (await libraryRepository(owner).read()).entries : [];
      return {
        ...status,
        ...info,
        reports,
        enabled: open(),
        steps: status?.steps ?? [],
        summary: {
          ...status?.summary,
          changes: status?.summary.changes?.map((c) => {
            const e = entries.find((e) => e.id === c.id);
            return { ...c, current: e ? { version: e.version, locked: e.locked, mode: e.mode } : null };
          }),
        },
      };
    }
    if (!open()) throw new ExperienceError("PAUSED", 503);
    if (!status?.method || info.unavailable) throw new ExperienceError("MISSING", 404);
    const body = z
      .strictObject({
        runId: z.uuid(),
        apiKey: z.string().trim().min(1).max(4096).optional(),
        confirm: z.literal(true),
        requestId: z.uuid().optional(),
      })
      .parse(await req.json());
    if (body.runId !== status.runId || (status.source === "user") !== !!body.apiKey)
      throw new ExperienceError("SOURCE", 400);
    if (operation === "retry") {
      await confirmLearning(
        owner,
        {
          requestId: body.requestId,
          confirm: true,
          locale: "en",
          items: [{ id, source: status.source, method: status.method, previous: status.runId, again: false }],
        },
        true,
      );
      if (!body.apiKey) return { more: false };
    } else if (!body.apiKey) throw new ExperienceError("SOURCE", 400);
    return { more: await runBatch(owner, id, body.apiKey, undefined, status.runId) };
  });
}
