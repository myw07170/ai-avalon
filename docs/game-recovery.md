# 进行中对局恢复

每个账号只有一个进行中存档。首页先检查存档，再允许新建；存在存档时提供继续或放弃。恢复复用原 `game_sessions` 计费会话，不重新扣除开局额度。玩家局、观战局和 mock 局均支持恢复。未启用认证的部署使用浏览器本机存档。

## 保存和恢复边界

存档协议和持久化客户端位于同一目录。[快照协议](../src/lib/active-game/snapshot.ts) · [持久化客户端](../src/lib/active-game/client.ts)

初始发牌、并发操作结果返回、引擎提交以及观战设置变化都会更新检查点。检查点记录完整引擎状态、已提交决策、并发批次的原始视图和已收到操作、提交游标、随机数状态、座位、人设、头像和开局语言。并发回合预留独立随机流，恢复未返回的 mock 决策不会改变后续随机序列。

存档属于驱动层私有数据。组件只能读取恢复摘要和引擎批准的视图，不能直接读取快照、隐藏身份、未结算任务票或其他玩家的 AI 心证。模型配置不包含 API Key；自带模型局恢复时需要重新填写原模型的 Key。

存档保留复盘使用的 AI 推理和操作，不重复保存 provider 的完整调试 prompt 与原始响应，避免长对局耗尽浏览器存储空间。

`reflective-experience-v1` 新局保存每个座位的 `hybrid` 历史和带 `social_v1` 反思的 `hybrid` 记忆。本机或 Mock 局使用 v4，登录账号的真实模型局使用 v5。旧局继续使用原存档版本和配置，包括此前 `experience-v1` 的完整历史与无局内记忆设置。本机存储键和云端 JSON 容器不变。

版本 1 继续按完整历史和无记忆读取和续存。版本 2 固定完整历史。从版本 2 起，`checkpoint.memory` 保存各座位记忆配置、已提交 AI 决策总数和关联决策索引的有效增量。并发批次中 `pendingUpdate` 只属于未提交的 Turn。恢复校验记录归属、游标和增量，按提交顺序重建[私人记忆](./harness/memory.md)。

未开启反思和 Experience 时，任一座位的[公开历史配置](./harness/history.md)与兼容基线不同，新局就使用版本 3。此版本同时要求 `checkpoint.memory` 和 `checkpoint.history.configs`，后者按内部座位顺序保存完整参数。仅修改预算也要升级。恢复和续存沿用原版本及参数，按当前座位视图重新计算摘录。真人提前刺杀时，已排队但未展示的发言及其增量一同撤回，保留各座位配置。旧版客户端无法打开更新版本的存档。

未启用 Experience 且任一座位开启[社会推理](./harness/social-reasoning.md)时使用版本 4。记忆配置和已提交增量保存在 `checkpoint.memory`，历史配置缺省表示 full。结合逐座位决策记录恢复反思时机、预测与反馈，未提交增量随原批次恢复。终局存在有效认知投影时生成版本 2 复盘，其余仍生成版本 1。历史详情兼容两个版本，列表保持原摘要，数据库沿用现有 JSON 字段。

登录账号的真实模型新局启用 [Experience](./harness/experience.md) 时使用版本 5。checkpoint.experience 保存与 gameId 一致的快照引用及逐座位配置。服务端只在开局和续局时返回该局的冻结库。备份和每次 PUT 不携带库正文。经验记录随决策提交和回退，旧局不补学。结算事务另建任务，自动学习延后执行。复盘 v1、v2 均可通过单独接口关联学习成果。

新填写的自带模型配置与 v5 存档要求模型地址不带登录凭证、查询参数或片段。密钥只能通过 API Key 栏输入，不能放入额外请求体。v1–v4 续局继续使用原配置解析规则。

云端写入前先保存本机备份，写入按顺序执行。失败会停止推进并保留待同步进度，首页重试恢复时可补交同一代次的本机备份。被其他页面接管后，旧代次备份不得覆盖云端。跨设备只保证恢复已经同步的进度；未收到响应的 AI 请求需要重新发起，仍按现有模型调用计数规则计数。

“保存并退出”完成同步后释放运行权；“重开”要求明确确认放弃旧局。刷新和关闭页面只尝试释放运行权，持久化不依赖关闭事件。租约每 15 秒续期、45 秒过期；用户也可以明确接管。旧页面的存档、心跳和新模型调用都会被服务端拒绝。已被上游接收的模型请求不保证能取消。

终局先保存完成检查点，再用数据库事务写入复盘、结束会话并清理进行中存档。重复完成请求幂等；保存失败可重试，不会再次运行终局引擎。

## 数据库与接口

- `active_games`：账号唯一存档槽，包含快照、revision、epoch、writer 和租约。
- `game_start_requests`：开局请求去重及完成状态，防止网络重试重复扣额或复活旧局。
- `active_game_command`：仅 `service_role` 可执行的 `SECURITY INVOKER` RPC；按账号事务锁串行处理开局、写入、接管、计数和结束。
- 两张新表启用 RLS，撤销浏览器角色直接访问权限。所有 HTTP 入口校验登录账号，用户 ID 不接受客户端输入。

现有 `POST /api/game-sessions` 接收新客户端的初始快照和 writer ID；已有历史复盘 GET 保持兼容。

| 接口 | 用途 |
| --- | --- |
| `GET /api/active-game` | 安全摘要，不返回完整状态 |
| `POST /api/active-game/resume` | 获取存档及运行权，可明确接管 |
| `PUT /api/active-game` | 按代次和递增版本保存，重复提交幂等 |
| `DELETE /api/active-game` | 放弃指定对局并关闭关联会话 |
| `PUT /api/active-game/lease` | 续租 |
| `DELETE /api/active-game/lease` | 释放运行权；POST 用于 pagehide beacon |
| `POST /api/active-game/finish` | 原子完成复盘与会话结束 |

## 发布与验证

发布应用前先执行 `supabase/migrations/20261003225020_active_game_recovery.sql`，并保留前置迁移。无需新增生产环境变量。旧会话没有中途快照，无法补建恢复记录；既有历史复盘不受影响。不兼容或损坏的存档只能明确放弃，不自动覆盖。

```sh
pnpm test
pnpm typecheck
pnpm lint
pnpm build
pnpm exec playwright install chromium
pnpm test:browser
pnpm test:browser:cloud
```

Vitest 使用隔离 PGlite 实例运行真实迁移，验证权限、单存档、扣额幂等、接管和终局事务。浏览器测试分别验证本机刷新、多标签页，以及两个独立浏览器的账号云端恢复。云端浏览器测试运行真实 Next.js 接口，连接由隔离 PostgreSQL 支撑的 Auth/PostgREST 测试服务，不访问生产账号或真实模型。
