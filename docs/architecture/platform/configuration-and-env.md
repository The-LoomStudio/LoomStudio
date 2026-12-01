# 配置、运行路径与环境变量边界

本页梳理 Loom Studio 的本地运行路径解析、环境变量与系统配置分层，避免将开发沙箱配置、服务端运行参数与浏览器端开发代理选项混淆。

相关实现与入口：

- 本地路径解析器：[`packages/kernel/src/platform/local-paths.ts`](../../../packages/kernel/src/platform/local-paths.ts)（`@loom-studio/kernel/platform`）
- Server 启动与 CLI 入口：[`apps/studio-server/src/cli.ts`](../../../apps/studio-server/src/cli.ts)、[`apps/studio-server/src/server.ts`](../../../apps/studio-server/src/server.ts)
- Client 开发服务器配置：[`apps/studio-client/vite.config.ts`](../../../apps/studio-client/vite.config.ts)
- 数据与媒体落盘合同：[`../data/local-storage-and-assets.md`](../data/local-storage-and-assets.md)

## 1. 运行路径解析（`resolveLoomStudioLocalPaths`）

正式运行的数据目录与程序解压/仓库目录分离，由 `@loom-studio/kernel/platform` 的 `resolveLoomStudioLocalPaths()` 统一决定：

| 平台 | 默认 `dataRoot` | 默认 `cacheRoot` | 默认 `logRoot` |
| --- | --- | --- | --- |
| macOS (`darwin`) | `~/Library/Application Support/LoomStudio` | `~/Library/Caches/LoomStudio` | `~/Library/Logs/LoomStudio` |
| Windows (`win32`) | `%LOCALAPPDATA%\LoomStudio` | `%LOCALAPPDATA%\LoomStudio\Cache` | `%LOCALAPPDATA%\LoomStudio\Logs` |
| Linux / 其他 | `${XDG_DATA_HOME:-~/.local/share}/loom-studio` | `${XDG_CACHE_HOME:-~/.cache}/loom-studio` | `${XDG_STATE_HOME:-~/.local/state}/loom-studio/logs` |

- `dataRoot` 内部固定包含：`studio.sqlite`、`blobs/`、`extensions/`、`config/`、`backups/`。
- `cacheRoot` 内部包含 `extensions/`（`extensionCacheRoot`，用于实例临时文件）。
- 开发模式（`pnpm dev:server`）由启动脚本显式注入根仓库 `data/` 作为 `LOOM_STUDIO_DATA_ROOT`、`./.loomstudio-dev/` 作为 `LOOM_STUDIO_HOME`，与正式安装数据隔离。

## 2. 环境变量清单

| 变量名 | 适用范围 | 默认值 / 解析行为 | 用途与安全边界 |
| --- | --- | --- | --- |
| `LOOM_STUDIO_HOME` | Server / Kernel | 未设置时按系统目录解析 | 显式覆盖根目录：派生 `<home>/data`、`<home>/cache`、`<home>/logs` |
| `LOOM_STUDIO_DATA_ROOT` | Server / Kernel | 未设置时使用 `LOOM_STUDIO_HOME/data` 或系统 `dataRoot` | 仅覆盖持久化 `dataRoot`（优先级高于 `LOOM_STUDIO_HOME` 派生的 `data`） |
| `PORT` | Server / Client Vite | Server 默认 `18010`；Client 开发服务器默认 `18011` | 覆盖 HTTP 监听端口 |
| `STUDIO_CLIENT_URL` | Server | `http://127.0.0.1:18011` | 允许的 Client Origin（开发/CORS 校验） |
| `STUDIO_SERVER_URL` | Client Vite | `http://127.0.0.1:18010` | 开发代理目标 Server 地址 |
| `STUDIO_CLIENT_HOST` | Client Vite | `LOOM_DEV_LAN=1` 时为 `0.0.0.0`，否则 `127.0.0.1` | 覆盖 Vite 开发服务器绑定主机 |
| `LOOM_DEV_LAN` | Server / Client | 未启用 | 设为 `1` 且 `runtimeMode === 'development'` 时允许私网/局域网 Origin（生产模式始终关闭） |
| `LOOM_STUDIO_LOG_DETAILS` | Server CLI | 未启用 | 设为 `1` 时终端展示完整安全字段，**不放行 API Key 或请求/响应正文** |
| `NODE_ENV` | Server / 构建 | 未设置且以 `.ts` 入口启动时视为开发态 | 区分开发态与生产态行为（如扩展未声明 RPC 校验策略） |

## 3. 应用设置与凭据边界

- **应用配置（`settings.*`）**：主题、语言、网络代理与行为偏好属于平台/应用设置，由 Studio Server 持久化，不属于 PromptBuild 的 Lore 资源。
- **敏感凭据（`SecretStore`）**：API Key 与外部服务凭据通过 `@loom-studio/kernel/secret-store` 托管于系统 Keyring（或测试 Memory 后端），SQLite 仅保存凭据元数据与引用 ID，严禁写入环境变量模板或日志。
