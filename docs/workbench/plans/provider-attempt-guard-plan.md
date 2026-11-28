# Provider Attempt Guard 通用 Runtime 扩展点

状态：通用 Runtime 扩展点已实现 / 具体消费策略不在本 Plan。  
日期：2026-11-28。  
关联分支：`feat/extension-statistics-and-provider-events`。

本轮只实现通用 Provider Attempt Guard 扩展点、Host capability 和定向测试；格式规则、重试次数、超时、截断、提示词与异常策略由具体插件承担。

## 1. 目标

规划一个通用 Runtime 扩展点，使受信任的 Server Extension 能够在 Agent 的 Provider Attempt 生命周期内：

1. 接收透明的思维链增量或完成结果；
2. 使用本地格式规则判断思维链开头；
3. 在规则明确失败时中止当前 Provider Attempt；
4. 保留被拒绝 Attempt 已生成的思维链；
5. 由 Runtime 追加受控的 system 重试提示，并在同一个 Agent Run / Provider Step 内重新请求；
6. 对支持增量流和只支持完整响应的 Provider 使用不同检查时机，但不绕过正文、工具和状态提交边界。

Runtime 合同保持通用，不内置具体格式规则、重试次数、超时或截断策略，也不扩展成任意 Agent 工作流、任意 Provider 中间件或远程判定服务。

## 2. 已确认决策

- 首版使用**本地格式判断**，不引入第二模型作为判定器。
- 只支持 Provider 原生、透明的 reasoning；不包括 Assistant 正文中的 `<analysis>`、`<thought>` 等推理标记。加密、隐藏、仅摘要或根本不返回 reasoning 的情况不属于可检查范围。
- 对支持增量流的响应，在思维链前缀产生时检查；规则可提前拒绝。
- 对只有完整响应的模型，只能等 Provider 完成后检查；检查失败时拒绝该次 Attempt，不能声称已经提前停止上游生成。
- 被拒绝 Attempt 的思维链不完整保留：规则返回有限的部分内容，Host 将其保存为 rejected reasoning，并作为 synthetic assistant 消息的 `reasoning_content` 回填到下一 Attempt；消息的 `content` 可由 Guard 通过 `syntheticAssistantContent` 提供 sentinel，省略时为空字符串。
- Guard 为全局安装能力，注册后作用于所有 Agent Session 的 Provider Attempt；不允许 Card/Timeline 局部安装注册。
- 具体消费者插件延后；本轮只完成通用扩展点。

## 3. 当前源码事实

以下为 2026-11-28 本分支局部核查，不是运行验收。

### 3.1 主 Run 已有推理流，但没有扩展控制面

- AI Gateway 会产生 `reasoning-delta`、`text-delta`、`tool-input-delta` 和终态事件：
  [`packages/ai-gateway/src/gateway.ts`](../../../packages/ai-gateway/src/gateway.ts)。
- Agent Tool Loop 在 Provider 调用中累计 `streamedReasoning`，并转发为 `AgentRunEvent`：
  [`packages/application-runtime/src/agents/tool-loop.ts`](../../../packages/application-runtime/src/agents/tool-loop.ts)。
- `AgentRunEvent` 已有 `reasoning-delta`，但它属于 Run 内部事件流，不是 Extension Event Bus：
  [`packages/application-runtime/src/types.ts`](../../../packages/application-runtime/src/types.ts)。
- 当前 `ctx.events.subscribe` 只能订阅 Kernel 中已注册的事件，不能对主 Run 的 Provider 流返回“继续 / 接受 / 拒绝”的决定。

因此该扩展点不能仅靠广播事件实现。事件订阅是异步旁路，不适合作为必须阻断正文或工具派发的控制流。

### 3.2 现有 AI 扩展 API 都是独立调用

- `ctx.ai.invokeModel` 是插件自己发起模型调用；
- `ctx.agentTasks` 创建和管理插件自己的 Agent Session；
- `ctx.prompt.registerProcessor` 只处理调用前的 Prompt 构建；
- `ctx.state.registerContentHandler` 只处理完整的、已接受的助手正文，明确不处理 reasoning 或流式 chunk。

它们都不能接管用户当前正在执行的 Agent Run。

### 3.3 当前 Abort 不保留普通流式部分思维链

