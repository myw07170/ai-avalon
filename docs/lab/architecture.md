# AI Avalon Lab 架构与隔离

## 手动经验学习与只读实验

[经验操作指南](experience.md) · [SQLite v7](data-model.md)

1. Game Library 独立收录有效终局。服务端 [Learning](../../lab/server/learning.ts) 只接受显式确认的任务。estimate 和 prepare 读取归档、检查访问权限、构造请求并估算，不发送模型请求。发送前按任务事务预留，恢复只处理未发送步骤。启动时将未结算发送标为 unknown。
2. [输入构造](../../lab/server/learning-input.ts) 校验归档、白名单提取公开事件、按本人筛选已提交决策。详细模式复用共享 Reviewer 和 Curator，跨座位整理仅用校验后的候选与反馈。库与历史由 [Libraries](../../lab/server/experience.ts) 管理，审核和写入共享事务。没有账号连接或赛后学习回调。
3. [组级冻结](../../lab/server/frozen.ts) 在预览检查来源、候选容量与泄漏，在确认时持久化。完整游戏通过可信分发层由本人座位确定组，避免传递一份全局经验。Replay 在测试阶段走相同[检索器](../../lab/runner/experience.ts)，重建阶段保持原有策略。游戏随机数与经验抽样独立。
4. 最终 Prompt 决定实际可引用集合。Token Profiler、Inspector、评价和研究包按实际可见集合记录。来源任务与实验费用分别统计。导入、编辑预设、重算和恢复实验不会启动学习。

## Decision Replay

[使用与验证指南](decision-replay.md) · [场景注册表](../../lab/core/scenarios.ts) · [数据集](../../lab/server/replay-data.ts) · [执行](../../lab/runner/replay.ts) · [评价](../../lab/core/replay-evaluation.ts)

SQLite v6 只增加 Replay 专用表。Manager 与 ReplayManager 共享活动运行名额、凭据隔离、预算事务、ProviderQueue 和导出队列。Full Game 保留原有运行记录 v5、评价 4b.2 及所有游戏索引。Replay 仅沿原始动作验证时序，不把测试结果提交给引擎。

可信服务使用归档校验器的批次初始状态投影视图，核对本人快照并分别存储输入、来源校验记录和评价标签。Runner 只接收白名单请求、同一座位早期合法记录及受控的合法性检查与结算读取函数。执行器的重建步骤通过共享 Memory 协议提交本人增量。最终输出只送往研究记录。新场景在类型列表和 Scenario Adapter 注册表中定义提取、问题、解析、模拟和评分，附双语显示文案与测试。

## 对局历史与决策快照

[Game Library](game-library.md) 由 Manager 在恢复时补索引，Telemetry 在每局完成事务内增量登记。普通查询只需摘要，独立归档按需物化。单局复盘和 Runs 共用相同的身份解锁检查及决策检查器。独立归档与删除操作由服务端管理，导出文件通过持久化清理任务回收。

详细采集由 [Lab 观测器](../../lab/runner/trace.ts) 在请求、准备与提交边界记录。每次尝试按座位维护独立状态，依据共享 Harness 的有效更新推进记忆。并发决策使用批次初始视图，只有引擎成功提交后才推进认知。观测器不持有游戏随机流，不发请求。详细内容单独压缩存储，禁止进入评价、Compare 或常规研究导出。访问边界及版本化读取方式见[数据模型](data-model.md)。

## 本地 Prompt 实验与 Token 分析

[操作与样例](token-analysis.md) · [策略配置](../../lab/core/policy.ts) · [渲染与分词](../../lab/runner/prompt.ts) · [流式统计](../../lab/core/token-analysis.ts)

预设解析时将策略与共享 Harness 配置分开。可信 planGames 仅在驱动内按 selfId 返回本席策略。Runner 在非自动决策时用同一份请求生成文本与数值观测。Mock 只用于推进引擎，Remote 通过 createAiClient 的可选 renderPrompt 发送已计量的那份文本。保留产品原有输出解析、超时、重试、兜底及合法性救援。词表只安装到 Lab。浏览器读取数值结果，独立复算脚本也不加载分词器。

