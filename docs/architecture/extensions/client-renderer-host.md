# Client Extension Host 与 Renderer Surface

> 状态：Extension Host 与 Loom Script Sandbox 已实现；2026-09-24 补充共享 iframe 基建与受控通知桥。

本文记录 Studio Client 当前已经落地的 Client Extension Module、Loom Script Renderer、Surface 仲裁、实例生命周期与消息内 Render Mount。`runtime: 'client'` 的 Extension Module 仍是受信任同源代码；`client-worker` 通过 Dedicated Worker 与能力桥执行，不直接访问 DOM，也不提供强权限沙箱。不可信单文件 Renderer 使用独立 Loom Script Sandbox，Worker 与脚本合同见 [`loom-script-runtime.md`](loom-script-runtime.md)。

实现入口：

- [`packages/extension-sdk/src/index.ts`](../../../packages/extension-sdk/src/index.ts)
- [`apps/studio-client/src/features/extension-renderers/`](../../../apps/studio-client/src/features/extension-renderers/)
- [`packages/kernel/src/extension-manager/extension-manager.ts`](../../../packages/kernel/src/extension-manager/extension-manager.ts)
- [`apps/studio-server/src/http/http-server.ts`](../../../apps/studio-server/src/http/http-server.ts)

## 1. 加载与身份

Client Module 继续使用 Package / Module / Instance 身份：

```text
Extension Package
  -> Client Module
       -> Client Module Instance
            -> Renderer Contribution
                 -> Renderer UI Instance @ Scope
```

Server Catalog 为已发现的 Client Module 返回受控 `entryUrl`。浏览器从同源 Extension File Route 加载模块，动态导入时附加 Instance cache-buster；Extension disable、reload、版本、Entry 或 UI 权限声明／授权变化会先 abort 并按注册反序 dispose 旧实例，再按当前权威 Catalog 重建。

Client Module 必须导出 `activate(ctx)`。Manifest 中声明的 Renderer 必须在激活期间通过 `ctx.renderers.register()` 注册；Manifest Command 则通过 `ctx.commands.register(commandId, handler)` 绑定执行实现。未声明注册、声明与运行时合同不一致、激活异常都会使该 Module 降级并产生 Diagnostic，而不会阻塞 Studio Shell。

带 Renderer 的启用模块继续提前激活，以便建立 Surface Contribution；只有 Command / Action 的模块保持惰性，首次执行 Action 时才加载。Manifest Declaration 始终由 Catalog 提供，不需要为了显示入口而执行扩展代码。

`runtime: 'client'` Module 当前是受信任的同源 JavaScript。即使某个 Renderer 使用 sandbox iframe，模块本身仍已在 Studio 主页面执行；iframe 只隔离该 Renderer 的 frame 内容，不能把整个 Client Module 描述成不可信代码沙箱。

### 宿主共享前端模块

同文档 Client Module 可直接导入 `react`、`react-dom`、`react-dom/client`、
`react/jsx-runtime`、`react/jsx-dev-runtime` 与 `@loom-studio/ui`。
扩展构建须将这些模块标记为 external，保留 ESM 裸导入，不把框架打进扩展产物。
宿主在 HTML 中提供 import map：开发环境映射到 Vite facade，发布构建映射到共享 chunk，
两者都使用宿主的 React 实例。扩展采用宿主支持的 React API 版本，不能自行选择不同运行时版本。

宿主为所有 Shadow Renderer 复用一份官方 UI 的 constructed stylesheet；扩展只携带自身样式。
原生 DOM 扩展不必依赖 React。iframe 是独立文档，不继承此 import map 或运行时共享合同。
参考 `official/extensions/story-memory/build.mjs` 与
`apps/studio-client/build/extension-shared-modules.ts`。

### Timeline 参与

Manifest 声明 `participation: "timeline"` 的 Client Module 还须通过当前 Timeline 的采用校验。
Catalog 保留该声明；Client Host 将采用记录与实际安装身份、安装版本、包版本及 Card 范围核对，
未采用、暂停、安装缺失或需要显式恢复时不加载模块，也不展示故事 Action / Renderer。
全局模块开关仍是前置条件，故事采用不改写它。

每个活动模块实例获得固定的 `ctx.timeline.target`（Timeline + Branch）。切换目标或采用 generation、
安装版本变化时先 abort 旧实例，再清理并重建；Branch 仍不拥有采用配置。
共享扩展的 `ctx.timeline.target` 为空，不因故事切换重复激活。Focus Surface 仍是 Workspace 容器，
故事模块的注册随实例撤销，不借此增加第二个 Focus Surface 或占用跨故事的实例。

