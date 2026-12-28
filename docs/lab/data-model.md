# 实验原始数据与查询契约 · SQLite v7

[配置与解析](presets.md) · [评价口径](evaluation.md) · [运行指南](running-experiments.md)

数据库位于仓库根目录 `lab-data/runs/lab.sqlite`。服务启动后独占该库。网页只通过同源管理 API 获取数据。研究者应把身份真值、任务票来源和逐座位动作视为本地私有数据。AI 始终只接收自己的 PlayerView 和授权上下文。

## 版本与关联

[数据库定义](../../lab/server/database.ts) 按 `PRAGMA user_version` 顺序执行 v1 至 v7 迁移。持有独占锁后，在同一个事务内建表、建索引、更新版本。失败回滚，遇到更高版本拒绝启动。升级前停服备份整个 `lab-data/`，保留 runs、exports 和预设。降级需还原备份。v2 补齐分页索引所需的 ownerRunId，v3 保留旧摘要、快照及原始数据，旧请求的 parseStatus 为空。v4 保留升级前 ready 评价及配对副本 evaluations_v3、evaluation_pairs_v3，活动评价缓存按原逻辑重算。v5 增加对局索引与可选的私人快照，既有 Run 的 schemaVersion 和冻结配置不改写。新 Run 记录版本为 5，冻结快照为 1，Preset 版本独立。评价结果与研究数据分别采用 schemaVersion 1，计算规则版本为 4b.2。

[记录类型](../../lab/core/records.ts) 和 [运行类型](../../lab/core/runs.ts) 是 Phase 4A 的读取入口。

| SQLite 表 | TypeScript 类型与关联 |
| --- | --- |
| experiments、runs | ExperimentRecord 标识实验来源，runId 唯一。RunRecord / Details 含 experimentId、sourceId、snapshot、Git commit、dirty、build、rng、时间和预算。实验定义以各次 snapshot.experiment 为准，同一 ID 的版本和草稿可能不同 |
| submissions、run_segments、run_events | 确认 token 幂等映射。Segment 记录每段执行的 baseMs、elapsedMs、开始、结束、状态和原因。RunEvent 按 id 递增，状态事件含 status，普通进度事件的 status 为空 |
| pairs | PairRecord 以 (runId,pairId) 定位，含两个 gameIds、种子、交换关系、openingValid、状态及不完整原因。自对弈没有配对 |
| games、players | GameSummary / GameRecord 以 (runId,gameId) 定位。opening 含规则、语言、初始随机状态、队长、座位、角色和人设。PlayerRecord 以 playerId 定位，按 groupId 从冻结组取得 Harness 和模型版本及参数 |
| game_attempts、game_events | 每次执行有独立 gameAttemptId。GameAttempt.attemptIndex 是该局尝试序号。result 保存最近刷盘的任务历史、刺杀及实际候选、胜负。AttemptEvent 按 (gameAttemptId,position) 定序 |
| decisions | decisionId 唯一，外键关联 gameAttemptId。data 为 LabDecision。batchIndex 标识同一尝试中的并发批次，playerId 标识行动人，commitIndex 是实际提交顺序 |
| harness_observations | 每个新决策最多一条，按 decisionId 关联。ObservationRecord 含 history、memory、experience 和可空的 profile。reflection 是 memory 的可选成员 |
| llm_calls | 每次预算占用生成独立 callId。CallRecord 按 (decisionId,attemptIndex) 唯一，关联 runId。该 attemptIndex 表示同一决策的请求序号 |
| game_library | archiveId 主键，(runId, gameId) 唯一，保留实际完成尝试、来源和筛选摘要 |
| game_archives | 每局最多一个独立的压缩 GameArchiveV1。没有独立副本时引用原始记录 |
| game_annotations、game_tags、library_exclusions | 收藏、备注、标签及可恢复的移除标记，均随库内实体删除 |
| decision_snapshots | 按 Run、Game、Attempt、Decision 保存状态、座位、能力和详细引用。状态包含 started、prepared、committed、discarded、failed、interrupted |
| trace_blobs | 内容摘要去重，压缩保存合法观察、私人状态、配置和 Prompt，回收时核对所有引用 |
| export_runs、cleanup_jobs | 研究导出与来源多对多关联，撤销下载和待清理文件清单同事务提交 |
| run_lineage | 删除原始 Run 后仍可追踪重跑来源 ID |
| run_summaries | 可重建的基础摘要，与原始记录分离。暂停和中断时为阶段性结果，Resume 时删除并在下次结算重建 |
| evaluations | 每个 runId 当前的 revision、version、status、error 和结果 JSON。revision 是对应 Run 的最新事件 ID，缺少事件时为 0 |
| evaluation_pairs | 主键 (runId, seed)，检查原因、受影响局号及配对结果。父评价删除时级联删除 |
| exports | exportId、status 和可下载文件清单。实际文件位于 exports 子目录。已发布文件保留生成时的 Run 修订 |

