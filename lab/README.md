# AI Avalon Lab

[手动学习与经验对照实验](../docs/lab/experience.md) · 在 Game Library 选择历史局，预检并确认生成。在 Learning Jobs 审核后，进入 Experience Libraries 冻结快照，用于完整游戏或 Replay。

[Decision Replay 操作指南](../docs/lab/decision-replay.md) · 在 Replay Datasets 载入八场景离线示例，或从 Game Library 选择已有对局创建数据集。

[Game Library 与 Decision Inspector](../docs/lab/game-library.md) · [Token 分析与四组离线基准](../docs/lab/token-analysis.md) · [分析和单局检查](../docs/lab/analysis.md) · [跨运行比较](../docs/lab/compare.md) · [Phase 5 检查清单](../docs/lab/phase-5-checklist.md)

本地双语研究工作台。支持 Self-play、Harness vs Harness 和 Model vs Model 的批量执行、监控、暂停恢复、取消、中断续跑、逐决策观测及跨 Run 用量查询。默认离线 Mock。打开网页、保存和预览都不会触发模型调用。

**首次运行**　打开 Dashboard → Reflection Comparison → Start Experiment。核对 10 个种子、20 局及 Mock 后确认。运行和历史结果见 Runs。详见[实验运行指南](../docs/lab/running-experiments.md)。

[配置操作手册](../docs/lab/presets.md) · [评价规范](../docs/lab/evaluation.md) · [数据契约](../docs/lab/data-model.md)

## 对局历史与决策检查

Game Library 自动收录有效终局。默认 basic 只做轻量观测。若需检查私人记忆、Prompt 和模型显式理由，请在实验配置中选择 detailed。首次升级到 SQLite v7 前停服备份整个 `lab-data/`。详见[归档、权限与删除指南](../docs/lab/game-library.md)。

## 评价与研究导出

在 Experiment Setup 可填写 Research question 和 Hypothesis。每次运行冻结当前配置。完成、暂停、失败、取消或中断后，Runs → Results 自动显示适用指标、置信区间和数据质量。Recalculate 读取原始记录重算，不发出模型请求。若要比较，进入 Runs 勾选 2–4 个 Run，指定 Baseline run 后点击 Compare runs。

在 Export 选择格式。暂停、中断或比较中包含此类运行时，仅提供双语 HTML、Markdown 和统计 CSV。完成、失败或取消后才提供含身份的完整数据。HTML 和 Markdown 可单独选择报告语言。Complete package 同时生成中英文报告、CSV、JSONL 和 Node.js 24 独立复算工具。点击 Generate export 后下载，或打开仓库根目录 `lab-data/exports/<exportId>/`。数据包含真实角色分配，仅供可信研究者本地使用。

解压 ZIP，在该目录执行 `node recalculate.mjs records.jsonl`，无需 Lab、数据库或网络。核对规则、文件字典和接口见[报告与复算](../docs/lab/exports.md)和[Phase 4B API 指南](../docs/lab/evaluation-api.md)。

## Windows PowerShell

使用 Node.js 24 和项目固定的 pnpm 11.2.2。安装 Node 自带的 Corepack 后，如尚未启用 pnpm 可先执行 `corepack enable`。

在仓库根目录运行以下命令。已有产品依赖时可跳过第一条安装命令。

```powershell
pnpm install --frozen-lockfile
pnpm lab:install
pnpm lab:typecheck
pnpm lab:test
pnpm lab:build
pnpm lab:smoke
pnpm lab:dev
```

