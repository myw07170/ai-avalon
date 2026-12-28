# Phase 4B 接入指南

## 冻结经验扩展

结果的可选 experience 数组按组提供训练局数 games、候选池 pool、Top-K、策略与实际注入数 injected。validity = used / declared，coverage = used / injected，分母为零返回 null。tokens 和 systemTokens 分别记录可见经验模块与附加系统消息的估算。来源任务的 learning 与 curation 在 frozen.training 中分开记录，费用缺失时查看 known / calls。

本地 API 的 GET /api/experience-libraries 与 GET /api/learning-jobs 只读。POST /api/learning-jobs/estimate 对比模式，POST /api/learning-jobs/prepare 生成短期确认标识。只有 POST /api/learning-jobs 确认后才执行。暂停和取消使用任务 ID 下的 pause、cancel，审核使用 candidates。恢复、失败重试和未知请求重发分别通过 prepare 提交 resume、retry、unknown，重发未知请求需确认潜在重复费用。详见[经验操作指南](experience.md)。

[研究数据类型](../../lab/core/research.ts) · [评价结果](../../lab/core/engine.ts) · [对比与导出](../../lab/core/comparison.ts) · [指标定义](evaluation.md)

## 请求与状态

所有路径以 /api 为前缀，附 X-Avalon-Lab 请求头，值为 1。沿用本地同源限制，POST 需要 Origin 和 application/json。浏览器使用已有 api 包装器。错误响应含 error。无效选择、活动 Run 重算和结果未就绪时返回 400，非本机同源返回 403。

| 方法和路径 | 返回 |
| --- | --- |
| GET /catalog | 保留 metrics，新增 metricDefinitions，按 ID 获取双语名称、定义、模块、适用范围、统计单位、缺失规则和版本 |
| GET /runs/{id}/evaluation | EvaluationJob，含 status、revision、result、error |
| POST /runs/{id}/evaluation/recalculate | 空对象，202 返回任务。使用原快照和当前算法，不调用模型，不写运行事件 |
| GET /runs/{id}/evaluation/quality | 计划、启动、终局、尝试、丢失记录、配对和 Token 覆盖率、排除原因、警告 |
| GET /runs/{id}/evaluation/observations | 整体、A 及存在时的 B。逐组返回状态计数、覆盖率、资源和观测 |
| GET /runs/{id}/evaluation/pairs?cursor=0&limit=100 | Page&lt;PairResult&gt;，含 seed、pairId、gameIds、reasons、outcome。按计划顺序，未生成也占位。limit 为 1–250 |
| POST /evaluations/compare | Comparison，含 baselineRunId、studies 和 comparisons |
| POST /exports | 202 返回 ExportJob |
| GET /exports/{exportId} | ExportJob，ready 时提供 files 数组 |
| GET /exports/{exportId}/files/{fileId} | 附件流，需专用请求头。使用 fetch，禁止直接在 href 拼本地路径 |

运行进度停在稳定状态后请求评价，pending、running 时每 500 毫秒轮询，ready 时读取 result，failed 时展示重算。inactive 表示没有当前结果，活动状态应回到 progress。Resume 或取消时清空客户端旧结果，按 runId 和 revision 匹配响应。再次生成同修订评价时 generatedAt 会变化。

## 指标与观测

