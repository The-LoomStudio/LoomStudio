# Settings UI Specification

本文档定义 LoomStudio 设置面板（`apps/studio-client/src/widgets/settings-panel/`）的信息架构、视觉语言与组件原语规范。后续新增设置项或设置分类必须遵守本规范，避免在「通用」页中堆积无分类表单或引入裸细线分割。

## 1. 信息架构与分类归属

设置面板采用 `MasterDetailWorkbench` 主从分栏布局，左侧为一级分类导航，右侧为对应详情视图。当前标准 7 个分类及其职责边界如下：

| 分类 ID | 名称 | 归属边界 |
| --- | --- | --- |
| `general` | 通用 | 语言、全局默认模型、移动端发送方式、启动聚焦、Token 显示倍率等高频全局偏好 |
| `appearance` | 外观 | 主题与样式增强、文件树图标、正文阅读排版（字号/行高）、界面缩放、版心宽度、动画偏好、背景图、界面材质、渲染缓冲与自定义 CSS |
| `shortcuts` | 快捷键 | PC 端键盘快捷键绑定、反查与重置（仅桌面端可用，懒加载） |
| `network` | 网络 | 代理模式、手动代理地址与系统代理检测状态 |
| `data` | 数据与维护 | 每日自动冷备策略、手动数据库快照、日志与故障报告、重新运行新手引导 |
| `developer` | 开发者 | 创作者调试工具开关、外部 CLI / AI Agent 开发者桥接与 Bearer Token 管理 |
| `about` | 关于 | 应用版本信息与官方外部链接 |

**新增设置项准入原则**：
- 禁止将新模块设置直接堆入 `general` 分类。
- 凡涉及视觉、排版、主题、动画或渲染参数的，归入 `appearance`。
- 凡涉及持久化数据、备份、导入导出、日志或恢复操作的，归入 `data`。
- 凡涉及调试工具、实验性开关、CLI 桥接或开发者 API 的，归入 `developer`。
- 只有真正跨模块、且面向全体用户的全局基础偏好，才可放入 `general`。

## 2. 视觉语言：Inset Grouped Card

设置详情区统一采用 **无底色描边分组卡片（Inset Grouped Card）**，与快捷键页及主流桌面端系统设置保持一致：

1. **卡片外框**：
   - 背景透明（`background: transparent`），天然兼容深色主题、浅色主题与毛玻璃面板（`data-loom-glass-panels="true"`）。
   - 边框统一使用 `1px solid var(--loom-color-divider)`，圆角固定为 `10px`。
   - 禁止在详情区使用裸 `border-top` / `border-bottom` 细线来分割松散区块。
2. **分组标题（Group Header）**：
   - 位于卡片**左上方外部**（间距 `8px`），字号 `--loom-font-size-2`，字重 `600`，颜色 `--loom-color-text-muted`。
   - 需要整组恢复默认或整组快捷操作时，放置在标题行右侧 `action` 槽位。
   - 分组级补充说明（如安全恢复快捷键、系统代理状态）放在卡片下方 `footer` 槽位（`--loom-font-size-1`、`--loom-color-text-subtle`）。
3. **行布局与内缩分割线（SettingsRow）**：
   - 卡片内相邻行之间使用**左右内缩 `16px` 的 `1px` 分割线**（`--loom-color-divider`），不触达卡片外框。
   - **行内布局（默认 `inline`）**：左侧为标题（`--loom-font-size-3`、`font-weight: 500`）与直接可见的静音副标题说明（`--loom-font-size-1`、`--loom-color-text-subtle`），右侧为紧凑控件；窄容器（`@container (max-width: 460px)`）自动优雅换行。
   - **堆叠布局（`stacked`）**：仅用于滑块（`Slider`）、多行代码/CSS 文本框（`textarea`）、多按钮令牌复制区或网格选择器。
   - **说明文字优先直出**：简短说明直接写在行副标题中，不再把每行说明都藏在 `HelpPopover` 问号图标里；仅当存在超长注意事项时才补充 `help`。

