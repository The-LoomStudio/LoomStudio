import type { JsonObject } from '@loom-studio/shared'
import { z } from 'zod'
import { listOpenAICompatibleModels } from '../gateway.js'
import { officialFakeModelId } from '../fake-provider.js'
import type { ProviderAccountSchema } from '../types.js'
import type { ChatProviderDescriptor, ModelRootConfig, TranslatedModelParams } from './types.js'

const customHeadersSchema = z.record(z.string(), z.string()).optional()
const baseAccountConfigParser = z.strictObject({
  baseUrl: z.string().url().optional(),
  customHeaders: customHeadersSchema,
})
const apiKeyCredentialParser = z.strictObject({
  apiKey: z.string().trim().min(1),
})
const emptyParser = z.strictObject({})
const fakeAccountConfigParser = z.strictObject({
  responseTemplate: z.string().optional(),
  baseUrl: z.string().url().optional(),
}).transform(() => ({}))

const standardAccountConfigSchema: ProviderAccountSchema = {
  type: 'object',
  properties: {
    baseUrl: { type: 'string', format: 'uri' },
    customHeaders: { type: 'object', additionalProperties: { type: 'string' } },
  },
  additionalProperties: false,
}

const apiKeyCredentialSchema: ProviderAccountSchema = {
  type: 'object',
  properties: { apiKey: { type: 'string', minLength: 1 } },
  required: ['apiKey'],
  additionalProperties: false,
}

const optionalApiKeyCredentialSchema: ProviderAccountSchema = {
  type: 'object',
  properties: { apiKey: { type: 'string', minLength: 1 } },
  additionalProperties: false,
}

const emptyAccountSchema: ProviderAccountSchema = {
  type: 'object',
  properties: {},
  additionalProperties: false,
}

function commonSampling(config: ModelRootConfig): TranslatedModelParams {
  return {
    ...(config.temperature !== undefined ? { temperature: config.temperature } : {}),
    ...(config.topP !== undefined ? { topP: config.topP } : {}),
    ...(config.maxOutputTokens !== undefined ? { maxOutputTokens: config.maxOutputTokens } : {}),
    ...(config.customBody ? { customBody: config.customBody } : {}),
    ...(config.customHeaders ? { customHeaders: config.customHeaders } : {}),
  }
}

function discoverOpenAIModels(defaultBaseUrl?: string) {
  return async (input: { config: JsonObject; credential?: Record<string, string>; fetch?: typeof fetch }) => {
    const baseUrl = typeof input.config.baseUrl === 'string' ? input.config.baseUrl : defaultBaseUrl
    return await listOpenAICompatibleModels({
      ...(baseUrl ? { baseUrl } : {}),
      ...(input.credential?.apiKey ? { apiKey: input.credential.apiKey } : {}),
      ...(input.fetch ? { fetch: input.fetch } : {}),
    })
  }
}

