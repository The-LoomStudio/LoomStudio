import type { JsonObject } from '@loom-studio/shared'
import type {
  AiGatewayCapabilityRegistry,
  AiGatewayFieldDefinition,
  AiGatewayRegistrationOwner,
} from './capability-registry.js'
import { createOfficialChatProviderDescriptors } from './descriptors/official-descriptors.js'
import type {
  AuthMode,
  ChatProviderDescriptor,
  ChatProviderRegistrationHandle,
} from './descriptors/types.js'
import type {
  AiProviderConfig,
  ProviderAccountSchema,
  ProviderAdapterRegistry,
  ResolvedProviderAdapter,
} from './types.js'

const stableProviderIdPattern = /^[a-z0-9][a-z0-9._-]*$/

export function createOfficialProviderAdapterRegistry(options: {
  aiCapabilities?: AiGatewayCapabilityRegistry
} = {}): ProviderAdapterRegistry {
  const officialDescriptors = createOfficialChatProviderDescriptors()
  const descriptorsById = new Map<string, ChatProviderDescriptor>(
    officialDescriptors.map(descriptor => [
      descriptor.id,
      { ...descriptor, registeredBy: { kind: 'platform' } },
    ]),
  )
  const officialIds = new Set(officialDescriptors.map(descriptor => descriptor.id))

  function requireDescriptor(providerExtensionId: string): ChatProviderDescriptor {
    const descriptor = descriptorsById.get(providerExtensionId)
    if (!descriptor) throw new Error(`Unsupported provider extension: ${providerExtensionId}`)
    return descriptor
  }

  function getDynamicProvider(providerExtensionId: string) {
    return options.aiCapabilities?.get(providerExtensionId)
  }

  return {
    registerChatProvider: (descriptor: ChatProviderDescriptor, owner: AiGatewayRegistrationOwner): ChatProviderRegistrationHandle => {
      if (!stableProviderIdPattern.test(descriptor.id)) {
        throw new Error(`Invalid chat provider id: ${descriptor.id}`)
      }
      if (officialIds.has(descriptor.id) || (owner.kind === 'extension' && descriptor.id.startsWith('official.'))) {
        throw new Error(`Cannot overwrite protected official chat provider: ${descriptor.id}`)
      }
      if (descriptorsById.has(descriptor.id)) {
        throw new Error(`Chat provider is already registered: ${descriptor.id}`)
      }
      descriptorsById.set(descriptor.id, {
        ...descriptor,
        registeredBy: structuredClone(owner),
      })
      let active = true
      return {
        dispose: () => {
          if (!active) return
          active = false
          descriptorsById.delete(descriptor.id)
        },
      }
    },

    listDescriptors: () => [...descriptorsById.values()].sort((a, b) => a.id.localeCompare(b.id)),

    getDescriptor: providerExtensionId => descriptorsById.get(providerExtensionId),

    getAuthModes: (providerExtensionId): readonly AuthMode[] => {
      const descriptor = descriptorsById.get(providerExtensionId)
      if (descriptor) return descriptor.authModes
      const dynamic = getDynamicProvider(providerExtensionId)
      if (dynamic) {
        const requiresCredential = (dynamic.credentialFields ?? []).some(field => field.required)
        return requiresCredential ? ['static'] : ['static', 'none']
      }
      throw new Error(`Unsupported provider extension: ${providerExtensionId}`)
    },

    getCapability: providerExtensionId => requireDescriptor(providerExtensionId).capability,

    resolve: (providerExtensionId, input): ResolvedProviderAdapter => {
      const descriptor = requireDescriptor(providerExtensionId)
      const config = parseDescriptorAccountConfig(descriptor, input.config)
      if (descriptor.kind === 'fake') {
        if (input.credential) parseDescriptorCredential(descriptor, input.credential)
        return {
          adapterId: descriptor.id,
          authModes: descriptor.authModes,
          provider: { kind: 'fake', name: 'fake' },
          capability: descriptor.capability,
          descriptor,
        }
      }
      const allowsNoAuth = descriptor.authModes.includes('none')
      let parsedCredential: Record<string, string> | undefined
      if (input.credential && Object.keys(input.credential).length > 0) {
        parsedCredential = parseDescriptorCredential(descriptor, input.credential)
      } else if (!allowsNoAuth) {
        throw new Error('Provider credential is not configured')
      }

      const apiKey = parsedCredential?.apiKey
      if (!allowsNoAuth && !apiKey && descriptor.authModes.includes('static')) {
        throw new Error('Provider credential is missing apiKey')
      }

      const baseUrl = typeof config.baseUrl === 'string'
        ? config.baseUrl
        : descriptor.defaultBaseUrl
      const customHeaders = isStringRecord(config.customHeaders) ? config.customHeaders : undefined

      const provider: AiProviderConfig = {
        kind: descriptor.kind,
        ...(apiKey ? { apiKey } : {}),
        name: descriptor.kind,
        ...(baseUrl ? { baseUrl } : {}),
        ...(customHeaders ? { customHeaders } : {}),
        ...(input.fetch ? { fetch: input.fetch } : {}),
        ...(descriptor.extractUsage ? { extractUsage: descriptor.extractUsage } : {}),
        ...(descriptor.normalizeError ? { normalizeError: descriptor.normalizeError } : {}),
      }
      return {
        adapterId: descriptor.id,
        authModes: descriptor.authModes,
        provider,
        capability: descriptor.capability,
        descriptor,
      }
    },

    validateAccountConfig: (providerExtensionId, config) => {
      const descriptor = descriptorsById.get(providerExtensionId)
      if (descriptor) return parseDescriptorAccountConfig(descriptor, config)
      if (getDynamicProvider(providerExtensionId)) {
        return options.aiCapabilities!.validateAccountConfig(providerExtensionId, config)
      }
      throw new Error(`Unsupported provider extension: ${providerExtensionId}`)
    },

    validateCredential: (providerExtensionId, credential) => {
      const descriptor = descriptorsById.get(providerExtensionId)
      if (descriptor) return parseDescriptorCredential(descriptor, credential)
      if (getDynamicProvider(providerExtensionId)) {
        return options.aiCapabilities!.validateCredential(providerExtensionId, credential)
      }
      throw new Error(`Unsupported provider extension: ${providerExtensionId}`)
    },

    getSchemas: providerExtensionId => {
      const descriptor = descriptorsById.get(providerExtensionId)
      if (descriptor) {
        return {
          accountConfig: descriptor.accountConfigSchema,
          credential: descriptor.credentialSchema,
        }
      }
      const provider = getDynamicProvider(providerExtensionId)
      if (!provider) throw new Error(`Unsupported provider extension: ${providerExtensionId}`)
      return {
        accountConfig: readObjectSchema(provider.accountSchema, provider.accountFields ?? []),
        credential: readObjectSchema(provider.credentialSchema, provider.credentialFields ?? []),
      }
    },

    listModels: async (providerExtensionId, input) => {
      const descriptor = requireDescriptor(providerExtensionId)
      if (!descriptor.listModels) {
        throw new Error(`Provider does not support model discovery: ${providerExtensionId}`)
      }
      const config = parseDescriptorAccountConfig(descriptor, input.config)
      const allowsNoAuth = descriptor.authModes.includes('none')
      const hasCredential = Boolean(input.credential && Object.keys(input.credential).length > 0)
      const credential = hasCredential
        ? parseDescriptorCredential(descriptor, input.credential!)
        : allowsNoAuth
          ? undefined
          : (() => { throw new Error('Provider credential is not configured') })()
      return await descriptor.listModels({
        ...input,
        config,
        ...(credential ? { credential } : {}),
      })
    },
  }
}

