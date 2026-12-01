# `@loom-studio/kernel`

> **状态**：Active Package Guide / Current Source Is Authority

Kernel 是业务无感知的平台协调层：组装平台服务、维护进程内 RPC Registry 与 Event Bus，并投影数据提交事实。它不理解 Card、Prompt、Agent、Provider 或前端交互。

## 公共入口

本包通过 `package.json#exports` 提供 10 个公共入口（禁止 deep-import 未导出内部文件）：

| 子路径 | 源码入口 | 职责与说明 |
|---|---|---|
| `.` | [`src/index.ts`](./src/index.ts) | `createKernel()`、`Kernel`、`createEventBus()`、RPC context/handler/registry、Extension Management adapter 与 Introspection 类型 |
| `./data-engine` | [`src/data-engine/index.ts`](./src/data-engine/index.ts) | 业务无关 SQLite 基础层（连接、FIFO 读写、事务、Commit Journal）；详见 [data-engine](./src/data-engine/README.md) |
| `./document-store` | [`src/document-store/index.ts`](./src/document-store/index.ts) | 通用版本化文档存储（历史快照、差异对比、乐观并发与回滚）；详见 [document-store](./src/document-store/README.md) |
| `./asset-store` | [`src/asset-store/index.ts`](./src/asset-store/index.ts) | 媒体资产与导入产物元数据管理，协同不可变 Blob 存储与 ZIP 校验；详见 [asset-store](./src/asset-store/README.md) |
| `./secret-store` | [`src/secret-store/index.ts`](./src/secret-store/index.ts) | 系统凭据双层隔离存储（Keyring 后端、受控借用与清理队列）；详见 [secret-store](./src/secret-store/README.md) |
| `./diagnostics` | [`src/diagnostics/index.ts`](./src/diagnostics/index.ts) | 平台级非阻塞运行时诊断与错误收集注册表；详见 [diagnostics](./src/diagnostics/README.md) |
| `./extension-host` | [`src/extension-host/index.ts`](./src/extension-host/index.ts) | Server Extension Module 的 Node.js 宿主与实例生命周期；详见 [extension-host](./src/extension-host/README.md) |
| `./extension-manager` | [`src/extension-manager/index.ts`](./src/extension-manager/index.ts) | 扩展包下载、ZIP 安装/卸载、开发链接发现与状态存储 |
| `./script-runtime` | [`src/script-runtime/index.ts`](./src/script-runtime/index.ts) | Server Script 运行时与实例生命周期管理 |
| `./platform` | [`src/platform/index.ts`](./src/platform/index.ts) | 原子 JSON 写入、本地路径解析、进程锁、网络与系统代理配置 |

具体 RPC 方法和参数以源码及运行时 `system.introspect` 为准，不在 README 维护第二份 schema。

## 生命周期与组成

```text
createKernel(options)
  -> start()
       注册内建 RPC
       订阅 Data Commit
       发布 system.ready
  -> callRpc() / Event Bus
  -> stop()
       发布 system.stopping
       dispose Extension Host
```

`createKernel()` 由 Studio Server 注入 Document Store、Data Commit Source、Diagnostics、Extension Host 与可选 Extension Management Service。

当前保留 RPC namespace：

```text
system / events / docs / extensions / diagnostics
```

Kernel 负责 RPC owner/冲突校验、调用链 ID、Data Commit 事件投影、Document/Revert 薄适配、Extension 管理适配、Diagnostics 查询和动态 Introspection。

Kernel 不拥有 Application Runtime、Provider 选择、Prompt 编译、Narrative/Agent Store、HTTP/WebSocket/SSE Transport 或前端状态。Event Bus 也不是 Application Command Bus、可靠队列或网络 Stream。

## 依赖职责

Kernel 自身内部子模块提供 Data Engine、Document Store、Asset Store、Secret Store、Diagnostics、Extension Host/Manager、Script Runtime 与 Platform 原语；对外只消费 `@loom-studio/extension-sdk`（模块合同）、`@loom-studio/logging`（结构化日志）与 `@loom-studio/shared`（跨端基础类型与标识），以及 `@napi-rs/keyring`、`fflate`、`semver` 三个外部基础依赖。没有独立 HTTP 框架、第三方 SQLite 驱动或第三方 Event Bus 依赖；进程内 RPC Registry / Event Bus 由本包拥有，网络 adapter 留在 Server。

## 构建与验证

```bash
pnpm --filter @loom-studio/kernel build
pnpm --filter @loom-studio/kernel test
pnpm --filter @loom-studio/kernel lint
```

其中 `test` 脚本执行根目录 `tests/contract/kernel` 下的契约测试（也可用 `pnpm exec vitest run tests/contract/kernel/kernel-rpc.test.ts` 定向验证单个文件）。

## 正式文档

- [Kernel Architecture](../../docs/architecture/kernel/README.md)
- [Platform Architecture](../../docs/architecture/platform/README.md)
- [Data Architecture](../../docs/architecture/data/README.md)
- [Extension Architecture](../../docs/architecture/extensions/README.md)
