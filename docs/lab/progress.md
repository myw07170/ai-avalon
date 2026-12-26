# Lab 开发进度

## Phase 3A / 3B · 已实现

- [评价规范](evaluation.md) 已注册 Game Performance 8 项、Reliability 4 项及 Efficiency 4 项。模块开关、比例和缺失数据约定、[关联数据契约](data-model.md) 已建立。完整计算留到 Phase 4A。
- [六类配置](presets.md) 包含两个受信 Provider、内置 Mock、四个受控 Harness、六个双语场景、两套评价配置和五个实验示例。用户 Preset 支持版本、校验、原子写入、引用保护、导入和导出。
- 英文 Dashboard、Experiment Setup、Presets、Models & Providers 可用。支持按生效配置比较、生成无凭据快照、前 3 个种子的配对座位预览。未启用批量执行或远程模型调用。

### 本地验收

Windows、Node.js 24.17.0、pnpm 11.2.2，exp/lab-foundation 工作区。仅使用离线 Mock、测试模型 ID 与虚拟凭据。

| 检查 | 结果 |
| --- | --- |
| Lab | 类型、Node 与 Web 构建、Smoke 通过。Vitest 4 个文件 24 项通过。seed 42 为 GOOD，154 次决策、9 次自动动作、0 次兜底及救援 |
| 独立安装 | 仅保留同一份 src 与 Lab 源码，在独立目录用缓存冻结安装 54 个包。无根依赖时类型、测试、构建、Smoke 通过，5173 首页和目录 API 返回 200 |
| Chromium | 1366 像素创建、更新、切换模式和模型、对照差异、预览、非法提示、复制、导出、删除、重新导入、刷新及重启恢复通过。360 像素四页无横向溢出 |
| 隔离 | 浏览器请求服务端、Smoke、环境示例、产品模型客户端和根清单均返回 403。虚拟密钥未出现在响应、快照、导出和 Web 构建产物。拒绝跨源、任意凭据字段与路径，模拟替换失败时原文件完好 |
| 产品 | typecheck、lint、构建通过。保留 guardModernizeDelegation.mjs 既有 4 个警告。Vitest 1,251 项通过，真实模型与人设生成 2 项跳过。首次构建无法下载 Google Fonts，允许联网后本地非生产构建通过 |

### 下一步

Phase 3C 复用已验证的种子迭代器和座位映射，接入 runGame、AiClient、逐座位参数、Provider 共享限流、并发、调用预算、取消与恢复。先以 Mock 验证，再为真实运行提供显式启用和凭据检查。Phase 3D 补充每次调用的脱敏观测与持久化。当前未验证套餐连通性、价格、模型能力或实验收益。

## Phase 3.0 · 已实现

独立的 pnpm 安装、类型检查、Web 构建、测试和 Mock 单局入口。Lab 单向引用现有引擎和 AI 模块。产品增加扫描排除、导入边界和 Vercel 部署判断。详细边界见[架构](./architecture.md)，命令见[使用说明](../../lab/README.md)。

### Phase 3.0 历史验收

基于 exp/lab-foundation 分支 df37e3d 的工作区，Windows、Node.js 24.17.0、pnpm 11.2.2。产品测试使用两个 worker 并关闭快照更新、付费对局和人设生成。

| 检查 | 本次结果 |
| --- | --- |
| 产品依赖隔离 | 临时副本冻结安装，未安装 Lab 依赖，Next.js 生产构建通过。根 lockfile 哈希未变 |
| 产品 lint 与 typecheck | 通过。已有 guardModernizeDelegation.mjs 的 4 个未使用变量警告仍在 |
| 产品 Vitest | 新增部署测试前 1,247 通过、2 跳过。加入后 1,251 通过、2 跳过。Lab 临时失败用例未运行 |
| 产品 build | 通过。路由、静态及服务端产物未命中 Lab 标识或临时 Tailwind 类名 |
| 类型和依赖边界 | 临时类型错误仅令 Lab 报 TS2322。ESLint 拒绝静态导入、两种再导出和动态导入探针 |
| Lab 独立安装 | 在仅含 src 和 lab 的临时副本按独立锁文件离线安装。无根依赖时类型、测试、构建、Smoke 全部通过 |
| Lab 验收 | lab:typecheck、lab:build、lab:smoke 通过，lab:test 3 项通过。相同种子的完整事件、顺序动作、任务和终局一致 |
| 凭据 | 无凭据可运行。模拟产品 Remote 环境未触发 fetch。Lab 本地文件指定 Remote 时拒绝启动对局。虚拟密钥未出现在摘要和 Web 产物中 |
| 浏览器 | Game 3000 和 Lab 5173 同时返回 HTTP 200。Chromium 检查 1366、390、320 像素宽度通过。Lab 对运行器、根清单、Lab 环境示例及产品模型客户端的文件请求均返回 403 |
| Vercel 判断 | 临时 Git 仓库的 4 组测试通过，覆盖允许路径、删除、多提交、合并、跨界重命名、共享代码、失败后未发布差异、构建配置、空差异、首次部署、SHA 异常、历史缺失与浅克隆 |

本次 seed 42 由 GOOD 获胜，任务依次为成功、成功、失败、失败、成功。共 154 条决策，其中 9 次自动动作，0 次兜底，0 次救援。耗时按运行现场输出。单局结果仅验证工程链路。

首次产品测试在 Windows 沙箱临时目录重命名失败，未加载套件。改用独立可写临时目录后完成回归。pnpm 安装需要允许创建链接，跨盘离线验证时显式指定已有缓存。未改动现有断言、测试超时、游戏规则或产品 Harness。

### Phase 3.0 当时的限制

- 已检查 Docker 忽略配置，未构建镜像。Vercel 仅验证本地判断，尚未验证线上 Dashboard、Git 集成和生产数据库检查。未触发部署。
- 当时只有说明页和 Mock 单局验证。后续阶段见[研究路线](./roadmap.md)。
