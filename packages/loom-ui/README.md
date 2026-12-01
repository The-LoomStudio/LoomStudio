# `@loom-studio/ui`

> **状态**：Active Package Guide / Current Source Is Authority（物理目录：`packages/loom-ui`）

`@loom-studio/ui` 是 Loom Studio 的领域无关通用 UI 原语与设计系统组件库。由 `apps/studio-client` 直接消费；同文档 Client Extension 可通过宿主 import map 复用此包与宿主 React 实例，iframe 不继承该共享合同。

---

## 业务使命与设计系统定位

为了避免在前端各个 Widget 与 Feature 中出现重复实现、视觉不统一的按钮、输入框、弹出层或内联 SVG 图标，本包建立了全仓共享的设计系统基础：

- **表单控件**：`Button`、`IconButton`、`TextInput`、`Textarea`、`Field`、`Checkbox`、`SearchField`、`Toggle`、`Radio` / `RadioGroup`、`Slider` / `ElasticSlider`
- **结构与反馈原语**：`Dialog`（含 `isDialogBackdropPoint`）、`SkeletonText`、`LoadingText`、`StatusIndicator`、`Tabs` / `UnderlineTabs`、`CommandMenu`（重导出 `cmdk` 的 `Command`），以及基于 Radix primitives 的 `ContextMenu*` 与 `DropdownMenu*`（含 `DropdownMenuSub` / `DropdownMenuSubTrigger` / `DropdownMenuSubContent`）
- **通用操作图标**：组件内部复用 `lucide-react`；应用 Logo 与品牌资产由实际消费者管理
- **设计 Token 驱动**：组件样式严格消费全局 `--loom-*` CSS 变量（颜色、圆角、阴影、层级）

普通 `Dialog` 默认使用 `--loom-color-surface`，与工作台共用基础表面；backdrop 与阴影保持弹层区分，不改变菜单或 Toast 的 Raised 表面。`layout="media"` 继续使用独立全屏媒体底色。

---

## 架构规约与红线约束

1. **绝对剥离业务领域语义（Zero Domain Semantics）**：
   - 本包**严禁包含任何 Card、Agent、Narrative、Prompt 或 Session 业务概念**。
   - 它只处理纯粹的 DOM 表现、无障碍语义（A11y）与基础交互事件。
2. **样式隔离与无第三方大包污染**：
   - 组件使用原生 CSS 与公共 CSS 变量，**严禁引入 Tailwind、CSS-in-JS 或重量级组件库（如 AntD/MUI）**。
3. **环境隔离**：
   - 本包属于前端 UI 组件层，运行于浏览器端 React 19 环境，**严禁被 Node.js 后端服务直接依赖**。

---

## 公共入口与使用示例

Package 物理目录为 `packages/loom-ui`，对外包名为 `@loom-studio/ui`：

- **主入口 `.`（[`src/index.ts`](./src/index.ts)）**：导出上述所有基础组件、对应 `*Props` 类型契约（注：`Textarea` 当前复用原生 textarea 属性，未单独导出 `TextareaProps`）与移动端手势动效常量（`mobileMotionDuration`、`mobileMotionEasing`、`mobileReleaseTarget`、`mobileResistance`）。
- **样式入口 `./styles.css`（[`src/styles.css`](./src/styles.css)）**：导出组件基础样式，消费方需确保宿主已加载 `--loom-*` 设计 Token。

```tsx
import { Button, Dialog } from '@loom-studio/ui'
import '@loom-studio/ui/styles.css'

export function ConfirmAction({ open, onClose }: { open: boolean; onClose: () => void }) {
  return (
    <Dialog open={open} onClose={onClose} title="确认操作">
      <Button variant="default" onClick={onClose}>
        确定
      </Button>
    </Dialog>
  )
}
```

---

## 外部依赖职责

| 依赖 | 当前能力与入口 |
| --- | --- |
| `react` | 所有组件的渲染、受控状态与生命周期；不建立平行手工 DOM 组件系统（同文档扩展通过宿主 import map 复用实例）。 |
| `@radix-ui/react-context-menu` / `@radix-ui/react-dropdown-menu` | [`src/component/context-menu.tsx`](./src/component/context-menu.tsx) 与 [`src/component/dropdown-menu.tsx`](./src/component/dropdown-menu.tsx) 的键盘、焦点和菜单基础语义；业务只组合选项。 |
| `cmdk` | [`src/index.ts`](./src/index.ts) 直接导出 `Command` 为 `CommandMenu`；Client 全局搜索复用其列表选择与键盘能力，远端搜索结果由业务提供。 |
| `lucide-react` | Dialog 关闭、Checkbox 等通用操作图标，避免另绘一套通用 SVG。 |

`Dialog` 使用原生 `<dialog>` / Top Layer，不依赖 Radix。样式由 [`src/styles.css`](./src/styles.css) 与公共 Token 拥有，构建时直接复制同一份 CSS，本包没有 SCSS 编译依赖。

---

## Dialog 约定

- **关闭约定**：普通 `Dialog` 默认提供右上角关闭按钮、Esc 与遮罩点击关闭，统一调用 `onClose`；内容区点击及从内容拖到外部不会关闭。`closeOnBackdrop={false}` 可禁用遮罩关闭；`dismissible={false}` 同时禁止按钮、Esc 和遮罩退出；`closeLabel` 提供本地化关闭文案；已有自定义关闭工具栏时设置 `showCloseButton={false}`。
- **工具工作台 Dialog**：`layout="workbench"` 提供固定标题栏、视口内约 `960 × 680px` 的居中容器和无外部滚动的填充内容区（支持 `titleIcon` 与 `id`）。各层使用原生 Top Layer，父层因导航关闭时同步关闭其 DOM 内的子 Dialog；Dialog 内的 `ContextMenu` / `DropdownMenu` 自动挂载到最近的所属 Dialog 并以其为碰撞边界。

---

## 构建

```bash
# 编译 TypeScript 并复制 styles.css 至 dist/
pnpm --filter @loom-studio/ui build
```

---

## 正式文档

- [Studio UI Architecture 设计规范](../../docs/architecture/ui/README.md)
- [CSS 与主题 Token 边界](../../docs/architecture/ui/css-and-theming.md)
- [UI 设计指南](../../docs/guide/ui-design.md)
- [External Dependency Ownership 外部依赖所有权](../../docs/architecture/platform/external-dependency-ownership.md)
- [Client FSD 规范与组件组合](../../apps/studio-client/README.md)
