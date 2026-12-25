# Agent Harness 架构与使用

Harness 负责组织一次 AI 决策所用的上下文。人设描述玩家通常怎样表达和思考，个人视角提示从该玩家已知的记录中挑出与他相关的事实。[局内私人记忆](./memory.md) 可加入本人近期判断和持续更新的主观认知。关闭这些模块后，玩家依然拥有游戏规则授予的身份知识。

## 一次决策怎样完成

1. [产品驱动](../../src/store/game.ts) 持有对局、随机流、暂停和存档状态，选择 Mock 或 Remote 客户端。新局按 `PRODUCTION_HARNESS` 固定各座位[公开历史](./history.md)和记忆配置，默认为 full 和 none。
2. [Orchestrator](../../src/lib/ai/orchestrator.ts) 在 `runGame` 开始时固定显式配置。引擎提供待行动座位、合法动作和各自的 `PlayerView`。并发玩家基于同一批次的初始状态做决定，看不到未结算票型。只有一个可枚举合法动作时仍自动提交。
3. `takeTurn` 为 AI 构造请求，附上本人视图、本人静态人设、合法动作、决策类型、重试上限、语言和可选的本座位配置。[AI 请求类型](../../src/lib/ai/decision.ts) 扩展引擎已有的基础请求。引擎无需导入 Harness，客户端也拿不到整桌配置表。
4. Mock 从合法候选和本人视图生成动作，按需模拟增量。Remote 将请求序列化到 `POST /api/ai`。[请求 Schema](../../src/lib/ai/schema.ts) 显式接收可选的 `harness` 和本人 `memory`，校验策略、预算及座位归属。服务端继续执行鉴权、会话校验、额度与超时限制，单独处理 BYOK。
5. [服务端客户端](../../src/lib/ai/client.ts) 用 [Prompt Builder](../../src/lib/ai/prompt.ts) 生成用户消息。Provider 收到构建好的文本，Harness 不作为模型参数发送。返回值经 JSON 清洗、座位编号转换和 Zod 输出校验。格式错误按原策略重试，耗尽后用 Mock 兜底。
6. 驱动把结果转为动作并调用 `assertLegal`，非法动作由 Mock 救援。公开发言按原规则裁剪，引擎 `reduce` 再次校验并推进。产品驱动在并发结果返回和动作提交等时机保存检查点。

## 配置入口

- [config.ts](../../src/lib/ai/harness/config.ts) 定义只读的 `HarnessConfig`、局部覆盖 `HarnessOverrides` 和兼容基线 `DEFAULT_HARNESS_CONFIG`。旧协议和省略字段的独立调用依赖这份基线。
- [presets.ts](../../src/lib/ai/harness/presets.ts) 定义可复用的 `HISTORY_PRESETS` 和 `MEMORY_PRESETS`。每种预设显式固定上下文开关、策略、窗口和预算。混合记忆预设额外指定座位差异。
- [production.ts](../../src/lib/ai/harness/production.ts) 是网页新局的唯一选择入口。当前版本 `baseline-v1` 使用 `none`。选择随 Git 提交构建，恢复直接读取原快照。该选择控制正常建局流程，服务端仍按既有请求协议校验。

独立实验从调用方传入 `harness` 与 `harnessByPlayer`。如需与正式版本对照，应显式取同一提交的 `PRODUCTION_HARNESS` 两个配置字段。产品代码不引用私有实验文件。相同种子可以固定开局条件，远端模型输出仍有随机性。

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

`resolveHarnessConfig` 校验并补齐字段，`resolveGameHarnesses` 检查覆盖表中的座位编号，逐座位调用 `resolvePlayerHarnessConfig`。优先级从低到高为产品默认值、本局覆盖、座位覆盖。解析只需座位数量和编号，不读取角色或其他玩家的心证。每个结果独立冻结，开局后修改输入不会影响本局。

## 两个开关的边界

| 关闭的字段 | 省略的内容 | 仍然保留 |
| --- | --- | --- |
| `context.includePersona` | 人设段、姓名、特征、说话风格、隐藏画像和入戏指令。身份首行和 Mock 发言改用无姓名模板。 | 座位、角色、阵营、能力、角色指南、游戏中的人设选择和原始存档。 |
| `context.includePerspective` | 跳过 `buildPerspective`，不添加个人提示段。 | 身份知识、局势、公开任务结果、组队表决历史和历史策略选出的发言。 |

两项都不控制游戏规则、信息投影、合法候选、输出格式或校验。开启 Perspective 时没有合适事实仍省略整个段落。Mock 没有个人提示生成步骤，切换 Perspective 不改变随机策略。

Persona 开关作用于模型上下文与模板发言。浏览器到本应用 API 的原请求仍包含本人静态人设和视图中的显示名，以保持协议及兜底兼容。公开发言可能提到人名，或留下先前发言的风格线索，原文不会被改写。做消融时应从新局开始。

## 公开历史进入 Prompt 的路径

[历史模块](../../src/lib/ai/harness/history.ts) 从本座位 PlayerView 中读取已结算的任务、提议和公开发言。选择模块按提议划分新旧发言，提取原文片段，渲染模块通过双语语料把事实和玩家陈述分开。预算作用于已转义的摘录行。默认 full 保留原文及原有点名规则。

压缩策略将最终可见的点名者交给 Perspective。Memory 独立选好本人的近期记录，再隐藏未保留原文的公开动作文本。驱动和 Prompt 入口复用同一检查，直接调用和远端请求均受保护。仅注册 `onHistoryTrace` 时驱动才额外计算对照指标。详见[历史管理与对照数据](./history.md)。

## 持续认知与反思

启用 [social_v1](./social-reasoning.md) 后，驱动按座位从已提交决策重建上次看到的任务和提议数，以及待核对的发言预测。Prompt 结合本人角色、当前动作和新结果选择反思问题。信任、身份推断与他人视角分别合并。表决核对只读已结算的公开提议，态度解读只允许使用当前历史策略保留的后续回应。新策略与原决策共用一次请求。

## 恢复与扩展

任一座位启用反思时使用版本 4，沿用稀疏增量和按座位配置，历史配置缺省代表 full。终局揭晓后由同一投影生成当局和历史复盘中的认知变化。带投影的复盘为版本 2，未启用或没有有效记录时继续使用版本 1。

[存档协议](../game-recovery.md) 版本 1 固定为 full 和 none。版本 2 固定 full 并支持混合记忆。版本 3 增加逐座位历史配置。Persona、Perspective 的非默认配置仍限于无检查点的独立调用。模型输出的动作和记忆分开校验，增量在 reduce 成功后与提交游标同步写入。恢复时从同一快照的 decisions 和已提交增量重建。具体配置、调用和观测示例见[记忆管理](./memory.md)。

将来新增可切换策略时，先说明它需要哪些获准输入和怎样衡量收益，再增加实际可用的配置、默认值、组装逻辑及边界测试。若策略产生跨回合状态，先设计隔离、版本和恢复语义。具体安排见[路线图](./roadmap.md)。
