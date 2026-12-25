# 持续认知与社会推理

`social_v1` 让一位 AI 在自己的下一次决策中重看新证据，修正身份假设、判断可信度和对别人看法的猜测。它复用正常决策请求，不在结算阶段额外调模型。设计参考 [Generative Agents 的记忆与反思](https://arxiv.org/abs/2304.03442) 和 [ReCon 的阿瓦隆视角推理](https://arxiv.org/abs/2310.01320)。这里使用单次调用内的结构化增量，未复现论文中的完整实验。

## 启用和对照

网页正式新局由 [production.ts](../../src/lib/ai/harness/production.ts) 选用 `reflective-experience-v1`。所有 AI 通过 `reflective_hybrid` 启用 `social_v1`，同时保留近期心证和结构化认知。旧局按自己的配置恢复。独立实验直接传参给 `runGame`。

```ts
import { MEMORY_PRESETS } from "@/lib/ai/harness/presets";

const options = {
  ...MEMORY_PRESETS.reflective_structured,
  harnessByPlayer: {
    0: { memory: { reflection: "none", strategy: "none" } },
    2: MEMORY_PRESETS.reflective_hybrid.harness,
  },
};
```

示例让 1 号关闭记忆，3 号额外带最近 5 次心证。也可只设 `harnessByPlayer: { 2: MEMORY_PRESETS.reflective_structured.harness }`，其他座位沿用兼容基线。真人不产生判断。两套预设的认知、近期心证和总预算分别为 3000、1500 和 4500 个 Unicode 码点。省略 reflection 沿用上层设置，基线省略等效于 none。social_v1 仅支持 structured 和 hybrid。

## 一次反思的输入和输出

[反思模块](../../src/lib/ai/harness/reflection.ts) 逐座位比较上次有效决策和本次 PlayerView 中的已结算任务、提议数量。首次行动区分已知和未知。新任务优先触发复盘并结合失败票数和门槛，出现新表决时对照之前表态，强制通过没有票型。刺杀前也检查新结果。没有后续行动的座位不会收到额外请求。

每次将阶段问题与当前角色问题组合。梅林关注身份暴露及本局可能存在的莫德雷德，派西维尔对称比较两席，忠臣验证建议。刺客追踪早期辨识能力，莫甘娜推测派西维尔对伪装的看法，莫德雷德权衡隐蔽与破坏，奥伯伦猜测未知同伙，爪牙评估暴露风险。引擎知识优先。角色提示和记忆都不能改变合法动作集。

以下是一次组队或讨论时的模型增量。展示座位从 1 开始。模型响应经校验后转成内部编号，整个增量仍与动作分开处理。

```json
{
  "memoryUpdate": {
    "playerBeliefs": [{
      "playerId": 4,
      "evilProbability": 0.15,
      "trust": 0.35,
      "confidence": 0.6,
      "roleHypotheses": [{"role": "MERLIN", "probability": 0.25}],
      "evidence": ["第二轮任务前排除了可疑队员"],
      "counterEvidence": ["已有公开票型支持同样的选择"],
      "perceivedBy": {
        "evilProbability": 0.7,
        "evidence": ["他连续追问我的组队理由"]
      }
    }],
    "speechPrediction": {
      "playerId": 4, "suspicion": "down", "approve": true,
      "reason": "我解释了改票前后的队伍差异"
    }
  }
}
```

- trust 衡量建议是否值得采纳，独立于阵营概率。perceivedBy 表示本人推测对方怎样看自己，内部字段按属性合并。概率和置信度取 0–1，未知可省略，null 删除。角色假设、证据沿用[私人记忆](./memory.md)限制。counterEvidence 最多两条，每条 80 字符。
- 每次公开发言可预测一名其他玩家的反应。reason 最多 80 字符。suspicion（up、down、same）、role（对方猜我的角色）、approve（本次提议的布尔表决）至少一项。发言被裁剪时丢弃预测。仅在引擎接受动作后用记录索引绑定原发言、轮次和提议。
- 待核对预测优先进入预算，然后是策略、当前队伍、近期更新的座位及其余判断。历史压缩不会为本模块重新引入被省略的发言。只有目标在同一次提议中晚于本人发言且仍有可见原文或摘录时，模型才能提交 `predictionFeedback`。字段为 outcome（supported、contradicted、unknown）和 evidence（最多 80 字符）。每次预测只接受一次态度反馈。没有可见回应时保持未知。
- 表决独立按提议匹配已公开票型。预测命中不能证明对方信任自己或因为这句话改票。终局复盘也能直接核对最后一次表决。强制通过或缺票标为未知。

## 存档、复盘与验证

启用反思时，接入账号经验的进行中对局使用 v5，其余使用 v4。两者均保存正式预设的 `hybrid` 历史配置。旧局缺省历史配置代表 `full`。按已提交决策和稀疏增量顺序重建个人进度。待提交返回值仍保留在原批次。回退时一并截断。自动动作、救援、随机兜底和被取消的请求均不更新认知。

[复盘投影](../../src/lib/reflection-review.ts) 只在终局揭晓后生成。按行动索引保存变化的判断、撤回、预测和回应解读。角色真相、发言和表决来自原复盘。投影排除私人策略、问题、角色笔记、调试信息和原始增量。含有效投影的复盘使用 v2，其余继续使用 v1。沿用账号私有 JSON 存储，无需迁移。实时观战和历史列表不提供此投影。

运行 `npm test -- src/lib/ai/harness/reflection.test.ts src/lib/ai/harness/memory-game.test.ts --maxWorkers=2 --update=false` 验证可控 Provider 和 Mock。观察 `hooks.onMemoryTrace` 的 reflection，读取首次行动、任务后、表决后标记、改变判断的玩家数、是否预测、上一预测的表决状态与态度反馈。结合 memoryTruncated、memoryContextChars、重试、兜底与 latencyMs 排查预算。Mock 只模拟数据流。

真实对照需另行授权预算。配对固定开局、模型参数、语言和公开历史，比较 none、structured、reflective_structured、reflective_hybrid。隔离反思收益时给 structured 设置相同字符预算。按轮计算未知目标的梅林 Top-1/Top-2、阵营概率误差和覆盖率，单独复核新证据后的改判。表决命中率只统计有实际票的预测，另报预测覆盖率，态度反馈单列。结合胜率、刺杀、组队、发言抽查、延迟及供应商实际用量评估。字符数不能推算实际费用。
