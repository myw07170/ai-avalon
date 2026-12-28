# Experience · 跨局经验学习

正式游戏将保存复盘、使用经验和生成经验分开。登录后的真实模型游戏继续使用 `reflective-experience-v1`。开局在事务中冻结账号经验库，局内选择、合法性校验和座位隔离沿用原逻辑。配置中的 `learn` 表示支持学习，不构成用户授权。结算、恢复、登录、打开任意页面和轮询都不会发起学习。

## 操作与费用

在结算或历史复盘中选择「从本局学习经验」。经验库的「从历史对局学习」打开历史列表，可勾选最多三局未学习的对局。预览显示来源、可用方式、调用上限与预算。仅在确认后登记任务。已完成、失败和部分完成的对局可从详情查看报告及允许的后续操作。再次完整学习需二次确认，已成功学习过的来源仅允许补充去重后的新策略。

- 平台局使用部署的平台模型。确认后可关页，后台继续。平台学习预算按 UTC 日限额计算，和游戏局数、Watcha 付费及每局 AI 调用计数完全独立。游戏余额为零也可学习。
- 自带模型局只使用原供应商、模型 ID 和经校验的地址。确认时逐局展示接收方，费用可能由供应商收取。密钥仅随前台继续请求传递，离开页面后需手动重新输入。旧局无法可靠确定原模型或地址时禁用，不能改用平台模型。
- 报告展示调用统计、原局条目变化、反例、跳过及失败原因。可以继续管理条目。已有策略的后续更改与原局报告分开展示。

## 数据生命周期

1. 服务端在开局事务中将账号库冻结到 `experience_game_snapshots`，以账号与游戏 UUID 定位。重复开局和 Watcha 等待支付沿用该快照。开始或接管时将快照交给驱动，之后检查点只携带配置、引用、决策索引和反馈。未登录网页和 Mock 局不接入正式库。
2. [决策编排](../../src/lib/ai/orchestrator.ts) 只从批次初始 PlayerView 选取通用、己方阵营和本人身份条目。服务端复核原批次的行动人、视图、动作、经验和预算。客户端只发送本轮选择结果。经验以转义 JSON 行放在私人认知之后，系统提示限定用途。引用字段出错只影响反馈。
3. 成功提交的 DecisionRecord 保留 eligible、injected、used、invalid 与字符数。单一合法动作不请求模型。兜底和救援不计采纳。并发和提前刺杀沿用原决策的提交与撤回边界。历史复盘和实时观战沿用白名单投影，不返回这些字段。
4. 结算原子保存复盘、关闭会话和清理存档。只有原有服务端终局路径可登记新来源，新来源要求会话存在服务端 AI 调用记录。读取该记录不会消费调用额度。旧版独立上传的复盘仍可查看，不授予新的学习资格。服务器按账号和会话读取历史 v1/v2 复盘，验证人数、角色构成、投票、任务结果、终局及摘要。迁移前的存档没有逐动作服务端签名，只能验证已保存记录的一致性。
5. `experience_sources` 独立于队列。新 v5 来源复用原复盘，只额外保留决策引用、轮次、条目版本、分类代次、语言和安全模型标识。不会为学习长期复制完整策略库、记忆、提示词、密钥或模型响应。结束后释放开局快照。旧任务尚在有效期时迁移可用引用，缺失字段不补造。
6. **详细学习**逐 AI 复盘，每批最多三席，最后整理一次。只将原对局已提交的本人决策用于对应席位。只评价版本仍匹配的原条目，不以新内容替代旧版本。模型分析不写入数据库，整理只接触通过校验的候选和评价。
7. **公开复盘学习**只调用一次，逐字段提取规则、发言、已结算的组队及投票、任务汇总、终局身份和胜负。排除个人任务票、未结算投票、私人知识、决策、反思及经验库。只允许最多三条 ADD，不能评价既有策略或推断引用。
8. 整理结果先持久化，再以账号锁和库 revision 写回。冲突只重算写回，成功步骤不重复调用。保留独立的来源证据索引、使用标志及历史报告。完成或用完补学次数清理中间结果，其他临时资料最多保留七天。删除历史复盘取消未发送步骤和迟到写回，清除来源、任务及报告，保留匿名策略、累计统计和当日预算消耗。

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

逐席复盘要求非空分析和两个数组。只有本席收到且版本匹配的经验可评价，没有符合条件的经验时必须返回 `"feedback":[]`。整体结构错误或数组超过上限（90 条评价、3 条建议）会使该席失败。结构合法后，逐条检查格式、范围和隐私。至少一条合规则保留合规项，全部被拒绝则失败。主动返回两个空数组表示没有可用发现，记为成功。整理和公开复盘仍整体校验操作列表。

步骤的 `metrics.rejected` 统计拒绝条数，`metrics.issue` 仅记录首个问题的固定错误码和受限字段路径，例如 `$.proposals[1].tags[0]`。失败时 `metrics.error` 区分 JSON 解析、结构、枚举、范围、隐私和内部异常。诊断不存放未知字段名、字段值、分析、模型原文或异常消息。历史 `INVALID_OUTPUT` 继续显示通用提示。补学只重发失败席位及整理请求，部分条目被剔除的成功席位不会自动重发。

- `GET /api/game-sessions` 返回历史摘要和学习状态。详情的 `GET /api/game-sessions/{id}/learning` 返回本人可用方式、步骤和结果。读取不会建任务或推进任务。
- `POST /api/experience/learning/preview` 只读核对 ids。确认时向同级 `start` 提交唯一 requestId、confirm、locale、items。每项包括 id、source、method、previous 和 again。原模型、对局、座位、调用数和预算由服务端查验。失败不部分入队。
- 同一账号每分钟最多六次新确认，一次最多一局领取模型步骤。领取租约 310 秒，已领取未发出可恢复，已发出无结果为 unknown，禁止自动重发。每次运行仅允许一次手动补学，发送失败座位及整理步骤，已成功的席位不重复请求。可能重复付费的请求会再次警告。
- 单局接口下的 POST retry、continue 绑定当前运行 ID。平台由即时 Worker 和 Cron 推进。自带模型仅在当前用户显式操作期间前台继续，禁止 Cron 代发。旧协议 claim、sent、retry 和 apply 不接受任务。
- `experience_usage` 独立统计平台已发送调用，任务保留未发送预算。记录可用的 Token、延迟、错误和估算费用。缺失价格或用量时不估算。模型自报、复盘评价和胜负均不足以单独证明因果收益。

运行 `npm test -- src/lib/ai/harness/experience src/lib/supabase/active-games.integration.test.ts --maxWorkers=2 --update=none`。另见[部署和恢复](../deploy-vercel-supabase.md#experience)和[存档协议](../game-recovery.md)。