playerId、missionIndex、proposalAttempt、批次、提交和尝试序号从 0 开始。展示 seat 和进度 gameNumber 从 1 开始。时间戳使用 UTC ISO，耗时使用单调时钟毫秒。预览和执行的随机流方案为 mulberry32/isolated-turn-v1。

## 读取接口

GET 请求附带 `X-Avalon-Lab: 1`。所有路径以 `/api` 为前缀。服务端可使用已打开的 Manager，或对同一个 Database 构造 [Queries](../../lab/server/queries.ts)，不要在服务运行时打开第二个数据库连接。

| 路径 | 数据 |
| --- | --- |
| /runs?page=0 | 历史 Run，每页 20 条，活动 Run 优先 |
| /runs/{id}、/progress、/results | 详情、实时进度、已有摘要。后两项追加到 Run 路径后 |
| /runs/{id}/games、/pairs | 分页局或配对，追加 /{gameId} 或 /{pairId} 读取单条详情 |
| /runs/{id}/attempts、/decisions、/calls、/telemetry | 尝试、决策、请求、逐决策观测 |
| /runs/{id}/events、/segments、/gameEvents | 运行事件、执行时间段、引擎事件 |
| /usage | 实验用量，查询参数见下文 |

明细列表返回 `Page<T> = {items, nextCursor}`。首请求省略 cursor，后续原样传入 nextCursor，null 表示结束。limit 默认 100，范围 1–250。按写入顺序翻页，提交顺序另看 commitIndex。游标只对同一查询和数据库有效。运行中记录会更新，正式评价应在结算后重新读取。

games 支持 pairId、gameId，pairs 支持 pairId。尝试及其下游记录可按 pairId、gameId、gameAttemptId 过滤，决策、请求和观测另可按 decisionId 过滤。事件和时间段以 Run 为范围。无观测的旧决策通过左连接保留。

```ts
const run = manager.details(runId);
for (const games of manager.batches(runId, "games", { limit: 100 })) {
  for (const g of games) {
    const detail = manager.game(runId, g.gameId);
    // 胜负样本以局为单位。成本分析还要读取中断、失败和取消尝试。
    for (const attempts of manager.batches(runId, "attempts", { gameId: detail.gameId })) {
      for (const { gameAttemptId } of attempts) {
        const filter = { gameAttemptId };
        for (const decisions of manager.batches(run.runId, "decisions", filter)) {
          // 按 decisionId 与 telemetry、calls 关联，按 commitIndex 还原动作。
          const committed = decisions.filter(d => d.commitIndex !== null);
        }
      }
    }
  }
}
```

## 观测与缺失

