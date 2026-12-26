# 实验数据契约 v1

[配置与解析](presets.md) · [评价口径](evaluation.md)

[records.ts](../../lab/core/records.ts) 定义关联记录，复用现有引擎和 Orchestrator 的类型。外部输入使用 Zod 校验。以下层级用于后续运行与存储，目前只有 Preset 文件持久化。选择不同评价模块不会改变记录要求。

| 记录 | 关联与内容 |
| --- | --- |
| ExperimentRecord | experimentId、名称、创建时间、schemaVersion。可复用实验定义 |
| RunRecord | runId、experimentId、状态、创建/开始/结束时间、gitCommit、解析快照、运行参数。快照内含原始引用及所有被引用配置的 ID 和版本 |
| PairRecord | runId、pairId、seed、两局预分配 ID 和阵营对应关系、状态。未完成保留 incomplete。自对弈没有这一层 |
| GameRecord | runId、可空 pairId、gameId、GameConfig（人数、种子、角色池、任务表和变体）、语言、初始队长、组别、任务、刺杀结果与当时合法目标、winner、winReason、时间、状态及失败/人工取消标志 |
| PlayerRecord | gameId、playerId、显示座位、身份、阵营、人设 ID、组别、Harness 及模型引用。按座位还原具体分配 |
| LabDecision | decisionId、gameId、playerId、轮次、提议、决策种类、实际提交动作、来源、auto、fallback、rescued、合法性检查、重试上限、实际尝试数、耗时和状态 |
| LlmCall | callId、decisionId、Provider Profile、请求与实际模型、attemptIndex、输入/输出/总 Token、耗时、状态和错误类别。一次已发出的真实请求一行 |

局与配对标识在 Run 内唯一，预览使用确定性局部 ID。playerId、任务、提议和 attemptIndex 从 0 开始。页面 seat 与预览 initialLeader 从 1 开始，存储 initialLeaderId 为引擎编号。时间使用 UTC ISO 字符串，耗时使用单调时钟毫秒。未发生、不可得或未结束的字段为 null，计数为零表示已知的零。状态包括 planned、running、completed、failed、cancelled。调用从实际发出开始记录。

快照版本与用户 Preset 版本独立。当前解析结果做深冻结，模板缺少模型时不能产生有效运行快照。Phase 3C 在运行前重新解析和检查条件，Phase 3D 将当次快照及代码提交独立保存，禁止用当前目录里的 Preset 覆盖旧 Run。当前没有运行记录、数据库或完整指标计算。

## Phase 3D 观测缺口

1. 在驱动分配 runId、pairId、gameId 以及本局座位表，保存初始 RNG 状态和版本。每次调用 AiClient.decide 前分配 decisionId，并发任务通过独立上下文关联，避免按返回顺序猜测玩家。
2. 在真实请求发出与结束处关联 callId、attemptIndex、请求模型、响应模型、原始 usage、错误类别、耗时和取消状态。使用现有 fetchFn、onUsage 等边界补充缺失观测。当前 onUsage 仅在合法输入和输出计数同时存在时触发，不足以还原所有尝试。请求失败可能没有 DecisionRecord。
3. Orchestrator 在使用部分记忆或经验时主动移除 result.debug，attempts 也只在部分路径保留。maxRetries 是配置上限。重试统计应按实际发送的调用关联，不能将 debug 作为唯一来源。决策和请求分别计时。
4. 在合法性校验、动作提交、终局及中断处记录是否进入检查、兜底和救援、实际动作、刺杀合法候选、轮次与失败原因。保留未提交决策的实际资源消耗。onDecision 主要观测已提交动作，无法覆盖所有失败与取消。
5. 记录脱敏类别和必要数值，不采集密钥、认证头、完整 Prompt、原始响应或供应商错误正文。隐藏身份、未结算票、他人私有状态只由可信驱动持有。分析结果与原始记录分开。

后续按 [评价规范](evaluation.md) 重新计算指标。无需改变模型输出协议或增加认知采集。
