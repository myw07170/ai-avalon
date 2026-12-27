<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->

## AI Avalon 开发原则

- 优先保证正式产品的体验和正确性。未来研究实验尽量复用产品的游戏引擎和 AI 决策逻辑。
- 新增适合实验的 AI 能力时，考虑可配置性、可替换性和可观测性。默认配置应具有明确、稳定且可测试的产品行为。
- 保持引擎独立。AI 只读取当前座位获准看到的信息，维护身份隔离、未结算投票保护和动作合法性校验。
- 涉及 Harness 设计时先读 `docs/harness/` 下的相关文档。改动后同步维护架构说明和开发进度。
- 未经明确要求不提前实现未来阶段的功能。单次任务的临时要求不写入长期规范。
- 共享 Prompt Builder 保留标准文本兼容入口。产品默认不注入实验渲染器，分词器、实验语料和动作预算归 Lab 管理。
- Lab 单向复用产品核心。正式产品安装、运行、检查、构建和部署必须独立于 Lab 依赖、配置和数据。实验开发遵循 `lab/AGENTS.md`。