- 每个非自动决策在 onHistoryTrace 分配 ID，客户端及所有重试共用。onDecisionPrepared 填写 preparedAt、合法性、fallback、rescued 和延迟。onDecision 取裁剪后动作，随后成功的 onState 才写 committedAction 和 commitIndex。未提交决策不计入成功动作，重试次数取实际请求序号大于 0 的行数。
- History 保存策略、窗口、原始发言数、原文／压缩／丢弃数量、原始及注入字符数、compressionRatio 和 budgetTruncated。字符按 Unicode 码点统计，压缩率可为负。Mock 表示按相同视图渲染的长度。
- Memory 保存策略、窗口、可用及注入条数、字符数、截断、更新状态和校验失败。Reflection 保存 first、afterMission、afterVote、missions、proposals、changedPlayers、predictionMade、predictionStatus、feedback。未触发回调或可选字段不存在时无观测，不能按否定或零处理。
- Experience 默认关闭，learn 固定关闭。使用冻结经验时记录符合条件、注入、声明、有效引用、格式长度与 Token 估算。自动动作没有 History、Memory 或模型请求。
- 旧记录缺失的字段返回 null 或可选字段缺省。v1 仍可读取 games.missionResults 和已保存的候选，无法补出尝试结果、细粒度观测或时间段。正常无任务的终局有空数组，与未知不同。
- Remote 发送前同事务保存决策、History、调用行及预算。按批次刷盘，并发准备完成时额外记录。Mock 每 16 批及结束时刷盘。强制终止可能丢失上次刷盘后的过程观测。恢复通过同一开局新建尝试，保留之前所有已写入数据。崩溃段 endedAt 未知，累计时间截至最后持久化点。
- 禁止保存认证头、密钥、隐藏推理、模型原始响应或供应商错误正文。basic 不保存完整 Prompt 或私人记忆。仅显式开启 detailed 时按白名单记录脱敏的应用层内容，见[读取契约与权限](game-library.md)。公开动作按引擎实际提交内容记录，命中凭据检查时脱敏。不要把原始库交给 Agent。

## 用量与评价边界

[用量查询](../../lab/server/usage.ts) 返回 UsagePage。groupBy 为 experiment（默认）、run 或 model，可传 experimentId、runId、page、from、to。每页 20 行，返回 rows 和 more。时间为带时区的 ISO 时间，使用请求开始时间的左闭右开区间。匹配 Run 包含区间内创建、开始执行、开始尝试或占用预算的运行。种子、计划局、完成局、尝试数均按匹配 Run 全程统计。model 按实验、Provider Profile 和请求模型分组，模型行中的局数不可跨模型相加，实际返回模型看 calls。

- 每个已占用请求一行。reserved 包括失败、取消、重试和未知请求，calls 排除 uncertain，inFlight 单列。重试是非未知请求中 attemptIndex 大于 0 的次数。extraAttemptReservations 是重跑尝试占用的额度，v1 缺少尝试序号时无法归属。
- 收到含消息内容的成功 HTTP 响应表示传输完成。模型动作格式问题、兜底及救援在决策层判断。failures 包含 timeout，timedOut 为其子集。进程死亡遗留的 running 请求变为 interrupted 且 uncertain 为真，保留原占用，不能假定免费。
- 已知 Token 分别求和，全部缺失为 null。输入与输出都有值时可推导缺失总量，标记 totalDerived。usageComplete 表示三个字段均可用。覆盖率分子为 inputKnown、outputKnown、totalKnown 或 completeKnown，分母为 reserved。零分母显示 N/A。Mock 请求为 0。
- 请求 parseStatus 为 valid、invalid_json、invalid_action 或 null。completed 只代表传输及消息结构成功。模型动作解析成功后仍可能触发 rescue。旧版、传输失败或解析前中断的请求不推断解析结果。
- 对抗评价只用完整交换配对。全部有效局另列。累计资源涵盖所有尝试。旧摘要按已提交动作计算，正式可靠性按实际响应与校验事件计算。详见[评价规范](evaluation.md)、[接口](evaluation-api.md)和[数据字典](exports.md)。

## Token 观测

v4 的 harness_observations.profile 保存分词器、版本、模块与完整输入估算、目标、裁剪原因和超限统计。llm_calls 新增 cachedTokens、reasoningTokens、estimatedInput、retryTokens，均可为空。前两项来自 Provider，后两项由本地分词得到。角色统计由服务端按种子计算 rolesUnlocked，仅已完成且解锁的局可归入角色维度。旧数据无历史正文回填。见[完整口径](token-analysis.md)。

