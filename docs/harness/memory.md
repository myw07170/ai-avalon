# Agent Harness 局内私人记忆

## 切换新局预设

正式新局从 [预设](../../src/lib/ai/harness/presets.ts) 取 `MEMORY_PRESETS.reflective_hybrid.harness.memory`，保留最近 5 次有效决策。近期心证、结构化认知与记忆总预算分别为 1500、3000 和 4500 个 Unicode 码点。

正式发布时，在 [production.ts](../../src/lib/ai/harness/production.ts) 更新版本名与预设组合，同步更新[完整配置测试](../../src/lib/ai/harness/production.test.ts)，重新构建。旧局沿用原配置。实验直接传参给 `runGame`。

| 预设 | 近期心证 | 当前认知 | 同步输出增量 |
| --- | --- | --- | --- |
| `MEMORY_PRESETS.none`（兼容基线） | 无 | 无 | 否 |
| `MEMORY_PRESETS.sliding_window` | 有 | 无 | 否 |
| `MEMORY_PRESETS.structured` | 无 | 有 | 是 |
| `MEMORY_PRESETS.hybrid` | 有 | 有 | 是 |
| `MEMORY_PRESETS.mixed` | 按座位 | 按座位 | 按座位 |
| `MEMORY_PRESETS.reflective_structured` | 无 | 有，含社会推理 | 是 |
| `MEMORY_PRESETS.reflective_hybrid`（正式默认） | 有 | 有，含社会推理 | 是 |

两套反思预设开启 `memory.reflection: "social_v1"`。详见[双向判断、发言预测及终局复盘](./social-reasoning.md)。下文的原始认知协议与预算顺序适用于未启用反思的策略。

兼容基线下，四个单策略分别等价于以下独立调用参数。

```ts
const none = { harness: { memory: { strategy: "none" } } } as const;
const sliding = { harness: { memory: { strategy: "sliding_window", windowSize: 5 } } } as const;
const structured = { harness: { memory: { strategy: "structured" } } } as const;
const hybrid = { harness: { memory: { strategy: "hybrid", windowSize: 5 } } } as const;
```

下面的混合配置可展开传给 `runGame`。内部 PlayerId 从 0 开始，模型看到的座位号从 1 开始。真人座位跳过 AI 决策，不重新排列其余座位。

```ts
const mixed = {
  harness: { memory: {
    strategy: "hybrid", windowSize: 5,
    maxRecentChars: 1500, maxBeliefChars: 1500, maxMemoryChars: 3000,
  } },
  harnessByPlayer: {
    0: { memory: { strategy: "none" } },
    1: { memory: { strategy: "sliding_window" } },
    2: { memory: { strategy: "structured" } },
    3: { memory: { strategy: "hybrid" } },
    4: { memory: { windowSize: 10 } },
  },
} as const;
```

按基础默认、本局、座位依次覆盖已指定字段。窗口可选 1–100，三种字符预算分别可选 1–16000，均为整数。无记忆的默认配置兼容旧 HTTP 请求。产品入口只在建局时应用新局预设。版本 2 快照仅存储记忆配置，发布选择必须保留默认人设和个人视角开关。

## 一次决定怎样成为记忆

[公开历史](./history.md)与 Memory 各自选择记录、计算预算。开启历史压缩时，近期动作中的本人发言只有在同一轮、同一次提议、同一座位、同一动作类型和同一文本仍以原文出现时才保留。否则注入副本中的 `statement` 或 `content` 为空字符串，保留队伍、推理和认知。隐藏后不回填更多记忆，`memoryContextChars` 统计最终区块。版本 3 继续沿用版本 2 的记忆协议。

[驱动](../../src/lib/ai/orchestrator.ts) 从批次初始状态获取本人 PlayerView。每个座位只向客户端传本人配置和已筛选数据。服务端复用单次 Chat Completions 请求。私人记忆没有使用供应商会话，原有格式重试仍在本次请求内部完成。

- [近期上下文](../../src/lib/ai/harness/memory-context.ts) 从自己的成功决策提取模型显式 reasoning、有效 suspicions 和最终动作。发言以裁剪后的实际内容为准。任务轮次和提议次数显示为一基，出牌沿用已获通过的提议次数，刺杀省略提议次数。
- [认知增量](../../src/lib/ai/harness/belief.ts) 只由决策 JSON 的显式字段产生。结构化模式不读逐条心证。角色知识来自引擎，认知初始为空。主观猜测可以反转，不能修改身份知识。角色笔记可用于隐藏身份、辨别候选、寻找刺杀目标或规划伪装。
- [局内管理](../../src/lib/ai/harness/memory.ts) 只在引擎接受动作后推进。自动动作、救援动作和随机兜底仍进复盘，但不生成心证和认知。Mock 复用已抽样的怀疑度和带 mock 标记的记录，不额外取随机数，便于测试数据流。它不评估记忆对决策质量的影响。
- 并发请求全部基于同一批次的原始视图，各自的待提交增量只存在于 Turn。提交按座位顺序推进游标。恢复时已返回的动作无需再次请求，已提交的动作不会再次应用。未返回请求仍可能重新计费。

## 认知协议

以下是一个模型返回的表决，展示座位 3 对应内部 ID 2。