采用与 State 更新复用 `/extensions/events`。数据事件先重新核对当前采用资格，再刷新订阅；
不重新读取全部扩展目录。断线立即撤销故事实例，重连后重新读取权威 Catalog 和采用关系。
页面导航尚未得到同一 Timeline 的有效 Branch 时，不提供故事目标。

## 2. Renderer Contribution 合同

Manifest 与运行时共享 `RendererContributionDefinition`：

```ts
type RendererContributionDefinition = {
  id: string
  name: string
  surface: RendererSurface
  instanceScope: 'workspace' | 'timeline' | 'agent-session' | 'node' | 'message'
  suggestedOrder?: number
  artifactType?: string
  fallback?: 'json' | 'text' | 'hidden'
  adapter?: 'direct' | 'shadow' | 'sandbox-iframe'
}
```

Extension Contribution 的稳定身份为：

```text
packageId / moduleId / contributionId
```

Loom Script Contribution 的稳定身份为：

```text
scriptDocumentId / documentVersion / contributionId
```

UI Instance 再附加 `scopeKey`。注册不等于立即创建 DOM；Host 根据当前 Workspace、Timeline、Agent Session Scope、Surface 可见性和显式占用状态决定实际实例。

Renderer 实例获得：

- 当前 Contribution Identity、Surface 与 typed Scope；
- `AbortSignal` 和 `close()`；
- `compact`、`prefersReducedMotion` 与主题继承提示；
- 可选 `DisplayPart`；
- `mount(root, context)`、可选 `update(context)` 与 disposer。

消息内 `narrative.entry.inline` Renderer 是轻量、可重建的节点视图。正文虚拟化允许消息离屏后卸载，此时 abort signal、执行 disposer，并销毁该实例的 DOM/iframe；重新进入挂载范围时重新投影和 mount，不承诺保留表单输入或媒体播放进度。复杂、长期存活的界面应选择独立 Surface，不能把节点视图作为通用界面容器。编辑中的正文暂时保留挂载；Timeline tail 不属于正文虚拟窗口。正文上下缓冲消息数是客户端外观设置，不等于扩展“仅渲染最近几层”的业务规则。

## 3. Surface 与冲突策略

| Surface | Scope | 冲突策略 | 当前宿主位置 |
|---|---|---|---|
| `shell.background` | Workspace | Exclusive | Studio Stage 最底层，覆盖完整应用内容区 |
| `narrative.entry.inline` | Node | Anchored Projection | Narrative Node 前、后或正文锚点 |
| `narrative.timeline.tail` | Timeline | Collection | Narrative 列表末尾，不是楼层 |
| `agent.message.inline` | Message | Anchored Projection | Agent Message 前、后或正文锚点 |
| `agent.session.tail` | Agent Session | Collection | Agent Transcript 末尾，不是消息 |
| `composer.sheet` | Workspace / Timeline / Agent Session | Exclusive | Composer 上方 Sheet |
| `shell.workspace-panel` | Workspace | Navigation | Studio 现有扩展工作台容器 |
| `shell.focus-surface` | Workspace | Exclusive | Host 管理的 `<dialog>` Focus Surface；当前 App 只挂载 Workspace Scope |
| `statistics.page` | Workspace | Navigation | Studio 统计浮层中的扩展统计 Tab；仅展示当前选中的统计页 Contribution |
| `standalone.page` | 声明 Scope | Navigation | 新浏览器页面与 Renderer Session |

Collection 排序为：用户内存态顺序 → `suggestedOrder` → 稳定 Contribution Key。当前用户顺序尚未持久化，刷新后恢复作者建议顺序。

Exclusive Surface 不隐式抢占：空闲时允许打开；被其他 Contribution 占用时返回 typed rejection；只有显式 `replace` 才替换。Timeline 或 Agent Session Scope 切换、Module disable / reload 与 Contribution dispose 都会回收旧 Claim 和实例。

Navigation Surface 可以注册多个入口，但同一宿主容器只展示当前选择项。Standalone Page 不承诺强制关闭浏览器页面；Host revoke 后只撤销 Session 数据通道。

## 4. Adapter 边界

当前提供三种 Renderer Mount Adapter：

