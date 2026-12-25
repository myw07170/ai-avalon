# Experience · 跨局经验学习

`reflective-experience-v1` 在登录账号的真实模型新局中继续启用经验使用和赛后学习，沿用 `situational` 筛选与 `standard` 整理。局内反思与跨局经验分别存储，恢复旧局时保留原有配置。同一账号的所有人设共享可迁移策略，原文语言随条目保留，表达风格和对局语言由原有模块控制。大厅的「经验库」提供教学和管理，结算及历史复盘总览展示本局成果。引擎不依赖账号、存储或模型。

## 数据生命周期

1. 服务端在开局事务中将账号库冻结到 `experience_game_snapshots`，以账号与游戏 UUID 定位。重复开局和 Watcha 等待支付沿用该快照。开始或接管时将快照交给驱动，之后检查点只携带配置、引用、决策索引和反馈。未登录网页和 Mock 局不接入正式库。
2. [决策编排](../../src/lib/ai/orchestrator.ts) 只从批次初始 PlayerView 选取通用、己方阵营和本人身份条目。服务端复核原批次的行动人、视图、动作、经验和预算。客户端只发送本轮选择结果。经验以转义 JSON 行放在私人认知之后，系统提示限定用途。引用字段出错只影响反馈。
3. 成功提交的 DecisionRecord 保留 eligible、injected、used、invalid 与字符数。单一合法动作不请求模型。兜底和救援不计采纳。并发和提前刺杀沿用原决策的提交与撤回边界。历史复盘和实时观战沿用白名单投影，不返回这些字段。
4. 终局事务写入原始复盘，关闭会话，创建学习任务和步骤，清除进行中存档。复盘输入由服务端逐座位投影。完整公开记录、终局真相、开局身份知识、本人已提交决策和记忆分别提供。私人信息仅限对应座位。分析文本只供当次整理前校验，跨座位汇总仅使用反馈和策略候选。
5. 每个 AI 一次复盘，最多三个并发。所有座位结束后再整理一次。模型只提出建议。程序检查可见范围、证据、版本、锁定、状态、相似性、容量和分类重置代次。写回以账号事务锁和库 revision 做乐观并发控制，冲突时仅重新计算数据库更新。多局同一目标已被修订时跳过旧建议。
6. 完成后清理中间材料和快照。首轮失败、部分完成或等待密钥的材料最多保留七天，由定时任务清理。长期保留每局有限的成果摘要与步骤指标。删除历史复盘会取消待写入任务并清除该局明细，已经合入的匿名策略和累计统计继续保留。

## 筛选和更新

[配置及类型](../../src/lib/ai/harness/experience/model.ts) 提供关闭的 defaults 和正式启用的 enabled。每类默认 30 条，共 11 类。标题、策略和情境说明分别限制 60、320 和 160 个 Unicode 码点，每条保留 12 份近期反馈。服务器拒绝常见指令、座位引用、目录人设姓名和敏感格式，语义过滤有局限，用户可以停用或删除不合适的经验。

[筛选器](../../src/lib/ai/harness/experience/selection.ts) 先排除停用经验。必带忽略动作和情境，保存时按所有身份检查三类合计，不超过 4 条和 900 码点。自动条目必须命中动作和全部情境标签。默认 situational 分数为证据权重（−5 到 5）、匹配标签（每项 3 分，最多 9 分）、身份或阵营（4 或 2 分）和单动作（2 分）之和。evidence 仅按权重排序。并列按 ID 排序。相同正文或动作重叠且规范化双字组 Dice 相似度至少 0.82 的自动条目去重。对最终渲染区块整体计量，最多 8 条、1500 码点，超长条目跳过。码点不等于 Token。

[学习协议](../../src/lib/ai/harness/experience/learning.ts) 分别限制复盘和整理输入为 64000 码点。先压缩重复私人内容，保留公开记录，无法容纳时该步骤失败。每席最多三条新建议，整理最多十二项操作。每局同一条目最多一份评价，支持与反例冲突记 UNKNOWN。支持和削弱需要一致方向的评价。部分完成时只允许新增和记录证据。可学习的必带及停用条目允许修订，不能作为合并中消失的条目。锁定条目只积累独立统计和评价，推荐权重不动。用户手写和内容编辑默认锁定。状态变更不会隐式解锁。

## 无界面实验

下例在独立 Vitest 文件中运行。将固定的 `initial` 替换成不同积累程度的脱敏快照，使用相同种子、人设及客户端比较。传入自定义 experienceSelector 可替换排序，它仅接收有资格的条目和当前可见情境。按座位覆盖继续使用 harnessByPlayer。实验不读取产品数据库。

```ts
import { savedGame } from "@/lib/active-game/test-helpers";
import { createRng, toSpectatorView } from "@/lib/game";
import { createMockAiClient } from "@/lib/ai/mock";
import { runGame, type DecisionRecord } from "@/lib/ai/orchestrator";
import { enabled, emptyLibrary, memoryRepository, learnExperience } from "@/lib/ai/harness/experience";

const initial = emptyLibrary();
const repository = memoryRepository(initial);
const game = savedGame(31);
const rng = createRng(game.rngState);
const decisions: DecisionRecord[] = [];
const final = await runGame({
  state: game.checkpoint.state, client: createMockAiClient(rng), rng,
  harness: { experience: enabled }, experienceSnapshot: initial,
  hooks: {
    onCheckpoint(_, record) { if (record) decisions.push(record); },
    onExperienceTrace(t) { console.log(t.kind, t.injected.length, t.used.length); },
  },
});
await learnExperience({
  library: initial, decisions, view: toSpectatorView(final), locale: "zh",
}, {
  repository, config: enabled,
  reviewer: async () => ({ analysis: "离线验证", feedback: [], proposals: [] }),
  curator: async () => ({ operations: [] }),
  hooks: { onExperienceLearningTrace(t) { console.log(t.seat, t.latencyMs); } },
});
```

使用固定快照对照时关闭 learn 或省略学习入口。只学习时关闭 use。完整关闭时省略 experience 和学习调用即可。独立调用方负责将每个终局交给学习入口一次，保留原快照与配置。产品幂等性由数据库任务提供。Mock 只模拟记录，不代表策略收益。

## 运行和诊断

平台使用独立赛后预算，正常 N+1 次，不修改 game_sessions.ai_calls_used 或开局额度。已领取未发出的步骤在 310 秒租约届满后可重领。已标记发送而没有持久化结果的请求为 unknown，禁止自动重发。首轮失败时用户可明确补学一次，最多再发失败座位数加一次整理。自带模型在原页面自动推进，关闭后从复盘页输入原模型的 Key，密钥只随当前请求发送。

GET /api/game-sessions/{id}/learning 返回本人任务状态及条目变化。步骤区分 attempt、seat（−1 表示整理）、延迟、错误和可用的实际 Token 数。费率按部署的每百万 Token 美元价格配置，缺失时不估算。注入率按 injected / eligible，声明参考率按 used / injected。分母为零时记为无数据。模型自报、复盘评价和参与局胜负均不足以单独证明因果收益。

运行 `npm test -- src/lib/ai/harness/experience src/lib/supabase/active-games.integration.test.ts --maxWorkers=2 --update=none`。另见[部署和恢复](../deploy-vercel-supabase.md#experience)和[存档协议](../game-recovery.md)。
