# Loom Studio 文档体系

Loom Studio 仓库内只保留与当前主干代码严格对齐的**正式文档**（个人规划、草稿、议题与历史归档保留在仓库外部工作区，不随代码库同步）。

整个文档库按以下三类内容组织。

**接手具体任务时，从[需求词与源码路由](guide/workspace-development.md)开始，不必顺序通读以下三类文档。** 已知 API 名称可直接查 [RPC 导航](reference/rpc-methods.md)；想确认某个概念属于谁，查[类型入口](reference/core-types.md)。

## 1. 📘 Guide: 开发者行为规范

**入口: [`guide/README.md`](guide/README.md)**

这里是新加入的开发者（或 AI）的第一站。它告诉你在这里"应该怎么干活"。

- [`guide/getting-started.md`](guide/getting-started.md) — 如何启动项目、跑通第一遍
- [`guide/workspace-development.md`](guide/workspace-development.md) — **开发代码第一入口**：按任务进入对应 Workspace README 与正式 Architecture
- [`guide/project-structure.md`](guide/project-structure.md) — 仓库目录与 Package 职责，链接局部文件地图
- [`guide/tech-stack.md`](guide/tech-stack.md) — 已采用依赖的职责与复用入口；跨包能力归属见[依赖所有权](architecture/platform/external-dependency-ownership.md)
- [`guide/code-style.md`](guide/code-style.md) — 编码规范、命名规则
- [`guide/testing.md`](guide/testing.md) — 测试分类与准则
- [`guide/code-review.md`](guide/code-review.md) — PR 与审查边界
- [`guide/ui-design.md`](guide/ui-design.md) — UI 开发准则与 CSS 架构

## 2. 📖 Reference: 快速参考字典

**入口: [`reference/README.md`](reference/README.md)**

不需要通读，直接按需搜索的速查手册。开发中最常被查阅的参考内容，与当前主干注册表和代码对齐。

移动、重命名或新增文档后运行 `pnpm check:docs`，验证内部路径大小写与页内锚点。

- [`reference/rpc-methods.md`](reference/rpc-methods.md) — RPC 方法族、Handler 与参数合同导航，不复制完整 Schema
- [`reference/document-types.md`](reference/document-types.md) — Document 类型注册与领域 Store 边界
- [`reference/core-types.md`](reference/core-types.md) — TypeScript 核心类型与概念速查
- [`reference/dependency-graph.md`](reference/dependency-graph.md) — 工作区 Package 依赖关系图

## 3. 📐 Architecture: 正式架构说明书

**入口: [`architecture/README.md`](architecture/README.md)**

了解系统先看[系统总览](architecture/system-overview.md)，再沿 Architecture → Workspace README → 必要局部 README → 源码定位。各层分别维护跨模块合同、包入口和内部协作，避免复制完整 API 或文件地图。

只有经过完全实现、代码完全跑通且设计非常稳定的模块，才配记录在这里。这里的描述**必须与当前主干代码严丝合缝**。

正式架构按职责领域分类组织：

- [`architecture/kernel/`](architecture/kernel/) — Kernel、RPC、事件与平台服务组装；
- [`architecture/data/`](architecture/data/) — Document、Revision、Changeset 与持久化边界；
- [`architecture/extensions/`](architecture/extensions/) — Extension Host、Manifest、生命周期与 SDK；
- [`architecture/platform/`](architecture/platform/) — 跨 Application / Extension 的共享平台能力；
- [`architecture/application/`](architecture/application/) — 第一方 AIRP Application；
- [`architecture/ui/`](architecture/ui/) — Studio Shell 与领域无关 UI 原语。

六个分类 README 是正式 Architecture 领域专题的权威索引。

---

> 如果你要开始修改代码，请先从 [`guide/workspace-development.md`](guide/workspace-development.md) 定位目标 Workspace；需要建立全仓视野时再阅读 [`guide/project-structure.md`](guide/project-structure.md)。
