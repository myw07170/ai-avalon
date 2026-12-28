# 运行 AI Avalon 实验

首次升级前停服备份 `lab-data/`，首次打开运行数据库时自动升级至 v7 并补索引。冻结经验与独立测试见[经验对照指南](experience.md)。在实验配置选择 basic 或 detailed，运行后从 [Game Library](game-library.md) 查看完成局。若需清理 Run，先核对关联归档、评价及跨 Run 导出清单。

[Lab 首页](../../lab/README.md) · [配置](presets.md) · [统计口径](evaluation.md) · [数据契约](data-model.md)

## 首次运行

使用 Node.js 24 和 pnpm 11.2.2。在项目根目录打开 PowerShell。已安装 Lab 依赖时可直接执行第二条命令。

```powershell
pnpm.cmd lab:install
pnpm.cmd lab:dev
```

打开 [本地 Lab](http://127.0.0.1:5173)。只安装 Lab 时也可以进入 lab 目录运行 `pnpm.cmd install --frozen-lockfile` 和 `pnpm.cmd dev`。无需启动正式游戏。保留运行服务的终端，关闭或刷新网页不会停止实验。

1. 在 Dashboard 选择 **Reflection Comparison**。默认是五人中文桌，A 为 H2 Memory，B 为 H3 Reflective。
2. 查看 Config Diff，展开 Field paths，预期只有反思字段 `memory.reflection` 从 none 变为 social_v1。可点 Preview Plan 检查前三个种子，或在 Resolved Config 核对配置与版本。
3. 保留 Mock 和 10 个种子。在 Advanced settings 中可查看起始种子 1000、并发 1、调用上限 1000。直接点 **Start Experiment**，确认摘要中的 20 局、10 对，再点同名按钮。
4. 在运行详情页查看真实完成数、当前游戏、配对、请求和近期事件。默认 Mock 可能在一秒内结束。点 **Runs** 可随时重新打开。
5. 在 Results 查看完整配对、全部有效局及动作统计。Mock 使用离线策略，只能验证实验流程。即使选了远程模型也不会请求它们，不能据此评价大模型或反思的实际能力。

自对弈每个种子一局。两种对抗每个种子两局，固定身份、座位、首任队长、人设、语言和规则，第二局交换负责好坏阵营的配置。每局独立初始化记忆。可以直接运行修改后的模板和填好名称的草稿。保存新实验时自动分配 ID。内置模板通过 Save As 保留可编辑副本。启动区显示运行规模和配置状态，点击非预期差异提示可查看字段及两组的值。缺少远程凭据时仍可预览和保存有效配置。

## 安全运行 Remote

**实际运行可能收费。** 若仅验证流程，请继续使用 Mock。

1. 按 [Lab 说明](../../lab/README.md) 在 `lab/.env.local` 填写 Lab 专属的 `LAB_QWEN_API_KEY` 和受信任的 `LAB_QWEN_BASE_URL`。使用套餐提供的 HTTPS 基础地址，客户端会追加 `/chat/completions`。不要在模型 ID、名称、描述、网页、导入文件或命令行参数中填写凭据。修改文件后重启 Lab。
2. 在 Presets → Models 检查 Qwen Plan 的 Configured 状态。它仅检查本地配置，不发送探测请求。确认套餐已授权使用相应模型及兼容的参数。
3. 创建 Model，填写真实 Provider model ID、Temperature、Max tokens、Timeout 和 Max retries。温度和输出上限留空时不发送对应参数。模型对抗需要两个不同的模型 ID，Harness 对抗使用同一模型。
4. 在 Experiment Setup 选 Remote。首次验证可用一个种子、游戏并发 1，并按套餐限制设置模型请求并发和调用上限。检查确认页上的模型、深度思考、游戏数和两项并发，阅读费用提示，勾选授权后启动。
5. Max API calls 限制本次 Run 全部座位的请求总数。重试、失败和取消前发出的请求都占预算。调用次数不能换算为固定费用。供应商的计费、Token 和限流策略由套餐决定，未知用量显示 N/A。

### 控制思考和并发

在 **Presets → Models** 编辑 Qwen 模型。新实验默认关闭 **Deep thinking**，包括从旧模型预设启动的实验。首次开启时 **Thinking budget (tokens)** 预填 1024，可填 1–262144 的整数，清空后使用供应商默认预算。关闭时不发送预算。Max tokens 仍单独设置。请核对具体模型对[思考参数](https://help.aliyun.com/zh/model-studio/qwen-api-via-openai-chat-completions)的支持。

在 **Experiment Setup → Advanced settings** 设置两项并发，各允许 1–256。

- **Game concurrency** 控制同时运行的局数，默认 1。
- **Request concurrency** 控制本次 Run 所有对局共享的远程决策上限。留空时跟随单桌人数，手动填写可固定上限。例如五人局设为 5 时，一局中五名玩家可同时投票。即使同时跑两局，也只会有最多五个远程决策在执行。填 1 可让模型请求逐个执行。

同桌发言依次进行。投票和任务出牌可同批并行，统一按座位顺序提交，自动出牌不调用模型。重试依次执行，单次超时从获得执行资格后开始。达到调用上限后无法发送新请求，若仍需调用，Run 以 budget_exhausted 结束，保留已有成果。

要用新默认值，请从 Experiment Setup 启动。对升级前的运行点 **Run Again** 会沿用供应商默认思考设置，模型请求并发仍等于原游戏并发。

## 暂停、取消、中断和再次运行

- **Pause** 立即停止分配新局，已经开始的游戏正常调用、重试和结算。pausing 时可查看剩余在途数量，仍可能消耗预算。最后一批已全部结束时直接结算。需要演练暂停时可以增加 Mock 种子数。
- **paused** 表示已安全停下。此时可以关闭服务或启动另一个 Run。暂停和服务离线时间不计入执行耗时。若在 pausing 时强制关闭服务，未结束的运行按中断处理。

- **Cancel Run** 可以取消 running、pausing、paused 和 interrupted。它停止新请求与游戏，尝试中止在途请求。取消无法撤回供应商已收到的请求。等待 cancelled 状态后再开始下一次运行。取消后只能通过 Run Again 新建运行。
- **Resume** 适用于 paused 和 interrupted。重新打开 Runs，查看未完成游戏、已占用预算及 uncertain 请求，确认后继续。Remote 每次恢复都要重新授权。已完成和已明确失败的游戏不会重复执行。中断局从相同开局重跑，可能再次产生费用。没有剩余预算时不能继续需要请求的运行。
- **Run Again** 用历史快照创建新的 Run，重新拥有整份调用预算。原始 Preset 即使被修改或删除也不会改写历史。执行代码或开局不兼容时不能原地续跑。需要调整预算时从 Setup 创建新的配置。
- 请求发出前先持久化预算占用。崩溃后无法确认结果的请求继续占用额度，单独显示，不能假定未计费。网络断开时先到 Runs 检查，避免重复授权。

游戏进度中的 prepared 是已经生成的开局，waiting 包括尚未展开的种子和等待重跑的中断局。in flight 是已启动未结束的局。吞吐率按实际结束的完成局及失败局计算。运行中至少有两局样本才显示 ETA，暂停时显示 N/A。未完整配对数包含尚未结束的配对，最终结论以结算后的有效配对为准。

## 查看实验用量

进入 Usage。可按日期查看趋势、按 Provider 或模型汇总。默认显示全部实验，点击实验名查看各次 Run，再点击 Run 查看 Provider 和请求模型。切换回页面会刷新用量。Resume 沿用原 Run，Run Again 新增一次运行。Seeds 累加每次计划的种子数，Games 展示完成局数与计划局数，Attempts 包括中断重跑。Reserved 下的 on replays 表示重跑尝试额外占用。

From 和 Through 按浏览器本地日期选择，包含结束日。只汇总区间内开始的请求，运行规模显示匹配 Run 的全程数据。用量按实验和运行归属。Token 各列显示已知小计和覆盖数。未知请求仍占预算。没有真实请求时 Token 为 N/A。本页只使用本地数据，不能查询供应商账单、金额或剩余额度。

## 查看结果和数据

进入稳定状态后，在 Results 查看自动评价。先看有效局数、配对覆盖率和警告，再看完整配对与全部有效局。Recalculate 不运行游戏，不修改预算。跨 Run 在 Runs 勾选 2–4 项，指定 Baseline run 并点击 Compare runs。暂停或中断时可导出报告和统计 CSV，终态可生成完整双语研究包。中断后仍可选择取消，保留历史尝试与已占用预算。操作见[研究导出与复算](exports.md)。

完整配对比较只使用两局均有效且满足交换条件的样本。全部有效局还包括不完整配对中正常结束的一局。失败和取消不产生胜负。Self-play 按好坏阵营统计。已提交决策包括自动动作，未提交决策另列。Token 按字段列出已知小计和覆盖数。结果随 Evaluation 模块显示，运行状态和资源始终保留。

配置保存在仓库根目录 `lab-data/presets/`，运行数据库为 `lab-data/runs/lab.sqlite`。如需备份或离线查询，先停止 Lab，再复制整个 runs 目录，保留存在的 WAL 和 SHM 文件。数据库含真实座位身份和动作，按本地研究数据保管。不要公开上传整个目录。

遇到启动冲突请检查是否已有 Lab 服务占用数据目录或端口。确认过期或 Preset 变化时重新检查配置。凭据错误请检查 Lab 专属文件并重启。遇到 storage_error 先检查磁盘空间和目录权限，保留原始文件，避免直接删除数据库。

运行详情可直接收藏 `#runs/{id}/monitor`。同级子页为 results、games、configuration、export。筛选和尝试保留在地址中。另见[结果与检查器](analysis.md)、[跨运行比较](compare.md)及[正式实验前检查](phase-5-checklist.md)。

## Decision Replay

完整对局沿用以上运行流程。局部决策对照使用独立的 [Replay Datasets 与 Decision Replay](decision-replay.md)，从 Game Library 批量提取或从 Decision Inspector 添加。两类实验共享一个活动运行名额，各自保存预设、记录与请求预算。