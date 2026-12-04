# `@loom-studio/extension-sdk`

> **状态**：Active Package Guide / Current Source Is Authority

`@loom-studio/extension-sdk` 定义 Extension 作者侧的 TypeScript 合同与轻量运行时 helper。它描述 Manifest v2、Package/Module/Instance identity、Server/Client/Worker/Iframe 激活上下文与 Capability facade；它不负责加载、授权或运行 Extension。

SDK 不读取 Manifest 文件、不动态导入模块、不创建 Host、不执行 grant/lifecycle，也不暴露 Kernel、SQL connection 或内部 Registry。Server Module 当前仍是受信任的同进程 Node.js 代码；Capability contract 不等于恶意代码安全沙箱。

---

## 源码与模块导航

Package 唯一对外入口为 `.`（[`src/index.ts`](./src/index.ts)），内部按职责拆分为 15 个模块：

| 模块 | 职责与核心导出 |
| --- | --- |
| [`src/index.ts`](./src/index.ts) | 聚合导出 Manifest v2、`ExtensionActivationContext`、`ClientExtensionActivationContext`、`defineServerExtension`、Storage/Theme/Renderer helper 与类型 |
| [`src/installation.ts`](./src/installation.ts) | 安装目标与 ID helper：`ExtensionInstallationTarget`、`extensionInstallationId`、`installedExtensionContributionId` |
| [`src/events.ts`](./src/events.ts) | 统一事件 envelope：`StudioEvent`、`EventMeta` |
| [`src/iframe-context.ts`](./src/iframe-context.ts) | iframe 作者侧受控连接代理：`connectIframeContext`、`createFrameRequestClient`、`IframeContext` |
| [`src/worker-context.ts`](./src/worker-context.ts) | Client Worker 运行时合同：`WorkerExtensionActivationContext`、`WorkerExtensionModule` |
| [`src/timeline.ts`](./src/timeline.ts) | Timeline 参与范围与租约：`ExtensionTimelineTarget`、`ExtensionTimelineLease`、`ExtensionTimelineExecution` |
| [`src/state-initialization.ts`](./src/state-initialization.ts) | 新 Timeline 初始 State 贡献：`ExtensionStateInitializer`、`ExtensionStateInitializationContext` |
| [`src/state-content.ts`](./src/state-content.ts) | 无工具助手回复 State 处理：`ExtensionStateContentHandler` |
| [`src/prompt-processing.ts`](./src/prompt-processing.ts) | Prompt 候选准备/有序渲染会话：`ExtensionPromptProcessor`、`ExtensionPromptProcessingSession` |
| [`src/narrative-work.ts`](./src/narrative-work.ts) | Narrative 只读快照与活动状态：`ExtensionNarrativeRead`、`ExtensionNarrativeSnapshot`、`ExtensionReadonlyFiles` |
| [`src/narrative-postprocess.ts`](./src/narrative-postprocess.ts) | 最终叙事正文后处理器：自动提交前处理与手动节点替换共用合同 |
| [`src/agent-tasks.ts`](./src/agent-tasks.ts) | 扩展 Agent Task 创建、调用与进度事件：`ExtensionAgentTaskCreate`、`ExtensionAgentTaskInvoke`、`ExtensionAgentTaskResult` |
| [`src/resource-sources.ts`](./src/resource-sources.ts) | 外部资源来源适配合同：`ResourceSourceAdapter`、`ResourceSourceCandidate`、`ResourceDistribution` |
| [`src/styles.ts`](./src/styles.ts) | 主题样式参数与动画表面：`sharedStyleParameterDefinitions`、`ExtensionStyleContribution`、`StyleAnimationSurface` |
| [`src/script-config-client.ts`](./src/script-config-client.ts) | Loom Script 配置读写客户端：`createScriptConfigClient` |

---

## 公共入口与典型用法

除上述模块导出的类型合同外，[`src/index.ts`](./src/index.ts) 直接导出以下常用运行时 helper 与常量：

- **Server 入口与存储标识**：`defineServerExtension(module)`、`extensionStorageTokenPattern`、`extensionStorageScopeKey(scope)`、`extensionConfigDocumentId(...)`
- **Renderer 与主题**：`rendererSurfaces`、`rendererInstanceScopes`、`publicThemeTokenNames`、`applyClientThemeSnapshot(snapshot, root?)`
- **iframe / Script 代理**：`connectIframeContext()`、`createFrameRequestClient(port)`、`createScriptConfigClient(input)`

### Server Module 典型入口

```ts
import { defineServerExtension } from '@loom-studio/extension-sdk'

export default defineServerExtension({
  activate(context) {
    // 只使用 context 暴露并授权的 capability。
    context.logger.info('extension activated')
  },
})
```

### Client iframe 通知代理

```ts
import { connectIframeContext } from '@loom-studio/extension-sdk'

const ctx = await connectIframeContext()
await ctx.notifications.show({ message: '完成', level: 'success' })
// 页面不再使用连接时：
ctx.dispose()
```

Client Module 需声明 `capabilities: { "ui.notify": true }` 并获得用户授权；Loom Script 使用 Metadata 请求与 Mount Grant。连接代理只开放已实现的固定方法，不复制整个宿主 `ctx`。

### 日志与查询

```ts
ctx.logger.info('legacy message', { phase: 'active' })
ctx.logger.child('sync').log('info', 'Sync completed', {
  event: 'sync.completed',
  data: { count: 12 },
})
const page = await ctx.logs.query({ limit: 50, source: 'current' })
```

