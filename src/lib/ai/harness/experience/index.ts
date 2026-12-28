import { applyLearning } from "./apply";
import {
  prepareReview,
  prepareCuration,
  LearningOutputError,
  parsePlanOutput,
  recordRejection,
  type ExperienceReviewer,
  type ExperienceCurator,
  type LearningHooks,
  type LearningInput,
  type LearningTrace,
  type Review,
} from "./learning";
import { enabled, type ExperienceConfig, type ExperienceRepository } from "./model";

export * from "./model";
export * from "./selection";
export * from "./learning";
export * from "./apply";

/** No implicit I/O. An experiment must supply both clients and its own repository. */
export async function learnExperience(
  input: LearningInput,
  options: {
    repository: ExperienceRepository;
    reviewer: ExperienceReviewer;
    curator: ExperienceCurator;
    config?: ExperienceConfig;
    hooks?: LearningHooks;
  },
) {
  const cfg = options.config ?? enabled;
  if (!cfg.learn) return { status: "disabled" as const };
  const ai = input.view.players.filter((p) => !p.isHuman);
  async function observe<T>(seat: number, fn: (trace: LearningTrace) => Promise<T>) {
    const start = performance.now();
    const trace: LearningTrace = { seat, latencyMs: 0 };
    try {
      return await fn(trace);
    } catch (error) {
      if (error instanceof LearningOutputError) {
        trace.issue = error.issue;
        trace.error = error.issue.code;
      } else trace.error = "LEARNING_FAILED";
      return undefined;
    } finally {
      trace.latencyMs = performance.now() - start;
      options.hooks?.onExperienceLearningTrace?.(trace);
    }
  }
  const reviews: Review[] = [];
  for (let offset = 0; offset < ai.length; offset += 3) {
    const group = await Promise.all(
      ai.slice(offset, offset + 3).map((p) =>
        observe(p.id, async (trace) => {
          const request = prepareReview(input, p.id, cfg);
          return request.parse(await options.reviewer(request.messages), {
            onReject: (issue) => recordRejection(trace, issue),
          });
        }),
      ),
    );
    for (const value of group) if (value) reviews.push(value);
  }
  if (!reviews.length) return { status: "failed" as const };
  const partial = reviews.length !== ai.length;
  const plan = await observe(-1, async () =>
    parsePlanOutput(
      await options.curator(prepareCuration(input, reviews, cfg, partial || cfg.curator === "conservative")),
      false,
    ),
  );
  if (!plan) return { status: "failed" as const };
  const change = applyLearning(await options.repository.read(), input, reviews, plan, partial, cfg);
  if (!(await options.repository.write(change.library))) return { status: "conflict" as const };
  return { status: partial ? "partial" : "complete", summary: change.summary };
}