SQLite v5 与评价 4b.2 对接。新观测在发送占用的同一事务保存，结算时补充供应商字段。评价沿用逐局流，只累计各维度的观测、分母及当前完成尝试。结果供 Results、Compare、双语报告与 CSV 共用。下文阶段记录保留引入时的版本号。

[使用说明](../../lab/README.md) · [配置管理](presets.md) · [评价](evaluation.md) · [数据](data-model.md) · [研究路线](./roadmap.md) · [验收与限制](./progress.md)

## 应用边界

| 项目 | Game | Lab |
| --- | --- | --- |
| 入口 | 根目录 Next.js，默认 3000 | lab/web 内的 React + Vite，127.0.0.1:5173 |
| 安装 | 根 package.json 和 pnpm-lock.yaml | lab 内独立的 package.json、pnpm-workspace.yaml、pnpm-lock.yaml |
| 服务与数据 | 延用产品的身份、额度、存档、经验和模型服务 | 本地 Node API，配置放在根目录 lab-data/，不连接账号服务 |
| Harness | 由产品发布选择决定 | 由 Preset 解析并按座位预览和执行，Smoke 单独传给 runGame |

使用 pnpm 11.2.2。根 workspace 只发现根项目，Lab 自身的 workspace 也只包含自身。根脚本通过 `pnpm --dir lab` 委托。只开发 Lab 时可在 lab 目录直接安装运行，避免根项目的 pnpm 运行前依赖检查。

产品的 TypeScript 和 ESLint 排除实验代码和数据。ESLint 还检查 src 中可静态识别的直接导入、再导出、动态导入和 require。计算得到的模块名仍需代码审查。产品 Vitest 只发现 src 测试，Playwright 只发现 tests/browser 的指定用例。Tailwind 排除实验代码、数据和文档。Docker 和 Vercel 文件忽略规则排除同样的目录。产品不提供 Lab 页面或 API。

## 单局调用链

1. [Smoke](../../lab/runner/smoke.ts) 只接受 Mock。以 42 初始化随机流，使用 createConfig、createGame、makePlaceholderPersonas 和 humanSeat 为 null 的五人桌。
2. lab-smoke-v1 组合 HISTORY_PRESETS.hybrid 的上下文和 MEMORY_PRESETS.reflective_hybrid 的记忆。人设和视角开启，经验使用和学习关闭，不传入账号快照。此 ID 仅标识 Smoke 组合，当前没有版本冻结机制。
3. 直接传入 createMockAiClient 与随机流。runGame 在开局用 resolveGameHarnesses 解析各座位，沿用原 PlayerView、并发批次、私有记忆、assertLegal 和 reduce。避免用读取 NEXT_PUBLIC_AI_MODE 的 resolveAiClient，不实例化产品 HTTP 或服务端模型客户端。
4. onDecision 按提交顺序收集记录。决策总数含自动决定，分别按 auto、result.fallback、rescued 统计三个计数。任务结果来自 missionHistory，胜负来自终局。测试只在内存比较 log、动作、任务、胜方与原因，命令仅打印摘要。运行耗时不参与复现断言。

TypeScript 与 Vitest 独立解析共享源码的 @ 别名、JSON 语料和 Lab 自己的 Zod。共享源码位于上级 src，不能单独复制 lab 后脱离源码运行。核心依赖变化时重新验证双向独立安装。更完整的权限与检查点语义见 [Harness 架构](../harness/architecture.md)。

## 环境与存储

Smoke 保留进程或 lab/.env.local 的 LAB_LLM_PROVIDER 选择，只接受 mock。管理 API 在 Node 启动时只使用该文件内 Qwen 专用变量，固定映射到 qwen-plan。密钥和地址不会进入全局环境、浏览器、配置或快照。Vite、Vitest 禁止自动加载环境文件。独立 Web 根目录、空环境前缀、PostCSS 隔离和文件白名单继续生效。

