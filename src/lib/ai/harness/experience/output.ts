import { z } from "zod";
import { safeText, strategy, verdicts, type Category, type Strategy } from "./model";

export const assessment = z.strictObject({
  id: z.uuid(),
  verdict: z.enum(verdicts),
  reason: safeText(160).refine(Boolean),
});
function reviewShape<F extends z.ZodType, P extends z.ZodType>(feedback: F, proposals: P) {
  return z.strictObject({
    analysis: z.string().trim().min(1).max(1200),
    feedback: z.array(feedback).max(90),
    proposals: z.array(proposals).max(3),
  });
}
// Check the envelope and counts before handling findings individually.
const envelope = reviewShape(z.unknown(), z.unknown());
export const reviewSchema = reviewShape(assessment, strategy);
export type Review = z.infer<typeof reviewSchema>;
export type Findings = Omit<Review, "analysis">;
export const operations = ["ADD", "REINFORCE", "REVISE", "MERGE", "WEAKEN", "REMOVE"] as const;
const reason = safeText(160).refine(Boolean);
export const planSchema = z.strictObject({
  operations: z
    .array(
      z.discriminatedUnion("op", [
        z.strictObject({ op: z.literal("ADD"), value: strategy, reason }),
        z.strictObject({ op: z.enum(["REINFORCE", "WEAKEN", "REMOVE"]), id: z.uuid(), reason }),
        z.strictObject({ op: z.literal("REVISE"), id: z.uuid(), value: strategy, reason }),
        z.strictObject({ op: z.literal("MERGE"), id: z.uuid(), removeId: z.uuid(), value: strategy, reason }),
      ]),
    )
    .max(12),
});
export type Plan = z.infer<typeof planSchema>;

export type OutputIssue = {
  code: "INVALID_JSON" | "INVALID_FORMAT" | "INVALID_ENUM" | "INVALID_SCOPE" | "PRIVACY";
  path: string;
};

export class LearningOutputError extends Error {
  constructor(readonly issue: OutputIssue) {
    super(issue.code);
  }
}

// Never copy messages, unknown keys, model values or arbitrary paths into metrics.
const fields = new Set([
  "analysis", "feedback", "proposals", "operations", "op", "id", "removeId", "value",
  "verdict", "reason", "category", "title", "content", "situation", "actions", "tags",
]);
function validated<T>(schema: z.ZodType<T>, raw: unknown, prefix = "$"): T {
  const parsed = schema.safeParse(raw);
  if (parsed.success) return parsed.data;
  const issue = parsed.error.issues[0]!;
  let path = prefix;
  for (const part of issue.path) {
    if (typeof part === "number") path += `[${part}]`;
    else if (typeof part === "string" && fields.has(part)) path += "." + part;
    else break;
  }
  const code = issue.code === "custom" && issue.params?.privacy
    ? "PRIVACY"
    : issue.code === "invalid_value" || (issue.code === "invalid_union" && path.endsWith(".op"))
      ? "INVALID_ENUM"
      : "INVALID_FORMAT";
  throw new LearningOutputError({ code, path });
}

type PrivateTextCheck = (text: string) => boolean;
export type ReviewChecks = {
  isPrivate?: PrivateTextCheck;
  onReject?: (issue: OutputIssue) => void;
};
function checkStrategy(value: Strategy, path: string, isPrivate?: PrivateTextCheck) {
  for (const field of ["title", "content", "situation"] as const) {
    if (isPrivate?.(value[field])) throw new LearningOutputError({ code: "PRIVACY", path: path + "." + field });
  }
}

export function parseReviewOutput(
  raw: unknown,
  allowed: readonly Category[],
  seen: ReadonlySet<string>,
  checks: ReviewChecks = {},
): Review {
  const data = validated(envelope, raw);
  let first: LearningOutputError | undefined;
  function collect<T>(items: unknown[], key: string, parse: (item: unknown, path: string) => T): T[] {
    const accepted: T[] = [];
    items.forEach((item, index) => {
      try {
        accepted.push(parse(item, `$.${key}[${index}]`));
      } catch (error) {
        if (!(error instanceof LearningOutputError)) throw error;
        first ??= error;
        checks.onReject?.(error.issue);
      }
    });
    return accepted;
  }
  const feedback = collect(data.feedback, "feedback", (item, path) => {
    const value = validated(assessment, item, path);
    if (!seen.has(value.id)) throw new LearningOutputError({ code: "INVALID_SCOPE", path: path + ".id" });
    if (checks.isPrivate?.(value.reason)) throw new LearningOutputError({ code: "PRIVACY", path: path + ".reason" });
    return value;
  });
  const proposals = collect(data.proposals, "proposals", (item, path) => {
    const value = validated(strategy, item, path);
    if (!allowed.includes(value.category))
      throw new LearningOutputError({ code: "INVALID_SCOPE", path: path + ".category" });
    checkStrategy(value, path, checks.isPrivate);
    return value;
  });
  if (first && !feedback.length && !proposals.length) throw first;
  return { analysis: data.analysis, feedback, proposals };
}

// Curation operations may depend on one another. Validate the entire plan atomically.
export function parsePlanOutput(raw: unknown, publicOnly: boolean, isPrivate?: PrivateTextCheck) {
  const plan = validated(planSchema, raw);
  if (publicOnly && plan.operations.length > 3)
    throw new LearningOutputError({ code: "INVALID_FORMAT", path: "$.operations" });
  plan.operations.forEach((op, index) => {
    const path = `$.operations[${index}]`;
    if (publicOnly && op.op !== "ADD")
      throw new LearningOutputError({ code: "INVALID_SCOPE", path: path + ".op" });
    if (isPrivate?.(op.reason)) throw new LearningOutputError({ code: "PRIVACY", path: path + ".reason" });
    if ("value" in op) checkStrategy(op.value, path + ".value", isPrivate);
  });
  return plan;
}