---

## 能力边界与核心合同

- **静态贡献与资源导入**：Package 可以没有 Module，仅携带声明式 Prompt Resource、工具定义或转换规则；静态贡献需经宿主资源导入链才形成 Application 资源。
- **直接模型与 Prompt 构建**：Server Module 可通过授权的 `ctx.prompt.build` 与 `ctx.ai.invokeModel` 直接调用，不要求 Session（详情见[Provider 与 PromptBuild](../../docs/architecture/application/agent/provider-and-prompt-build.md#extension-直接构建与模型调用)）。
- **Narrative 后处理**：`narrative.postprocess` 模块可注册 `ctx.narrative.registerPostprocessor()`。宿主只把最终 `kind: narrative` 的自然语言正文交给它；自动模式在正式 Transcript / Node 提交前替换文本，手动模式由消息动作条通过通用 Application API 调用并走现有 Node CAS。手动调用可在 `process(input)` 中通过 `input.reportProgress({ message, current?, total? })` 上报非正文阶段，宿主持久通知和客户端轮询不由插件直接管理。处理器不接收 reasoning、工具参数或工具结果。
- **扩展凭证**：Manifest 设置支持 `type: "secret"`，明文仅进入 Host SecretStore。申请 `credentials.use` 的 Server Module 只能通过 `ctx.credentials.use({ key }, async value => ...)` 闭包临时借用；值不会进入普通 Config 或客户端 RPC 响应。
- **Prompt Processor 与 State**：`ctx.prompt.registerProcessor` 注册候选准备/渲染会话（需 `prompt.process`，读快照另需 `state.read`）；`ctx.state.contribute` 提供新 Timeline 初值；`ctx.state.registerContentHandler` 处理无工具助手回复并返回数据与诊断，由平台负责 CAS 与幂等提交。
- **Timeline 参与**：声明 `participation: "timeline"` 的扩展在故事显式采用后生效。Server 后台工作使用 `ctx.timeline.run(target, ...)` 绑定受管范围与 `AbortSignal`；Client Module 按当前采用目标与版本激活/重建，并通过 `ctx.state.subscribe` 按 revision 订阅快照。完整采用与事务守卫边界见[Timeline 扩展采用](../../docs/architecture/application/extension/timeline-participation.md)。
- **Worker 运行时**：Manifest Module `runtime` 支持 `server`、`client`、`client-worker`。Worker 通过 MessagePort 代理已授权 Client 能力（`timeline.getTarget()`、`assets.url()`、`files.url()` 与订阅注册为异步调用），不提供 DOM/Renderer API，实现归属 [`apps/studio-client/src/shared/worker-runtime/`](../../apps/studio-client/src/shared/worker-runtime/)。
- **发行与共享前端模块**：独立扩展在主应用根目录 `extensions/` 安装或就地开发；同文档 Client Module 的 `react`、`react-dom`（含 `client`、`react/jsx-runtime`、`react/jsx-dev-runtime`）与 `@loom-studio/ui` 通过宿主 import map 共享，构建时需标记为 external（iframe 除外）。详见[宿主共享前端模块](../../docs/architecture/extensions/client-renderer-host.md#宿主共享前端模块)。
- **提交通知合同**：`data.changed`、`docs.changed`、`docs.rollback.completed` 使用 definition version 2，大提交按 UTF-8 JSON 预算分片（关联同一 `changesetId` 与从 0 开始的 `chunk: { index, count }`）。Card 安装事件按权限逐片过滤，作为独立失效提示，不可将 `changesetId` 作为去重键。

---

## 依赖边界

本包的 Workspace 依赖仅作为作者类型合同与轻量 helper 来源：

- `@loom-studio/ai-gateway`：AI 模型调用与 Capability 类型合同
- `@loom-studio/logging`：扩展日志接口与结构化事件合同
- `@loom-studio/shared`（含 `./loom-scripts`、`./tokenizer/contracts`）：JSON/State/Renderer/Document/Diagnostics/Tokenizer 等共享基础合同

本包不引入 React、SQLite、网络 adapter 或第三方插件框架；只引用类型合同不等于获得对应能力，实际授权 gate 仍归 Host（[`@loom-studio/kernel/extension-host`](../kernel/src/extension-host/README.md)）。

---

## 构建与验证

```bash
# 编译 TypeScript 产物
pnpm --filter @loom-studio/extension-sdk build

# 代码静态检查
pnpm --filter @loom-studio/extension-sdk lint

# 运行 Extension Host 契约测试
pnpm --filter @loom-studio/extension-sdk test
```

iframe 代理与通知的可执行验证另见 `tests/unit/client/iframe-channel.test.ts` 与 `tests/probes/client/iframe-runtime.md`。

---

## 正式文档

- [Extension Architecture](../../docs/architecture/extensions/README.md)
- [宿主共享前端模块](../../docs/architecture/extensions/client-renderer-host.md)
- [Timeline 扩展采用](../../docs/architecture/application/extension/timeline-participation.md)
- [Extension Data and Portable Payload](../../docs/architecture/application/extension/data-and-portable-payload.md)
- [Provider 与 PromptBuild](../../docs/architecture/application/agent/provider-and-prompt-build.md)
- [iframe 基础设施](../../docs/architecture/ui/iframe-runtime.md)
- [Extension Host Package Guide](../kernel/src/extension-host/README.md)
