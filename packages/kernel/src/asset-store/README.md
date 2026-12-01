# `@loom-studio/kernel/asset-store`

> **状态**：Active Module Guide / Current Source Is Authority

`@loom-studio/kernel/asset-store` 是 Loom Studio 的媒体资产与导入产物元数据管理子模块。它在共享 SQLite 中维护业务资产关系，并通过稳定 ID 与本目录 `blobs/` 模块协同管理底层不可变字节。

## 业务使命与双轨资产模型

系统中的二进制资产分为“原始导入输入”与“运行时媒体资源”，本包将其建模为两个清晰的双轨通道：

1. **Source Artifact (`preserveSourceArtifact`)**：
   - 记录外部格式（如 SillyTavern 角色卡、第三方规范 JSON 或 ZIP 归档）的原始输入副本；
   - 保存导入时间、原始文件名、格式标识（Format）与转换器版本（ImporterVersion），供导入溯源；本包不解析外部业务格式，也不自动计算业务差异。
2. **Media Asset (`createMediaAsset`)**：
   - 记录角色头像、背景插图、语音音频、视频等多媒体一等公民元数据；
   - 实行容器与素材解耦，支持 GIF、APNG、WebP、音频与视频等格式，严格保留原样 MIME 与底层字节身份，绝不将未知格式伪装成 PNG；
   - 维护媒体类型（MIME）、尺寸规格（width/height）、所属扩展包（ownerPackageId）以及创建者（Actor）。

---

## 架构规约与红线约束 (Rules & Boundaries)

1. **绝对禁止数据库内联大二进制（No Inline Blobs in SQLite）**：
   - SQLite 只保存轻量级的资产元数据；
   - **所有实际二进制字节必须通过注入的 `blobs`（本包 Blob 模块）进行内容寻址持久化**，严禁在 SQLite 字段中存储 `Buffer` 或 Base64 字符串。
2. **事务级提交事实（Commit Facts）**：
   - 资产记录的创建与导入属于正式数据事务，必须生成 `DataCommitFact`，确保可追溯性。
   - 新字节先经 Blob Store prepare/finalize，再在同一 Engine 事务内登记 Blob metadata 与 Asset/Artifact，二者共享 Changeset。事务失败回滚 metadata，但不删除已 finalize 的共享文件；文件写入与 SQLite 不是同一个原子事务，见 [`store.ts`](./store.ts)。

---

## 公共入口

Package 主入口为 [`src/index.ts`](./index.ts)：

- `createBlobStore(options)`：创建内容寻址字节存储；源码位于 `src/blobs/`，仍使用 `platform.blob-store` schema namespace。
- `createAssetStore(options)`：创建资产管理实例（需注入 `engine`、`blobs`、`createId` 与 `now`）；
- 核心操作方法：
  - `preserveSourceArtifact()`、`getSourceArtifact()`；
  - `createMediaAsset()`、`getMediaAsset()`、`openMediaAsset()`、`readMediaAsset()`；
- 核心类型：`AssetStore`、`MediaAssetRecord`、`SourceArtifactRecord`、`AssetStoreError`。

---

## 依赖职责

同包内的 [`@loom-studio/kernel/data-engine`](../data-engine/README.md) 拥有 SQLite 连接和事务。Blob 的 [`src/blobs/store.ts`](./blobs/store.ts) 使用原生 `node:crypto` 计算 SHA-256，使用 `node:fs`、`node:stream` 和 `pipeline` 写入 staging 并 finalize；不需要另一套对象存储 SDK、ZIP parser 或媒体转码器。

Blob 是不可变原始字节，SQLite 是引用与可查询 metadata。删除业务引用不自动删除字节；当前没有引用计数或完整物理 GC。路径由 Server 注入，Store 不从用户 Home 或应用代码目录推导存储根。

## 构建与验证

```bash
# 编译 TypeScript 产物
pnpm --filter @loom-studio/kernel build

# 运行资产存储单元测试
pnpm exec vitest run tests/unit/asset-store
```

---

## 正式文档

- [Data Architecture 统一持久化架构](../../../../docs/architecture/data/README.md)