- `direct`：直接挂载到 Host-owned Root，继承 Studio CSS Token；不是样式或 DOM 隔离；
- `shadow`：Host 创建 open Shadow Root，并注入最小 box-sizing、字体和颜色桥接；提供样式边界，不提供恶意代码隔离；
- `sandbox-iframe`：Host 创建 `sandbox="allow-scripts"` iframe，不授予 `allow-same-origin`。Extension iframe 使用受信任 Client Module 提供的 frame URL；Loom Script 在 srcdoc 内创建 Blob module，使用受限 CSP 与专用 `MessageChannel`。IFrame 不继承父 Document 的 CSS，Host 会随 Context 发送公共 Theme Token Snapshot，并在主题变化时发送 `loom:renderer-theme`；当模块声明了快捷键命令时，Host 亦在帧加载完成及键位变更后推送 `loom:renderer-shortcuts` 快照。

三条 iframe 渲染路径复用 [`iframe-runtime`](../ui/iframe-runtime.md) 的生命周期、通信或尺寸模块。Extension iframe 后续导航会撤销通道，不重新发送 Context。Loom Script update 绑定到实际 UI Instance；不能把注册级 update 当作 sandbox 实例更新。

每个 Surface Host 建立独立 Root 和 stacking context。Extension 在 Root 外修改宿主 DOM 或注入全局 CSS 属于 Direct DOM escape hatch，不是稳定平台合同，也不享受兼容保证。

## 5. Client Extension Context

Client Module 当前可使用：

```text
ctx.renderers.register/open/close/openStandalone
ctx.commands.register
ctx.shortcuts.get/list/subscribe
ctx.composerTransforms.register
ctx.records.list/get
ctx.configs.list/get/upsert/subscribe
ctx.timeline.target
ctx.state.get/subscribe
ctx.history.project/extract
ctx.rpc.call
ctx.imports.commit
ctx.assets.url
ctx.files.url
ctx.notifications.show
ctx.logger / ctx.signal / ctx.extension
```

约束：

- Record 读取始终绑定当前 `packageId`；
- Client RPC 只能调用当前 Package namespace，经统一 `extensions.invoke` tRPC 网关（`{ packageId, target, method, params }`）路由；旧 `callPackageRpc`、`kernel.invoke` 与 `docs.*` RPC 已移除；
- State 与 History 通过 Application RPC 读取，不暴露 Store；
- `state.subscribe(target, handler, onError?)` 立即读取一次，后续数据事件和重连触发复核；同一 revision 不重复通知，不承诺逐个历史 revision 投递。失败交给 `onError` 或日志，再次成功可重新投递相同 revision；
- Timeline 实例只能读取/订阅自己的固定目标；目标切换、暂停或释放订阅后忽略迟到结果。State 订阅和 Config 订阅在模块 abort 时解除。宿主不能撤销已开始执行的任意 JS 回调，扩展的异步处理仍须遵守 `ctx.signal`；
- Asset 和 Package File 只获得受控 URL，不获得物理路径；
- Data commit 会在 `/extensions/events` SSE 广播 `data.changed`（供前端 Query 缓存失效）与 `extensions.data.changed`；Client Extension Host 收到 `extensions.data.changed` 后刷新 Timeline 参与状态、使 Renderer Projection 失效重建并通知 Config / State 订阅；
- Client Config 始终绑定当前 `packageId`，更新使用 Document Version 乐观并发；订阅只在服务端提交成功并产生数据事件后读取新的权威快照；
- 当前没有 Client State mutation、任意 Application RPC 或通用 Event Subscription。
- `notifications.show` 需要 `ui.notify` 声明与用户授权，只允许有限流的站内纯文本；iframe 使用 `connectIframeContext()`，不会直接获得整个 Client Context。普通消息 HTML 不接入这条业务桥。
- `composerTransforms.register` 需要 `composer.submitTransform` 声明；它只接收同步纯文本转换，不暴露 DOM、表单事件、附件内容或 Composer setter。
- `shortcuts.get/list/subscribe` 为只读视图，仅返回当前 Module Manifest `contributes.commands` 中已声明命令的快捷键快照（含当前绑定、平台格式化按键数组与展示文案），并在模块 abort 时自动解除订阅。

## 6. Client Command 与 Action Placement

Command 元数据与 Placement 静态声明在 Client Module Manifest：

```text
contributes.commands[] -> id, title, shortcut? { default?, when?, allowInInput? }
contributes.actions[] -> commandId + ClientActionSurface
```

当前正式 Action Surface 只有：

```text
composer.quick-actions
extension.workbench.actions
```

Host 在调用时从当前 Renderer Scope Snapshot 构造 `workspaceId`、可选 `timelineId`、可选 `agentSessionId` 与 `sourceSurface`，不向 Extension 暴露 DOM Event 或内部 Store。`when.active` 当前只支持 `timeline | agent-session`。