访问 [Lab](http://127.0.0.1:5173)。在另一个终端使用 `pnpm dev` 启动已安装的 [Game](http://localhost:3000)。按 Ctrl+C 分别停止。PowerShell 若限制执行 ps1，可用 `pnpm.cmd`。

只开发 Lab 时可从干净仓库直接进入 lab 目录。这样 pnpm 不会先检查根项目的依赖。

```powershell
Set-Location .\lab
pnpm install --frozen-lockfile
pnpm typecheck
pnpm test
pnpm build
pnpm smoke
pnpm dev
```

保留同一提交的上级 src 目录。Lab 有自己的 lockfile 和依赖目录。网页构建输出在 lab/dist，Node 服务构建输出在 lab/.cache/api。日常使用 pnpm lab:dev 同时启动两者，单独打开静态 HTML 无法使用管理 API。Smoke 由 Vitest 的 Node 环境直接运行，无需启动任一服务。

Lab 自带 Playwright 依赖。进入 lab 目录，首次运行先安装匹配的 Chromium。

```powershell
pnpm.cmd exec playwright install chromium
pnpm.cmd run test:browser
pnpm.cmd run test:stress
```

测试使用 5187–5190 端口、隔离临时库、虚拟凭据和本地模拟请求。截图在 lab/.cache/phase-4b/。压力测试执行 100 种子、200 局 Mock 及独立自对弈，验证配对分页、外键、ZIP 和跨运行离线复算。解压使用 Windows tar.exe 或其他平台的 unzip。追加 `--keep-export` 可保留 200 局样包。

## 运行管理

进入 Runs 的单次运行，点击 Pause 后停止开新局。等待 pausing 变为 paused 再关闭服务。在途游戏仍可能消耗请求。暂停后可执行其他实验。Resume 使用原配置和剩余预算，Remote 需要重新授权。中断后也能用 Cancel Run 永久终止续跑。Run Again 按原快照从头开始，另计一次运行。

Usage 按实验列出运行次数、种子、局数和用量，点实验查看各次 Run，再点 Run 查看 Provider 和模型。日期仅作筛选。SQLite v1–v6 在启动时自动迁移到 v7，建议首次升级前停服备份整个 `lab-data/runs/`。旧记录没有的新观测保持未知。原始记录的分页接口和统计口径见[数据契约](../docs/lab/data-model.md)。

## 本地配置

无需密钥即可建立全部配置。Experiment Setup 自动校验，点击 Preview Plan 查看开局。新实验点 Save Preset，内置模板点 Save As，已有实验点 Save changes。预设 ID 自动生成，可在 Presets 的技术详情中复制。刷新后可从 Dashboard 的 Recently edited 重新打开。在实验配置的模型、策略、场景或评价旁点“＋”或“复制调整”，在抽屉中点“保存并使用”即可创建独立预设并选中。配置位于仓库根目录 lab-data/presets/。运行记录由 Node 24 内置 SQLite 存入 lab-data/runs/lab.sqlite，停止 Lab 后再备份整个 runs 目录。

Remote 必须选择有效的远程模型并在确认页勾选付费授权。Max API calls 包含重试、已发出的失败请求和结果未知的保留额度。它不限制实际金额。服务重启不会自动调用模型。请先阅读[费用及中断说明](../docs/lab/running-experiments.md)。

Qwen 套餐配置可在仓库根目录首次执行以下命令，已存在的文件不会被覆盖。

```powershell
if (-not (Test-Path -LiteralPath .\lab\.env.local)) {
  Copy-Item -LiteralPath .\lab\.env.example -Destination .\lab\.env.local
}
```

在 lab/.env.local 填写 LAB_QWEN_API_KEY 和 LAB_QWEN_BASE_URL，再启动 Lab。不要在页面或配置 JSON 填写凭据。Presets → Models → New model 中填写名称、Provider model ID 和参数，多个模型均可引用 Qwen Plan。Configured 仅表示已配置，未验证连通性。模型对比模板需选两个不同的模型。Smoke 仍仅接受 LAB_LLM_PROVIDER=mock，进程值优先，缺省为 mock。原 LAB_LLM_MODEL、LAB_LLM_API_KEY、LAB_LLM_BASE_URL 保留空白，不参与 Qwen 解析。

Smoke 摘要使用 seed 42、五名 AI 和 lab-smoke-v1。任务按结算顺序显示。决策总数包括自动动作，不含系统推进和确认身份。耗时为本次建局到结束的毫秒数。固定种子的复现断言见独立测试。不会把私人动作或完整对局写入磁盘。

## 常见问题

- 5173 已被占用时，先停止占用它的本地服务。Lab 不会自动改端口。
- 找不到依赖时确认处于 lab 目录并执行冻结安装。不要将 Lab 依赖加到根项目。
- 若 Windows 临时目录不允许 Vitest 重命名文件，可在当前终端将 TEMP 和 TMP 指向可写的临时目录后重试。
- 遇到版本冲突请刷新后重新编辑。编辑内置配置使用 Copy 或 Save As，删除被引用的配置前先修改实验引用。

[架构与隔离](../docs/lab/architecture.md) · [研究路线](../docs/lab/roadmap.md) · [进度与验证](../docs/lab/progress.md)