function parseDescriptorAccountConfig(descriptor: ChatProviderDescriptor, config: JsonObject): JsonObject {
  if (descriptor.parseAccountConfig) return descriptor.parseAccountConfig(config)
  return structuredClone(config)
}

function parseDescriptorCredential(descriptor: ChatProviderDescriptor, credential: Record<string, string>): Record<string, string> {
  if (descriptor.parseCredential) return descriptor.parseCredential(credential)
  return { ...credential }
}

function isStringRecord(value: unknown): value is Record<string, string> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  return Object.values(value).every(item => typeof item === 'string')
}

function readObjectSchema(schema: JsonObject | undefined, fields: AiGatewayFieldDefinition[]): ProviderAccountSchema {
  if (schema?.type === 'object' && schema.additionalProperties === false && schema.properties) {
    return schema as ProviderAccountSchema
  }
  return {
    type: 'object',
    properties: Object.fromEntries(fields.map(field => [field.key, fieldSchema(field)])),
    ...(fields.some(field => field.required) ? { required: fields.filter(field => field.required).map(field => field.key) } : {}),
    additionalProperties: false,
  }
}

function fieldSchema(field: AiGatewayFieldDefinition): JsonObject {
  if (field.type === 'boolean') return { type: 'boolean' }
  if (field.type === 'number') return { type: 'number' }
  if (field.type === 'json') return {}
  if (field.type === 'select') return { type: 'string', enum: field.options?.map(option => option.value) ?? [] }
  return { type: 'string' }
}
