import { after } from "next/server";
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
  planSchema,
  prepareCuration,
  prepareReview,
  type LearningInput,
  type LearningTrace,
  type Findings,
} from "../ai/harness/experience/learning";
import { type ExperienceConfig } from "../ai/harness/experience/model";
import { command, containsName, ExperienceError, experienceRoute, libraryRepository } from "./experience";

type Step = { seat: number; attempt: number; claim: string; state: string; result: unknown };
interface Job {
  total: number;
  attempt: number;
  view: LearningInput["view"];
  library: LearningInput["library"];
  material: Omit<LearningInput, "view" | "library"> & {
    configs: ExperienceConfig[];
    model: Omit<UserLlmConfig, "apiKey"> | null;
  };
  steps: Step[];
  summary: Partial<LearningSummary>;
  evidence: string[];
}
type Source = "platform" | "user";
type Status = {
  stage: string;
  total: number;
  attempt: number;
  source: Source;
  retryable: boolean;
  summary: Partial<LearningSummary>;
  steps: { seat: number; attempt: number; state: string; metrics: LearningTrace | null; busy: boolean }[];
};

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
  job: Job,
  step: Step,
  key: string | undefined,
  deadlineAt: number,
) {
  const { seat, claim } = step,
    start = Date.now();
  const input = { ...job.material, view: job.view, library: job.library };
  const metrics: LearningTrace & { sent?: boolean; model?: string; provider?: string } = {
    seat,
    latencyMs: 0,
  };
  let state = "failed",
    result: unknown;
  try {
    const config = job.material.configs[Math.max(seat, 0)]!;
    const reviews = job.steps.filter((s) => s.seat >= 0 && s.state === "ok").map((s) => s.result as Findings);
    const reviewer = seat >= 0 ? prepareReview(input, seat, config) : null;
    const messages =
      reviewer?.messages ??
      prepareCuration(
        input,
        reviews,
        config,
        reviews.length !== job.total || config.curator === "conservative",
      );
    const model = job.material.model;
    if (!!model !== !!key) throw new Error("SOURCE");
    const provider = model ? providerConfigFromUserConfig({ ...model, apiKey: key! }) : readProviderConfig();
    metrics.model = provider.model;
    metrics.provider = provider.provider;
    const settings: LlmProviderConfig = {
      ...provider,
      deadlineAt,
      timeoutMs: model ? 270000 : 54000,
      maxTokens: model ? provider.maxTokens : seat === -1 ? 4096 : 2048,
      onUsage({ input, output }) {
        Object.assign(metrics, { input, output, cost: price(provider.model, input, output) });
      },
    };
    if (Date.now() >= deadlineAt) return;
    if (!(await command(owner, "sent", { id, seat, claim }))) return;
    metrics.sent = true;
    const raw = extractJson(await callProvider(settings, messages));
    const parsed = reviewer ? reviewer.parse(raw) : planSchema.parse(raw);
    const publishable = "analysis" in parsed ? [parsed.proposals, parsed.feedback] : parsed.operations;
    if (
      containsName(
        publishable,
        input.view.players.map((p) => p.name),
      ) ||
      input.view.speeches.some(
        (s) => s.content.length >= 20 && JSON.stringify(publishable).includes(s.content),
      )
    )
      throw new Error("PERSONAL");
    // The model's private analysis is never needed for consolidation or retry.
    result = "analysis" in parsed ? { feedback: parsed.feedback, proposals: parsed.proposals } : parsed;
    state = "ok";
  } catch (e) {
    metrics.error =
      e instanceof AiError
        ? e.code
        : e instanceof Error && e.message === "CONTEXT_LIMIT"
          ? "CONTEXT_LIMIT"
          : "INVALID_OUTPUT";
    if (metrics.sent && (metrics.error === "PROVIDER_TIMEOUT" || metrics.error === "PROVIDER_UNAVAILABLE"))
      state = "unknown";
  }
  metrics.latencyMs = Date.now() - start;
  await command(owner, "result", { id, claim, seat, state, result, metrics });
}

// Each claim owns up to three independent seats or one curator. Successful results
// are durable before application, so a failed database write costs no model call.
export async function runBatch(owner: string, id: string, key?: string, deadlineAt = Date.now() + 270000) {
  const job = await command<Job | null>(owner, "claim", { id, source: key ? "user" : "platform" });
  if (!job) return false;
  const claimed = job.steps.filter((s) => s.state === "claimed");
  if (claimed.length) {
    await Promise.allSettled(claimed.map((s) => execute(owner, id, job, s, key, deadlineAt)));
    return true;
  }
  const curator = job.steps.find((s) => s.seat === -1 && s.state === "ok");
  if (!curator) return false;
  const plan = planSchema.parse(curator.result);
  const reviews = job.steps.filter((s) => s.seat >= 0 && s.state === "ok").map((s) => s.result as Findings);
  const input = { ...job.material, view: job.view, library: job.library };
  for (let i = 0; i < 3; i++) {
    const current = await libraryRepository(owner).read();
    const change = applyLearning(
      current,
      input,
      reviews,
      plan,
      reviews.length < job.total,
      job.material.configs[0],
      {
        changes: job.summary.changes ?? [],
        skipped: job.summary.skipped ?? [],
        usageRecorded: job.summary.usageRecorded,
      },
      job.evidence,
    );
    if ((await command(owner, "apply", { id, attempt: job.attempt, ...change })) !== false) break;
  }
  return false;
}
export async function runPlatform(owner: string, id: string) {
  const end = Date.now() + 265000;
  for (let i = 0; i < 6 && end - Date.now() > 55000; i++)
    if (!(await runBatch(owner, id, undefined, end))) break;
}
export function schedule(owner: string, id: string) {
  try {
    after(async () => {
      await runPlatform(owner, id).catch(() => undefined);
    });
  } catch {
    /* No request lifecycle in headless callers. Cron will pick it up. */
  }
}
export async function runDue() {
  const due = await command<{ user_id: string; session_id: string }[]>(null, "due");
  await Promise.allSettled(due.map(({ user_id, session_id }) => runPlatform(user_id, session_id)));
}
export function learningRoute(req: Request, id: string, operation: "status" | "retry" | "continue") {
  return experienceRoute(req, async (owner) => {
    z.uuid().parse(id);
    const status = await command<Status | null>(owner, "status", { id });
    if (operation === "status") {
      if (!status) return null;
      const entries = status.summary.changes?.length ? (await libraryRepository(owner).read()).entries : [];
      return {
        ...status,
        steps: status.steps ?? [],
        summary: {
          ...status.summary,
          changes: status.summary.changes?.map((c) => {
            const e = entries.find((e) => e.id === c.id);
            return { ...c, current: e ? { version: e.version, locked: e.locked, mode: e.mode } : null };
          }),
        },
      };
    }
    if (!status) throw new ExperienceError("MISSING", 404);
    const body = z
      .strictObject({
        apiKey: z.string().trim().min(1).max(4096).optional(),
        confirm: z.literal(true).optional(),
      })
      .parse(await req.json());
    if ((status.source === "user") !== !!body.apiKey) throw new ExperienceError("SOURCE", 400);
    if (operation === "retry") {
      if (!body.confirm || !status.retryable || !(await command(owner, "retry", { id })))
        throw new ExperienceError("CONFLICT");
      if (!body.apiKey) {
        schedule(owner, id);
        return { more: false };
      }
    } else if (!body.apiKey) throw new ExperienceError("SOURCE", 400);
    return { more: await runBatch(owner, id, body.apiKey) };
  });
}
