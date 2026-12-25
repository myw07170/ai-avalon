/** 校验模型输出形状并忽略额外字段。动作的游戏合法性由引擎校验。 */
import type { AiDecisionRequest } from "./decision";
import { contextSchema, validContext } from "./harness/experience/selection";
import { z } from "zod";
import { harnessOverridesSchema, resolveHarnessConfig, usesBeliefs } from "./harness/config";
import { memoryContextSchema, renderMemory, validBeliefLine } from "./harness/memory-context";
import { PROMPT_COPY } from "./prompt-copy";
import { validPrior } from "./harness/reflection";
import type {
  AiAssassination,
  AiDecisionKind,
  AiDecisionPayload,
  AiMissionCard,
  AiSpeech,
  AiTeamProposal,
  AiVote,
  GameAction,
  Persona,
  PlayerView,
} from "../game/types";
import { userLlmConfigSchema, type UserLlmConfig } from "./user-config";

export type AiDecisionHttpRequest = AiDecisionRequest<AiDecisionKind> & {
  userLlmConfig?: UserLlmConfig;
};

/** 座位号。范围合不合法（有没有这个座位）归 assertLegal 管 */
export const playerIdSchema = z.number().int().nonnegative();

export const aiSpeechSchema = z.object({
  reasoning: z.string(),
  // 空发言是坏数据不是策略：引擎不校验文本内容，但一句话都不说没法进发言流
  content: z.string().trim().min(1),
  /** 怀疑度的 0–1 范围由提示词约定。额外的展示字段越界时不触发重试。 */
  suspicions: z
    .array(z.object({ playerId: playerIdSchema, score: z.number() }))
    .optional(),
}) satisfies z.ZodType<AiSpeech>;

export const aiTeamProposalSchema = z.object({
  reasoning: z.string(),
  // 人数对不对、有没有重复、座位存不存在，全归 assertLegal
  team: z.array(playerIdSchema).min(1),
  statement: z.string().trim().min(1),
}) satisfies z.ZodType<AiTeamProposal>;

export const aiVoteSchema = z.object({
  reasoning: z.string(),
  approve: z.boolean(),
}) satisfies z.ZodType<AiVote>;

export const aiMissionCardSchema = z.object({
  reasoning: z.string(),
  // 好人交上来 false 由 assertLegal 抛 GOOD_CANNOT_FAIL，不在这里拦
  success: z.boolean(),
}) satisfies z.ZodType<AiMissionCard>;

export const aiAssassinationSchema = z.object({
  reasoning: z.string(),
  targetId: playerIdSchema,
}) satisfies z.ZodType<AiAssassination>;

export const AI_SCHEMAS: {
  readonly [K in AiDecisionKind]: z.ZodType<AiDecisionPayload[K]>;
} = {
  TEAM_PROPOSAL: aiTeamProposalSchema,
  SPEECH: aiSpeechSchema,
  VOTE: aiVoteSchema,
  MISSION_CARD: aiMissionCardSchema,
  ASSASSINATION: aiAssassinationSchema,
};

/** 校验失败直接抛 ZodError。调用方确信输入正确时用它（如 mock 的输出自检） */
export function parseAiPayload<K extends AiDecisionKind>(
  kind: K,
  raw: unknown,
): AiDecisionPayload[K] {
  return AI_SCHEMAS[kind].parse(raw);
}

/**
 * 不抛版本。client.ts 的重试循环要拿到 error 文本塞回下一轮 prompt，
 * 告诉模型上次哪里不合格——所以这里返回字符串而不是 ZodError 对象。
 */
export function safeParseAiPayload<K extends AiDecisionKind>(
  kind: K,
  raw: unknown,
):
  | { success: true; data: AiDecisionPayload[K] }
  | { success: false; error: string } {
  const result = AI_SCHEMAS[kind].safeParse(raw);
  if (result.success) return { success: true, data: result.data };
  return {
    success: false,
    error: result.error.issues
      .map((issue) => `${issue.path.join(".") || "(根)"}: ${issue.message}`)
      .join("; "),
  };
}

// ---------------------------------------------------------------------------
// HTTP 边界
// ---------------------------------------------------------------------------

/**
 * 从 AI_SCHEMAS 派生，不手抄第二遍。
 * schema.test.ts 里"每个 AiDecisionKind 都有对应 schema"那条已经钉住了它的键集合，
 * 所以这里的 as 不会悄悄和 AiDecisionKind 分叉。
 */
export const aiDecisionKindSchema = z.enum(
  Object.keys(AI_SCHEMAS) as [AiDecisionKind, ...AiDecisionKind[]],
);

/** 请求可用语言与提示词语料对应。 */
const localeSchema = z.enum(["zh", "en"]);

/** 只校验"是个对象"，类型由泛型参数给。见下面 aiDecisionRequestSchema 的说明 */
const objectLike = <T>(what: string): z.ZodType<T> =>
  z.custom<T>((value) => typeof value === "object" && value !== null, {
    error: `${what} 必须是一个对象`,
  });

/**
 * 路由先校验请求信封，PlayerView 保留原字段供提示词层读取。
 * 新信封字段需要在此声明，z.object 会剥离未声明的键。
 */
export const aiDecisionRequestSchema = z.object({
  kind: aiDecisionKindSchema,
  view: objectLike<PlayerView>("view"),
  persona: objectLike<Persona>("persona"),
  // 空数组意味着"这个人根本没有可做的动作"，那是调用方算错了阶段
  legalActions: z.array(objectLike<GameAction>("legalActions 的元素")).min(1),
  maxRetries: z.number().int().nonnegative(),
  /**
   * 【这个 default 是协议边界上的兼容，不是内部回退】浏览器里缓存着的旧页面
   * 不会带 locale，为它 400 掉一整局不值得。内部代码路径上 locale 是必填的，
   * 缺了是编译错误——两件事不矛盾：默认值只在**不可信输入**这一侧存在。
   */
  locale: localeSchema.default("zh"),
  harness: harnessOverridesSchema.optional(),
  experience: contextSchema.optional(),
  memory: memoryContextSchema.optional(),
  userLlmConfig: userLlmConfigSchema.optional(),
}).refine(req => {
  if (req.harness?.memory?.reflection === "social_v1" && !usesBeliefs(req.harness.memory.strategy ?? "none")) return false;
  if (req.experience && !validContext(req.experience,req.view,resolveHarnessConfig(req.harness).experience,req.locale)) return false;
  if (!req.memory) return true;
  if (!Array.isArray(req.view.players) || !req.view.roleComposition) return false;
  const config = resolveHarnessConfig(req.harness).memory;
  const prior = req.memory.reflection?.prior;
  return (!prior || validPrior(prior, req.view)) &&
    (!req.memory.belief || validBeliefLine(req.memory.belief, req.view, config.reflection === "social_v1")) &&
    !!renderMemory(req.memory, config, req.view.selfId, PROMPT_COPY[req.locale]);
}, "Invalid private memory context") satisfies z.ZodType<AiDecisionHttpRequest>;
