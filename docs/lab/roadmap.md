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
| 3.0 · Experiment Environment & Isolation | 独立环境与隔离 | 本地说明页和单局 Mock 验证，见[架构](./architecture.md) |
| 3A · Experiment Specification & Evaluation Design | 实验与评价协议 | 定义实验单位、变量、对照分组、指标、数据结构、版本及复现规则 |
| 3B · Preset Manager | 管理配置 | Harness、Model、Scenario、Evaluation 和 Experiment 五类 Preset。按名称选择完整实验，支持解析、冻结、版本、差异和受控变量检查 |
| 3C · Headless Experiment Runner | 运行实验 | Mock / Remote、固定种子、批量对局、全桌统一、阵营对抗与互换配对、单座替换、固定局面、逐座位 Harness 与模型、并发、预算、中断恢复 |
| 3D · Telemetry & Storage | 本地采集与存储 | 保存配置快照、Git 提交、初始状态、座位、角色、人设、每次决策与实际模型调用、Token、延迟、费用、重试、历史、记忆、反思、经验观测、事件和结果。支持从原始记录重算指标 |
| 4A · Evaluation Engine | 统一评价 | Game Performance、Cognitive Performance、Decision Quality、Social Performance、Engineering Reliability、Cost & Efficiency |
| 4B · Local Lab UI | 本地控制与分析 | Dashboard、Preset Management、Run Experiment、Results & Comparison、Game Inspector |
| 4C · Advanced Evaluation | 高级评价 | Belief Evaluation、Brier Score、Calibration、Identity Inference、Prediction Accuracy、LLM-as-a-Judge、Scenario-based Benchmark |
| 5 · Research Experiments | 研究与报告 | 控制变量实验、消融、模型对比、统计分析和研究报告 |

3A 及之后均为规划。在整版对照中固定模型，跨模型对照中固定 Harness。要归因到单个模块需单独设计消融。阵营交换、座位控制与统计单位的示例见 [Harness 实验设想](../harness/roadmap.md#实验设想)。
