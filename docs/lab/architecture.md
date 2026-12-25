# AI Avalon Lab 架构与隔离

[使用说明](../../lab/README.md) · [研究路线](./roadmap.md) · [验收与限制](./progress.md)

## 应用边界

| 项目 | Game | Lab |
| --- | --- | --- |
| 入口 | 根目录 Next.js，默认 3000 | lab/web 内的 React + Vite，127.0.0.1:5173 |
| 安装 | 根 package.json 和 pnpm-lock.yaml | lab 内独立的 package.json、pnpm-workspace.yaml、pnpm-lock.yaml |
| 服务与数据 | 延用产品的身份、额度、存档、经验和模型服务 | 本地 Mock，无账号连接，未来数据放在根目录 lab-data/ |
| Harness | 由产品发布选择决定 | 由独立调用者传给 runGame |

使用 pnpm 11.2.2。根 workspace 只发现根项目，Lab 自身的 workspace 也只包含自身。根脚本通过 `pnpm --dir lab` 委托。只开发 Lab 时可在 lab 目录直接安装运行，避免根项目的 pnpm 运行前依赖检查。

产品的 TypeScript 和 ESLint 排除实验代码和数据。ESLint 还检查 src 中可静态识别的直接导入、再导出、动态导入和 require。计算得到的模块名仍需代码审查。产品 Vitest 只发现 src 测试，Playwright 只发现 tests/browser 的指定用例。Tailwind 排除实验代码、数据和文档。Docker 和 Vercel 文件忽略规则排除同样的目录。产品不提供 Lab 页面或 API。

## 单局调用链

1. [Smoke](../../lab/runner/smoke.ts) 只接受 Mock。以 42 初始化随机流，使用 createConfig、createGame、makePlaceholderPersonas 和 humanSeat 为 null 的五人桌。
2. lab-smoke-v1 组合 HISTORY_PRESETS.hybrid 的上下文和 MEMORY_PRESETS.reflective_hybrid 的记忆。人设和视角开启，经验使用和学习关闭，不传入账号快照。此 ID 仅标识 Smoke 组合，当前没有版本冻结机制。
3. 直接传入 createMockAiClient 与随机流。runGame 在开局用 resolveGameHarnesses 解析各座位，沿用原 PlayerView、并发批次、私有记忆、assertLegal 和 reduce。避免用读取 NEXT_PUBLIC_AI_MODE 的 resolveAiClient，不实例化产品 HTTP 或服务端模型客户端。
4. onDecision 按提交顺序收集记录。决策总数含自动决定，分别按 auto、result.fallback、rescued 统计三个计数。任务结果来自 missionHistory，胜负来自终局。测试只在内存比较 log、动作、任务、胜方与原因，命令仅打印摘要。运行耗时不参与复现断言。

TypeScript 与 Vitest 独立解析共享源码的 @ 别名、JSON 语料和 Lab 自己的 Zod。共享源码位于上级 src，不能单独复制 lab 后脱离源码运行。核心依赖变化时重新验证双向独立安装。更完整的权限与检查点语义见 [Harness 架构](../harness/architecture.md)。

## 环境与存储

Node 入口从进程或 lab/.env.local 取得 LAB_LLM_PROVIDER，不将文件载入全局环境。仅支持 mock。Vite 和 Vitest 禁止自动加载环境文件。网页使用单独 Web 根目录、空的环境暴露前缀列表和独立 PostCSS 配置，开发服务只允许页面与本地依赖。Lab 没有 API 服务、持久化或模型凭据需求。

实验原始数据、数据库、缓存、日志及导出默认留在忽略目录 lab-data/。配置样例、研究文档和审核过的脱敏样例可在数据目录以外单独提交。

## 正式部署判断

保留根目录、main 发布方式、exp/** 分支排除、函数参数与现有 Supabase 兼容性检查。根 vercel.json 使用 `"ignoreCommand": "node scripts/vercel-ignore.mjs"`。[Vercel 配置说明](https://vercel.com/docs/project-configuration/vercel-json#ignorecommand)规定仓库命令覆盖 Dashboard 中的 Ignored Build Step，退出 0 取消构建，退出 1 继续。

[判断脚本](../../scripts/vercel-ignore.mjs) 在安装依赖前运行，只依赖 Node 与 Git。[VERCEL_GIT_PREVIOUS_SHA](https://vercel.com/docs/environment-variables/system-environment-variables) 是同项目同分支上次成功部署的提交。检查当前 VERCEL_GIT_COMMIT_SHA 与 HEAD 一致且前者的历史包含上次成功版本。对两个端点比较完整树，按 NUL 分割路径，关闭重命名检测以同时检查旧路径和新路径。只在非空差异全部位于 lab/ 或 docs/lab/ 时取消。失败部署遗留的产品差异仍会触发构建。首次、空差异、历史缺失、浅克隆无法确认祖先、命令失败或超时均继续构建。

### 核对与验证

- 本地可执行 `pnpm test src/lib/vercel-ignore.test.ts`。临时 Git 仓库覆盖多提交、合并、重命名、删除、历史缺失与失败后的范围判断。
- [Project → Settings → Build and Deployment → Ignored Build Step](https://vercel.com/docs/project-configuration/project-settings#ignored-build-step) 无需重复填写。核对项目 Root Directory 仍为仓库根目录，Build Command 仍为 pnpm build。
- Project → Settings → Environment Variables 中核对系统变量访问开关。若关闭，需由项目管理员启用 Enable access to System Environment Variables 才能获得完整判断信息。不要手填固定 SHA。
- 在未来正常的 Git 部署中观察日志。首次引入本配置涉及产品文件，会继续构建。后续同分支只有 Lab 文件变化且历史可验证时，预期有 Skipping build 日志和 CANCELED 状态。产品或混合改动应继续 pnpm build。exp/** 禁止自动部署，不能在该分支验证线上跳过日志。
- .vercelignore 控制上传文件。Git 部署是否执行构建由独立判断控制。取消的部署仍可能占用部署配额。Dashboard 变量、非 Git 配置变更不会出现在 Git 差异中，如需单独发布应检查实际构建记录。
