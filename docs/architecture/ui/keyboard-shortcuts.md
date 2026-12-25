# Keyboard Shortcuts 架构

本文记录 Studio Client 当前已经落地的 PC 端键盘快捷键基础设施：包括移动端零负担按需加载、命令注册表与动态扩展机制、作用域优先级分发、键位差异持久化、跨平台按键格式化以及设置页交互合同。

实现入口：

- [`apps/studio-client/src/shared/shortcuts/`](../../../apps/studio-client/src/shared/shortcuts/)（注册表、键位存储、命令总线、全局引擎与 `<ShortcutKbd>`）
- [`apps/studio-client/src/widgets/settings-panel/shortcuts-settings-view.tsx`](../../../apps/studio-client/src/widgets/settings-panel/shortcuts-settings-view.tsx)（快捷键设置页）
- [`apps/studio-client/src/features/extension-renderers/model/extension-shortcuts-bridge.ts`](../../../apps/studio-client/src/features/extension-renderers/model/extension-shortcuts-bridge.ts)（扩展快捷键桥接）
- [`tests/unit/client/shared/shortcuts.test.ts`](../../../tests/unit/client/shared/shortcuts.test.ts)（单元测试）

## 1. 模块边界与移动端零负担

快捷键模块按“静态轻契约 + 异步重运行时”拆分，确保触屏与移动端设备不承担键盘监听和设置界面的打包成本：

- **常驻轻外壳**：`command-registry.ts`、`keymap-store.ts`、`command-bus.ts`、`format-shortcut.ts` 与 `shortcut-kbd.tsx` 供业务组件声明处理器和渲染按键提示；当设备不具备精细指针与悬停能力时，`<ShortcutKbd>` 直接返回 `null`。
- **能力探测与按需加载**：`use-shortcut-capability.ts` 通过 `matchMedia('(hover: hover) and (pointer: fine)')` 判断是否为桌面键盘交互环境。`ShortcutsRuntimeHost` 仅在命中桌面能力时动态 `import('./shortcuts-engine.js')` 并挂载全局 `keydown` 监听，使 `shortcuts-engine` 保持独立异步 chunk。
- **设置页拆分**：`ShortcutsSettingsView` 通过设置面板懒加载拆分独立 chunk，仅在桌面端打开「快捷键」设置分类时加载。

## 2. 命令注册表与动态扩展

### 2.1 内置与动态命令

`command-registry.ts` 维护静态内置命令 `COMMAND_DEFINITIONS` 与运行时动态注册表 `dynamicCommands`，对外通过 `getAllCommandDefinitions()`、`getCommandDefinition(id)` 和 React 订阅钩子 `useCommandDefinitions()` 统一暴露。

- `BuiltInCommandId` 涵盖全局（`global`）、叙事与输入（`narrative`）、工作区与文件树（`workspace`）、编辑与检视（`editor`）四个内置分组；`CommandId` 开放为 `BuiltInCommandId | (string & {})`，动态/扩展命令归属 `extensions` 分组。
- 扩展命令统一使用 `extensionShortcutCommandId(commandKey)` 生成 `ext:<commandKey>` 标识，禁止通过 `registerDynamicCommand` 覆盖任何内置 `BuiltInCommandId`。

### 2.2 冲突自动降级

调用 `registerDynamicCommand(definition)` 时，宿主对动态命令的 `defaultBinding` 执行防御性校验：

- 若默认键命中浏览器/系统保留键黑名单（`isReservedBrowserBinding`），或在可冲突作用域内与内置命令、已注册动态命令的默认键重叠，则静默将 `defaultBinding` 降级为 `null`（未绑定）。
- 降级后的命令仍保留在注册表与设置页的「扩展」分组中，用户可随时手动绑定自定义键位，防止扩展劫持核心交互。

## 3. 作用域优先级与分发引擎

`shortcuts-engine.ts` 在捕获阶段监听全局 `keydown`（通过 `handleGlobalKeyDown` 统一调度），按以下顺序过滤与仲裁：

1. **录制与输入法守卫**：当设置页处于 `recording` 录制态，或事件处于 IME 组合输入态（`event.isComposing` 或 `event.keyCode === 229`）时立即放行。
2. **输入态与模态框隔离**：
   - 焦点位于 `<input>`、`<textarea>`、`<select>` 或 `contenteditable` 内时，仅放行 `allowInInput: true` 的命令。
   - 页面存在打开的模态框（`aria-modal="true"` 或带 `open` 属性的原生 `<dialog>`，忽略未打开的隐藏 `<dialog>`）时，拦截 `allowInModal: false` 的命令。