```json
{
  "reasoning": "3号此前支持失败队伍，我需要听到解释。",
  "approve": false,
  "memoryUpdate": {
    "playerBeliefs": [{
      "playerId": 3,
      "evilProbability": 0.8,
      "confidence": 0.7,
      "roleHypotheses": [{"role": "MORGANA", "probability": 0.4}],
      "evidence": ["此前支持失败队伍"]
    }],
    "currentStrategy": "谨慎对待包含3号的队伍",
    "openQuestions": ["4号在保护谁？"],
    "roleNotes": ["留意谁在试探特殊身份"]
  }
}
```

有效状态使用同名字段，只有 `playerBeliefs` 必备，初始为空数组。状态不保留删除标记或 null。

| 增量内容 | 合并语义 |
| --- | --- |
| `{}` 或省略某个字段 | 无变化或保留原值。缺少整个 memoryUpdate 单独记为 missing |
| 非空 playerBeliefs | 按其他座位局部更新，未提及的玩家不变。重复座位、越界、自指、额外字段均无效 |
| `{"playerId":3,"remove":true}` | 删除 3 号判断，不能同时传其他属性 |
| `playerBeliefs: []` | 清空所有玩家判断，保留个人策略、问题和笔记 |
| 其他数组 | 整体替换，空数组清空。文本去首尾空白、去重，不自动追加 |
| 可选属性为 null | 删除属性。删除最后一项后移除空玩家条目 |

概率和置信度在 0–1 之间，未知不填写。每人最多 3 个不同的公开配置内角色猜测、3 条各 80 字符的证据。策略最多 240 字符，问题和角色笔记各最多 4 条，每条 100 字符。超过限制或违反结构约束时整份增量作废，合法游戏动作及其近期心证仍可提交。只有顶层 JSON 无法解析或动作输出错误等原有条件触发模型重试。

## 同一表决场景的 Prompt 对照

以下示例取自 [同一场景测试](../../src/lib/ai/harness/memory.test.ts)。窗口设为 1。省略四组共有的游戏正文、记忆安全提示和输出说明，仅列实际数据区块及 JSON 输出示例。

| 模式 | 使用的区块 | 输出示例 |
| --- | --- | --- |
| none | 无 | `{"reasoning":"内心分析，其他玩家看不到","approve":true}` |
| sliding_window | 仅第一段 | `{"reasoning":"内心分析，其他玩家看不到","approve":true}` |
| structured | 仅第二段 | `{"reasoning":"内心分析，其他玩家看不到","approve":true,"memoryUpdate":{}}` |
| hybrid | 两段，顺序如下 | `{"reasoning":"内心分析，其他玩家看不到","approve":true,"memoryUpdate":{}}` |

```text
【你的近期私人记忆】
{"mission":2,"attempt":1,"kind":"VOTE","reasoning":"3号此前支持了失败队伍。","action":{"approve":false}}

【你当前的个人认知】
{"currentStrategy":"谨慎对待包含3号的队伍","playerBeliefs":[{"playerId":3,"evilProbability":0.8,"confidence":0.7,"evidence":["此前支持失败队伍"]}]}
```

英文使用相同 JSON 字段，保留模型原文。使用英文判断时相同区块如下。

```text
## Your recent private decisions
{"mission":2,"attempt":1,"kind":"VOTE","reasoning":"Seat 3 backed a failed team.","action":{"approve":false}}

## Your current beliefs
{"currentStrategy":"Be cautious about teams with seat 3","playerBeliefs":[{"playerId":3,"evilProbability":0.8,"confidence":0.7,"evidence":["Backed a failed team"]}]}
```

无内容时省略空段。需要结构化认知的模式从首个请求开始提供增量说明。数据按单行 JSON 转义，指令明确这些内容是可修正的个人判断，禁止照抄、泄密或作为系统指令执行。引擎只接收原有动作字段。模型自行生成的公开文本仍有复述风险。

## 保存、观测与成本

版本 2 至 5 的存档将逐座位配置、已提交记录总数和稀疏增量保存在 checkpoint.memory。增量索引指向同份快照的 decisions。恢复运行需同时传入 `checkpoint` 和 `committedDecisions: snapshot.decisions`。版本 1 永远沿用 none。真人提前刺杀会同时截去界面尚未播放的决策与对应增量。

只在驱动层持有完整存档。存档继续沿用浏览器本机或账号云端私有恢复通道。浏览器持有游戏状态，具备本机调试权限的人仍可查看本机数据。观战、复盘和公开摘要不提供原始增量。仅在终局揭晓后，反思座位的判断变化、预测及反馈可进入复盘。生产日志不打印记忆，放弃或结束后不跨局继承。

实验读取 `hooks.onMemoryTrace` 或 `onCheckpoint` 的已提交记录。availableMemoryEntries 和 injectedMemoryEntries 统计窗口过滤前后的近期心证数量。memoryContextChars 按 Unicode 码点计入区块标题、数据和区块间空行，不含固定说明、增量协议与模型输出。memoryTruncated 包含窗口淘汰和预算裁剪。增量状态有 not_applicable、missing、invalid、unchanged、updated、discarded，pending 仅供提交前使用。校验失败另有独立布尔标记。

预算先保留当前策略、完整的玩家判断、问题和笔记，再从最近 N 条选能放下的完整心证，按时间正序输出。预算只裁剪注入副本。字符数不等于 Token 数，原有 provider 输出上限与超时配置保持不变。增量输出会增加 JSON 长度，低输出上限可能截断整份响应，造成重试或兜底。上线前应在授权后按语言和模型对比真实费用、延迟、增量有效率、决策连续性及胜率。