export function createOfficialChatProviderDescriptors(): ChatProviderDescriptor[] {
  return [
    // 1. official.openai (Chat Completions)
    {
      id: 'official.openai',
      displayName: 'OpenAI (Chat Completions)',
      kind: 'openai',
      authModes: ['static'],
      defaultBaseUrl: 'https://api.openai.com/v1',
      accountConfigSchema: standardAccountConfigSchema,
      credentialSchema: apiKeyCredentialSchema,
      consumesComponents: ['loom.tool_exchange'],
      capability: {
        streaming: true,
        nativeFunctionTools: true,
        providerCustomTools: false,
        explicitCacheBreakpoints: false,
        plaintextReasoningPrefill: false,
        assistantPrefill: false,
      },
      parseAccountConfig: input => baseAccountConfigParser.parse(input) as JsonObject,
      parseCredential: input => apiKeyCredentialParser.parse(input),
      listModels: discoverOpenAIModels('https://api.openai.com/v1'),
      translateModelConfig: (_modelId, config) => {
        const base = commonSampling(config)
        const openai: JsonObject = {}
        if (config.thinkingEffort && config.thinkingEffort !== 'off') {
          openai.reasoningEffort = config.thinkingEffort === 'max' ? 'high' : config.thinkingEffort
        }
        return {
          ...base,
          ...(Object.keys(openai).length > 0 ? { providerOptions: openai } : {}),
        }
      },
    },

    // 2. official.openai-responses (Responses API)
    {
      id: 'official.openai-responses',
      displayName: 'OpenAI (Responses API)',
      kind: 'openai-responses',
      authModes: ['static'],
      defaultBaseUrl: 'https://api.openai.com/v1',
      accountConfigSchema: standardAccountConfigSchema,
      credentialSchema: apiKeyCredentialSchema,
      consumesComponents: ['loom.tool_exchange'],
      capability: {
        streaming: true,
        nativeFunctionTools: true,
        providerCustomTools: false,
        explicitCacheBreakpoints: true,
        plaintextReasoningPrefill: false,
        assistantPrefill: false,
      },
      parseAccountConfig: input => baseAccountConfigParser.parse(input) as JsonObject,
      parseCredential: input => apiKeyCredentialParser.parse(input),
      listModels: discoverOpenAIModels('https://api.openai.com/v1'),
      translateModelConfig: (_modelId, config) => {
        const base = commonSampling(config)
        const openai: JsonObject = {}
        if (config.thinkingEffort && config.thinkingEffort !== 'off') {
          openai.reasoningEffort = config.thinkingEffort === 'max' ? 'high' : config.thinkingEffort
        }
        return {
          ...base,
          ...(Object.keys(openai).length > 0 ? { providerOptions: openai } : {}),
        }
      },
    },

    // 3. official.anthropic (Claude Messages API)
    {
      id: 'official.anthropic',
      displayName: 'Anthropic',
      kind: 'anthropic',
      authModes: ['static'],
      defaultBaseUrl: 'https://api.anthropic.com/v1',
      accountConfigSchema: standardAccountConfigSchema,
      credentialSchema: apiKeyCredentialSchema,
      consumesComponents: ['loom.tool_exchange', 'loom.cache_control'],
      capability: {
        streaming: true,
        nativeFunctionTools: true,
        providerCustomTools: false,
        explicitCacheBreakpoints: true,
        plaintextReasoningPrefill: false,
        assistantPrefill: true,
      },
      parseAccountConfig: input => baseAccountConfigParser.parse(input) as JsonObject,
      parseCredential: input => apiKeyCredentialParser.parse(input),
      translateModelConfig: (_modelId, config) => {
        const base = commonSampling(config)
        const anthropic: JsonObject = {}
        if (config.thinkingEffort && config.thinkingEffort !== 'off') {
          if (config.thinkingBudget && config.thinkingBudget >= 1024) {
            anthropic.thinking = { type: 'enabled', budgetTokens: config.thinkingBudget }
          } else {
            const budgetByEffort: Record<string, number> = {
              minimal: 1024,
              low: 2048,
              medium: 8192,
              high: 16384,
              max: 32768,
            }
            anthropic.thinking = { type: 'enabled', budgetTokens: budgetByEffort[config.thinkingEffort] ?? 8192 }
          }
        }
        return {
          ...base,
          ...(Object.keys(anthropic).length > 0 ? { providerOptions: anthropic } : {}),
        }
      },
    },

    // 4. official.google (Google Gemini API)
    {
      id: 'official.google',
      displayName: 'Google Gemini',
      kind: 'google',
      authModes: ['static'],
      accountConfigSchema: standardAccountConfigSchema,
      credentialSchema: apiKeyCredentialSchema,
      consumesComponents: ['loom.tool_exchange', 'loom.cache_control'],
      capability: {
        streaming: true,
        nativeFunctionTools: true,
        providerCustomTools: false,
        explicitCacheBreakpoints: true,
        plaintextReasoningPrefill: false,
        assistantPrefill: false,
      },
      parseAccountConfig: input => baseAccountConfigParser.parse(input) as JsonObject,
      parseCredential: input => apiKeyCredentialParser.parse(input),
      translateModelConfig: (modelId, config) => {
        const base = commonSampling(config)
        const google: JsonObject = {}
        if (config.thinkingEffort && config.thinkingEffort !== 'off') {
          if (/gemini-2\.5/i.test(modelId)) {
            const budgetByEffort: Record<string, number> = {
              minimal: 1024,
              low: 2048,
              medium: 8192,
              high: 16384,
              max: 24576,
            }
            google.thinkingConfig = {
              thinkingBudget: config.thinkingBudget ?? budgetByEffort[config.thinkingEffort] ?? 8192,
              includeThoughts: true,
            }
          } else {
            const levelByEffort: Record<string, string> = {
              minimal: 'minimal',
              low: 'low',
              medium: 'medium',
              high: 'high',
              max: 'high',
            }
            google.thinkingConfig = {
              thinkingLevel: levelByEffort[config.thinkingEffort] ?? 'medium',
              includeThoughts: true,
            }
          }
        }
        return {
          ...base,
          ...(Object.keys(google).length > 0 ? { providerOptions: google } : {}),
        }
      },
    },

    // 5. official.deepseek (Dedicated DeepSeek adapter)
    {
      id: 'official.deepseek',
      displayName: 'DeepSeek',
      kind: 'deepseek',
      authModes: ['static'],
      defaultBaseUrl: 'https://api.deepseek.com/v1',
      accountConfigSchema: standardAccountConfigSchema,
      credentialSchema: apiKeyCredentialSchema,
      consumesComponents: ['loom.reasoning_content', 'loom.tool_exchange'],
      capability: {
        streaming: true,
        nativeFunctionTools: true,
        providerCustomTools: false,
        explicitCacheBreakpoints: false,
        plaintextReasoningPrefill: true,
        assistantPrefill: true,
      },
      parseAccountConfig: input => baseAccountConfigParser.parse(input) as JsonObject,
      parseCredential: input => apiKeyCredentialParser.parse(input),
      listModels: discoverOpenAIModels('https://api.deepseek.com/v1'),
      translateModelConfig: (_modelId, config) => {
        const base = commonSampling(config)
        const extraBody: JsonObject = { ...(base.customBody ?? {}) }
        if (config.thinkingEffort && config.thinkingEffort !== 'off') {
          if (extraBody.thinking === undefined) {
            extraBody.thinking = { type: 'enabled' }
          }
        } else if (config.thinkingEffort === 'off') {
          if (extraBody.thinking === undefined) {
            extraBody.thinking = { type: 'disabled' }
          }
        }
        return {
          ...base,
          ...(Object.keys(extraBody).length > 0 ? { customBody: extraBody } : {}),
        }
      },
    },

    // 6. official.openrouter (Dedicated OpenRouter adapter)
    {
      id: 'official.openrouter',
      displayName: 'OpenRouter',
      kind: 'openrouter',
      authModes: ['static'],
      defaultBaseUrl: 'https://openrouter.ai/api/v1',
      accountConfigSchema: standardAccountConfigSchema,
      credentialSchema: apiKeyCredentialSchema,
      consumesComponents: ['loom.reasoning_content', 'loom.tool_exchange', 'loom.cache_control'],
      capability: {
        streaming: true,
        nativeFunctionTools: true,
        providerCustomTools: false,
        explicitCacheBreakpoints: true,
        plaintextReasoningPrefill: true,
        assistantPrefill: true,
      },
      parseAccountConfig: input => baseAccountConfigParser.parse(input) as JsonObject,
      parseCredential: input => apiKeyCredentialParser.parse(input),
      listModels: discoverOpenAIModels('https://openrouter.ai/api/v1'),
      translateModelConfig: (_modelId, config) => {
        const base = commonSampling(config)
        const extraBody: JsonObject = { ...(base.customBody ?? {}) }
        if (config.thinkingEffort && config.thinkingEffort !== 'off') {
          const effort = config.thinkingEffort === 'max' ? 'high' : config.thinkingEffort
          if (extraBody.reasoning === undefined) {
            extraBody.reasoning = {
              effort,
              ...(config.thinkingBudget ? { max_tokens: config.thinkingBudget } : {}),
            }
          }
        }
        return {
          ...base,
          ...(Object.keys(extraBody).length > 0 ? { customBody: extraBody } : {}),
        }
      },
    },

    // 7. official.openai-compatible (Universal fallback, supports authMode 'none' for Ollama/local!)
    {
      id: 'official.openai-compatible',
      displayName: 'OpenAI-Compatible',
      kind: 'openai-compatible',
      authModes: ['static', 'none'],
      defaultBaseUrl: 'https://api.openai.com/v1',
      accountConfigSchema: standardAccountConfigSchema,
      credentialSchema: optionalApiKeyCredentialSchema,
      consumesComponents: ['loom.reasoning_content', 'loom.tool_exchange'],
      capability: {
        streaming: true,
        nativeFunctionTools: true,
        providerCustomTools: false,
        explicitCacheBreakpoints: false,
        plaintextReasoningPrefill: true,
        assistantPrefill: true,
      },
      parseAccountConfig: input => baseAccountConfigParser.parse(input) as JsonObject,
      parseCredential: input => {
        if (Object.keys(input).length === 0) return {}
        return apiKeyCredentialParser.parse(input)
      },
      listModels: discoverOpenAIModels('https://api.openai.com/v1'),
      translateModelConfig: (_modelId, config) => commonSampling(config),
    },

    // 8. official.fake (Built-in credential-free simulator)
    {
      id: 'official.fake',
      displayName: 'Fake AI',
      kind: 'fake',
      authModes: ['none'],
      accountConfigSchema: emptyAccountSchema,
      credentialSchema: emptyAccountSchema,
      consumesComponents: ['loom.reasoning_content', 'loom.tool_exchange', 'loom.cache_control'],
      capability: {
        streaming: true,
        nativeFunctionTools: true,
        providerCustomTools: false,
        explicitCacheBreakpoints: false,
        plaintextReasoningPrefill: true,
        assistantPrefill: true,
      },
      parseAccountConfig: input => fakeAccountConfigParser.parse(input),
      parseCredential: input => emptyParser.parse(input),
      listModels: async () => [officialFakeModelId],
    },
  ]
}
