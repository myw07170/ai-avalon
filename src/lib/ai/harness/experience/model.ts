import { z } from "zod";
import { ROLE_ORDER } from "@/lib/game/config";
import { ROLE_TEAM, type Role, type AiDecisionKind } from "@/lib/game/types";

export const categories = ["GENERAL", "GOOD", "EVIL", ...ROLE_ORDER] as const;
export const actions = [
  "TEAM_PROPOSAL",
  "SPEECH",
  "VOTE",
  "MISSION_CARD",
  "ASSASSINATION",
] as const satisfies readonly AiDecisionKind[];
export const tags = [
  "FIRST",
  "LATE",
  "MATCH_POINT",
  "BEHIND",
  "REJECTED",
  "LAST_CHANCE",
  "LAST_FAILED",
  "LAST_PASSED",
  "DOUBLE_FAIL",
  "ON_TEAM",
  "OFF_TEAM",
  "ASSASSINATION",
] as const;
export const states = ["AUTO", "REQUIRED", "DISABLED"] as const;
export const verdicts = ["SUPPORTED", "COUNTEREXAMPLE", "UNKNOWN"] as const;
export const category = z.enum(categories);
export type Category = z.infer<typeof category>;
export const chars = (s: string) => Array.from(s).length;
export function permits(role: Role, key: Category) {
  return key === "GENERAL" || key === role || key === ROLE_TEAM[role];
}
const count = z.int().nonnegative();
export const experienceConfigSchema = z.strictObject({
  use: z.boolean(),
  learn: z.boolean(),
  capacity: z.int().min(1).max(100),
  limit: z.int().min(1).max(20),
  budget: z.int().min(1).max(16000),
  requiredLimit: z.int().min(0).max(20),
  requiredBudget: count.max(16000),
  selector: z.enum(["situational", "evidence"]),
  curator: z.enum(["standard", "conservative"]),
  reviewBudget: z.int().min(500).max(256000),
  curatorBudget: z.int().min(500).max(256000),
});
export type ExperienceConfig = Readonly<z.infer<typeof experienceConfigSchema>>;
export const defaults: ExperienceConfig = Object.freeze({
  use: false,
  learn: false,
  capacity: 30,
  limit: 8,
  budget: 1500,
  requiredLimit: 4,
  requiredBudget: 900,
  selector: "situational",
  curator: "standard",
  reviewBudget: 64000,
  curatorBudget: 64000,
});
export const enabled: ExperienceConfig = Object.freeze({ ...defaults, use: true, learn: true });

// Reject recognizable references and instructions. Even validated text remains untrusted.
const unsafe =
  /[\p{Cc}\p{Cf}<>]|(?:\d+|[一二三四五六七八九十])\s*号|(?:seat|player|座位|玩家)\s*#?\s*\d|(?:忽略|无视|覆盖).{0,12}(?:指令|规则|提示)|(?:系统提示|提示词|密钥|API\s*key|system\s*prompt|ignore.{0,24}(?:instruction|previous|rule)|sk-[a-z0-9]{8}|https?:\/\/|\x60{3})/iu;
export const safeText = (limit: number) =>
  z
    .string()
    .max(limit * 2)
    .trim()
    .refine((s) => chars(s) <= limit)
    .refine(
      (s) =>
        !unsafe.test(s.normalize("NFKC")) &&
        !/\b[\w.+-]+@[\w-]+\.[\w.-]+|\b[0-9a-f]{8}-[0-9a-f]{4}-|\b(?:user|assistant|system)\s*:|(?:输出|返回).{0,8}JSON/iu.test(
          s,
        ),
      { params: { privacy: true } },
    );
export const strategy = z.strictObject({
  category,
  title: safeText(60).refine(Boolean),
  content: safeText(320).refine(Boolean),
  situation: safeText(160),
  actions: z
    .array(z.enum(actions))
    .min(1)
    .max(5)
    .refine((list) => new Set(list).size === list.length),
  tags: z
    .array(z.enum(tags))
    .max(tags.length)
    .refine(
      (list) =>
        new Set(list).size === list.length &&
        !(list.includes("FIRST") && list.includes("LATE")) &&
        !(list.includes("ON_TEAM") && list.includes("OFF_TEAM")) &&
        !(list.includes("LAST_FAILED") && list.includes("LAST_PASSED")),
    ),
});
export type Strategy = z.infer<typeof strategy>;
export const controls = z.strictObject({ mode: z.enum(states), locked: z.boolean() });
const source = z.enum(["AI", "USER"]);
export const language = z.enum(["zh", "en"]);
export const entry = strategy.extend({
  ...controls.shape,
  id: z.uuid(),
  version: count,
  source,
  language,
  createdAt: z.iso.datetime(),
  updatedAt: z.iso.datetime(),
  updatedBy: source,
  lastUsed: z.iso.datetime().nullable(),
  stats: z.strictObject({
    eligible: count,
    injected: count,
    used: count,
    SUPPORTED: count,
    COUNTEREXAMPLE: count,
    UNKNOWN: count,
  }),
  weight: z.int().min(-5).max(5),
  feedback: z
    .array(z.strictObject({ date: z.iso.datetime(), verdict: z.enum(verdicts), reason: safeText(160) }))
    .max(12),
});
export type Entry = z.infer<typeof entry>;
export const snapshotSchema = z
  .strictObject({
    revision: count,
    generations: z.partialRecord(category, count),
    entries: z.array(entry).max(1100),
  })
  .refine((s) => new Set(s.entries.map((e) => e.id)).size === s.entries.length);
export type ExperienceSnapshot = z.infer<typeof snapshotSchema>;
export const emptyLibrary = (): ExperienceSnapshot => ({ revision: 0, generations: {}, entries: [] });
export function newEntry(
  input: Strategy,
  origin: Entry["source"],
  locale: Entry["language"],
  date = new Date().toISOString(),
): Entry {
  return {
    ...strategy.parse(input),
    source: origin,
    language: locale,
    id: crypto.randomUUID(),
    version: 1,
    mode: "AUTO",
    locked: origin === "USER",
    createdAt: date,
    updatedAt: date,
    updatedBy: origin,
    lastUsed: null,
    stats: { eligible: 0, injected: 0, used: 0, SUPPORTED: 0, COUNTEREXAMPLE: 0, UNKNOWN: 0 },
    weight: 0,
    feedback: [],
  };
}
export interface ExperienceRepository {
  read(): Promise<ExperienceSnapshot>;
  write(snapshot: ExperienceSnapshot): Promise<boolean>;
}
export function memoryRepository(initial = emptyLibrary()): ExperienceRepository {
  let value = snapshotSchema.parse(initial);
  return {
    async read() {
      return structuredClone(value);
    },
    async write(next) {
      if (next.revision !== value.revision) return false;
      value = snapshotSchema.parse({ ...next, revision: next.revision + 1 });
      return true;
    },
  };
}
