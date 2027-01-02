import type { TokenUsage } from '@loom-studio/shared/tokenizer/contracts'
import type {
  AssistantChatMessage,
  ChatMessage,
  JsonObject,
  JsonValue,
  MessageCacheControl,
} from '@loom-studio/shared'
import type { AiGatewayRegistrationOwner } from './capability-registry.js'
import type {
  AuthMode,
  ChatProviderDescriptor,
  ChatProviderRegistrationHandle,
  ModelRootConfig,
} from './descriptors/types.js'
import type { NormalizedGatewayError } from './error-normalizer.js'
import type { ContextUsageSnapshot } from './usage-telemetry.js'
import type { GatewayFetchDiagnostic } from './request-fetch.js'

export type AiProviderKind =
  | 'openai'
  | 'openai-responses'
  | 'anthropic'
  | 'google'
  | 'deepseek'
  | 'openrouter'
  | 'openai-compatible'

export type AiProviderConfig = {
  kind: AiProviderKind
  /** Optional when authMode is 'none' (e.g., local Ollama / LM Studio). */
  apiKey?: string
  baseUrl?: string
  name?: string
  fetch?: typeof fetch
  customHeaders?: Record<string, string>
  customBody?: JsonObject
  /** Custom usage extractor hook (e.g., from extension-registered LLM Chat Provider). */
  extractUsage?: (raw: JsonValue) => Partial<TokenUsage> | undefined
  /** Custom error normalizer hook (e.g., from extension-registered LLM Chat Provider). */
  normalizeError?: (error: unknown) => NormalizedGatewayError | undefined
}

export type AiFunctionTool = {
  name: string
  description?: string
  inputSchema: JsonObject
}

export type AiToolChoice =
  'auto' | 'none' | 'required' | { type: 'tool'; toolName: string }

export type AiGatewayRequest = {
  /** Host-only cumulative usage observation; never sent to the provider. */
  onUsage?: (usage: TokenUsage) => void
  /** Host-only non-blocking diagnostics (e.g., stripped protected customBody keys). */
  onDiagnostic?: (diagnostic: GatewayFetchDiagnostic) => void
  provider: AiProviderConfig
  modelId: string
  messages: Array<
    | Exclude<ChatMessage, { role: 'system' | 'developer' | 'user' }>
    | { role: 'system' | 'developer'; content: string; cacheControl?: MessageCacheControl }
    | {
        role: 'user'
        content: string
        /** Dispatch-only image bytes, encoded as base64; never persisted. */
        images?: Array<{ data: string; mediaType: string }>
        cacheControl?: MessageCacheControl
      }
  >
  tools?: AiFunctionTool[]
  toolChoice?: AiToolChoice
  providerOptions?: JsonObject
  /** Standard root sampling/thinking/cache/passthrough config (merged into providerOptions & customBody). */
  modelConfig?: ModelRootConfig
  /** Optional manual override for context window size used in ContextUsageSnapshot. */
  contextWindowOverride?: number
  abortSignal?: AbortSignal
  delivery?: 'complete' | 'stream'
}

export type AiGatewayResult = {
  message: AssistantChatMessage
  text: string
  reasoning?: string
  providerReplay?: { kind: AiProviderKind; content: JsonValue }
  toolCallErrors?: Record<string, { code: string; message: string }>
  model: string
  provider: string
  finishReason?: 'stop' | 'length' | 'tool_call' | 'error'
  rawFinishReason?: string
  usage?: TokenUsage
  usageSnapshot?: ContextUsageSnapshot
  providerCallId?: string
  requestId?: string
  raw?: JsonValue
}

export type AiGatewayUsage = NonNullable<AiGatewayResult['usage']>

export type AiGatewayError = {
  name: string
  message: string
  normalized?: NormalizedGatewayError
}

export type AiGatewayEvent<Result = AiGatewayResult> =
  | { type: 'started'; runId: string }
  | { type: 'reasoning-delta'; runId: string; reasoningId: string; delta: string }
  | { type: 'text-delta'; runId: string; delta: string }
  | { type: 'tool-input-delta'; runId: string; toolCallId: string; toolName?: string; delta: string }
  | { type: 'progress'; runId: string; progress: JsonValue }
  | { type: 'usage'; runId: string; usage: AiGatewayUsage }
  | { type: 'completed'; runId: string; result: Result }
  | { type: 'failed'; runId: string; error: AiGatewayError }
  | { type: 'cancelled'; runId: string; reason?: string }

export type AiGatewayRunState = 'running' | 'completed' | 'failed' | 'cancelled'

export type AiGatewayRun<Result = AiGatewayResult> = {
  id: string
  events: AsyncIterable<AiGatewayEvent<Result>>
  readEvents(cursor?: number): { events: AiGatewayEvent<Result>[]; nextCursor: number; done: boolean }
  result: Promise<Result>
  getState(): AiGatewayRunState
  cancel(reason?: string): void
}

export type ProviderAccountSchema = {
  type: 'object'
  properties: JsonObject
  required?: string[]
  additionalProperties: false
}

export type ProviderModelCapability = {
  streaming: boolean
  nativeFunctionTools: boolean
  providerCustomTools: boolean
  explicitCacheBreakpoints?: boolean
  plaintextReasoningPrefill?: boolean
  assistantPrefill?: boolean
}

export type ResolvedProviderAdapter = {
  adapterId: string
  authModes: readonly AuthMode[]
  provider: AiProviderConfig | { kind: 'fake'; name: string }
  capability: ProviderModelCapability
  descriptor?: ChatProviderDescriptor
}

export type ProviderAdapterRegistry = {
  /** Register an extension-provided LLM Chat Provider Descriptor (`official.*` IDs are protected). */
  registerChatProvider?(
    descriptor: ChatProviderDescriptor,
    owner: AiGatewayRegistrationOwner,
  ): ChatProviderRegistrationHandle
  listDescriptors?(): ChatProviderDescriptor[]
  getDescriptor?(providerExtensionId: string): ChatProviderDescriptor | undefined
  getAuthModes?(providerExtensionId: string): readonly AuthMode[]
  getCapability(providerExtensionId: string): ProviderModelCapability
  resolve(providerExtensionId: string, input: {
    config: JsonObject
    credential?: Record<string, string>
    fetch?: typeof fetch
  }): ResolvedProviderAdapter
  validateAccountConfig(providerExtensionId: string, config: JsonObject): JsonObject
  validateCredential(providerExtensionId: string, credential: Record<string, string>): Record<string, string>
  getSchemas(providerExtensionId: string): {
    accountConfig: ProviderAccountSchema
    credential: ProviderAccountSchema
  }
  listModels(providerExtensionId: string, input: {
    config: JsonObject
    credential?: Record<string, string>
    fetch?: typeof fetch
  }): Promise<string[]>
}
