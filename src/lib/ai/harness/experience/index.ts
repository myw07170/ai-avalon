import { applyLearning } from "./apply";
import {
  prepareReview,
  prepareCuration,
  planSchema,
  type ExperienceReviewer,
  type ExperienceCurator,
  type LearningHooks,
  type LearningInput,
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
  async function observe<T>(seat: number, fn: () => Promise<T>) {
    const start = performance.now();
    let error: string | undefined;
    try {
      return await fn();
    } catch {
      error = "LEARNING_FAILED";
      return undefined;
    } finally {
      options.hooks?.onExperienceLearningTrace?.({ seat, latencyMs: performance.now() - start, error });
    }
  }
  const reviews: Review[] = [];
  for (let offset = 0; offset < ai.length; offset += 3) {
    const group = await Promise.all(
      ai.slice(offset, offset + 3).map((p) =>
        observe(p.id, async () => {
          const request = prepareReview(input, p.id, cfg);
          return request.parse(await options.reviewer(request.messages));
        }),
      ),
    );
    for (const value of group) if (value) reviews.push(value);
  }
  if (!reviews.length) return { status: "failed" as const };
  const partial = reviews.length !== ai.length;
  const plan = await observe(-1, async () =>
    planSchema.parse(
      await options.curator(prepareCuration(input, reviews, cfg, partial || cfg.curator === "conservative")),
    ),
  );
  if (!plan) return { status: "failed" as const };
  const change = applyLearning(await options.repository.read(), input, reviews, plan, partial, cfg);
  if (!(await options.repository.write(change.library))) return { status: "conflict" as const };
  return { status: partial ? "partial" : "complete", summary: change.summary };
}
