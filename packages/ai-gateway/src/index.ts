export { createAiGateway, listOpenAICompatibleModels } from './gateway.js'
export {
  createAiGatewayCapabilityRegistry,
  registerOfficialFakeAiProvider,
} from './capability-registry.js'
export { createProfiledAiGateway, createProfiledRun } from './profiled-gateway.js'
export {
  createFakeDebugController,
  createOfficialFakeChatCompletion,
  officialFakeModelId,
  type FakeDebugController,
  type FakeDebugMetadata,
  type FakeExecuteChatInput,
  type FakeExecuteChatResult,
  type FakeExecutionSnapshot,
  type FakeExecutionStatus,
  type FakePauseReason,
  type FakeScenarioAssertion,
  type FakeScenarioDefinition,
  type FakeScenarioStep,
  type FakeScenarioToolCall,
} from './fake-provider.js'
export { parseProviderOptions } from './provider-options.js'
export { createOfficialProviderAdapterRegistry } from './provider-registry.js'
export { createOfficialChatProviderDescriptors } from './descriptors/official-descriptors.js'
export type {
  AuthMode,
  CacheStrategy,
  ChatProviderDescriptor,
  ChatProviderRegistrationHandle,
  ModelRootConfig,
  ThinkingEffort,
  TranslatedModelParams,
} from './descriptors/types.js'
export {
  attachNormalizedGatewayError,
  normalizeGatewayError,
  readNormalizedGatewayError,
  type GatewayErrorCode,
  type NormalizedGatewayError,
} from './error-normalizer.js'
export {
  createGatewayFetch,
  deepMergeJsonObjects,
  PROTECTED_CUSTOM_BODY_KEYS,
  stripProtectedKeys,
  type GatewayFetchDiagnostic,
  type GatewayFetchOptions,
} from './request-fetch.js'
export {
  computePrefixStability,
  normalizeGatewayUsage,
  resolveDefaultContextWindow,
  type ContextUsageSnapshot,
  type PrefixStabilityResult,
  type SdkUsageInput,
} from './usage-telemetry.js'
export type {
  AiGatewayCapabilityDefinition,
  AiGatewayCapabilityHandler,
  AiGatewayCapabilityRegistry,
  AiGatewayInvocationCaller,
  AiGatewayInvocationContext,
  AiGatewayFieldDefinition,
  AiGatewayFieldType,
  AiGatewayInvokeInput,
  AiGatewayInvokeResult,
  AiGatewayRegisteredInvokeInput,
  AiGatewayProviderDefinition,
  AiGatewayProviderRegistration,
  AiGatewayProviderRegistrationHandle,
  AiGatewayRegistrationOwner,
  RegisteredAiGatewayProvider,
} from './capability-registry.js'
export type {
  AiGatewayCredentialScope,
  ProfiledAiGateway,
  ResolvedAiCapabilityProfile,
} from './profiled-gateway.js'
export type {
  AiFunctionTool,
  AiGatewayRequest,
  AiGatewayResult,
  AiProviderConfig,
  AiProviderKind,
  AiToolChoice,
  AiGatewayError,
  AiGatewayEvent,
  AiGatewayRun,
  AiGatewayRunState,
  AiGatewayUsage,
  ProviderAccountSchema,
  ProviderAdapterRegistry,
  ProviderModelCapability,
  ResolvedProviderAdapter,
} from './types.js'
export { estimateRequestTokens, type RequestTokenEstimate } from './token-estimate.js'