## Phase 3A / 3B 调用链

1. lab:dev 将服务端及共享 TS 依赖单独打包到 Lab 的 .cache/api，启动 Node 和同源 Vite。前端仅导入服务端类型。管理请求固定本地 Host、专用请求头，校验来源并禁用跨域。写操作还需同源 Origin 和 JSON。
2. GET /api/catalog 返回配置、用户修改时间、脱敏 Provider 状态、引擎角色选项及评价元数据。/api/presets/{类别} 支持 POST 创建，追加 /{id} 支持 GET、PUT、DELETE。POST /api/import/{类别} 按导出版本导入。管理页面从已校验的配置生成单项 JSON 下载。
3. 存储只处理指定类别及安全文件名，拒绝目录链接、文件链接、未知字段和过大文件。单进程串行检查版本、引用和有效配置，临时文件刷盘后同目录替换。坏文件留在原位并报告。仅供本机单服务使用，不支持多个服务并发写同一目录。
4. POST /api/resolve 和 /api/preview 接受实验 ID 或草稿。解析器校验所有引用，独立解析两组完整参数，区分行为差异与展示字段，深冻结无密钥快照。凭据就绪状态单独返回。服务端只预览前三个种子，完整迭代器可按需生成 N 或 2N 个开局。
5. 预览使用真实双语人设库、独立随机流和 createGame，在角色确定后用 ROLE_TEAM 和 resolveGameHarnesses 固定分配。可信管理页面可以查看座位表。后续驱动只能按本人 selfId 选择模型，不能将整桌数据、未结算投票或他人记忆传入 Agent。预览不会调用模型、runGame 或持久化 Run。

### 预设与实验编辑

单页工作台通过 `#presets/<category>` 选择分类，旧的 `#models-providers` 地址重定向到 `#presets/models`。管理页与实验配置共用预设编辑抽屉。实验页只创建副本或新项，成功后使用服务端返回的 ID 更新对应字段，重新解析整个草稿。实验草稿随浏览器标签页保存，预设按独立文件持久化。

五类预设在网页首次保存时使用类别单数前缀和 `crypto.randomUUID()` 分配 ID，名称仅用于展示。编辑和 JSON 导入保留原 ID，沿用服务端版本及引用检查。启动区基于现有解析结果展示差异、错误与凭据状态。最终启动仍须由服务端重新核对配置、预算和付费授权。

## Phase 3C 运行链路与 Phase 3D 持久化

1. [实验运行指南](running-experiments.md)说明操作流程。POST /api/runs/prepare 接收 start 与实验 ID 或草稿，也支持 resume、rerun 与 sourceId。准备阶段只校验，返回运行摘要和十分钟有效的一次性确认标识。POST /api/runs 或 /api/runs/{id}/resume、rerun 重新校验快照及付费授权。已接受的标识与 Run ID 同事务持久化，重试只返回同一任务。
2. Node 端 Manager 独占本地数据库，每次执行一个 Run。服务启动识别中断，关闭网页不会触发取消。GET /api/runs?page=0 返回分页历史，追加 /{id} 取详情，/progress 返回计数、运行游戏、吞吐率、ETA 和最近十条事件，/results 读取独立摘要。运行时 Mock 每 250 毫秒轮询，Remote 每秒一次。
3. [执行器](../../lab/runner/experiment.ts) 接受 Resolution、GameSink、取消控制器和可选服务端连接。按批次保存计划，从同一 planGames 迭代开局。任务池限制同时执行的游戏数。每局独立注入 harnessByPlayer、isolatedRng、clientForTurn 和受限客户端。每批向事件循环让出执行权。任何对局信息都不扩展 AI 请求协议。
4. Remote 复用 createAiClient。按 selfId 选择模型，通过 extraBody 传入 Qwen 的 `enable_thinking`，仅在开启且指定预算时传入 `thinking_budget`。每个 Run 共用一个 Qwen 队列，获得许可后再启动单次超时，同一决策重试期间持有许可。fetchFn 发送前事务扣减预算，响应后只写脱敏字段。禁止自动重定向。预算不足时等待最后的在途请求记录用量，再停止。人工取消中止排队和在途请求。
5. 采用 Node 24 内置 SQLite、WAL、FULL 同步、外键及独占锁，方便原子预算和跨表恢复。配置仍为 JSON。Git 提交和工作区状态用于追溯，服务构建指纹与冻结快照用于续跑校验。运行记录和中断尝试见[数据契约](data-model.md)。Vite 只向 Web 提供受限目录，凭据只在服务端解析。