Provider 正常返回后，`streamedReasoning` 才会进入 Transcript。异常分支中，只有用户暂停或非 Abort 失败等条件才保存部分 reasoning；普通 Run Abort 只写 `run-state: aborted`。

这意味着若用现有 `agent.run.cancel` 作为门禁控制流：

- 会结束整个 Run，而不是只结束当前 Attempt；
- 被中断的部分思维链可能只有前端短暂可见，未持久化；
- 无法在同一 Run 内直接继续重试。

门禁必须使用独立于用户取消的 Attempt 级中止语义。

### 3.4 Complete 模式没有增量事件

Application Gateway 只在 `delivery === "stream"` 且有 `onEvent` 时转发增量事件：

[`packages/application-runtime/src/providers/gateway.ts`](../../../packages/application-runtime/src/providers/gateway.ts)

Complete 模式只能拿到完整 `GatewayChatResult`。因此：

- 不能在生成过程中提前拒绝；
- 但可以在 Provider 结果返回后、Assistant 正文入库、工具派发、State content 处理和 Narrative 采用之前拒绝；
- 拒绝时完整响应可能已经产生费用，不能把“砍断”描述成“停止计费”。

### 3.5 客户端流身份会与重试冲突

客户端当前用 `runId:providerStep:reasoning` 一类 `streamId` 聚合推理增量：

[`apps/studio-client/src/features/narrative-runtime/model/agent-run-observer.ts`](../../../apps/studio-client/src/features/narrative-runtime/model/agent-run-observer.ts)

如果同一 Provider Step 内重试但复用相同 `streamId`，第二次 Attempt 的增量会追加到第一次被拒绝的思维链上。Runtime 事件和客户端必须引入 Attempt 身份。

### 3.6 现有统计事件是终态观察，不是 Attempt 控制

本分支已增加受保护的 `ai.usage.recorded` 事件，用于 Provider 终态用量统计。它：

- 只提供非敏感 Profile、模型、终态、Usage、耗时等字段；
- 不携带 Prompt、消息或推理内容；
- 不能阻塞或否决 Provider 调用；
- 被取消的流如果没有标准 Usage，不能推断 Token。

新扩展点不应把推理内容塞入统计事件，也不应让统计事件承担控制流。

## 4. 已实现的 Runtime 扩展点

当前实现为 **Provider Attempt Guard**，而不是通用的任意中间件或全量 Provider 流广播。

```text
Agent Run / Provider Step
  → 创建 Attempt Guard 会话
  → 规范化透明思维链来源
  → 缓冲需要延迟提交的可见输出与工具增量
  → 本地规则持续判断
       continue：信息不足，继续等待
       accept：通过门禁，释放缓冲并继续正常 Agent Loop
       reject：中止当前 Attempt，保存证据，按策略重试
```

### 4.1 控制形式

扩展应注册一个带生命周期的 Guard，而不是只订阅事件：

- Runtime 在每次 Provider Attempt 开始时创建隔离会话；
- 扩展接收规范化后的思维链增量或完整结果；
- 扩展只能返回判断结果，不能直接取消 Run、写 Transcript、调用工具或改会话 Head；
- Abort、重试、持久化和 system 提示注入都由 Runtime 执行；
- 扩展异常、超时和 dispose 时机由 Host/Runtime 统一约束。

当前公共合同为 `ctx.agentAttempts.registerGuard(guard)`、Manifest capability `agent.providerAttempts`，类型定义在 `packages/extension-sdk/src/provider-attempts.ts`。

### 4.2 判断结果必须支持三态

本地格式规则不能只有 boolean：

- `continue`：当前前缀尚不足以判断，例如 JSON/标签还没闭合；
- `accept`：格式已满足要求；
- `reject`：已明确违反要求，可以立即中止。

这比“每收到一个字符就返回通过/失败”更适合增量解析，也能避免把不完整前缀误判为失败。

### 4.3 当前支持的透明思维链来源

当前只规范化两类 Provider 原生 reasoning：

1. 流式 `reasoning-delta`；
2. 完整结果中返回的 reasoning 文本。

不包含 Assistant 正文中的推理标记，也不把正文扫描当作 reasoning。加密 reasoning、隐藏 reasoning、无 reasoning 或仅摘要时，Guard 的 `complete` 会收到空字符串或 Provider 实际返回的可用 reasoning，由 Guard 自己决定接受或拒绝。

如果 Provider 最终没有提供可读的 reasoning 文本，不能静默声称已通过格式检查；规则需要显式选择跳过或拒绝。

