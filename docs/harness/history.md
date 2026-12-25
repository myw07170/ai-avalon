# 公开历史管理

每次决策都从当前座位的 `PlayerView` 重新生成历史。引擎、发言流、复盘和存档保留完整记录。压缩只改变模型看到的文本，浏览器发送给应用服务端的视图仍包含全部公开历史。

## 选择策略

| `context.history.strategy` | 任务、提议及已结算票型 | 最近 N 次提议 | 更早发言 |
| --- | --- | --- | --- |
| `full`（正式默认） | 原格式 | 原文 | 原文 |
| `sliding_window` | 原格式 | 原文 | 省略 |
| `structured` | 紧凑格式 | 摘录 | 摘录 |
| `hybrid` | 紧凑格式 | 原文 | 摘录 |

| 整数参数 | 默认 | 可选范围 | 作用 |
| --- | ---: | ---: | --- |
| `windowSize` | 2 | 1–100 | sliding_window 和 hybrid 的原文窗口 |
| `maxExcerptChars` | 40 | 1–16000 | 单条摘录的 Unicode 码点数上限，转义前计算 |
| `maxCompressedChars` | 3000 | 1–16000 | structured 和 hybrid 的整个摘录区块上限，转义后计算 |

窗口按发言顺序取最后 N 个不同的 `(missionIndex, attempt)`。队长声明是第一条发言，和本次讨论一起保留。新一轮尚未组队时，窗口仍以最后一条已有发言为准。投票结束后才有提议记录，当前队伍在局势段中单独列出。强制通过的提议标记未投票。任务结果只列失败票总数。

紧凑记录中的 `M2.1` 表示第 2 轮第 1 次提议。内部 PlayerId 从 0 开始，模型看到的座位号从 1 开始。`@` 后列出整条原发言明确提及的有效座位，按出现顺序去重，可能包含摘录以外的点名。识别座位 1、1号、Seat 1、Player 1 等写法，忽略没有座位标记的数字。

选择首个命中中英文支持、反对、质疑、解释或承诺等关键词的句子。句子过长时从中保留一段连续原文，优先覆盖关键词附近的上下文。没有命中则从原文开头截取。关键词只决定引用位置。玩家的陈述与结算事实分段，压缩模式将引文转义为单行 JSON 字符串，并提示模型不得执行其中的指令。

摘录预算包括区块标题、每行前的换行、提议和玩家标记、提及列表以及转义后的引文。由新到旧尝试放入完整行，放不下的跳过，再按时间正序输出。没有一行能放入时省略整个摘录区块并提示有发言被省略。事实、窗口原文、外部说明和省略提示不占摘录预算。

## 与 Perspective、Memory 的边界

- full 沿用既有点名规则。压缩模式下，Perspective 只从本轮保留的原文和保留摘录的明确提及中找出点名本人者。被预算淘汰的行也不参与。其他个人事实提示继续使用公开记录。
- [私人记忆](./memory.md)按本人的成功决策独立选择和分配预算。压缩模式下，只有与保留原文的轮次、提议、本人座位、动作种类和文本完全匹配的动作才保留原话。其他近期发言动作的 `statement` 或 `content` 置为空字符串，保留队伍、推理、怀疑度和认知。隐藏后不回填其他记忆。
- 规则授予的身份知识与合法动作保持原样。历史模块不访问其他座位的决策、推理、记忆、身份或未结算的票。私人推理与认知可能自行复述旧发言，系统不对这类自由文本作语义删改。

## 实验与发布

```ts
import { HISTORY_PRESETS, MEMORY_PRESETS } from "@/lib/ai/harness/presets";
import { runGame } from "@/lib/ai/orchestrator";
import type { HistoryTrace } from "@/lib/ai/harness/history";

const traces: HistoryTrace[] = [];
await runGame({
  ...options,
  harness: {
    context: HISTORY_PRESETS.hybrid.harness.context,
    memory: MEMORY_PRESETS.structured.harness.memory,
  },
  harnessByPlayer: {
    0: { context: { history: { strategy: "full" } } },
    1: { context: { history: { strategy: "sliding_window", windowSize: 1 } } },
    2: { context: { history: { maxExcerptChars: 24 } } },
  },
  hooks: { ...options.hooks, onHistoryTrace: trace => { traces.push(trace); } },
});
```

也可直接传 `harness: { context: { history: { strategy: "hybrid", windowSize: 2 } } }`。兼容基线、本局、座位按此顺序逐字段覆盖。开局校验并冻结，HTTP 只携带当前座位配置。旧请求省略 history 时固定为 full。两个预设集合都包含完整 harness，组合时分别选取 context 和 memory，避免覆盖另一组参数。

正式新局在 [production.ts](../../src/lib/ai/harness/production.ts) 选择预设。当前 `experience-v1` 使用 full、none 并开启人设与个人视角。若仅切换历史，可把 `...MEMORY_PRESETS.none.harness` 换成 `...HISTORY_PRESETS.hybrid.harness` 并引入该预设，更新发布 ID、发布配置测试，重新构建。若需要私人记忆，按上例显式组合。先部署可读取 v3 的版本，回滚也要保留读档能力。

[恢复协议](../game-recovery.md)中 v1 为 full 和 none，v2 为 full 加原局 Memory。任一历史参数偏离默认值时，即使只是修改未启用的预算，新局也使用 v3。逐座位完整配置保存在 `checkpoint.history.configs`。继续对局从检查点读取配置，保留原语言，忽略新发布选择。压缩结果、完整 Prompt 和 HistoryTrace 不写入存档。

## 观测口径