## Phase 4B 查询边界

沿用现有解锁关系，无需新索引迁移。上文的原始类型供服务端使用。浏览器读取单局、尝试、事件、决策、请求和观测时经过字段白名单。决策标识以关系列为准，兼容旧版非 UUID 尝试。没有采集到的历史数据保持未知。

自对弈需要一局终结，对抗需要相同 Run 和种子的两局均终结。完成、失败、取消算终结。只对已完成局开放座位真值，失败和中断尝试不开放私有投票动作。未开放时身份列表为空，决策的玩家、类型及关联模型等字段可能为空。未结算投票始终隐藏。当前运行或可恢复运行覆盖的同人数未完成种子，在配置预览中也隐藏座位。已看到的启动前预览、已下载文件和直接读库不受浏览器限制。

## SQLite v7 · 经验与手动学习

数据库文件仍为 `lab-data/runs/lab.sqlite`。v7 只追加本地表和索引。Full Game 记录版本仍为 5，旧预设无需写回。未配置检索的组没有 frozen 字段。独立的 Replay 组复用同一结构，保留原 experienceSnapshot 空字段。

| 表 | 所有权和约束 |
|---|---|
| experience_libraries、experience_history | 库 ID 隔离可编辑内容。每次写入以库与 revision 校验旧内容，在同一事务保存新版本、操作原因和时间。历史全量内容可用于对照条目变更 |
| experience_snapshots | 快照 ID、库 ID、名称、创建时间、哈希和压缩内容。与当前库及来源 Run 无级联关系 |
| learning_jobs、learning_sources | 任务 ID、指纹、目标、状态、冻结模型与参考库、配置和来源清单。任务与 archive 的组合唯一 |
| learning_steps、learning_calls | 任务内按 seq 编排。每次发送独立登记占用、状态、用量和时长。缺少用量时预算保留预留值 |
| learning_candidates、learning_submissions | 候选 ID 标识审核状态。一次性确认 token 对应唯一任务，网络重试复用相同 ID |
| experience_uses | 按决策或回放步骤保存检索和引用 ID，关联 Run 和不可变快照。删除 Run 时清理相应观测 |

压缩内容包含共享 snapshot、Lab 来源 sources 和来源不完整标志 unknown。来源记录包含 archive、run、game、seed、开局哈希、任务、模型、学习模式和条目 ID。部分接受的记录先参与泄漏检测，整步审核完再计入训练局数。来源已确认但未新增条目的局仍计入训练规模。贡献局数要求当前仍有对应条目。

实验组 frozen 保存来源 ID、版本、SHA-256、训练规模、条目总数、候选池数量与有序 ID 哈希、来源任务成本及重叠结果。运行加载时核对内容和抽样结果。统计记录仅保存数值，获得权限后才能从 Inspector 查看条目 ID。详见[经验操作指南](experience.md)。

## SQLite v6 · Replay

v6 为追加迁移，保留以上 Full Game 契约。replay_sets、replay_sources、replay_samples、replay_answers 按数据集版本和样本键关联，来源为可失效的外部引用。replay_presets、replay_runs、replay_submissions 分别保存预设、冻结配置与评价缓存、幂等确认。replay_tasks、replay_checkpoints 按 Run、样本、组、重复关联。replay_steps 记录阶段与分词估算，replay_calls 关联各次实际请求。replay_events 记录状态和异常。

同源 API 新增 /api/replay-datasets、/api/replay-presets、/api/replay-runs。前者支持 scan、preview、cancel、details、freeze、update、example、import 和 export。运行接口通过 prepare 生成 10 分钟有效的确认，POST 根资源提交，按运行 ID 读取 progress、results 或提交 inspect、pause、cancel、export。续跑与重跑通过 prepare 的 operation 和 sourceId 指定。