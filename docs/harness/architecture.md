# Agent Harness 架构与使用

一个 Harness 版本代表一套完整的 Agent 决策设计。当前各方案共用一次决策流程，主要通过上下文组织、[局内私人记忆](./memory.md)和反思体现差异。人设描述玩家通常怎样表达和思考，个人视角提示从该玩家已知的记录中挑出与他相关的事实。关闭这些模块后，玩家依然拥有游戏规则授予的身份知识。

## 正式产品与研究实验

本地实验入口、依赖隔离和批量运行见 [Lab 架构](../lab/architecture.md) 与[运行指南](../lab/running-experiments.md)。

| 入口 | 在哪里选择 Harness | 选择何时生效 |
| --- | --- | --- |
| 正式网页 | [production.ts](../../src/lib/ai/harness/production.ts) 随发布提交固定一个版本，当前为 `reflective-experience-v1` | 所有新局使用该版本。恢复旧局时读取存档中的历史、记忆和经验配置 |
| 独立调用 | 本地调用方将配置和客户端直接传给 `runGame` | 只作用于本次调用。可以同桌使用不同配置，无需改动正式入口 |

两条路径共用引擎、视图投影、决策编排和合法性校验。实验可以引用产品能力，产品构建和运行不依赖实验脚本、凭据或结果。网页没有 Harness 切换选项。正式选择约束网页建局，`/api/ai` 仍按请求协议校验，未强制所有请求匹配发布版本。发布与回滚见[部署说明](../deploy-vercel-supabase.md#harness-releases)。

启用登录的 Vercel 生产构建会先[检查数据库兼容性](../../scripts/check-deployment.mjs)。检查通过随机 UUID 读取 v5 对局与经验接口，核对快照表访问权限和定时任务密钥是否已配置。检查不创建对局，不使用玩家账号。定时任务的实际运行状态单独验收。

### 未来如何分配版本和模型

- **Harness 版本**说明 Agent 如何获取上下文、更新认知和作出决策。确定第二套完整设计后，再在 `versions.ts` 集中定义稳定 ID、设计目标和完整配置。正式入口只引用选中的版本。出现不同推理步骤时再扩展决策流程。
- **模型配置**决定 Provider、模型、调用参数与推理预算，独立于 Harness。同一个版本可以搭配不同的兼容模型。密钥由调用环境管理。
- **座位分配**由独立实验驱动完成。发牌后，只有可信驱动根据实际阵营生成本局分配表，固定每个 AI 的 Harness 版本与模型。阵营交换时重新建局，保持角色和座位不变。

Lab 使用 `harnessByPlayer` 和 `clientForTurn`，在 [AiClient](../../src/lib/ai/decision.ts) 外层按 `req.view.selfId` 分发到相应的模型客户端。整桌分配表与用于分组的隐藏身份留在驱动层。可选的 `onDecisionPrepared` 只观察已准备动作的座位、种类、自动动作、兜底、救援和耗时。批次仍可能因其他座位失败而中止。已提交动作需用 `onDecision` 及随后成功的 `onState` 确认。产品默认不注册新钩子。

## Prompt 段落与实验入口

`buildPromptParts` 返回稳定的具名段落，`joinPrompt` 保留原顺序、空段规则和双换行。`buildPrompt(req)` 仍为默认入口。独立客户端可通过受信的 `renderPrompt` 函数指定本次文本。HTTP 请求和正式 Harness 不接受 Lab 实验参数，产品无分词依赖。

[Lab 动作策略](../lab/token-analysis.md)只在原 History 已选记录内进一步限制原文、摘录与行数。被预算排除的记录不会回填。最终可见集同时用于点名、私人发言遮蔽与反思反馈核对。Lab 在结果返回编排器前移除缺少可见证据的预测反馈。模型输出和动作继续通过共享校验。

## 一次决策怎样完成

Lab 的远程适配器可注册 `onPayloadParsed(attemptIndex, status)`，仅接收从 0 开始的请求序号与动作解析枚举。回调发生在动作载荷校验后、可选增量校验前。网络失败和响应包结构错误不触发此回调。产品不注册回调，决策、重试和动作合法性逻辑保持原样。详见 [Lab 数据契约](../lab/data-model.md)。

1. [产品驱动](../../src/store/game.ts) 持有对局、随机流、暂停和存档状态，选择 Mock 或 Remote 客户端。新局按 `PRODUCTION_HARNESS` 固定各座位[公开历史](./history.md)和记忆配置，分别使用 `hybrid` 和 `reflective_hybrid`。登录账号的 Remote 局还会冻结本局的经验库。
2. [Orchestrator](../../src/lib/ai/orchestrator.ts) 在 `runGame` 开始时固定显式配置。引擎提供待行动座位、合法动作和各自的 `PlayerView`。并发玩家基于同一批次的初始状态做决定，看不到未结算票型。只有一个可枚举合法动作时仍自动提交。
3. `takeTurn` 为 AI 构造请求，附上本人视图、本人静态人设、合法动作、决策类型、重试上限、语言和可选的本座位配置。[AI 请求类型](../../src/lib/ai/decision.ts) 扩展引擎已有的基础请求。引擎无需导入 Harness，客户端也拿不到整桌配置表。
4. Mock 从合法候选和本人视图生成动作，按需模拟增量。Remote 将请求序列化到 `POST /api/ai`。[请求 Schema](../../src/lib/ai/schema.ts) 显式接收可选的 `harness` 和本人 `memory`，校验策略、预算及座位归属。服务端继续执行鉴权、会话校验、额度与超时限制，单独处理 BYOK。
5. [服务端客户端](../../src/lib/ai/client.ts) 用 [Prompt Builder](../../src/lib/ai/prompt.ts) 生成用户消息。Provider 收到构建好的文本，Harness 不作为模型参数发送。返回值经 JSON 清洗、座位编号转换和 Zod 输出校验。格式错误按原策略重试，耗尽后用 Mock 兜底。
6. 驱动把结果转为动作并调用 `assertLegal`，非法动作由 Mock 救援。公开发言按原规则裁剪，引擎 `reduce` 再次校验并推进。产品驱动在并发结果返回和动作提交等时机保存检查点。

## 配置入口

- [config.ts](../../src/lib/ai/harness/config.ts) 定义只读的 `HarnessConfig`、局部覆盖 `HarnessOverrides` 和兼容基线 `DEFAULT_HARNESS_CONFIG`。旧协议和省略字段的独立调用依赖这份基线。
- [presets.ts](../../src/lib/ai/harness/presets.ts) 定义可复用的 `HISTORY_PRESETS` 和 `MEMORY_PRESETS`。每种预设显式固定上下文开关、策略、窗口和预算。混合记忆预设额外指定座位差异。
- `PRODUCTION_HARNESS` 从 `HISTORY_PRESETS.hybrid` 取 `context`，从 `MEMORY_PRESETS.reflective_hybrid` 取 `memory`，并使用 `experience: enabled`。5–9 人桌所有 AI 都开启人设、个人视角和 `social_v1`。未登录或 Mock 局使用同样的历史与记忆配置，跳过账号经验。

`resolveGameHarnesses` 检查座位编号并逐座位解析。字段按兼容基线、本局 `harness`、座位 `harnessByPlayer` 的顺序覆盖。解析只需座位数量和编号，每个结果独立冻结。复现正式新局时应明确传入同一提交的 `PRODUCTION_HARNESS.harness` 和 `PRODUCTION_HARNESS.harnessByPlayer`。

**整版对照时要避免跨版本继承。** 例如本局开启了 `social_v1`，座位配置省略 `reflection` 就会继承反思设置。混用版本时，分别从兼容基线解析各版本，将每个座位的完整结果传给 `harnessByPlayer`，省略全局 `harness`。核对每个座位的生效配置与该版本单独运行时一致。

### 局部覆盖示例

以下示例用于验证字段覆盖和座位隔离。完整版本和模型的对照方式见[研究路线](./roadmap.md#实验设想)。

```ts
import type { HarnessOverrides } from "@/lib/ai/harness/config";

const baseline = {
  context: { includePersona: true, includePerspective: true },
} satisfies HarnessOverrides;
const noPersona = { context: { includePersona: false } };
const noPerspective = { context: { includePerspective: false } };
const minimal = {
  context: { includePersona: false, includePerspective: false },
};
```

省略 `harness` 与显式传入 `baseline` 生成相同的 Prompt。已有单次请求 `req` 可直接用 `buildPrompt({ ...req, harness: minimal })` 对照文本，不调用模型。下面在项目的 Vitest 测试中运行一局离线对局，显示座位 3 单独关闭人设。

```ts
import { expect, it } from "vitest";
import { createConfig, createGame, createRng, makePlaceholderPersonas } from "@/lib/game";
import { createMockAiClient } from "@/lib/ai/mock";
import { runGame } from "@/lib/ai/orchestrator";

it("只关闭座位 3 的人设", async () => {
  const rng = createRng(42);
  const state = createGame({
    config: createConfig(6, { seed: 42 }), humanSeat: null,
    personas: makePlaceholderPersonas(6), rng,
  });
  const final = await runGame({
    state, client: createMockAiClient(rng), rng,
    harness: { context: { includePersona: true, includePerspective: true } },
    harnessByPlayer: { 2: { context: { includePersona: false } } },
  });
  expect(final.phase).toBe("GAME_OVER");
});
```

内部 `PlayerId` 从 0 开始。可在 [orchestrator.test.ts](../../src/lib/ai/orchestrator.test.ts) 的「Harness 与对局边界」测试中调整参数，用 `npm test -- src/lib/ai/orchestrator.test.ts` 验证。要让所有 AI 关闭个人视角提示，把 `harness` 换成 `noPerspective` 并省略 `harnessByPlayer`。保留座位覆盖时，座位 3 将同时关闭两项。Remote 使用相同接口，实际模型调用可能计费。

## 两个开关的边界

| 关闭的字段 | 省略的内容 | 仍然保留 |
| --- | --- | --- |
| `context.includePersona` | 人设段、姓名、特征、说话风格、隐藏画像和入戏指令。身份首行和 Mock 发言改用无姓名模板。 | 座位、角色、阵营、能力、角色指南、游戏中的人设选择和原始存档。 |
| `context.includePerspective` | 跳过 `buildPerspective`，不添加个人提示段。 | 身份知识、局势、公开任务结果、组队表决历史和历史策略选出的发言。 |

两项都不控制游戏规则、信息投影、合法候选、输出格式或校验。开启 Perspective 时没有合适事实仍省略整个段落。Mock 没有个人提示生成步骤，切换 Perspective 不改变随机策略。

Persona 开关作用于模型上下文与模板发言。浏览器到本应用 API 的原请求仍包含本人静态人设和视图中的显示名，以保持协议及兜底兼容。公开发言可能提到人名，或留下先前发言的风格线索，原文不会被改写。做消融时应从新局开始。

## 公开历史进入 Prompt 的路径

[历史模块](../../src/lib/ai/harness/history.ts) 从本座位 PlayerView 中读取已结算的任务、提议和公开发言。选择模块按提议划分新旧发言，提取原文片段，渲染模块通过双语语料把事实和玩家陈述分开。预算作用于已转义的摘录行。兼容基线 `full` 保留原文及原有点名规则。

压缩策略将最终可见的点名者交给 Perspective。Memory 独立选好本人的近期记录，再隐藏未保留原文的公开动作文本。驱动和 Prompt 入口复用同一检查，直接调用和远端请求均受保护。仅注册 `onHistoryTrace` 时驱动才额外计算对照指标。详见[历史管理与对照数据](./history.md)。

## 持续认知与反思

启用 [social_v1](./social-reasoning.md) 后，驱动按座位从已提交决策重建上次看到的任务和提议数，以及待核对的发言预测。Prompt 结合本人角色、当前动作和新结果选择反思问题。信任、身份推断与他人视角分别合并。表决核对只读已结算的公开提议，态度解读只允许使用当前历史策略保留的后续回应。新策略与原决策共用一次请求。

## 跨局经验

[Experience](./experience.md) 在登录账号的真实模型局开局时冻结共享经验库。每次决策使用当前座位的受限视图选取策略，声明引用通过独立校验。终局只保存复盘和最小学习来源。用户确认后创建学习任务，平台 Worker 或自带模型前台请求凭已确认的运行 ID 推进，独立预算和发送租约保护模型调用。游戏引擎只接收原合法动作。独立实验可以传入固定快照和可替换的筛选、复盘及整理实现。

[学习输出校验](../../src/lib/ai/harness/experience/output.ts) 将复盘的整体结构与单条评价、建议分开校验。正式服务为每条可发布文本检查人名和发言原文，整理只接收通过校验的内容。整理和公开复盘的操作列表整体校验，随后由写入逻辑检查证据、版本和条目保护。诊断复用步骤的 metrics，不改变存档或数据库结构。

## 恢复与扩展

启用 Experience 时使用 v5，兼容已有历史和记忆组合。未启用 Experience 且任一座位启用反思时使用版本 4，沿用稀疏增量和按座位配置，历史配置缺省代表 full。终局揭晓后由同一投影生成当局和历史复盘中的认知变化。带投影的复盘为版本 2，未启用或没有有效记录时继续使用版本 1。

[存档协议](../game-recovery.md) 版本 1 固定为 full 和 none。版本 2 固定 full 并支持混合记忆。版本 3 增加逐座位历史配置。Persona、Perspective 的非默认配置仍限于无检查点的独立调用。模型输出的动作和记忆分开校验，增量在 reduce 成功后与提交游标同步写入。恢复时从同一快照的 decisions 和已提交增量重建。具体配置、调用和观测示例见[记忆管理](./memory.md)。

将来新增可切换策略时，先说明它需要哪些获准输入和怎样衡量收益，再增加实际可用的配置、默认值、组装逻辑及边界测试。若策略产生跨回合状态，先设计隔离、版本和恢复语义。具体安排见[路线图](./roadmap.md)。
