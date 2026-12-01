# 外部参考与审计准备 (Workbench Reference)

本目录保存外部生态/竞品架构对照参考，以及专项审计准备笔记；现行全仓速查字典（`rpc-methods.md`、`document-types.md`、`core-types.md`、`dependency-graph.md`）已晋升至 [`../../reference/`](../../reference/README.md)。

- [`sillytavern-architecture-reference.md`](sillytavern-architecture-reference.md) — SillyTavern Prompt Builder、Runtime 与 Session 隔离历史参考
- [`st-extension-rendering-engram-the-world-reference.md`](st-extension-rendering-engram-the-world-reference.md) — Engram 与 The World 的 UI 挂载、样式边界及 Loom Renderer / 宿主能力映射
- [`oh-my-pi-architecture-and-engineering-reference.md`](oh-my-pi-architecture-and-engineering-reference.md) — oh-my-pi 与 LoomStudio 的 Agent Runtime、生态和工程实践对照审计
- [`pulsarai-architecture-and-product-reference.md`](pulsarai-architecture-and-product-reference.md) — PulsarAI 与 LoomStudio 的生成流程、Plugin、记忆、产品和安全边界对照审计
- [`plugin-ecosystem-architecture-reference.md`](plugin-ecosystem-architecture-reference.md) — oh-my-pi、PulsarAI 与 LoomStudio 的插件分发、Manifest、Prompt/CTX、权限、注册和卸载横向参考
- [`ecosystem-audit-improvement-summary.md`](ecosystem-audit-improvement-summary.md) — 三方 Reference 审计提炼出的 LoomStudio 改进优先级、边界与后续 Workbench 课题

- [审查工作指南](audit-playbook.md) — 可复用的审查经验与关闭方法，不是待修 Issue。
- [2026-11-04 CDP 深度专审准备](frontend-cdp-deep-audit-preparation-2026-11-04.md) — Network 瀑布、DevTools 详情与 Performance 火焰图关联取证方法；本轮结果与两项修复已归档，后续边界见报告。
- [2026-11-03 精简审查准备](code-simplification-audit-preparation-2026-11-03.md) — 项目与 Git 基线、历史去重、前后端职责地图和审查顺序；实际结论与五项实施见[归档报告](../../archive/issues/code-simplification-audit-2026-11-03.md)。
- [2026-11-03 UI / UX 审查准备](ui-ux-audit-preparation-2026-11-03.md) — 限定前端 UI、CSS、React 状态流及直接相关后端契约；记录入口地图、历史去重和后续分包建议，尚未开展正式专项审查。