### 推理与并发

- 新实验解析预设时，Qwen 的 `enableThinking` 缺省为 false，未启用的 `thinkingBudget` 在快照中归为 null。Harness 对照校验实际生效的模型参数。Remote 的 `requestConcurrency` 缺省为场景人数，解析后冻结为具体数值。原始预设保持不变。
- `concurrency` 控制同时运行的局数，`requestConcurrency` 限制所有游戏合计的在途远程决策。沿用 runGame 的同批玩家视图、独立随机流和按座位提交。发言逐人推进，组队投票和任务出牌可并行。自动动作不申请许可。
- Run Again 与 Resume 从历史快照解析。旧快照缺少思考开关时不发送思考参数，缺少请求并发时复用原游戏并发。无需改写历史数据库。Resume 保留构建指纹和完整快照校验。

### 控制与恢复

- POST /api/runs/{id}/pause 和 /cancel 接收空 JSON 对象。Pause 将 running 改为 pausing，准备器和 worker 在下一次分配前停下，开局事务再次检查状态。已有尝试继续运行。预算事务只接受未停止的 running 或 pausing Run 及其有效在途尝试。Cancel 触发中止信号，也能直接终止已暂停的 Run。
- 排空后仍有待执行游戏才进入 paused，停止计时并释放活动名额。最后一批直接结算。run_segments 记录每段实际耗时。正常停服中止活动 Run，异常退出在下次启动时核对 planned、running、pausing 和已写入的原因。paused 保持原样。
- Resume 对比冻结配置和代码指纹，重新生成并核对开局。沿用原始预算和 Run ID，已完成或明确失败的局不再领取。恢复确认绑定最新事件序号，前一次暂停的未使用确认不能用于下一次暂停。所有 Remote 启动都需显式付费授权，启动服务不会发起远程请求。

### 数据读取与隔离

SQLite v2 以事务迁移 v1。History 先于客户端调用分配决策 ID，Memory 和 Experience 仅提取统计字段。自动动作及同批准备完成、提交、丢弃按尝试和座位归属。原始决策、请求和观测与派生摘要分表，摘要由 SQL 聚合。分页 API 与服务端批量迭代器共享查询实现。[数据模型与示例](data-model.md)列出关联、时间和缺失口径。

Runs 的 Experiment Usage 通过 GET /api/usage 从本地请求记录汇总，按实验进入 Run，再按 Provider 和模型细分。日期只用于筛选。实验原始数据、数据库及导出默认留在忽略目录 lab-data/。配置样例、研究文档和审核过的脱敏样例可在数据目录以外单独提交。

## Phase 4A 自动评价与研究导出

