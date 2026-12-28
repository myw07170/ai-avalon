# 研究报告、数据包与离线复算

启用[冻结经验](experience.md)后，研究包增加 experience.csv，按组列出来源摘要、规模、检索策略、引用分母与比率、Token 和实验费用。复算从脱敏统计重建指标，无需加载当前经验库。若要迁移经验正文和证据，使用 Experience Libraries 的独立 JSON 导出。

## 两种导出入口

本页描述研究报告和离线复算。单局或批量复盘用 [Game Library 的对局包](game-library.md)，格式为 avalon-game-v1，默认包含终局角色与已结算动作。详细包额外包含敏感的私人数据，须显式确认。两种对局包都从历史库导入，均不创建 Run。永久删除来源 Run 时，Lab 会整包清理相关研究导出，包括跨 Run 文件。

## 导出权限

活动 Run 等待稳定后再导出。任一选中运行暂停或中断时，HTML、Markdown 可分别选中文或英文，CSV 只生成 runs、metrics、pairs、resources、observations、comparison 和三张 Token 统计表。JSONL、完整 CSV 和 ZIP 需要所有运行均已完成、失败或取消。取消会永久结束续跑，谨慎操作。

manifest.json 中 scope 为 statistics 或 full。发布前及下载时校验 Run 修订和评价生成时间，旧下载链接可能失效。恢复、取消或重算后重新生成，保留旧文件作为当时快照。浏览器刷新后核对所选基准和文件名。含真实身份的包仅供可信研究者离线保存。

[Token 分析](token-analysis.md)随报告导出。token_analysis 记录各维度的实际与估算用量、覆盖和分母，token_modules 包含模块估算和占比，token_comparison 给出可比项的差值和节省率。完整包按决策保留数字 profile 及每次请求明细，独立复算不需要分词器、提示词或外部服务。

## 生成和阅读

在 Runs 打开稳定的 Run，或勾选 2–4 个 Run 并完成比较。Research export 选择格式，点击 Generate export。文件在仓库根目录 `lab-data/exports/<exportId>/`，也可通过页面下载。已发布文件保留生成时的修订，不随 Resume 或 Recalculate 改写。若生成途中恢复执行，请在下次稳定状态重新导出。

| 文件 | 用途 |
| --- | --- |
| report-zh.html、report-en.html | 离线报告，内嵌 CSS、SVG，无外部请求。使用浏览器打印，可选择另存为 PDF |
| report-zh.md、report-en.md | 研究记录、版本管理和论文整理。研究者填写的文本保留原文 |
| manifest.json | 数据及评价版本、语言、范围、基准、Run 修订、文件名 |
| metrics.json | 16 个稳定 ID 的双语注册表，含统计单位与适用条件 |
| dictionary.md | 数据包内的双语简明说明 |
| records.jsonl | 按 Run 排序的可复算原始数据。不要与派生评价混用 |
| evaluations.json | 复算核对参考数组，排除生成时间 |
| recalculate.mjs | 内含同版算法和校验库的独立 Node.js 24 程序 |
| research.zip | 完整包，包含上述文件及全部 CSV |

单独 HTML 或 Markdown 使用所选语言。单独 CSV 或 JSONL 同目录提供对应辅助文件。下载单文件不会自动下载旁边的说明和脚本，完整复算建议下载 ZIP。

## 离线复算

解压后在该目录打开 PowerShell。无需项目源码、安装依赖、数据库、凭据或 Lab 服务。

```powershell
node recalculate.mjs records.jsonl
node recalculate.mjs records.jsonl > recalculated.json
```

脚本逐行读取，标准输出为一组评价 JSON。若 records.jsonl 旁有 evaluations.json，脚本用原始记录独立计算后进行深比较，匹配时向标准错误打印 Verified。只有输入文件也可计算。输入损坏、记录总数不符、版本不支持或核对失败时退出码为 1。保存原包及 manifest，指定算法版本复算时请使用同包脚本。