## 5. Attempt 状态机

当前在同一个 Agent Run、同一个 Provider Step 内处理 Attempt 重试，而不是启动新的 Agent Run。

```text
Provider Step N
  Attempt 1
    ├─ stream / complete
    ├─ guard continue……accept → 正常继续
    └─ guard reject
         ├─ 取消本次 Attempt（流式时）
         ├─ 保存已知的部分/完整思维链与拒绝原因
         ├─ 若还有 Attempt 配额：
         │    在原消息基础上追加受控 system 重试提示
         │    创建 Attempt 2，仍属于 Provider Step N
         └─ 若配额耗尽：当前 Run 以结构化错误结束
```

必须满足：

- 不重复追加用户消息；
- 不创建第二个用户可见 Run；
- 每次 Attempt 拥有独立 `attemptId`、AbortSignal、Provider Call ID、日志和观测记录；
- 用户主动取消或宿主取消优先于门禁拒绝，取消后不得再启动重试；
- 被拒绝 Attempt 的 assistant 正文、工具调用和 Narrative 输出不得提交；
- 之前 Provider Step 已经执行的工具副作用不能因后续 Step 的门禁拒绝而回滚。

### 5.1 工具安全屏障

流式拒绝最晚也必须发生在以下动作之前：

- Assistant 正文入库；
- Narrative 自动采用；
- `prepareStateContent` 或其他内容处理产生状态提交；
- 解析和执行工具调用；
- Provider Step 的 Transcript 提交。

若规则判定是异步的，Runtime 必须先缓冲可见正文和工具增量，等判定通过后再释放，否则用户可能先看到一段随后被拒绝的正文。

### 5.2 Complete 模式的屏障

Complete 模式在 Provider 完整返回后、`decodeToolResponse` 和任何工具派发之前执行检查。

拒绝时可以丢弃该 Attempt 的正文和工具调用，但必须保留推理证据。由于响应已完成，不能撤销 Provider 端已经发生的生成和计费。

## 6. 被拒绝思维链的保留

建议将每次 Attempt 作为可关联记录保存，而不是只写一条匿名的 reasoning。

最低需要记录：

- `attemptId`；
- `runId`、`providerStep`、Attempt 序号；
- `delivery: stream | complete`；
- 思维链来源，例如 `provider-native` 或插件声明的透明文本来源；
- 已收到的推理内容；
- 被拒绝的原因和规则 ID；
- 是否因配额耗尽结束；
- Provider Call ID、模型、终态与可见性策略（有则记录）。

首版落点采用现有 `reasoning` entry 扩展：reasoning entry 可携带 `providerAttempt` 与
`attemptRejection { guardId, code, message }`，不新增独立 Provider Attempt entry。请求测量与 Provider
Observation 也可携带 `providerAttempt`。后续若需要完整 Attempt 时间线和 UI 分组，再评估独立记录。

无论方案如何，必须满足：

- 被拒绝内容 `replay: omit`，不进入正常上下文回放；
- 被拒绝的 assistant 正文不伪造为已完成正文；
- 多次 Attempt 的顺序可恢复、可查询；
- 断线重连后仍能显示；
- 对超长思维链有存储上限和隐私策略；
- 不突破 Agent Run 事件重放预算。

## 7. system 重试提示

Guard 提供重试提示模板，Runtime 只负责结构校验、消息位置和执行，不替 Guard 决定长度或内容。

需要明确：

- 提示是只在当前 Attempt 内有效，还是成功后继续作为后续工具 Step 的活动提醒；
- 多次重试时替换上一条门禁提示还是继续追加；
- 提示作为下一条 system 消息时的位置以及与 synthetic assistant reasoning 的先后关系；
- 是否在 ObservationBuild / Prompt Trace 中保存；
- 是否对用户展示，还是仅在开发者检查器可见；
- 如何避免插件提示覆盖宿主安全指令；
- 模板长度、插入次数和内容由 Guard 自己限制。

当前实现按拒绝次数累积重试上下文：每次拒绝后，`retainedReasoning` 作为 synthetic assistant 消息的 `reasoning_content` 回填，`syntheticAssistantContent` 作为该消息的 `content`（可选 sentinel），`retrySystemPrompt` 作为随后一条 system 消息；下一次 Attempt 会带上此前的重试消息序列。提示本身不能替代工具权限、内容安全或 Provider 原生约束。