## 3. 控件选型规范

| 数据类型 | 标准控件 | 说明 |
| --- | --- | --- |
| 布尔开关 | `@loom-studio/ui` 的 `<Toggle>` | 设置页统一使用胶囊开关，禁止使用 `<Checkbox>` 或裸原生 `<input type="checkbox">` |
| 枚举选择 | 原生 `<select>` 配合 `settingsPrimitiveStyles.select` | 统一高度 `32px`、圆角 `--loom-radius-control`、右侧对齐 |
| 数值 / 文本 | `<input>` 配合 `settingsPrimitiveStyles.input` / `numberInput` | 数值输入右对齐并启用 `tabular-nums` |
| 连续范围 | `@loom-studio/ui` 的 `<Slider>` | 置于 `SettingsRow`（`layout="stacked"`）内 |
| 动作触发 | `@loom-studio/ui` 的 `<Button>` | 置于行右侧 `control` 槽位；整组表单提交按钮置于卡片底部 `.formActions` |
| 高级折叠区 | `SettingsCollapsibleGroup` | 内部嵌套标准 `SettingsGroup` 卡片，不再使用顶部细线 `<details>` |

## 4. 代码组织与 FSD 边界

- 统一原语定义在 [`apps/studio-client/src/widgets/settings-panel/settings-primitives.tsx`](../../../apps/studio-client/src/widgets/settings-panel/settings-primitives.tsx) 与 `settings-primitives.module.scss`，导出：
  - `SettingsPage`（详情页容器，`max-width: 820px`，组间距 `22px`）
  - `SettingsGroup`（分组标题 + 透明描边卡片 + 可选 `action` / `footer`）
  - `SettingsRow`（`inline` / `stacked` 双模式行容器 + 内缩分割线 + `settingId` 锚点定位）
  - `SettingsCollapsibleGroup`（高级折叠分组，支持搜索定位时 `forceOpen` 自动展开）
  - `settingsPrimitiveStyles`（标准化表单控件样式类）
- 每个设置分类独立拆分为独立子视图文件（`general-settings-view.tsx`、`appearance-general-view.tsx`、`background-materials-view.tsx`、`shortcuts-settings-view.tsx`、`network-settings-view.tsx`、`data-settings-view.tsx`、`developer-settings-view.tsx`），主入口 `settings-panel.tsx` 仅负责导航路由、顶部搜索与状态桥接。
- 跨层复用约束：位于 `features/*` 层的设置子组件（如 `features/themes/ui/theme-settings.tsx`）不得反向导入 `widgets/settings-panel`，但必须严格对齐上述卡片圆角（`10px`）、边框色（`--loom-color-divider`）、内缩分割线（`16px`）与 `<Toggle>` 控件规范。

## 5. 左侧搜索与精准定位规范

- 左侧 Master 侧边栏顶部固定放置 `SearchField`。无输入时显示常规分类导航；输入关键词后切换为**按分类分组的匹配列表**（分类图标 + 分类名作为组头，子项缩进对齐并高亮下划线标出命中子串），支持键盘 `↑` / `↓` 切换、`Enter` 跳转、`Esc` 清空。
- 声明式索引维护在 [`apps/studio-client/src/widgets/settings-panel/settings-search-index.ts`](../../../apps/studio-client/src/widgets/settings-panel/settings-search-index.ts)，新增设置项时需同步登记 `id`、`category`、可选 `subTab` / `expandAdvanced` 与中英文同义关键词，并在对应的 `SettingsRow` 上绑定相同的 `settingId`。
- 选中搜索结果后自动切换目标分类、外观子 Tab（如 `background` / `material`）及展开折叠的高级选项，随后通过 `[data-setting-id]` 滚动居中并播放约 `1.4s` 的柔和主题色高亮脉冲。
