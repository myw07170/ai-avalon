import { z } from "zod";
import {
  actions,
  optionalModules,
  overflowOptions,
  promptDefaults,
  promptVersion,
  tokenizer,
} from "../web/prompt-defaults";
const budget = z.int().min(1).max(262144);
const moduleSchema = z.strictObject({
  enabled: z.boolean(),
  maxTokens: budget,
  priority: z.int().min(0).max(100),
  overflow: z.enum(["drop_oldest", "excerpt", "drop_module"]),
});
const actionSchema = z.strictObject({
  targetTokens: budget,
  history: z.strictObject({
    windowSize: z.int().min(0).max(100),
    maxExcerptChars: z.int().min(0).max(16000),
  }),
  modules: z.partialRecord(z.enum(optionalModules), moduleSchema).superRefine((ms, ctx) => {
    for (const k of optionalModules)
      if (ms[k] && !overflowOptions(k).some((v) => v === ms[k]?.overflow))
        ctx.addIssue({ code: "custom", path: [k, "overflow"], message: "Unsupported trimming strategy." });
  }),
});
export const promptSchema = z.strictObject({
  version: z.literal(promptVersion).optional(),
  tokenizer: z.literal(tokenizer).optional(),
  expression: z.enum(["standard", "compact"]),
  contextStrategy: z.enum(["standard", "action_aware"]),
  actionPolicies: z.record(z.enum(actions), actionSchema).optional(),
});
export type LabPromptConfig = z.infer<typeof promptSchema>;
export type ActionContextPolicy = z.infer<typeof actionSchema>;
export function resolvePrompt(input?: LabPromptConfig) {
  const defaults = promptDefaults();
  const config = {
    ...defaults,
    expression: input?.expression ?? defaults.expression,
    contextStrategy: input?.contextStrategy ?? defaults.contextStrategy,
  };
  if (input?.actionPolicies && config.contextStrategy === "action_aware") {
    for (const kind of actions) {
      const policy = input.actionPolicies[kind];
      config.actionPolicies[kind] = {
        ...policy,
        modules: { ...defaults.actionPolicies[kind].modules, ...policy.modules },
      };
    }
  }
  return config;
}
export const profileSchema = z.strictObject({
  version: z.literal(promptVersion),
  tokenizer: z.literal(tokenizer),
  estimatedInput: z.int().nonnegative(),
  modules: z.partialRecord(
    z.enum([
      ...optionalModules,
      "rules",
      "setup",
      "identity",
      "knowledge",
      "situation",
      "decision",
      "output",
    ]),
    z.int().nonnegative(),
  ),
  targetTokens: budget.nullable(),
  overBudget: z.boolean(),
  excessTokens: z.int().nonnegative(),
  cuts: z.partialRecord(z.enum(optionalModules), z.enum(["disabled", "window", "module", "total"])),
});
export type PromptProfile = z.infer<typeof profileSchema>;