## 8. 适用范围、授权与采用

已确认采用范围是**全局所有 Agent Session**：

- Guard 必须声明 `agent.providerAttempts` capability，并由用户启用该 Server Module；
- 注册只允许全局安装且不允许 Timeline participation；
- 注册在该 Module 实例存活期间对全部 Session 的 Provider Attempt 生效；
- 用户授权提示明确说明模块会读取 Provider 原生 reasoning；
- 当前不支持按 Preset、Story 或 Session 缩小范围。

多个全局 Guard 可以同时注册：每次 Attempt 会为每个 Guard 创建隔离会话，任何 Guard 拒绝都会中止当前 Attempt；全部 Guard 接受（或在完成阶段无拒绝）才继续。

策略边界：

- 重试次数由 Guard 根据 `context.attempt` 自行决定；拒绝时提供 `retrySystemPrompt` 才重试，省略则结束当前 Run；
- Guard 调用超时由 Guard 自己实现，并通过 `context.signal` 响应 Run 取消与模块 dispose；
- `retainedReasoning` 是否保留、保留多少、如何截断和包装由 Guard 决定；Runtime 不提供完整 reasoning 回退；
- Guard 应捕获自身可预期异常并返回明确决策；未捕获异常由 Runtime 作为 Hook 失败传播，不构成 Host 内置降级策略；
- Module dispose/reload：注册 controller abort，活动 Guard 会话收到取消并 dispose；
- Guard 不共享跨 Attempt 或跨 Run 的可变会话状态；每次 Attempt 重新 `create`。

仍需后续补强：Run 恢复时 Guard 版本/采用的冻结语义、多个 Guard 的显式优先级 UI。

## 9. 观测、日志与统计

每个 Attempt 应进入正式观测链，至少能回答：

- 哪个 Run / Session / Provider Step / Attempt；
- 使用了哪条规则、何时通过或拒绝；
- 流式检查在多少字符后得出结论；
- 是否取消、是否重试、重试次数；
- 返回了哪些 Provider Call ID；
- 是否有标准 Usage；
- 被拒绝的思维链保存在哪里；
- 重试 system 提示是否进入最终请求；
- 总耗时和最终 Run 结果。

注意：

- 现有 `ai.usage.recorded` 只记录 Provider 终态，不应改成逐 delta 广播；
- 被取消的 Attempt 如果没有 Usage，不能估算成零或伪造 Token；
- 日志默认不应复制完整思维链，避免隐私和体积问题；
- Provider 统计需要能区分 `completed`、`failed`、`cancelled`，不要把门禁拒绝统计为普通 Provider 成功；
- 观测记录可能要增加 Attempt 维度，否则同一 Provider Step 的多次请求不可解释；
- 重试提示需要能在 Prompt/请求记录中核对，而不是只存在于内存。

## 10. 客户端与事件合同

当前已实现 Attempt 身份：

- `AgentStreamPosition` 增加可选 `providerAttempt` / `providerAttemptId`；
- reasoning/text/tool 流 `streamId` 包含 `attempt-<n>`；
- 被拒绝 reasoning 通过 `transcript-appended` 进入前端，并携带 `providerAttempt` 与 `attemptRejection`。

尚未实现专用的 `attempt-started` / `attempt-rejected` / `attempt-retried` / `attempt-accepted` 客户端事件，
因此当前没有“第 N 次尝试正在重试”的完整 UI 状态；这是插件与客户端后续工作。

客户端还需要处理：

- 被拒绝的思维链展示分组；
- 正在生成时收到拒绝后，清理未提交的正文/工具占位；
- 重连后从 Transcript 与 Run 事件恢复 Attempt 状态；
- 多次 Attempt 中只有最终被接受的正文进入正常叙事；
- 运行中切换会话、刷新页面或取消时不显示幽灵流。

如果 Runtime 选择在门禁通过前完全不向前端发送可见正文和工具增量，则客户端改动可以缩小，但首字延迟会增加。此取舍需要明确。

## 11. 恢复与崩溃边界

需要回答：

