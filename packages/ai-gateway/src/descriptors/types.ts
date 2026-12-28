import type { JsonObject, JsonValue } from '@loom-studio/shared'
import type { TokenUsage } from '@loom-studio/shared/tokenizer/contracts'
import type { AiGatewayFieldDefinition, AiGatewayRegistrationOwner } from '../capability-registry.js'
import type { NormalizedGatewayError } from '../error-normalizer.js'
import type { AiProviderKind, ProviderAccountSchema, ProviderModelCapability } from '../types.js'

export type AuthMode = 'none' | 'static' | 'oauth' | 'custom'

export type ThinkingEffort = 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'max'

export type CacheStrategy = 'off' | 'auto' | 'manual'

export type ModelRootConfig = {
  temperature?: number
  topP?: number
  maxOutputTokens?: number
  thinkingEffort?: ThinkingEffort
  thinkingBudget?: number
  cacheStrategy?: CacheStrategy
  contextWindow?: number
  customBody?: JsonObject
  customHeaders?: Record<string, string>
}

export type TranslatedModelParams = {
  temperature?: number
  topP?: number
  maxOutputTokens?: number
  providerOptions?: JsonObject
  customBody?: JsonObject
  customHeaders?: Record<string, string>
}

export type ChatProviderDescriptor = {
  id: string
  displayName: string
  kind: AiProviderKind | 'fake'
  authModes: readonly AuthMode[]
  defaultBaseUrl?: string
  accountConfigSchema: ProviderAccountSchema
  credentialSchema: ProviderAccountSchema
  modelParamFields?: AiGatewayFieldDefinition[]
  consumesComponents?: readonly string[]
  capability: ProviderModelCapability
  parseAccountConfig?(input: JsonObject): JsonObject
  parseCredential?(input: Record<string, string>): Record<string, string>
  /** Optional OAuth / dynamic credential refresh hook reserved for AuthMode 'oauth' | 'custom'. */
  refreshCredential?(input: {
    config: JsonObject
    credential: Record<string, string>
    fetch?: typeof fetch
  }): Promise<Record<string, string>>
  translateModelConfig?(modelId: string, config: ModelRootConfig): TranslatedModelParams
  extractUsage?(raw: JsonValue): Partial<TokenUsage> | undefined
  normalizeError?(error: unknown): NormalizedGatewayError | undefined
  listModels?: (input: {
    config: JsonObject
    credential?: Record<string, string>
    fetch?: typeof fetch
  }) => Promise<string[]>
  registeredBy?: AiGatewayRegistrationOwner
}

export type ChatProviderRegistrationHandle = {
  dispose(): void
}
