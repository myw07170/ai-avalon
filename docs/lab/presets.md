# Preset 管理与实验预览

[经验配置与五个实验模板](experience.md)适用于完整游戏和 Replay。Harness 的 experience.learn 固定关闭。experience.use 开启时需提供 retrieval.source，配置中只保存库或快照 ID。模型费率为可选的每百万 Token 单价，变更仅影响后续新实验。

实验预设支持 `traceDetailLevel`，旧预设缺省按 `basic` 启动。`detailed` 会写入脱敏的私人快照，占用更多磁盘。历史冻结快照保持原样，重跑沿用原选择。见[对局检查](game-library.md)。

Harness 可选 `prompt`，旧预设按双 standard 解析。表达与上下文策略独立，开启 action_aware 后可逐动作调整可选模块、上限、顺序及裁剪方式。保存时保留未激活的编辑值。新 Run 只冻结生效配置，关闭动作策略时其预算恢复为统一默认值参与比较。旧快照原样保留。操作步骤和差异字段见 [Token 实验](token-analysis.md)。

[启动说明](../../lab/README.md) · [架构](architecture.md) · [评价规范](evaluation.md) · [数据模型](data-model.md)

## 配置关系

| 类别 | 内容 | 内置项 |
| --- | --- | --- |
| Provider Profile | 后端固定的凭据和服务地址映射，一个 Profile 可配多个模型 | mock、qwen-plan，均只读 |
| Model | 引用 Provider，指定模型 ID、温度、输出上限、深度思考与预算、单次超时、重试上限 | mock-v1 |
| Harness | 人设、个人视角、公开历史、局内记忆、反思及经验设置 | baseline-v1、context-v1、memory-v1、reflective-v1 |
| Scenario | 人数、语言、角色池、规则及种子分配策略 | standard-5p-zh-v1 等，5、7、9 人各有中英文 |
| Evaluation | 三个独立模块的开关 | core-eval-v1、outcome-only-v1 |
| Experiment | 引用 Scenario、Evaluation，每组引用 Harness 和 Model，另含运行参数、假设与预期变量 | Self-play Baseline、Context Comparison、Memory Comparison、Reflection Comparison、Model Comparison Template |

配置源见 [内置清单](../../lab/config/builtins.ts)。每项有 id、name、description 和 version。用户文件保存在仓库根目录 lab-data/presets/ 下的 harnesses、models、scenarios、evaluations、experiments 子目录。Lab 内置项只读，修改时复制。无需手动操作 JSON。

## 配置共享套餐的多个模型

1. 预览和保存无需密钥。若要查看 Qwen 配置状态，在 lab/.env.local 本地填写 LAB_QWEN_API_KEY、LAB_QWEN_BASE_URL。地址使用套餐提供的 HTTPS Base URL，不含用户信息、查询或片段。修改后重启 Lab。保留 LAB_LLM_PROVIDER=mock 供 Smoke 使用。
2. 在 Presets → Models 展开 Provider status。Configured 表示已填写密钥且地址格式符合要求，无法证明模型授权、余额或网络可用。页面不展示真实值，也不探测网络。
3. 点击 New model，填写 Name、Provider profile（Qwen Plan）和套餐实际 Provider model ID。温度 0–2，留空不传。Max tokens 留空使用供应商默认值。Timeout 单位毫秒，Max retries 为首次失败后的最大重试次数（0–100）。点击 Save Preset。
4. 再创建一项或 Copy 第一项，修改名称、Provider model ID 和所需参数。两项引用同一个 qwen-plan，切换时无需改环境文件。不要把凭据粘贴进名称、描述、模型 ID 或 JSON。

Qwen 预设可选 `enableThinking` 和 `thinkingBudget`。新实验默认关闭思考，开启时预算为 1–262144 的整数，留空使用供应商默认值。关闭时保存在预设中的预算不参与对照。Mock 不接受这两个字段。

Remote 使用用户填写的 Model ID，所有对局共享 `requestConcurrency` 个许可。省略时按场景人数确定，独立于游戏并发 `concurrency`。单次决策的重试沿用同一模型。每个实际请求都占用 Run 预算。Launch 前仅校验凭据与配置，无法离线确认模型授权。详见[实验运行指南](running-experiments.md)。

## 创建与管理

在“实验配置”的策略、模型、场景和评价选择器旁点“＋”新建，或点“复制调整”以当前值为起点。点“保存并使用”立即将新预设写入本地库并选中。单组选择只影响该组，共享选择同时更新两组。取消抽屉保留原草稿。重置实验不会删除已经保存到预设库的条目。若要修改所有引用该预设的后续实验，在“预设管理”中编辑原项。