3. **作用域优先级**：命令按 `SCOPE_PRIORITY` 从高到低匹配：

```text
modal (60) > inspector (50) > tree (45) > editor (40) > panel (30) > composer (25) > narrative (20) > global (10)
```

- 面板/浮层等显式作用域通过 `useShortcutScope(scope)` 在 `keymap-store` 中维护引用计数（`scopeCounts`）。
- 文件树（`tree`）作用域额外基于当前焦点目标检测（位于 `[data-loom-component="file-tree"]` 内的 `[role="treeitem"]`），支持原地重命名（`Enter` / Windows `F2`）、副本（`Shift+D`）、复制/粘贴（`Mod+C` / `Mod+V`）、删除（`Mod+Backspace` / Windows `Delete`）、启停（`Space`）与全选（`Mod+A`）。
4. **同步守卫与命令总线回退**：候选命令依次校验 `def.when?.()` 同步守卫，命中后交由 `command-bus.ts` 按注册 `priority` 从高到低执行处理器；当高优先级处理器返回 `false` 时自动回退给下一处理器，任一处理器消费成功则 `preventDefault()`。

## 4. 键位持久化与冲突仲裁

`keymap-store.ts` 基于 Zustand + `localStorage` 管理用户自定义键位，遵循以下存储与冲突合同：

- **仅存 Diff**：`overrides` 仅记录相对 `defaultBinding` 的差异（`KeyBinding` 表示覆盖，`null` 表示显式清空为未绑定）；当用户将某命令重新设回默认值时，自动移除对应 override 条目。
- **跨重载保留扩展覆盖**：初始化反序列化 `sanitizeOverrides` 对已知内置命令及所有 `ext:*` 前缀条目保留覆盖记录，确保异步加载扩展完成前不丢弃用户已保存的扩展快捷键。
- **跨作用域冲突检测**：`scopesCanConflict(a, b)` 判定同作用域、`global` 与任意作用域、以及 `composer` 与 `narrative` 之间不可共享同一键位。用户在设置页录制新键位时，`findConflicts` 检查冲突，`replaceBinding` 原子性地将冲突命令置空并写入新绑定；`readonly: true` 的系统内置命令不允许被覆盖。

## 5. 跨平台按键格式化与 UI 呈现

- **物理键位匹配**：统一基于 `KeyboardEvent.code` 匹配与录制，规避 macOS 下 `Option+Key` 产生死键字符（如 `˚`）导致 `event.key` 失配的问题。
- **平台符号约定**：`format-shortcut.ts` 对 macOS 严格按物理修饰键顺序 `⌃ ⌥ ⇧ ⌘ + Key` 紧凑拼接（无 `+` 号），对 Windows/Linux 按 `Ctrl + Alt + Shift + Key` 顺序以 `+` 连接；同时支持 Windows 专用替代默认键（`windowsAltDefault`，如 `Ctrl+Y`、`F2`、`Delete`）。
- **组件与设置页**：
  - `<ShortcutKbd commandId="..." />` 与 `useShortcutHintText(commandId)` 同时订阅 `useKeymapStore` 与 `useCommandDefinitions()`，在键位修改或动态命令注册后自动刷新菜单项与按钮提示。
  - `ShortcutsSettingsView` 提供消息发送方式切换（`Enter` vs `Mod+Enter`）、关键字检索（含命令名、描述、扩展名与按键文本）、按组合键反查、单项恢复默认与全部恢复默认。

## 6. 扩展快捷键桥接

第三方与官方客户端扩展通过 Manifest 声明式接入快捷键系统，运行时由 `extension-shortcuts-bridge.ts` 桥接至 `ClientExtensionHost`：

- 扩展不能直接访问原始 `KeyboardEvent` 或全局 `keymap-store`，仅在命令触发时获得脱敏后的 `ClientCommandShortcutTrigger`，并通过只读 `ctx.shortcuts`（`get` / `list` / `subscribe`）或 `sandbox-iframe` 的 `loom:renderer-shortcuts` 消息同步自身命令的当前键位展示。
- 完整的 Manifest 声明格式、激活上下文与 iframe 消息合同见 [`client-renderer-host.md`](../extensions/client-renderer-host.md#6-client-command-与-action-placement)。