扩展命令亦可仅通过 Manifest `shortcut` 声明接入全局快捷键系统（无需强制声明 UI Action Placement）：宿主经 `extension-shortcuts-bridge.ts` 将启用模块的命令注册为 `ext:<commandKey>`，默认键若与浏览器保留键、内置命令或已注册命令冲突则静默降级为未绑定；用户触发快捷键时，Host 以 `sourceSurface: 'shortcut'` 按需激活模块并投递脱敏后的 `shortcut: { binding, displayText, scope, repeat }` 上下文。引擎与设置页合同见 [`keyboard-shortcuts.md`](../ui/keyboard-shortcuts.md)。

运行时 Handler 只能注册当前 Module Manifest 已声明的 Command。非快捷键入口未声明 Placement、Module disabled、按需激活失败、Handler 缺失和执行异常都会返回 typed failure；执行异常只影响当前 Command 并产生 Diagnostic，不会卸载整个 Studio Shell。

Module reload 会释放旧 Handler，再由新 Instance 注册；Manifest Command 与 Placement 仍由 Catalog 保持可解释。Host 只渲染标题和受控图标集合，Extension 不能借 Action Placement 注入 JSX、HTML、CSS 或任意 SVG。

## 7. Composer 提交文本转换

Client Module 可在提交主界面或 Agent 侧栏输入时转换即将发送的文本：

```text
capabilities.composer.submitTransform: true
contributes.composerTransforms[] -> id + surfaces + suggestedOrder
ctx.composerTransforms.register(id, input => ({ content }))
```

当前 Surface 只有：

```text
narrative   主界面扮演/沟通 Composer
agent       Agent 侧栏 Composer
```

转换器是同步纯函数，接收 `content`、`mode`、`attachmentCount` 与当前 Surface，返回新的 `content` 或空结果。它不接收 DOM Event、表单元素、附件内容、Composer setter 或任意 Store；历史输入编辑与阅读流内联回复不属于这两个 Surface，不会触发。

Host 按 `suggestedOrder` 与稳定 identity 排序并串行执行同一 Surface 的所有转换。单个转换抛错或返回非法结果时产生 `client-extension.composer_transform_failed` Diagnostic，保留当前已转换文本并继续发送，不阻断提交。输出长度存在宿主上限；Manifest 未注册声明产生 `client-extension.composer_transform_not_registered`。

转换后的文本会成为本次实际提交值，并先写回当前 Composer 草稿；发送请求失败时保留转换后的草稿，发送成功时沿用现有清空逻辑。该接口不取代 Prompt/Lore 的 `prompt.process`，也不修改历史中已提交消息。

## 8. Node Render Mount

`narrative.entry.inline` 与 `agent.message.inline` 必须实现 `projectNode(context)`，返回瞬时 `ClientNodeRenderMount[]`。Mount 不写回 Narrative 正文，也不持久化 Renderer DOM 或 `DisplayPart`。

当前目标位置：

```text
node.before
node.after
node.inline + literal / match-ref / marker selector
```

Host 已实现 literal selector。Loom Script Runtime 会把 Text Pipeline 的稳定 `matchId` 与 `displayRange` 作为正式 Match 数据源，Node Host 按解析后的 UTF-16 范围插入 Renderer；范围无法映射到实际渲染文本时明确失败并报告 Diagnostic。普通 Extension `projectNode()` 仍需使用自身可解释的 Literal Anchor；Marker 尚无正式数据源。

Host 对重复 Mount Key、缺失或多义 Anchor、重叠 replace、Projection 异常生成 Diagnostic。每个 Node 第一版限制为 64 个 Mount、20 万字符；超出后截断并报告。这是资源预算，不是正文大小合同。

## 9. Standalone Renderer Session

`standalone.page` 要求 Renderer 提供独立 `frame.src`。Host 打开页面后通过 `BroadcastChannel` 维护：

```text
opening -> connected -> disconnected -> revoked
```

页面发送 ready 后获得 Session ID、Contribution Key 与 Scope。Extension disable、reload 或 Studio 卸载会 revoke 通道；浏览器页面可以继续存在，但不再获得有效 Host Session。

## 10. Extension Workbench

Studio 的扩展面板当前展示：