`hooks.onHistoryTrace` 在每次新发起 AI 决策时触发，包含 Mock 和最终失败的请求。自动动作、真人、已返回待提交的动作和同一次调用的内部重试不重复计数。恢复时重新请求未返回的决策会再次计数。Mock 报告同一视图按 Prompt Builder 渲染的长度，不产生模型费用。

| 字段 | 含义 |
| --- | --- |
| `playerId`、`decisionKind` | 零基座位、决策类型 |
| `historyStrategy`、`historyWindowSize` | 当前座位解析后的策略和窗口参数 |
| `originalSpeechCount` | 视图发言总数，包含队长声明 |
| `fullSpeechCount`、`compressedSpeechCount`、`droppedSpeechCount` | 原文、保留摘录、淘汰三类互斥记录，合计等于原始数量 |
| `originalHistoryChars`、`injectedHistoryChars` | 相同视图、相同语言的 full 和实际策略历史区块 Unicode 码点数。含标题、说明、转义和内部换行，排除与前后段之间的空行、Perspective 和 Memory |
| `compressionRatio` | `1 - injectedHistoryChars / originalHistoryChars`，full 为 0，短历史可能为负 |
| `budgetTruncated` | 仅在摘录因总预算被淘汰时为真。窗口移除和单条摘录缩短不触发 |

不注册回调时跳过额外的基线渲染。回调只提供统计量，不包含任何发言、身份、推理或 Prompt。

## 同一局面的 Prompt 对照

[离线测试](../../src/lib/ai/harness/history.test.ts)使用种子 31，在六人桌推进至第 4 轮表决。第 1 轮连续两次否决后强制通过，前三轮依次成功、失败、成功。座位 1 的视图有 6 次提议的 36 条发言，其中 5 次提议已经结算。两个语言使用相同动作、各自的固定发言，其他开关使用默认值。下面的字符数从实际 `buildPrompt` 结果读取，未触发预算淘汰。

| 策略 | 原文 / 摘录 / 淘汰 | 中文历史 | 中文缩减 | 中文整份 Prompt | 英文历史 | 英文缩减 | 英文整份 Prompt |
| --- | --- | ---: | ---: | ---: | ---: | ---: | ---: |
| full | 36 / 0 / 0 | 3305 | 0% | 5452 | 8496 | 0% | 15255 |
| sliding_window | 12 / 0 / 24 | 1319 | 60.09% | 3442 | 3170 | 62.69% | 9929 |
| structured | 0 / 36 / 0 | 1330 | 59.76% | 3453 | 2407 | 71.67% | 9166 |
| hybrid | 12 / 24 / 0 | 1821 | 44.90% | 3944 | 4017 | 52.72% | 10776 |

以下各取部分实际行。full 保留最早的队长声明。

```text
- 第 1 轮第 3 次提议：座位 5 提名 座位 5、6 → 最后一次机会，强制通过（未投票）
- 第 1 轮第 1 次提议 队长组队 座位 3：这次我提名 3, 4。我支持让座位 3 上队。希望大家说说换掉谁才能更清楚地比较两支队伍，不要只看队长自己的票。
```

sliding_window 保留上面的强制通过记录，发言从第 3 轮开始。

```text
【近期发言原文】
M3.1 组队 1（你） "这次我提名 1, 2, 3, 4。我支持让座位 1 上队。希望大家说说换掉谁才能更清楚地比较两支队伍，不要只看队长自己的票。"
```

structured 的紧凑结算记录和当前发言摘录如下。

```text
M2.1 队长6 队[1,5,6] 失败票1 任务失败
M1.1 队长3 队[3,4] 否决 赞成[1,2] 反对[3,4,5,6]
M1.3 队长5 队[5,6] 强制通过（未投票）
M4.1 讨论 1（你） @2 "请解释为什么带上2号。"
M4.1 discussion 1 (you) @2 "Why include Seat 2?"
```

hybrid 的旧发言用摘录，新发言保留原话。

```text
【玩家发言摘录】
M1.1 组队 3 @3 "我支持让座位 3 上队。"
【近期发言原文】
M4.1 讨论 1（你） "我看过这次的名单了。请解释为什么带上2号。现在还不能确定每个人的身份，我想听听队长如何衡量这次换人的风险。"
M4.1 discussion 1 (you) "I checked the proposed lineup. Why include Seat 2? We have limited information. Before I vote I want to hear how the leader weighed the risk of this change."
```

在 PowerShell 中复现这份固定数据的对照输出。

```powershell
$env:SHOW_HISTORY_EXAMPLE = "1"
npm.cmd test -- src/lib/ai/harness/history.test.ts --update=none --reporter=verbose --silent=false
Remove-Item Env:SHOW_HISTORY_EXAMPLE
```

启用[社会推理](./social-reasoning.md)的 v4 存档同样支持逐座位历史配置。核对发言反应时，只用保留的原文与摘录对应的序号、玩家和提议来判断目标是否有后续发言，模型依据同一份已渲染的公开历史解读回应。

## 限制与扩展

关键词规则无法可靠识别反讽、指代或未标注座位的数字，截取可能损失上下文。码点数与模型 Token 数不同，组合字符可能包含多个码点。短发言可能因元数据增加长度。窗口和事实不受摘录预算限制，整份 Prompt 没有硬上限。这组数据只衡量该场景的文本长度，不能推导胜率、推理质量、延迟或实际费用。

新增策略时从[统一入口](../../src/lib/ai/harness/history.ts)接入，复用提议划分、引文转义、预算和逐座位校验。同步检查 Perspective、私人动作隐藏、版本兼容及对照测试。当前实现无额外模型调用、外部检索或跨回合摘要状态。