- 服务在 Attempt 1 被拒绝后、Attempt 2 发出前崩溃时，恢复是否重试 Attempt 2？
- 保存了拒绝 reasoning，但没有保存重试提示时，恢复后的语义是什么？
- Checkpoint 的 `nextProviderStep` 是否保持不变，还是 Attempt 有独立计数？
- 恢复时是否重新校验 Guard 插件版本/采用状态？
- 插件不可用时，恢复应失败、跳过门禁还是使用旧规则快照？
- 用户取消、暂停、Provider 网络失败和 Guard 拒绝如何区分？
- Recovery checkpoint 中的 system 提示和 Attempt 元数据是否属于可重放材料？

首版可以明确不支持“崩溃点自动继续重试”，但必须保证：不会把被拒绝的 Attempt 当作已接受结果，也不会重复执行已完成的工具副作用。

## 12. 最容易被遗漏的点

1. **事件订阅不是控制面**：广播事件不能可靠地阻塞正文或工具，必须是有返回值、有生命周期且可取消的 Guard 会话。
2. **不能用 Run Abort 代替 Attempt Abort**：否则无法同 Run 重试，且部分思维链当前不会落库。
3. **可见输出要缓冲**：否则规则拒绝时前端已展示正文，工具也可能已进入派发前状态。
4. **Complete 模式无法提前停止**：只能完整生成后拒绝，费用和延迟已经发生。
5. **三态判断**：增量解析必须有 `continue`，否则 JSON、标签和半截 token 会被误判。
6. **透明思维链不止原生 reasoning**：正文中的透明推理标记需要单独合同。
7. **正则/解析器要支持跨 chunk 状态**：不能假设标签、代码块或 JSON 在同一次 delta 中完整出现。
8. **Attempt 身份进入 streamId**：否则重试增量会串在同一个客户端 reasoning 占位上。
9. **无 reasoning 的模型**：必须显式跳过/失败，不能静默通过。
10. **system 提示由策略层控制**：重试次数、提示长度和提示保留周期属于 Guard/插件责任，Runtime 只执行单次重试输入。
11. **被拒绝 Attempt 的正文不能入库**：尤其是 Narrative 自动采用和工具调用。
12. **历史工具副作用不可撤销**：门禁只保证当前 Attempt 不提交新的正文/工具，不承诺回滚之前 Step。
13. **全局授权范围**：Guard capability 会读取所有 Agent Session 的 Provider reasoning，启用提示必须明确这一点。
14. **多 Guard 冲突**：排序、短路、合并或只允许一个，需要在 SDK 合同前定稿。
15. **插件生命周期**：禁用、重载、异常、超时和恢复期间的 Guard 行为必须可预测。
16. **统计语义**：被拒绝的流未必有 Usage，重试会产生新的调用；不能把一次用户输入当成一次 Provider 调用。
17. **存储与隐私**：透明思维链可能很长且敏感，需要保留上限、可见性和日志脱敏策略。
18. **Run 事件预算**：被拒绝推理和重试事件反复发送可能触发 1 MiB / 8 MiB 重放预算。
19. **Prompt 缓存与上下文成本**：追加/替换 system 提示会改变请求前缀，可能降低缓存命中。
20. **“砍断”语义**：需要区分“中止当前 Attempt”“丢弃正文/工具输出”“截断保存的思维链”“只从回放中省略”四种行为，不能混为一谈。

## 12.1 当前实现状态（2026-11-28）

已落地：

- `packages/extension-sdk/src/provider-attempts.ts`：Guard、Session、Decision、Rejection 类型；
- Manifest capability `agent.providerAttempts` 与 Activation Context `ctx.agentAttempts.registerGuard()`；
- Application Runtime `ProviderAttemptGuardRegistry`，含注册、Attempt 会话、多 Guard 组合、决策校验和 dispose；
- Tool Loop 的 Provider Attempt 重试循环、流式 Attempt 级 Abort、正文/工具增量缓冲、完整响应后检查；
- 被拒绝 reasoning 落库：Reasoning entry 携带 `providerAttempt` 与 `attemptRejection`，`replay: "omit"`；
- 当 Guard 返回 `retrySystemPrompt` 时，下一 Attempt 将 `retainedReasoning` 作为 synthetic assistant 消息的 `reasoning_content` 回填，可为该消息提供 `syntheticAssistantContent` sentinel，并追加 system retry prompt；
- Attempt 身份进入流事件与 `streamId`，避免重试增量串流；
- 每个 Attempt 独立 Request 观测与请求测量；有完整结果时记录 Provider Observation；
- 全局安装与 capability 授权校验；扩展启用对话框增加读取推理能力的提示；
- 定向测试覆盖流式早拒绝、Complete 后拒绝、同 Step 重试、用户消息不重复、拒绝正文不提交、拒绝 reasoning 保留、重试 system 内容、Guard 未捕获异常传播、Host capability 授权与卸载。

