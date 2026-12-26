# AI Avalon Lab 研究路线

目标是用同一套产品核心开展可配置、可复现、可量化的多智能体实验。正式产品发布独立进行。本文维护研究计划，实际交付和验收见[进度](./progress.md)。

## 十个研究问题

1. 公开历史的窗口选择和压缩策略如何影响事实利用与决策表现？
2. 私人记忆的范围、结构与预算如何影响跨轮博弈？
3. Social Reflection 能否改善身份推理和决策质量？
4. 不同完整 Agent Harness 的整体表现有何差异？
5. Persona 与 Perspective 分别怎样影响发言、行动和一致性？
6. 跨局经验的积累与检索各自带来多少收益？
7. 固定 Harness 时，不同 LLM 的表现如何？
8. Harness 的效果是否随模型能力变化？
9. 多阶段推理、规划与验证分别在哪些局面有效？
10. 能力提升是否值得相应的 Token 消耗、延迟和运行成本？

## 分阶段建设

| 阶段 | 目标 | 能力边界 |
| --- | --- | --- |
| 3.0 · Experiment Environment & Isolation | 已完成 | 独立环境和单局 Mock 验证，见[架构](./architecture.md) |
| 3A · Evaluation Specification | 已完成 | [16 项评价指标](evaluation.md)、[数据契约](data-model.md)、统计和复现规则 |
| 3B · Preset Manager & Configuration UI | 已完成 | [Provider 与五类 Preset](presets.md)、本地配置台、校验、快照、差异和按座位预览 |
| 3C · Headless Experiment Runner | 运行实验 | Mock / Remote、固定种子、批量对局、全桌统一、阵营对抗与互换配对、单座替换、固定局面、逐座位 Harness 与模型、并发、预算、中断恢复 |
| 3D · Telemetry & Storage | 本地采集与存储 | 保存配置快照、Git 提交、初始状态、座位、角色、人设、每次决策与实际模型调用、Token、延迟、费用、重试、历史、记忆、反思、经验观测、事件和结果。支持从原始记录重算指标 |
| 4A · Evaluation Engine | 统计分析 | Game Performance、Reliability、Efficiency 的聚合、配对分析、置信区间及报告 |
| 4B · Local Lab UI | 扩展控制与分析 | 在现有配置台上增加运行进度、历史、结果对比和 Game Inspector |
| 4C · Advanced Evaluation | 可选方向 | 认知、二阶认知与复杂记忆评价 |
| 5 · Research Experiments | 研究与报告 | 控制变量实验、消融、模型对比、统计分析和研究报告 |

3C 及之后为规划。在整版对照中固定模型，跨模型对照中固定 Harness。要归因到单个模块需单独设计消融。阵营交换、座位控制与统计单位的示例见 [Harness 实验设想](../harness/roadmap.md#实验设想)。