同类预设可同名，重名时列表和选择器附加短 ID。展开“技术详情”可查看 JSON、复制完整 ID。供应商模型 ID 决定实际请求的模型，仍需填写。

- Dashboard 可直接打开内置实验或进入 New experiment。在 Experiment Setup 填写名称，选择模式、人数、语言、Scenario、评价配置、分组及运行参数。默认中文五人、全 AI、Mock、seedStart 1000、seedCount 10、并发 1、调用上限 1000。种子及末尾种子均应为无符号 32 位整数。
- Presets 中使用分类页创建、复制、编辑、删除、查看 JSON、导入和导出。实验的结构化表单在 Experiment Setup，模型管理与供应商状态统一在 Models 分类。可创建 5–9 人的 Scenario，6、8 人可直接在场景旁点“＋”创建对应人数和语言。角色选择和任务表由引擎提供，可编辑否决上限、末次强制通过开关。首版固定种子发牌、静态双语人设和首任队长。
- 用户实验点 Save changes 原地更新并递增版本，内置模板点 Save As。新建、另存为和复制均自动分配新 ID，从版本 1 开始。Reset 恢复打开时或最近保存的配置。ID 全局唯一，1–64 个小写字母、数字、连字符或下划线，以字母或数字开头。版本冲突请刷新再编辑。删除被引用项前先更换实验引用。
- 导出得到单项 JSON，不递归打包依赖。导入在对应类别进行，保留版本，先导入依赖再导入实验。文件不超过 64 KiB。重复 ID、缺失引用、非法组合和未知字段均会拒绝。内置模型模板的空引用必须先补齐才能保存为实验。
- 实验按 ID 引用当前版本。自动校验、Preview Plan 和启动确认会重新解析生效配置。修改用户配置影响未来新实验。Run Again 读取原始快照，Resume 沿用原 Run 及其剩余预算。

## 对照与预览

Experiment Setup 的 Research question 和 Hypothesis 分别保存为可选的 researchQuestion 与 hypothesis，最多各 2000 字符。它们随 Run 快照冻结，不传入 Agent。缺失时报告标明未提供。报告语言控制内置文案，研究者填写的文本保留原文。

**Harness 对抗**　打开 Reflection Comparison。A 组 H2 Memory，B 组 H3 Reflective，共享 Offline Mock。两组均开启 Persona、Perspective，使用 hybrid 历史与记忆；记忆窗口 5、近期 1500、认知 3000、总预算 4500，Experience use 和 learn 关闭。自动校验后 Config Diff 应只有反思（字段路径 memory.reflection） 从 none 变为 social_v1 的行为差异。名称、ID 和版本在下方独立列出。

H0 使用 full 历史和 none 记忆，H1 使用 hybrid 历史和 none 记忆。四套均固定历史窗口 2、单条摘录 40、总摘录 3000，并对齐所有记忆预算。关闭反思时产品解析器省略 reflection，快照将其显式还原为 none。可复制 Harness 后调整参数。social_v1 只支持 structured 和 hybrid 记忆。

**模型对抗**　打开 Model Comparison Template，在 Shared harness 选择共同 Harness，分别选择两个不同模型。保留 Remote 可检查凭据条件，无密钥仍能保存并预览。切换 Mock 表示只模拟决策，不能据此比较真实模型能力。Config Diff 中检查供应商模型 ID（model.model） 及温度、上限、超时和重试等额外变量。

Expected differences 接受逗号分隔的完整字段路径，例如 memory.strategy, memory.reflection。未预期的额外变量和未出现的预期变化会警告。共享模型或 Harness 不一致时验证失败，不能靠声明预期变量绕过。Resolved Config 展示无密钥快照。

**配对计划**　Preview Plan 前三颗种子逐局列出阵营、座位、身份、人设、队长、Harness 和模型。Self-play 的 N 个种子对应 N 局，无配对。对抗对应 2N 局，首局 A 好 B 坏，下局 B 好 A 坏。每局独立建局和初始化记忆。此处仅作可信本地管理员预览，不会把分配表传给玩家。种子能复现相同代码、语料和规则下的开局条件，无法保证远程模型输出一致。

## 双语编辑与恢复

界面语言首次按浏览器偏好选择，之后可以在顶部切换。实验场景语言控制实际发言和模型上下文，导出语言单独选择。切换语言保留自定义名称、假设、模型 ID 和历史发言。实验配置草稿支持在当前标签页刷新后恢复，长期保存请另存为 Preset。启动后按冻结版本解释差异。未完成种子的座位预览可能被隐藏，见[数据边界](data-model.md)。