- result 含 schemaVersion、evaluationVersion、runId、revision、generatedAt、preset、metrics、effect、quality、observations、tokenAnalysis。原始代码与快照信息从 GET /runs/{id} 获取。
- metrics 是平铺的 Row 数组，联合键为 id、scope、group、field、unit。scope 为 complete_pairs、all_valid_games 或 run。group 为 A、B 或 null，null 表示共享或整体统计。G01 同组分项查看 G02、G03。G09、G10 每类一行。E01 每个 Token 字段一行。E04 以 request 或 decision 为前缀，可附状态和 mean、p50、p95。
- value 的 rate 为 0–1，界面乘 100。count、calls、tokens 和 ms 保持原单位。sampleSize 是实际样本量，比例及每局平均保留 numerator、denominator。coverage 是独立的比例对象，不能替代分母。confidence95 是上下界数组或 null。effect.value 和区间为 −1 至 1 的差值，展示时乘 100 并标注百分点。
- available 正常，partial 表示已知小计或覆盖不全，unavailable 数据不足，not_applicable 不适用，disabled 关闭。后面三者不画零值柱。关闭项跳过展示。具体分母和统计限制见[评价规范](evaluation.md)。
- observations 的 history、memory、reflection、experience 数值为合计，后缀 Known 为对应观测数，二者相除得到均值或布尔真值比例。枚举按字段名和类别计数，observed 表示存在回调记录。经验开关即便关闭也会记录，eligibleKnown 等缺省表示无回调计数。Reflection 仅适用于相关 Harness，覆盖率参照全部非自动决策。actions 按 committed、uncommitted 拆分。errors、parse 和 requests 是分类计数。
- 配对 outcome 为 A、B、split、incomplete 或 null。下钻使用已有 games/{gameId}、attempts、decisions、telemetry、calls 和 gameEvents 接口。过滤与分页见[原始数据契约](data-model.md)。浏览器返回值受[按种子授权](data-model.md#phase-4b-查询边界)限制。

## Token 分析 v1

`result.tokenAnalysis` 提供 version、tokenizer、rows，每行以 dimension 与 key 标识。known 按请求字段计数，profiles 是基础输入估算数，modules 是按已计量决策累计的各段估算。completeDecisions 和 completeGames 分别是 perDecision、perGame 的分母。详见[口径](token-analysis.md)。比较对象的 tokenDeltas 包含 key、baseline、current、delta、saving，节省率以小数表示。

## 比较与导出

比较请求示例如下，变量为真实 Run UUID。

```ts
const selection = {runIds: [first, second], baselineRunId: first};
const data = await api<Comparison>("evaluations/compare", "POST", selection);
const job = await api<ExportJob>("exports", "POST", {
  ...selection, format: "bundle", language: "zh"
});
```

比较选择 2–4 个互异的稳定 Run，导出允许 1–4 个。baselineRunId 必须在选项内。studies 保留每个 Run 的独立快照和结果。changes 提供路径及前后值，warnings 标明模式、场景、种子、版本、模型、Harness、样本与质量差异。deltas 按同键同版本对齐，delta 为当前减基准的原单位差值。自对弈与对抗的分组含义不一致时跳过分组差值。跨运行只作描述性比较。

format 可选 html、markdown、csv、jsonl、bundle。language 为 zh 或 en，默认 zh。完整包含双语。按 exportId 轮询 pending、running 至 ready 或 failed，重新生成需重新 POST。files 的 fileId、name、bytes 用于下载和展示。参考 [Runs 操作实现](../../lab/web/Research.tsx)和[文件字典](exports.md)。

## 工作台查询

以下均为 GET，page 从 0 开始，原始记录的 cursor 接口继续可用。

| 路径 | 参数与返回 |
| --- | --- |
| /runs | search、status（含 active、recoverable）、mode、execution、model、from、to、sort、page。model 精确匹配冻结模型 ID，execution 区分实际执行方式。返回总数 |
| /runs/{id}/games/search | seed、pairId、status、winner、reason、group（获胜组）、flag、fallback、rescue、page。返回总数、两阵营配置和异常 |
| /runs/{id}/inspect/{gameId} | attempt、decision 可选。默认最近尝试，拒绝来自其他局或尝试的标识。含时间线和交换局链接 |
| /runs/{id}/evaluation/pairs | games=1 附加局摘要和有效完整配对的座位。支持 outcome（A、B、split、incomplete）、cursor、limit，返回筛选总数 |
| /usage | groupBy 增加 provider、globalModel。区间只统计区间内开始的请求，预算按整个 Run 解释 |
| /usage/trend | from、to、zone。返回合计及按指定时区分组的有请求日期，默认 UTC |

日期使用带时区的 ISO 时间，左闭右开。导出限制与文件范围见[导出权限](exports.md)。
