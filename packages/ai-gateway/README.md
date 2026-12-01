# `@loom-studio/ai-gateway`

> **状态**：Active Package Guide / Current Source Is Authority

`@loom-studio/ai-gateway` 是 Loom Studio 统一的大语言模型调度网关。它封装多模型厂商协议，提供流式生成响应、工具调用（Function Calling）生命周期管理、能力画像调度与离线测试支持。

## 业务使命与设计架构

在多 Agent 与多角色叙事场景中，不同模型供应商（OpenAI、Anthropic、Google 及各类兼容 OpenAI 协议的本地推理框架）的调用参数、流式协议与错误格式各不相同。`@loom-studio/ai-gateway` 提供统一的门面层：

- **统一模型抽象**：本包拥有 Vercel AI SDK `ai` 与官方 Provider adapters（Anthropic、Google、OpenAI、OpenAI-compatible），由 [`src/gateway.ts`](./src/gateway.ts) 负责协议调用与结果规范化；业务消费者通过网关合同调用，不直接接入这些 SDK。
- **流式运行模型（`AiGatewayRun`）**：统一提供 `started`、`reasoning-delta`、`text-delta`、`tool-input-delta`、`usage`、`completed`、`failed` 和 `cancelled` 事件，完整结果携带 Tool Calls 与 `AiGatewayUsage`，事件合同见 [`src/types.ts`](./src/types.ts)。
- **画像与凭据注入（`ProfiledAiGateway`）**：[`src/profiled-gateway.ts`](./src/profiled-gateway.ts) 通过注入的 `resolveProfile` 与可选 `credentials?: AiGatewayCredentialScope` 回调解析模型 Profile 与运行时凭据，**不直接依赖** `@loom-studio/kernel/secret-store`。
- **能力注册表（`AiGatewayCapabilityRegistry`）**：[`src/capability-registry.ts`](./src/capability-registry.ts) 支持平台内建 Provider 与 Extension 动态注入的自定义模型能力。
- **官方 Fake Provider**：[`src/fake-provider.ts`](./src/fake-provider.ts) 内置 `createOfficialFakeChatCompletion()` 与 `officialFakeModelId`，提供可预测的离线模拟调用能力，支持脱机开发与自动化测试。

---

## 架构规约与外部依赖所有权

1. **唯一合法的大模型调用入口**：
   - **全仓所有 LLM 调用必须通过本包发起**。
   - 业务代码（如 `application-runtime`、Extension 等）**严禁直接安装或 import `@ai-sdk/*`、`openai` 等厂商 SDK**，杜绝碎片化调用。
2. **Schema 校验规范**：
   - 本包直接拥有 `zod` 依赖，用于 Provider 配置、凭据与 Provider-specific options 的运行时校验（[`src/provider-registry.ts`](./src/provider-registry.ts)、[`src/provider-options.ts`](./src/provider-options.ts)）；跨包共享合同由 `@loom-studio/shared` 定义。
3. **无状态调度**：
   - 网关只负责单次请求或单次 Tool Step 的调用与流式回传，**不维护聊天时间线历史或会话持久化**（归属 `@loom-studio/application-runtime`）。

---

## 公共入口

### 主入口 `.`（[`src/index.ts`](./src/index.ts)）

- **基础网关与模型枚举**：`createAiGateway()`、`listOpenAICompatibleModels(input)`
- **画像调度网关**：`createProfiledAiGateway(options)`、`createProfiledRun(start, externalSignal?)`
- **能力与 Provider 注册**：`createAiGatewayCapabilityRegistry()`、`registerOfficialFakeAiProvider(registry)`、`createOfficialProviderAdapterRegistry()`、`parseProviderOptions(...)`
- **离线模拟与 Token 估算**：`createOfficialFakeChatCompletion(...)`、`officialFakeModelId`、`estimateRequestTokens(...)`（含 `RequestTokenEstimate`）
- **核心类型**：`AiGatewayRequest`、`AiGatewayResult`、`AiGatewayRun`、`AiGatewayRunState`、`AiGatewayEvent`、`AiGatewayUsage`、`AiGatewayError`、`ProfiledAiGateway`、`ResolvedAiCapabilityProfile`、`AiGatewayCredentialScope`、`AiGatewayCapabilityRegistry` 等

### 轻量化合同子路径 `./contracts`（[`src/contracts.ts`](./src/contracts.ts)）

仅导出纯类型合同，供前端或契约边界按需引用，不引入运行时 SDK：

- `AiGatewayCapabilityDefinition`、`AiGatewayFieldDefinition`、`AiGatewayInvokeInput`、`AiGatewayInvokeResult`、`RegisteredAiGatewayProvider`
- `AiGatewayEvent`、`AiGatewayRunState`

### 最小用法示例

```ts
import { createAiGateway, createProfiledAiGateway } from '@loom-studio/ai-gateway'

const gateway = createAiGateway()
const run = gateway.createRun(request)
const result = await run.result

const profiled = createProfiledAiGateway({
  registry,
  resolveProfile: async (profileId) => lookupProfile(profileId),
  credentials: {
    withCredential: (profile, op) => op(resolveSecret(profile)),
  },
})
const output = await profiled.invoke({ profileId: 'default-chat', input: { prompt: 'Hello' } })
```

---

## 构建与验证

```bash
# 编译 TypeScript 产物
pnpm --filter @loom-studio/ai-gateway build

# 代码静态检查
pnpm --filter @loom-studio/ai-gateway lint

# 运行网关单元与流式测试
pnpm exec vitest run tests/unit/ai-gateway
```

---

## 正式文档

- [Provider 与 PromptBuild 架构](../../docs/architecture/application/agent/provider-and-prompt-build.md)
- [External Dependency Ownership 依赖所有权](../../docs/architecture/platform/external-dependency-ownership.md)
- [Application 核心领域架构](../../docs/architecture/application/README.md)
