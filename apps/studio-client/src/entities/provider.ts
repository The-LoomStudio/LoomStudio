import type { JsonObject } from './common.js'
export type {
  AiGatewayCapabilityDefinition,
  AiGatewayFieldDefinition,
  AiGatewayInvokeInput,
  AiGatewayInvokeResult,
  RegisteredAiGatewayProvider,
} from '@loom-studio/ai-gateway/contracts'

export type ModelGenerationConfig = {
  temperature?: number
  topP?: number
  maxOutputTokens?: number
  thinkingEffort?: 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'max'
  thinkingBudget?: number
  cacheStrategy?: 'off' | 'auto' | 'manual'
  contextWindow?: number
  customBody?: JsonObject
  customHeaders?: Record<string, string>
}

type ProviderProfile = {
  tokenMultipliers?: Record<string, number>
  modelConfigs?: Record<string, ModelGenerationConfig>
  id: string
  version: number
  providerExtensionId: string
  displayName: string
  config: JsonObject
  enabledModelIds: string[]
  credential: {
    configured: boolean
    updatedAt?: string
    hint?: string
  }
  createdAt: string
  updatedAt: string
}

export type ProviderAccount = ProviderProfile

export type AiCapabilityProfile = {
  id: string
  version: number
  providerProfileId: string
  providerExtensionId?: string
  capabilityId: string
  displayName: string
  config: JsonObject
  available: boolean
  unavailableReason?: 'provider-profile-missing' | 'provider-unavailable' | 'capability-unavailable'
  createdAt: string
  updatedAt: string
}

export type ListAiCapabilityProfilesResult = {
  profiles: AiCapabilityProfile[]
  nextCursor?: string
}

export type CreateAiCapabilityProfileResult = {
  profile: AiCapabilityProfile
}

export type UpdateAiCapabilityProfileResult = CreateAiCapabilityProfileResult

export type ModelProfile = {
  tokenMultiplier?: number
  modelConfig?: ModelGenerationConfig
  id: string
  version: number
  providerAccountId: string
  displayName: string
  providerModelId: string
}

export type ProviderModelSelection = {
  providerProfileId: string
  modelId: string
}

export type AgentPreset = import('./workspace.js').PromptResource

export type CreateProviderProfileResult = {
  providerProfile: ProviderProfile
}

export type ListProviderProfilesResult = {
  providerProfiles: ProviderProfile[]
  nextCursor?: string
}

export type UpdateProviderProfileResult = {
  providerProfile: ProviderProfile
}

export type DeleteProviderProfileResult = {
  deleted: true
  deletedProviderProfileId?: string
}

export type CreateAgentPresetResult = {
  agentPreset: AgentPreset
}

export type ListAgentPresetsResult = {
  agentPresets: AgentPreset[]
  nextCursor?: string
}

export type UpdateAgentPresetResult = {
  agentPreset: AgentPreset
}

export type DeleteAgentPresetResult = {
  deleted: true
}