尚未完成：

- 被拒绝 Attempt 的专用客户端分组展示与“正在重试”状态；
- 真实 Provider 的 reasoning 流、取消时延和用量实测；
- Run 冷恢复期间 Guard 注册/版本变化的产品语义；
- 非 OpenAI-compatible Provider 的原生 reasoning block 签名/格式 Replay；
- 具体消费插件的规则、重试次数、超时、截断、提示词和配置 UI（不归通用扩展点）。

## 13. 实施工作包与状态

| 工作包 | 内容 | 状态 |
| --- | --- | --- |
| W0 合同收束 | 三态 Guard、Provider 原生透明来源、全局采用、Attempt 数据、system 提示和错误策略 | 已确认，见第 2 节 |
| W1 Runtime | Attempt 子 Abort、增量缓冲、完整响应检查、无副作用屏障、重试状态机 | 已实现并通过定向测试 |
| W2 SDK/Host | capability、Manifest 校验、授权、Guard 注册与生命周期、Server adapter | 已实现并通过 contract 测试 |
| W3 持久化/事件/UI | rejected reasoning 落库、Attempt 流身份、客户端分组与重试 UI | 持久化/流身份已实现；客户端 Attempt UI 未开始 |
| W4 消费插件 | 本地规则解析、重试策略、超时/截断/提示词和配置 | 独立实现，不属于通用扩展点 |
| W5 验证 | Fake Gateway 流式/完整模式、取消竞态、工具屏障、恢复、真实 Provider 与 UI 验证 | 定向自动测试已通过；真实 Provider/UI/恢复未验收 |

W1、W2 与 W3 已改动 Transcript、Run 事件和客户端流身份；后续插件工作不应另建平行 Attempt 状态。

## 14. 最小验收条件

以下为完整目标；当前自动测试覆盖到第 1、2、4、6、7、8、9 条的主体，真实 Provider 延迟/费用、UI 重连和恢复语义仍未验收。

- 流式透明推理的第一个前缀不符合本地规则时，当前 Attempt 被中止，且正文、工具调用和 Narrative 均未提交。
- 被拒绝的部分思维链可以在 Transcript / 检查器中查询，并明确标记为 rejected；不会进入后续 Prompt Replay。
- 同一个 Provider Step 内使用同一用户输入、同一工具历史和新的 system 重试提示发起 Attempt 2，不重复写用户消息。
- Complete 模式在完整结果返回后、正文/工具/内容处理前完成检查，拒绝后保留完整推理并重试。
- 用户主动取消发生在 Guard 判断或重试之间时，不启动新 Attempt，Run 终态正确。
- Guard 不再返回 `retrySystemPrompt` 时，Run 以结构化拒绝错误结束，所有已保留 Attempt 证据可查看。
- 无透明思维链、加密 reasoning、Provider 不支持流、Guard 未捕获异常和模块重载均有明确且可测试的 Runtime 行为；具体超时/降级由消费插件定义。
- 客户端重连后能区分多个 Attempt，不会把被拒绝增量拼接到最终思维链。
- 统计和日志能区分 Provider 调用、被拒绝 Attempt 和真实 Usage，不伪造 Token。
- 不改变现有 `ai.usage.recorded` 的脱敏和终态观察语义。

## 15. 仍待确认

通用扩展点仍需收束的问题：

1. 被拒绝 Attempt 是否需要独立的客户端事件与分组展示，而不是仅依赖 Reasoning entry 元数据；
2. Run 冷恢复时，Guard 的注册、版本与活动会话应如何冻结或重生；
3. Provider 原生 reasoning 的跨 Provider Replay 是否需要正式合同；
4. 多 Guard 的优先级、短路顺序与冲突展示是否需要产品级 UI；
5. 非流式 Attempt 已被 Provider 计费时，统计和 UI 如何呈现；
6. 是否为 Guard 提供可选的宿主侧总超时（作为通用资源保护），还是完全由插件自行设置。

具体格式规则、重试次数、超时、截断、retry prompt 和异常策略属于消费插件职责，不进入通用扩展点合同。
