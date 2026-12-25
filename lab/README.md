# AI Avalon Lab

本地开发者入口。Phase 3.0 提供英文说明页和五人全 AI 无界面 Mock 验证。打开网页不会自动运行对局。

## Windows PowerShell

使用 Node.js 24 和项目固定的 pnpm 11.2.2。安装 Node 自带的 Corepack 后，如尚未启用 pnpm 可先执行 `corepack enable`。

已有正式产品开发环境时，在仓库根目录运行以下命令。

```powershell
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

保留同一提交的上级 src 目录。Lab 有自己的 lockfile 和依赖目录。网页构建输出在 lab/dist，Smoke 由 Vitest 的 Node 环境直接运行，无需启动任一服务。

## 本地配置

无需配置文件或密钥。可选择将本目录的 `.env.example` 复制为 `.env.local`。唯一生效的字段为 `LAB_LLM_PROVIDER`，进程环境优先，其次读取本目录文件，缺省为 `mock`。其他值会让 Smoke 直接失败。模型、地址和密钥字段仅预留，保持空白。网页只说明当前支持的模式。

运行摘要使用 seed 42、五名 AI 和 lab-smoke-v1。任务按结算顺序显示。决策总数包括自动动作，不含系统推进和确认身份。耗时为本次建局到结束的毫秒数。固定种子的复现断言见独立测试。不会把私人动作或完整对局写入磁盘。未来本地数据目录为根目录 lab-data/。

## 常见问题

- 5173 已被占用时，先停止占用它的本地服务。Lab 不会自动改端口。
- 找不到依赖时确认处于 lab 目录并执行冻结安装。不要将 Lab 依赖加到根项目。
- 若 Windows 临时目录不允许 Vitest 重命名文件，可在当前终端将 TEMP 和 TMP 指向可写的临时目录后重试。
- 当前没有远程模型实验、批量运行、服务端、结果数据库或可交互实验面板。

[架构与隔离](../docs/lab/architecture.md) · [研究路线](../docs/lab/roadmap.md) · [进度与验证](../docs/lab/progress.md)
