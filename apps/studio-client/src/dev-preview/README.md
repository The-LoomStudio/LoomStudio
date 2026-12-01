# Dev Preview

显式注册入口位于 `preview-entry.tsx`，仅在 `import.meta.env.DEV` 且访问 `/dev/preview/*` 时启用，不进入生产导航；共用组件的浏览器偏好 Storage 可通过 `isolatePreviewStorage()` 在加载前隔离。

目前旧的 `/dev/preview/regex` 与 `/dev/preview/picker` 展示页已清理，仅保留 `DevPreview` 入口骨架，供后续新组件按需挂载预览。

## 测试 Fixtures 说明

本目录下的 `script-management-fixtures.ts` 与 `observability-fixtures.ts` 供正式组件的单元测试（如 `tests/unit/client/script-management-panel.test.ts`、`tests/unit/client/observation-reading-ui.test.ts`）复用，请勿直接移除。