1. Manager 在启动恢复、运行结算及暂停后取消时调度 Research。服务仍独占 SQLite。以 Run 最新事件序号作为原始记录修订标识，Resume 和结算事务删除过期评价及其配对判定。失败任务保留可重试状态，服务重启重新排队未完成任务。
2. [数据适配器](../../lab/server/research.ts)按种子、游戏、尝试和决策游标读取。关联字段由关系表提供，JSON 字段先经 Zod 白名单投影。仅保留结算结果、请求元数据、计数和枚举。发送完成后由共享客户端的可选 onPayloadParsed 回调记录解析状态，产品路径不传该回调。
3. [计算核心](../../lab/core/engine.ts)接收异步记录流，维护当前游戏和配对、统计计数、完整配对效应及精确分位数需要的数值序列。无需装载所有决策正文。服务逐批让出事件循环，配对 Bootstrap 在 Worker 中执行。主结果与分页配对分开存储，只开放已完成的对应修订。
4. 导出队列复用同一数据适配器。先写入临时目录，检查修订后原子发布。独立 SSR 构建将相同计算核心和校验库打包到 .cache/offline/recalculate.mjs，解压研究包只需 Node.js 24。Web 端仅依赖类型和同源 API。详见[评价 API](evaluation-api.md)及[导出](exports.md)。

## 正式部署判断

保留根目录、main 发布方式、exp/** 分支排除、函数参数与现有 Supabase 兼容性检查。根 vercel.json 使用 `"ignoreCommand": "node scripts/vercel-ignore.mjs"`。[Vercel 配置说明](https://vercel.com/docs/project-configuration/vercel-json#ignorecommand)规定仓库命令覆盖 Dashboard 中的 Ignored Build Step，退出 0 取消构建，退出 1 继续。

[判断脚本](../../scripts/vercel-ignore.mjs) 在安装依赖前运行，只依赖 Node 与 Git。[VERCEL_GIT_PREVIOUS_SHA](https://vercel.com/docs/environment-variables/system-environment-variables) 是同项目同分支上次成功部署的提交。检查当前 VERCEL_GIT_COMMIT_SHA 与 HEAD 一致且前者的历史包含上次成功版本。对两个端点比较完整树，按 NUL 分割路径，关闭重命名检测以同时检查旧路径和新路径。只在非空差异全部位于 lab/ 或 docs/lab/ 时取消。失败部署遗留的产品差异仍会触发构建。首次、空差异、历史缺失、浅克隆无法确认祖先、命令失败或超时均继续构建。

### 核对与验证

- 本地可执行 `pnpm test src/lib/vercel-ignore.test.ts`。临时 Git 仓库覆盖多提交、合并、重命名、删除、历史缺失与失败后的范围判断。
- [Project → Settings → Build and Deployment → Ignored Build Step](https://vercel.com/docs/project-configuration/project-settings#ignored-build-step) 无需重复填写。核对项目 Root Directory 仍为仓库根目录，Build Command 仍为 pnpm build。
- Project → Settings → Environment Variables 中核对系统变量访问开关。若关闭，需由项目管理员启用 Enable access to System Environment Variables 才能获得完整判断信息。不要手填固定 SHA。
- 在未来正常的 Git 部署中观察日志。首次引入本配置涉及产品文件，会继续构建。后续同分支只有 Lab 文件变化且历史可验证时，预期有 Skipping build 日志和 CANCELED 状态。产品或混合改动应继续 pnpm build。exp/** 禁止自动部署，不能在该分支验证线上跳过日志。
- .vercelignore 控制上传文件。Git 部署是否执行构建由独立判断控制。取消的部署仍可能占用部署配额。Dashboard 变量、非 Git 配置变更不会出现在 Git 差异中，如需单独发布应检查实际构建记录。

## Phase 4B 本地工作台

React 使用 Hash 路由，同源访问管理 API。语言偏好在 localStorage，配置草稿在 sessionStorage，筛选、页码和选中尝试在 URL。读取请求在视图变化时取消，聚焦和恢复联网时刷新。活动进度轮询支持多标签页观察。启动类操作由服务端一次性确认控制。

[浏览器投影](../../lab/server/inspect.ts)负责按种子授权。可信评价与离线复算仍读取独立的研究记录。图表、比较和报告使用同版评价结果，前端只负责单位转换和显示。Playwright 和格式化工具仅在 Lab 开发依赖中。
