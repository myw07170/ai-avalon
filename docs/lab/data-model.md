# 实验数据契约 v1

[配置与解析](presets.md) · [评价口径](evaluation.md)

[records.ts](../../lab/core/records.ts) 定义关联记录，复用现有引擎和 Orchestrator 的类型。外部输入使用 Zod 校验。Preset 仍用独立 JSON，实验执行数据在仓库根目录 lab-data/runs/lab.sqlite 中。评价模块开关不改变原始记录。

| 记录 | 关联与内容 |
| --- | --- |
| ExperimentRecord | experimentId、名称、创建时间、schemaVersion。可复用实验定义 |
| RunRecord | runId、experimentId、状态、创建/开始/结束时间、gitCommit、解析快照、运行参数。快照内含原始引用及所有被引用配置的 ID 和版本 |
| PairRecord | runId、pairId、seed、两局预分配 ID 和阵营对应关系、状态。未完成保留 incomplete。自对弈没有这一层 |
| GameRecord | runId、可空 pairId、gameId、GameConfig（人数、种子、角色池、任务表和变体）、语言、初始队长、组别、任务、刺杀结果与当时合法目标、winner、winReason、时间、状态及失败/人工取消标志 |
| PlayerRecord | gameId、playerId、显示座位、身份、阵营、人设 ID、组别、Harness 及模型引用。按座位还原具体分配 |
| LabDecision | decisionId、gameId、playerId、轮次、提议、决策种类、实际提交动作、来源、auto、fallback、rescued、合法性检查、重试上限、实际尝试数、耗时和状态 |
| LlmCall | callId、decisionId、Provider Profile、请求与实际模型、attemptIndex、输入/输出/总 Token、耗时、状态和错误类别。一次已发出的真实请求一行 |

局与配对标识在 Run 内唯一，预览使用确定性局部 ID。playerId、任务、提议和 attemptIndex 从 0 开始。页面 seat 与预览 initialLeader 从 1 开始，存储 initialLeaderId 为引擎编号。时间使用 UTC ISO 字符串，耗时使用单调时钟毫秒。未知值使用 null。状态包括 planned、running、completed、failed、cancelled 和 interrupted。

快照版本与用户 Preset 版本独立。启动前重新解析并校验，保存完整配置和代码版本。数据库迁移由 PRAGMA user_version 标记，当前为 1。原始记录和 run_summaries 派生摘要分表保存。

## SQLite 映射和恢复语义

1. experiments 标识来源，runs.snapshot 包含当次 Experiment、两组配置、场景、评价和版本。运行表保存 Git 提交、工作区状态、服务构建指纹、随机流方案、预算、时间与终止原因。submissions 保存已确认请求的幂等映射。run_events 记录近期事件。
2. pairs、games 和 players 使用 runId 关联。games.opening 保存规则、语言、初始随机数状态、队长和受控座位条件，good 和 evil 记录分组。每个游戏的多次执行分别保存在 game_attempts。game_events 依执行尝试和顺序保存引擎事件。计划分块生成，若在准备期间中止，未展开的种子范围由冻结的总数与已写入的游戏确定。
3. decisions.data 保存 LabDecision。每次非自动决策在调用之前分配 ID。onDecisionPrepared 记录准备状态，onDecision 提供裁剪后动作，onState 确认提交及 commitIndex。每次 Remote 发出前持久化决策和请求，按批次同步进度。Mock 每 16 批及结束时刷盘。强制中断可能丢失尚未刷盘的过程信息，已完成的游戏无需重跑。
4. llm_calls 每次尝试一行，按 decisionId、attemptIndex 关联。发出前原子占用预算，结束后保存脱敏 HTTP 或网络错误类别、实际模型和可用 usage。请求成功仅表示收到含消息的响应，动作有效性在决策层检查。输入和输出都有值时可派生总量并设置 totalDerived。崩溃遗留的 running 请求转为 interrupted 且 uncertain=1，保留预算，未确认的用量与延迟为 null。
5. 重启后没有自动模型请求。Resume 保留原 Run 和全部尝试，跳过已完成和已明确失败的游戏。Run Again 创建新 Run。原始数据不保存密钥、认证头、完整 Prompt、私下分析、原始模型响应或供应商错误正文。只保留引擎实际动作，检测到凭据的公开发言会脱敏。

完整评价和成本归因留待后续阶段。详见[评价规范](evaluation.md)和[运行指南](running-experiments.md)。