- Package / Module 与 desired state；
- Module enable、disable、reload；
- Renderer Surface、Scope、Adapter 与注册状态；
- 当前实例、Exclusive Claim 与显式替换；
- Collection 上下排序；
- Client、Renderer 与 Server Diagnostic；
- Standalone Page 打开入口。
- Manifest Command、Action Placement、Runtime Handler 注册状态与 Workbench Action 执行入口。
- 当前 Text Pipeline Runtime 中实际注册的 Extension / Loom Script Renderer、Scope Claim 与 Diagnostic。

Workbench 解释的是 Manifest declaration、Runtime registration 和当前实例状态，不把“已声明但未注册”伪装成可用能力。

## 11. 真实扩展验证与剩余边界

忽略目录 `.loomstudio-dev/test-extensions/renderer-background-demo/` 中的测试扩展用于真实作者路径验证。自动证据已经覆盖：

- Client Package 安装与启用；
- Catalog 返回受控同源 Entry URL；
- Manifest 暴露 `shell.workspace-panel`、`shell.background`、一个 Command 与两个 Action Placement；
- Client Entry 通过 JavaScript 语法检查。

扩展源码实际使用了面板设置 / 切换、Background open / update / close、Command Handler、Composer / Workbench 双入口、dispose 清理、CSS Token 和宿主毛玻璃 escape hatch；这些浏览器内行为尚未完成本轮人工视觉和点击验收，不能由安装测试替代。

该测试扩展的历史实现不代表当前能力上限：Host 已提供 `contributes.themes/styles` 与 `ctx.styles.register`，正式外观扩展应遵循[主题与样式合同](../ui/extension-themes.md)。Client Context 已提供 Package 绑定的 `ctx.configs.list/get/upsert/subscribe`，更新使用已有 Document Version，详见[Scoped Storage](../application/extension/data-and-portable-payload.md#21-scoped-storage)；旧测试的内存设置重置不表示宿主缺少持久配置能力。

当前仍保留的边界：

- Background 与前景样式没有语义联动；
- 第三方网络图片没有权限声明、隐私提示、加载失败或离线合同；
- `runtime: 'client'` Module 仍是受信任同源代码；
- Collection 用户排序尚未持久化；
- Marker Anchor 尚未接入正式 Narrative Marker 数据源；Match Anchor 已由 Loom Script Runtime 接入 Text Pipeline Match。

在出现第二个真实用例前，不建立通用 CSS 注入系统、Background Stack、任意 HUD / Sidebar 或完整 UI DSL。

## 2026-12 客户端 UI 扩展点补齐与去后门化

- **声明式非模态与通用动作外观**：
  - `RendererContributionDefinition` 新增 `presentation?: 'modal' | 'overlay'`，`shell.focus-surface` 改为按声明决定渲染 `<ModalDialog>` 或非模态 `.nonModalSurface`；移除宿主对 `official.the-world` 的包名硬编码特判。
  - `ClientCommandDeclaration` 新增 `appearance?: 'default' | 'orb'`（对应通用圆形按钮样式 `.loom-stage-orb-action`）与 `customIcon?: boolean`（在按钮内渲染通用挂载点 `[data-loom-action-icon="<commandId>"]`），彻底清除宿主中的 `.loom-stage-the-world-action` 与 `data-the-world-toggle` 硬编码。
- **消息级动作槽位（`narrative.message.actions`）**：
  - `ClientActionSurface` 新增 `'narrative.message.actions'`，`ClientActionCondition` 支持 `messageRole?: 'assistant' | 'user'`；触发命令时 `ClientCommandInvocationContext` 透传 `branchId`、`nodeId` 与 `messageRole`，供润色、翻译等扩展直接挂载至单条消息操作栏。
- **动态命名空间 UI 槽位（Framework UI 扩展点）**：
  - `RendererSurface` 扩充为 `BuiltinRendererSurface | \`ext:${string}/${string}\``，Manifest 校验放行合法动态槽位名。
  - 客户端上下文新增 `ctx.renderers.mountSlot(slotId, container, options)`：父级扩展在自有 DOM/Shadow DOM 中声明容器并限定 `${packageId}/` 命名空间，由宿主 `ClientRendererHost` 统一托管子扩展渲染、主题变量同步、`ContentErrorBoundary` 错误隔离与卸载清理。
- **持久进度通知（`loading` / `id` / `dismiss`）**：
  - `ClientNotification` 支持 `id`、`description`、`level: 'loading'` 与 `persistent`，并新增 `notifications.dismiss(id)`；宿主按 `${owner}:` 隔离通知 ID，对同活跃 `id` 的进度刷新豁免 10 秒 3 次新建频控，并在扩展实例停用时自动清理名下持久通知。
