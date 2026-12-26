# AI Avalon Lab

本地实验配置台。可以管理实验、模型和 Harness，检查生效差异并预览配对开局。默认 Mock，打开网页、保存和预览均不运行对局。当前没有批量执行或付费调用。

[配置操作手册](../docs/lab/presets.md) · [评价规范](../docs/lab/evaluation.md) · [数据契约](../docs/lab/data-model.md)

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

可选浏览器回归复用仓库现有 Playwright，在已安装根依赖和匹配 Chromium 的环境执行 `pnpm.cmd --dir lab run test:browser`。使用本地 5187 端口、独立临时目录和虚拟凭据，无需产品服务。若缺少浏览器，可从根目录执行 `pnpm.cmd exec playwright install chromium`。

## 本地配置

无需密钥即可建立全部配置。打开 Dashboard → Reflection Comparison，点击 Validate 和 Preview Plan。通过 Save As 填写新 ID 及名称，刷新后从 Recently edited 重新打开。用户数据位于仓库根目录 lab-data/presets/。

Qwen 套餐配置可在仓库根目录首次执行以下命令，已存在的文件不会被覆盖。

```powershell
if (-not (Test-Path -LiteralPath .\lab\.env.local)) {
  Copy-Item -LiteralPath .\lab\.env.example -Destination .\lab\.env.local
}
```

在 lab/.env.local 填写 LAB_QWEN_API_KEY 和 LAB_QWEN_BASE_URL，再启动 Lab。不要在页面或配置 JSON 填写凭据。Models & Providers → New model 中填写 Preset ID、名称、实际 Model ID 和参数，多个模型均可引用 Qwen Plan。Configured 仅表示已配置，未验证连通性。模型对比模板需选两个不同的模型。Smoke 仍仅接受 LAB_LLM_PROVIDER=mock，进程值优先，缺省为 mock。原 LAB_LLM_MODEL、LAB_LLM_API_KEY、LAB_LLM_BASE_URL 保留空白，不参与 Qwen 解析。

Smoke 摘要使用 seed 42、五名 AI 和 lab-smoke-v1。任务按结算顺序显示。决策总数包括自动动作，不含系统推进和确认身份。耗时为本次建局到结束的毫秒数。固定种子的复现断言见独立测试。不会把私人动作或完整对局写入磁盘。

## 常见问题

- 5173 已被占用时，先停止占用它的本地服务。Lab 不会自动改端口。
- 找不到依赖时确认处于 lab 目录并执行冻结安装。不要将 Lab 依赖加到根项目。
- 若 Windows 临时目录不允许 Vitest 重命名文件，可在当前终端将 TEMP 和 TMP 指向可写的临时目录后重试。
- 遇到版本冲突请刷新后重新编辑。编辑内置配置使用 Copy 或 Save As，删除被引用的配置前先修改实验引用。

[架构与隔离](../docs/lab/architecture.md) · [研究路线](../docs/lab/roadmap.md) · [进度与验证](../docs/lab/progress.md)
