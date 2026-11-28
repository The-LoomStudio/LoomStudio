# Workbench Plans 状态索引

这里只列仍有具体未完成工作或未决合同的计划。保留入口不等于新增实施授权；已交付历史和未验收边界见[Archive Plans](../../archive/plans/README.md)。

## 当前计划与延期方向

| 计划 | 状态 | 真正剩余范围 |
| --- | --- | --- |
| [Provider Attempt Guard 通用扩展点](./provider-attempt-guard-plan.md) | 通用扩展点已实现 / UI 后续 | Provider Attempt 的三态 Guard、Attempt 级中止/同 Step 重试、rejected reasoning 元数据与定向测试已落地；具体规则、重试次数、超时、截断、提示词和异常策略由消费插件负责。 |
| [Fake Provider 真实链路调试](./fake-provider-debug-runtime-plan.md) | 方向已确认 / 待实施 | 模拟模型响应，复用正式 Run、工具、持久化与日志；按真实闭环、可控生命周期、前端调试三阶段交付。本次仅编写计划。 |
| [扩展角色目录与 Framework 依赖](./extension-character-catalog-plan.md) | W1–W3 已归档 / W4–W5 延期 | 仅保留远程角色目录、跨包 RPC 与独立脚本依赖；诺姆已实际导入使用。 |
| [资源下载与更新](./resource-download-and-update-plan.md) | 实施中 / 第二轮接续 | 来源策略、包版本与 Card 更新采用（脚本/载荷/扩展归档/媒体）已接入并定向验证；待玩家修改冲突保护、私有依赖界面及真实环境验收。 |
| [综合审查修复与优化](./full-stack-audit-remediation-2026-10-26.md) | 部分实施 | BR-01/02、BP-02/04、FR-R01/06已完成；其他确认问题、精简与条件优化由原工作包继续承接。 |
| [Dashboard 统计与资源清点](./dashboard-statistics-and-resource-inventory-plan.md) | 首版已落地 / 局部待补 | 活动分组入口、原生 Gateway 持久用量、资源/存储快照与发送统计已落地验收；待补齐面板内部四语言文案、快照提示本地化与大角色集分页。 |
| [可选依赖与通用组件评估](./optional-dependency-evaluation-plan.md) | 延期候选 / 未试验 | FileTree 等组件与可选集成先验证适配净收益；Agent/数据库/通用框架暂缓，未授权正式引入 |
| [Agent 通用触发与常驻配置](./agent-trigger-and-standing-resource-bindings-plan.md) | 待收束合同 | 通用投递、常驻引用冲突与消费入口；旧独立主接收方已退出。 |
| [Loom Script 分发与运行](./loom-script-distribution-and-runtime-plan.md) | 部分实施 | 原生 Worker 已交付；不可变 Workspace 文件执行、采用与恢复未接通。 |
| [CodeAct / VFS 后续](./codeact-vfs-tooling-plan.md) | 候选待收束 | Pin、持续投影与通用挂载；全局角色 Preset/Lore 作者范围已单独归档。 |
| [扩展开发体验](./extension-developer-experience.md) | 阶段后续 | 公开 SDK/UI、自省、扩展代码脚手架与长期 Schema 策略；资源作者工具链已转入主计划。 |
| [扩展发行与验证](./extension-module-completion-plan.md) | 发行后续 | 官方预构建/首次下载、跨平台挂载、公网发行与真实安装验收。 |
| [Timeline Workspace 消费](./timeline-workspace-and-vfs-organization-plan.md) | 后续待收束 | 任意文件被动消费配置及恢复、世界演进默认材料；文件 UI 已交付。 |
| [CLI / MCP 适配](./application-capability-cli-mcp-adapters-plan.md) | 未授权设计 | 通用应用控制、Capability 与 MCP 候选；资源创作 CLI 已转入资源作者主计划，不以通用适配器为前置。 |

2026-11-03 收口：资源作者文件化／CLI 首版、角色目录 W1–W3、全局角色作者范围见[归档索引](../../archive/plans/README.md)。Card 来源与更新短计划已合并至资源下载与更新。默认 Preset 的 CodeAct 挂载问题见[归档记录](../../archive/issues/default-preset-codeact-authoring-placement.md)。归档不声称补做了真实界面、Provider 或发行验收。

## 专题与后续

- [UI 文档去向](./ui/README.md)：本轮 UI Plan 已收口；完整资源 Diff 转 Draft，其余完成或撤下。
- [日志后续](./log-plan/README.md)：实时交付、诊断助手、Notification/TUI 和完整观测重放；不复制已交付合同。
- [审查后续](../issues/audit-follow-ups.md)：明确残余、条件复核、人工与真实环境验收。
- [Draft](../drafts/README.md)：暂不实施、须未来重新确认的构想。

2026-10-25 已完成/被替代的实施稿已归档；部分长稿改为短的当前后续，原稿保留在历史目录。归档不等于浏览器、真实 Provider、发行或用户数据迁移已通过。

2026-11-04：[前后端职责与 API 九项修复](../../archive/plans/frontend-backend-api-remediation-2026-11-04.md)已完成；定向证据和未验收边界见[报告](../../archive/issues/frontend-backend-responsibility-audit-2026-11-03.md)。
2026-11-04：[前端 CDP 审计修复实施](../../archive/plans/frontend-cdp-remediation-2026-11-04.md)（三批及追加收敛）已完成归档；延期边界统一由[接续清单](../issues/audit-follow-ups.md)承接。
2026-11-15：[Lore 树顺序与锚点投影](../../archive/plans/lore-tree-injection-order-plan.md)、[Timeline 玩家资料 State](../../archive/plans/timeline-player-profile-state-plan.md)与[预设库与配置浮层](../../archive/plans/preset-library-integration.md)已确认界面验收收口并归档（连同早期[客户端 Macro/State 重构计划](../../archive/plans/studio-client-macro-state-refactor-plan.md)一并收入[历史 Plan 索引](../../archive/plans/README.md)）。
2026-11-18：[Host Kernel 重塑与平台架构收敛](../../archive/plans/host-kernel-and-platform-consolidation-plan.md)（Waves 1–8 与 BE-01~03 / FE-01~04 / CLEAN-01~02）已全部完成并通过全量测试与门禁验证，正式归档。
