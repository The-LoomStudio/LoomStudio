# Loom Studio 方法论

> **状态**：Living Notes / Design Method
> **目的**：记录 Loom Studio 当前采用的讨论与开发方法，避免后续对话反复重建同一套前提。

---

## 1. 当前方法论

Loom Studio 当前不是纯 SDD，也不是纯 DDD。

更准确的描述是：

```text
领域发现 -> 场景模拟 -> 决策收口 -> Plan / 最小实现验证
```

或者：

```text
Domain Discovery + Scenario-Driven Design + Spec-Gated Implementation
```

含义：

- 用 DDD 式的领域发现识别 Card、Session、Opening、Lore、Composition Skeleton、Runtime、Provider Adapter 等边界；
- 用真实使用场景检查这些边界是否帮到了作者、玩家、插件作者和 provider adapter 作者；
- 用 Architecture 记录已验证事实，用 Plan 记录已经决定的非平庸改动；
- 只有跨域、长期、难逆转且需要保留取舍理由的决策才写 ADR；ADR 不是默认实施门槛；
- 实现时只做能验证当前场景的最小闭环，不预先建模所有未来数据。

---

## 2. 核心原则

### 2.1 不做 Schema-first

不要一开始就试图把所有数据结构建模完整。

Studio Application 的对象会非常多：

```text
Card
Session
Chat / Timeline
Opening
Lore
Composition Skeleton
Knowledge / Memory
State / Mutation
Runtime
Provider Adapter
Plugin Contribution
```

如果先追求完整 schema，容易产生两个问题：

1. 过早固化错误抽象；
2. 为尚未验证的能力添加字段、层级和兼容负担。

默认策略是：

```text
先找具体场景，再抽稳定模型。
```

### 2.2 先问“谁在做什么”

每次讨论一个模型前，先明确用户或作者角色。

常见角色包括：

- 预设作者；
- 简单卡作者；
- 复杂卡作者；
- 插件作者；
- Provider Adapter 作者；
- Importer / Compatibility 作者；
- 玩家 / 普通使用者；
- Studio 内建功能维护者。

不要只问“这个字段怎么设计”，而要问：

```text
这个人在什么场景下需要这个能力？
Studio 给了什么支持？
Studio 制造了什么阻碍？
这个阻碍是必要约束，还是设计失败？
```

### 2.3 平台开发要区分支持面和约束面

Loom Studio 是开发平台，不只是单一应用。

因此每个设计都要同时回答：

- 默认体验是否简单；
- 高级作者是否能逃逸；
- 插件是否有明确接入点；
- Provider 差异是否能被诊断；
- Trace 是否能解释最终行为；
- Kernel 是否仍保持领域无关。

### 2.4 保留领域洞察，不照搬历史包袱

例如 SillyTavern 的经验：

- 保留：preset 作为 composition skeleton；
- 保留：marker / slot 作为骨架填充机制；
- 保留：内部 chat message 不等于 provider-facing `messages[]`；
- 警惕：把 OpenAI-style `messages[]` 当成所有 provider 的通用真理；
- 警惕：runtime、composition、provider、UI mutation 和 extension hooks 混在一起。

---

## 3. 讨论流程

新的 Application Layer 议题优先按这个顺序推进：

```text
1. 明确问题和非目标
2. 列出真实角色与场景
3. 模拟场景中的操作流程
4. 记录 Studio 提供的支持与阻碍
5. 找到最小稳定抽象
6. 对非平庸改动形成明确决策，并进入 Plan
7. 用 M0 实现或 fixture 验证
```

### 3.1 ADR 的例外触发条件

日常修补、局部 UI 调整、一次性迁移和已经讨论清楚的实施切片不要求 ADR。它们在决策明确后直接进入对应 Plan，完成后把验证过的事实更新到 Architecture。

只有同时满足以下条件时，才新增或更新 ADR：

- 决策跨越多个模块、团队边界或生态合同；
- 未来很可能再次被质疑，需要保留选项比较和取舍理由；
- 变更代价高、难以逆转，或会形成长期兼容承诺；
- 单靠当前 Architecture 无法解释为什么选择该方案。

如果只是记录当前实现是什么，更新 Architecture；如果还没有决定，在对话中讨论，需要持久记录时写入 Plan 的开放问题；如果已经决定并准备施工，在 Plan 中明确决策、范围和验证方式。不再设置独立 Discussion 阶段。

如果第 2 步和第 3 步说不清楚，通常不应该直接写最终 schema。

---

## 4. 与 SDD / DDD 的关系

### DDD 部分

Loom Studio 需要领域发现，因为很多概念不是纯技术结构：

- `messages[]` 不是 Chat 本体；
- Opening 不是特殊第一条 Chat message；
- Card 不等于 Character；
- Lore 不等于应用 Preferences；
- Composition Skeleton 不等于 provider request body。

这些判断属于领域边界判断。

### SDD 部分

Loom Studio 也需要规格驱动，因为平台边界一旦实现就会成为生态契约。

因此稳定结论要进入：

- Architecture 或对应的 Plan；
- Application Layer spec；
- RPC surface 文档；
- scenario fixture / test plan。

### 当前组合

当前采用：

```text
领域驱动地发现问题；
场景驱动地验证抽象；
规格驱动地进入实现。
```

---

## 5. 相关文档

- scenario-driven-design-v0.md（`docs/archive/discussion/scenario-driven-design-v0.md`）
- architecture-governance-v0.md（`docs/archive/issues/architecture-governance-v0.md`）
- [`architecture-rules.md`](architecture-rules.md)
- [`testing.md`](testing.md)
- ../archive/discussion/application/README.md（`docs/archive/discussion/application/README.md`）
- [`../reference/sillytavern-architecture-reference.md`](../workbench/reference/sillytavern-architecture-reference.md)

---

## 6. 历史来源归档

- ../archive/loom-project/ARCHIVE.md（`docs/archive/loom-project/ARCHIVE.md`） — LoomProject 原始设计文档、Core PoC、Accepted ADR 与 Engineering Blueprint 的无损归档。正式架构以 [`../architecture/`](../architecture/) 和当前代码为准。
- ../archive/plans/（`docs/archive/plans`） — 已完成或已被后续方向取代的实施计划。
- ../archive/ui/（`docs/archive/ui/README.md`） — 已被正式 UI Architecture 或后续 Workspace 方向取代的早期 UI 草稿。
