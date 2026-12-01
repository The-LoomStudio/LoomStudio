# `@loom-studio/shared`

本包共享跨端的结构化身份、引用、挂载合同及纯校验规则，不拥有业务对象的持久化和执行生命周期；Card/Extension 安装身份及 Agent Preset 生命周期由 Application 与 Extension Host 各自负责，不在 `shared` 建立通用资源注册表。直接依赖 `zod` 是为了定义可跨层复用的边界 Schema；领域归属、目标存在性和持久化仍由调用方负责。

> **状态**：Active Package Guide / Current Source Is Authority

`@loom-studio/shared` 是 Loom Studio 最底层的跨端通用工具库与共享数据契约层。它提供严格环境同构的 JSON 原语、唯一 ID 生成器、错误序列化工具、变量宏（Macro）渲染引擎与核心 Schema 契约。

## 业务使命与同构基座

为了确保业务类型与算法在 Node.js 服务端与浏览器 Web 端之间能够无缝复用与序列化，本包承担全仓公共基础契约：
- **基础原语**：严格定义 `JsonValue`、`JsonObject`、`createId()`、`nowIso()` 与跨端标准化的 `serializeError()`；
  浏览器启动等只需要 ID 的入口使用 `@loom-studio/shared/id`，避免通过聚合出口提前加载边界 Schema；原聚合出口继续提供同一个 `createId()`。
- **变量宏渲染引擎 (`src/macros.ts`)**：提供模板中的只读变量替换、宏别名解析与渲染追踪；
- **资源引用解析 (`src/resource-reference.ts`)**：提供带版本/行范围的 `ResourceReference` 与实体导航 `EntityReference` 的 URI 编解码；只校验引用形状，不查询目标是否存在，也不拥有 UI 展示模型；
- **Prompt Resource 挂载契约 (`src/prompt-resource-contracts.ts`)**：提供 `LoreMount` 及其列表/替换 Zod Schema；`source` 支持 `manual/global` 和预设消费者，引用保留包内或外部 identity，解析结果允许为 `null`。替换输入在 `loreResourceIds` 与 `mounts` 中严格二选一，后者支持按 Mount ID 保留失效引用；Schema 不决定目标可用性或运行时是否注入；
- **共享边界 Schema**：Prompt Resource 图标显示元数据由 `promptResourceDisplayMetadataSchema` 约束包 ID、相对路径与可选安装目标；它只验证数据形状，不解析安装或取用图像。其他 Loom Script、Tool Mount 与搜索输入 Schema 也在 `src/` 中由共享包持有，消费者应复用这些合同；
- **状态与资源目录类型**：定义卡片目录格式（`resource-directories.ts`）与状态贡献契约（`state-contribution.ts`）。

---

## 架构规约与同构红线 (Rules & Boundaries)

1. **环境绝对同构（Isomorphic Purity）**：
   - 本包**必须能够在 Node.js、现代浏览器与 Web Worker 中完全无阻碍运行**；
   - **严禁依赖 React、DOM API、`node:fs`、`node:sqlite` 或任何特定运行时的私有模块**；
2. **内层不依赖外层**：
   - 本包处于基础设施最底端，**严禁依赖任何其他 `@loom-studio/*` 包或上层应用**。

---

## 公共入口

Package 通过 `package.json#exports` 提供 11 个公共入口；客户端按需引入子路径可避免在浏览器启动阶段提前加载全量边界 Schema 或词表：

| 子路径 | 源码入口 | 职责与说明 |
|---|---|---|
| `.` | [`src/index.ts`](./src/index.ts) | 聚合导出基础原语（`createId`、`nowIso`、`serializeError`）、核心类型、`global-search`、`player-state`、`package-resource-summary`、`resource-reference` 与常用 Schema |
| `./id` | [`src/id.ts`](./src/id.ts) | 轻量唯一 ID 生成器（浏览器启动等场景专用，避免加载 Zod Schema） |
| `./macros` | [`src/macros.ts`](./src/macros.ts) | 变量宏渲染引擎（`renderVariableMacros`、`createVariableRenderContext`、`canonicalMacroName`） |
| `./chat` | [`src/chat.ts`](./src/chat.ts) | 对话消息与附件基础契约（配合 `chat-attachments.ts`） |
| `./state-contribution` | [`src/state-contribution.ts`](./src/state-contribution.ts) | 扩展/卡片状态贡献契约 |
| `./resource-directories` | [`src/resource-directories.ts`](./src/resource-directories.ts) | 卡片与资源目录结构类型（`CardDirectoryCatalog` 等） |
| `./tool-mounts` | [`src/tool-mount-contracts.ts`](./src/tool-mount-contracts.ts) | Tool 挂载契约 Schema |
| `./loom-scripts` | [`src/loom-script-contracts.ts`](./src/loom-script-contracts.ts) | Loom Script 契约与元数据边界 |
| `./tokenizer` | [`src/tokenizer/index.ts`](./src/tokenizer/index.ts) | 同步纯文本 Token 计数（`countText`，基于 `gpt-tokenizer` `o200k_base`）；详见 [tokenizer/README.md](./src/tokenizer/README.md) |
| `./tokenizer/async` | [`src/tokenizer/async-counter.ts`](./src/tokenizer/async-counter.ts) | 异步/Worker 隔离排队计数接口（扩展宿主与浏览器 Worker 适用） |
| `./tokenizer/contracts` | [`src/tokenizer/contracts.ts`](./src/tokenizer/contracts.ts) | 纯类型与倍率辅助（不加载词表，适合 SDK/接口层） |

## 外部依赖边界

- `zod`：定义跨端可复用的输入/输出边界 Schema；不持有业务持久化或目标存在性校验。
- `yaml`：支撑轻量跨端资源与脚本元数据编解码契约。
- `gpt-tokenizer`：仅由 `./tokenizer` 与 `./tokenizer/async` 子入口按需加载，不污染主入口或 `./id`。

---

## 构建与验证

```bash
# 编译 TypeScript 产物
pnpm --filter @loom-studio/shared build

# 运行跨端基础单元测试与 lint
pnpm --filter @loom-studio/shared test
pnpm --filter @loom-studio/shared lint
```

---

## 正式文档

- [Platform Architecture](../../docs/architecture/platform/README.md)
- [External Dependency Ownership 跨端纯契约约定](../../docs/architecture/platform/external-dependency-ownership.md)