## JSONL 数据字典 v1

每行 UTF-8 JSON 对象含 schemaVersion、evaluationVersion、type、data。schemaVersion 为研究交换格式版本，run.data.schemaVersion 为运行采集版本。完整字段定义见 [research.ts](../../lab/core/research.ts)。每个 Run 从 run 行开始，到 end 行结束。按 seed、gameId 升序组织，各 game 后紧跟属于该局的 decision 行，按尝试、决策记录顺序排列。多个 Run 依次串接。

| 类型 | 关键字段与关联 |
| --- | --- |
| run | runId、experimentId、sourceId、revision、代码与 RNG 版本、状态、时间、计划数、预算占用。snapshot 含 experiment、scenario、missions、evaluation、groupA、groupB 的冻结内容 |
| game | (runId, gameId)、pairId、seed、config、locale、initialLeaderId、rngState、seats、groupAssignment、状态与终局。pair 保存源配对的局号和分组，复算重新验证 |
| game.players[] | playerId、seat、role、faction、groupId、personaId、模型与 Harness ID 和版本。用 groupId 关联冻结参数 |
| game.attempts[] | gameAttemptId、attemptIndex、时间、状态、errorCategory、missionResults、assassination 和 legalAssassinationTargets。缺失尝试详情时读取游戏表现存结果 |
| decision | 按 gameAttemptId 关联尝试，按 playerId 关联本局座位。decisionId 唯一，kind、source、auto、missionIndex、proposalAttempt、batchIndex、commitIndex、preparedAt、latencyMs、fallback、rescued、legalityChecked、错误与状态 |
| decision.history / memory / experience | 仅包含策略、计数、字符、截断、更新与校验状态。memory.reflection 记录触发与预测反馈分类。无回调为 null 或缺省 |
| decision.calls[] | callId、decisionId、attemptIndex、模型与 Provider ID、请求起止时间、latencyMs、status、errorCategory、parseStatus、uncertain、三种 Token、totalDerived、usageComplete。每行代表一次预算占用 |
| end | runId、games、decisions、calls 实际记录数，用于检测截断。calls 包括不确定占用 |

seat 从 1 开始，玩家、尝试和提交序号从 0 开始。commitIndex 为空表示动作未提交。UTC 时间，延迟单位毫秒。任务只提供已结算成功标记与失败数，不导出投票人及特定投票动作。缺失值不能直接填零。详见[计量规则](evaluation.md)。

## CSV

固定英文表头。runs、metrics、pairs、games、players、attempts、decisions、calls、resources、observations、telemetry、comparison、token_analysis、token_modules、token_comparison 各一张表。无样本保留表头。observations 是按 Run 和组聚合，telemetry 每行一个决策。时间、索引和关联与 JSONL 相同。嵌套值编码为 JSON。comparison.delta 按原单位保存，比例差显示时乘 100。危险前缀文本加单引号，原始复算优先使用 JSONL。

## 保护边界

数据包含真实身份、组别与研究者填写的文本，只交给可信研究人员。不要在自由文本中填写私人内容或凭据。导出白名单只保留复算所需的结果和统计，排除动作正文、未结算投票、认证头、模型响应、私人记忆、推理、完整提示词和供应商错误正文。服务拒绝已知密钥及常见凭据格式。下载只接受清单对应的 UUID，禁止用户指定文件路径。

## Decision Replay 研究包

[Replay 复算说明](decision-replay.md#离线复算)适用于独立的 replay-study-v1。ZIP 包通过同一队列在临时目录生成并原子发布。samples、steps、calls、resources、metrics、pairs 为独立 CSV。JSONL 从运行快照开始，后接 trial 和 step，最后一行校验数量及摘要。数据集导出使用另外的 avalon-replay-v1，含原始轨迹和可用的私人状态，不能当作常规研究报告公开。