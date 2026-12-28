import type { DocumentRecord } from '@loom-studio/kernel/document-store'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import { listDocuments, readDocument, writeDocument } from '../foundation/document-store.js'
import { assertNonEmpty, assertProviderModelExists, DEFAULT_MODEL_CONFIG_ID, resolveDefaultProviderModel } from '../agents/agent.js'
import type {
  AiCapabilityProfileContent,
  AiCapabilityProfileView,
  CreateAiCapabilityProfileInput,
  CreateAiCapabilityProfileResult,
  ClearProviderCredentialInput,
  ClearProviderCredentialResult,
  CreateProviderProfileInput,
  CreateProviderProfileResult,
  DeleteAiCapabilityProfileInput,
  DeleteAiCapabilityProfileResult,
  DeleteProviderProfileInput,
  DeleteProviderProfileResult,
  GetAiCapabilityProfileInput,
  GetAiCapabilityProfileResult,
  GetProviderProfileInput,
  GetProviderProfileResult,
  ListAiCapabilityProfilesInput,
  ListAiCapabilityProfilesResult,
  ListProviderModelsInput,
  ListProviderModelsResult,
  ListProviderProfilesInput,
  ListProviderProfilesResult,
  PingProviderModelInput,
  PingProviderModelResult,
  ProviderProfileContent,
  ProviderProfileView,
  ReplaceProviderCredentialInput,
  ReplaceProviderCredentialResult,
  RuntimeRequestContext,
  UpdateAiCapabilityProfileInput,
  UpdateAiCapabilityProfileResult,
  UpdateProviderProfileInput,
  UpdateProviderProfileResult,
} from '../types.js'
import {
  promptResourceWriteContext,
  requireAiCapabilities,
  requireDocumentParticipant,
  requireSecrets,
  secretWriteContext,
} from './context.js'
import { officialFakeModelId } from '@loom-studio/ai-gateway'
import { fetch as undiciFetch, ProxyAgent } from 'undici'
import type {
  ExtensionProviderEndpointRequest,
  ExtensionProviderEndpointResponse,
  ExtensionProviderJsonRequest,
  ExtensionProviderJsonResponse,
} from '@loom-studio/extension-sdk'
export { officialFakeModelId } from '@loom-studio/ai-gateway'

type ProvidersRuntimeContext = Pick<ApplicationRuntimeContext,
  'dataEngine' | 'aiCapabilities' | 'createId' | 'documents' | 'gateway' | 'now' | 'providerAdapters' | 'resolveProxyUrl' | 'secrets'
>

export function createProxiedFetch(resolveProxyUrl?: () => string | undefined): typeof fetch {
  const agents = new Map<string, ProxyAgent>()
  return (async (input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string'
      ? new URL(input)
      : input instanceof URL
        ? input
        : new URL(input.url)
    const proxyUrl = isLoopbackHostname(url.hostname) ? undefined : resolveProxyUrl?.()
    if (!proxyUrl) return await fetch(input, init)
    let dispatcher = agents.get(proxyUrl)
    if (!dispatcher) {
      dispatcher = new ProxyAgent(proxyUrl)
      agents.set(proxyUrl, dispatcher)
    }
    return await undiciFetch(input as never, { ...init, dispatcher } as never) as unknown as Response
  }) as typeof fetch
}

export function createProvidersRuntimeMethods(ctx: ProvidersRuntimeContext) {
  const proxiedFetch = createProxiedFetch(ctx.resolveProxyUrl)
  const profileLocks = new Map<string, Promise<void>>()
  async function withProfileLock<T>(profileId: string, task: () => Promise<T>): Promise<T> {
    const previous = profileLocks.get(profileId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>(resolve => { release = resolve })
    const tail = previous.then(() => current)
    profileLocks.set(profileId, tail)
    await previous
    try {
      return await task()
    } finally {
      release()
      if (profileLocks.get(profileId) === tail) profileLocks.delete(profileId)
    }
  }

  const requestProviderEndpoint = async (
    input: ExtensionProviderEndpointRequest,
  ): Promise<ExtensionProviderEndpointResponse> => {
    if (!input || typeof input.providerProfileId !== 'string' || !input.providerProfileId.trim()
      || typeof input.path !== 'string' || !input.path.trim()) {
      throw providerRequestError('ai.provider.invalid_request', 'Provider request requires a Profile ID and path')
    }
    const method = input.method ?? 'GET'
    if (method !== 'GET' && method !== 'POST') {
      throw providerRequestError('ai.provider.invalid_request', 'Provider request method must be GET or POST')
    }
    if (input.headers !== undefined && (!input.headers || typeof input.headers !== 'object' || Array.isArray(input.headers))) {
      throw providerRequestError('ai.provider.invalid_request', 'Provider request headers must be a plain object')
    }
    const profile = await readDocument<ProviderProfileContent>(
      ctx.documents,
      input.providerProfileId,
      applicationDocumentTypes.providerProfile,
    )
    const rawBaseUrl = typeof profile.content.config.baseUrl === 'string' ? profile.content.config.baseUrl : undefined
    if (!rawBaseUrl) throw providerRequestError('ai.provider.unsupported_endpoint', 'Provider has no API base URL configured')
    let baseUrl: URL
    let requestUrl: URL
    try {
      baseUrl = new URL(rawBaseUrl)
      // The provider API origin is the security boundary. Relative paths cannot escape it.
      if (input.path.startsWith('//')) throw new Error('protocol-relative path')
      requestUrl = new URL(input.path, baseUrl)
    } catch {
      throw providerRequestError('ai.provider.unsupported_endpoint', 'Provider request path or API base URL is invalid')
    }
    const isLoopback = isLoopbackHostname(baseUrl.hostname)
    const allowedProtocol = baseUrl.protocol === 'https:' || (isLoopback && baseUrl.protocol === 'http:')
    if (!allowedProtocol || requestUrl.protocol !== baseUrl.protocol || requestUrl.origin !== baseUrl.origin
      || requestUrl.username || requestUrl.password) {
      throw providerRequestError('ai.provider.unsupported_endpoint', 'Provider requests must stay on the configured HTTPS or loopback HTTP origin')
    }
    const auth = input.auth ?? { kind: 'bearer' as const }
    if (auth.kind !== 'bearer' && auth.kind !== 'x-api-key' && auth.kind !== 'none') {
      throw providerRequestError('ai.provider.invalid_request', 'Provider request auth kind is invalid')
    }
    const rawTimeout = typeof input.timeoutMs === 'number' && Number.isFinite(input.timeoutMs)
      ? input.timeoutMs
      : 30_000
    const timeoutMs = Math.min(Math.max(rawTimeout, 1_000), 120_000)
    const maxResponseBytes = 4 * 1024 * 1024
    const serializedBody = method === 'POST' && input.body !== undefined
      ? JSON.stringify(input.body)
      : undefined

    const executeRequest = async (injectedAuth?: { name: 'Authorization' | 'x-api-key'; value: string }): Promise<ExtensionProviderEndpointResponse> => {
      const headers: Record<string, string> = {
        Accept: 'application/json',
      }
      if (input.headers) {
        const injectedLower = injectedAuth?.name.toLowerCase()
        for (const [rawKey, rawValue] of Object.entries(input.headers)) {
          if (typeof rawValue !== 'string') {
            throw providerRequestError('ai.provider.invalid_request', 'Provider request header values must be strings')
          }
          const key = rawKey.trim()
          if (!key) continue
          const lower = key.toLowerCase()
          if (lower === 'host' || lower === 'content-length') continue
          if (injectedLower && lower === injectedLower) continue
          if (lower === 'accept') {
            headers.Accept = rawValue
            continue
          }
          if (lower === 'content-type') {
            headers['Content-Type'] = rawValue
            continue
          }
          headers[key] = rawValue
        }
      }
      if (serializedBody !== undefined) {
        headers['Content-Type'] = 'application/json'
      }
      if (injectedAuth) {
        headers[injectedAuth.name] = injectedAuth.value
      }

      const transport = proxiedFetch
      let response: Response
      try {
        response = await transport(requestUrl, {
          method,
          headers,
          ...(serializedBody !== undefined ? { body: serializedBody } : {}),
          redirect: 'error',
          signal: AbortSignal.timeout(timeoutMs),
        })
      } catch (error) {
        throw providerRequestError('ai.provider.read_failed', error instanceof Error && error.name === 'TimeoutError'
          ? 'Provider request timed out'
          : 'Provider request failed', error)
      }
      const declaredBytes = Number(response.headers.get('content-length'))
      if (Number.isFinite(declaredBytes) && declaredBytes > maxResponseBytes) {
        throw providerRequestError('ai.provider.response_too_large', 'Provider response exceeds the size limit')
      }
      let text: string
      try { text = await readProviderResponseBody(response, maxResponseBytes) } catch (error) {
        if (error instanceof Error && 'code' in error && error.code === 'ai.provider.response_too_large') throw error
        throw providerRequestError('ai.provider.invalid_response', 'Provider response could not be read', error)
      }
      let body: ExtensionProviderEndpointResponse['body']
      if (text.trim()) {
        try { body = JSON.parse(text) as ExtensionProviderEndpointResponse['body'] } catch {
          // HTTP status is still useful to callers even when the body is not JSON.
        }
      }
      return {
        providerProfileId: profile.id,
        status: response.status,
        ok: response.ok,
        ...(body !== undefined ? { body } : {}),
      }
    }

    if (auth.kind === 'none' || (isLoopback && !profile.content.secretRef)) {
      return await executeRequest()
    }
    if (!profile.content.secretRef) {
      throw providerRequestError('ai.provider.credential_missing', 'Provider credential is not configured')
    }
    const secrets = requireSecrets(ctx)
    return await secrets.withSecret(profile.content.secretRef, {
      caller: 'application.ai-gateway',
      owner: { type: 'provider-profile', id: profile.id },
      purpose: 'provider.credentials',
    }, async secret => {
      const credential = secret.values.apiKey
      if (!credential) {
        if (isLoopback) return await executeRequest()
        throw providerRequestError('ai.provider.credential_missing', 'Provider credential is missing apiKey')
      }
      return await executeRequest(
        auth.kind === 'bearer'
          ? { name: 'Authorization', value: `Bearer ${credential}` }
          : { name: 'x-api-key', value: credential },
      )
    })
  }

  return {
    createProviderProfile: async (input: CreateProviderProfileInput, requestContext?: RuntimeRequestContext): Promise<CreateProviderProfileResult> => {
      assertNonEmpty(input.providerExtensionId, 'providerExtensionId')
      assertNonEmpty(input.displayName, 'displayName')
      const providerConfig = ctx.providerAdapters.validateAccountConfig(input.providerExtensionId, input.config ?? {})
      const providerCredential = input.credential
        ? ctx.providerAdapters.validateCredential(input.providerExtensionId, input.credential)
        : undefined
      const id = ctx.createId('provider-profile')
      const timestamp = ctx.now()
      const enabledModelIds = normalizeProviderModelIds(input.providerExtensionId, input.enabledModelIds)
      const credentialHint = formatCredentialHint(providerCredential)
      const secret = providerCredential
        ? await requireSecrets(ctx).create({
            ...secretWriteContext(requestContext, 'application.createProviderProfile.credential'),
            owner: { type: 'provider-profile', id },
            purpose: 'provider.credentials',
            label: input.displayName,
            plaintext: { values: providerCredential },
          })
        : undefined
      let providerProfile
      try {
        providerProfile = await writeDocument<ProviderProfileContent>(ctx.documents, {
          ...promptResourceWriteContext(requestContext),
          reason: 'application.createProviderProfile',
          id,
          type: applicationDocumentTypes.providerProfile,
          content: {
            providerExtensionId: input.providerExtensionId,
            displayName: input.displayName,
            config: providerConfig,
            enabledModelIds,
            ...(input.modelConfigs ? { modelConfigs: pruneModelConfigs(input.modelConfigs, enabledModelIds) } : {}),
            ...(secret ? { secretRef: secret.metadata.ref } : {}),
            ...(secret && credentialHint ? { credentialHint } : {}),
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          ifNotExists: true,
        })
      } catch (error) {
        if (secret) {
          await requireSecrets(ctx).delete({
            ...secretWriteContext(requestContext, 'application.createProviderProfile.rollback'),
            ref: secret.metadata.ref,
            owner: { type: 'provider-profile', id },
          })
        }
        throw error
      }

      return { providerProfile: await toProviderProfileView(ctx, providerProfile) }
    },

    getProviderProfile: async (input: GetProviderProfileInput): Promise<GetProviderProfileResult> => {
      const profile = await readDocument<ProviderProfileContent>(ctx.documents, input.providerProfileId, applicationDocumentTypes.providerProfile)
      return { providerProfile: await toProviderProfileView(ctx, profile) }
    },

    listProviderProfiles: async (input?: ListProviderProfilesInput): Promise<ListProviderProfilesResult> => {
      const result = await ctx.documents.list({
        type: applicationDocumentTypes.providerProfile,
        cursor: input?.cursor,
        limit: input?.limit,
      })

      return {
        providerProfiles: await Promise.all(result.items.map(profile => toProviderProfileView(ctx, profile as never))),
        nextCursor: result.nextCursor,
      }
    },

    getProviderJson: async (input: ExtensionProviderJsonRequest): Promise<ExtensionProviderJsonResponse> =>
      await requestProviderEndpoint({ ...input, method: 'GET' }),

    requestProviderEndpoint,

    updateProviderProfile: (input: UpdateProviderProfileInput, requestContext?: RuntimeRequestContext): Promise<UpdateProviderProfileResult> =>
      withProfileLock(input.providerProfileId, async () => {
        if (input.tokenMultipliers !== undefined) {
          for (const [modelId, multiplier] of Object.entries(input.tokenMultipliers)) {
            if (!modelId.trim() || typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier <= 0) {
              throw new Error('Token multipliers must be finite positive numbers keyed by model ID')
            }
          }
        }
        const existing = await readDocument<ProviderProfileContent>(ctx.documents, input.providerProfileId, applicationDocumentTypes.providerProfile)
        if (input.displayName !== undefined) assertNonEmpty(input.displayName, 'displayName')
        const providerConfig = input.config === undefined
          ? existing.content.config
          : ctx.providerAdapters.validateAccountConfig(existing.content.providerExtensionId, input.config)
        const enabledModelIds = input.enabledModelIds === undefined
          ? existing.content.enabledModelIds
          : normalizeProviderModelIds(existing.content.providerExtensionId, input.enabledModelIds)
        const providerCredential = input.credential === undefined ? undefined
          : ctx.providerAdapters.validateCredential(existing.content.providerExtensionId, input.credential)
        const owner = { type: 'provider-profile', id: existing.id }
        const credentialHint = formatCredentialHint(providerCredential)
        const secret = providerCredential ? await requireSecrets(ctx).create({
          ...secretWriteContext(requestContext, 'application.updateProviderProfile.credential'),
          owner,
          purpose: 'provider.credentials',
          label: input.displayName ?? existing.content.displayName,
          plaintext: { values: providerCredential },
        }) : undefined
        const timestamp = ctx.now()
        const rawNextModelConfigs = input.modelConfigs !== undefined
          ? input.modelConfigs
          : existing.content.modelConfigs
        const nextModelConfigs = rawNextModelConfigs
          ? pruneModelConfigs(rawNextModelConfigs, enabledModelIds)
          : undefined
        const nextContent: ProviderProfileContent = {
          ...existing.content,
          ...(input.tokenMultipliers !== undefined ? { tokenMultipliers: input.tokenMultipliers } : {}),
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
          config: providerConfig,
          enabledModelIds,
          ...(secret ? { secretRef: secret.metadata.ref } : {}),
          updatedAt: timestamp,
        }
        if (nextModelConfigs && Object.keys(nextModelConfigs).length > 0) {
          nextContent.modelConfigs = nextModelConfigs
        } else if (input.modelConfigs !== undefined || input.enabledModelIds !== undefined) {
          delete nextContent.modelConfigs
        }
        if (secret) {
          if (credentialHint) nextContent.credentialHint = credentialHint
          else delete nextContent.credentialHint
        }
        let updated
        try {
          updated = await writeDocument<ProviderProfileContent>(ctx.documents, {
            ...promptResourceWriteContext(requestContext),
            reason: 'application.updateProviderProfile',
            id: existing.id,
            type: applicationDocumentTypes.providerProfile,
            content: nextContent,
          })
        } catch (error) {
          if (secret) await requireSecrets(ctx).delete({
            ...secretWriteContext(requestContext, 'application.updateProviderProfile.rollback'),
            ref: secret.metadata.ref,
            owner,
          })
          throw error
        }
        let credentialCleanupFailed = false
        if (secret && existing.content.secretRef) {
          try {
            const cleanup = await requireSecrets(ctx).delete({
              ...secretWriteContext(requestContext, 'application.updateProviderProfile.cleanup'),
              ref: existing.content.secretRef,
              owner,
            })
            credentialCleanupFailed = cleanup.cleanupPending
          } catch {
            // The connection is committed; cleanup failure must not imply a failed save.
            credentialCleanupFailed = true
          }
        }
        return { providerProfile: await toProviderProfileView(ctx, updated), credentialCleanupFailed }
      }),

    replaceProviderCredential: (input: ReplaceProviderCredentialInput, requestContext?: RuntimeRequestContext): Promise<ReplaceProviderCredentialResult> =>
      withProfileLock(input.providerProfileId, async () => {
        const existing = await readDocument<ProviderProfileContent>(ctx.documents, input.providerProfileId, applicationDocumentTypes.providerProfile)
        const providerCredential = ctx.providerAdapters.validateCredential(existing.content.providerExtensionId, input.credential)
        const credentialHint = formatCredentialHint(providerCredential)
        const secrets = requireSecrets(ctx)
        const owner = { type: 'provider-profile', id: existing.id }
        if (existing.content.secretRef) {
          const result = await secrets.replace({
            ...secretWriteContext(requestContext, 'application.replaceProviderCredential'),
            ref: existing.content.secretRef,
            owner,
            plaintext: { values: providerCredential },
          })
          const nextContent: ProviderProfileContent = { ...existing.content, updatedAt: ctx.now() }
          if (credentialHint) nextContent.credentialHint = credentialHint
          else delete nextContent.credentialHint
          await writeDocument<ProviderProfileContent>(ctx.documents, {
            ...promptResourceWriteContext(requestContext),
            reason: 'application.replaceProviderCredential',
            id: existing.id,
            type: applicationDocumentTypes.providerProfile,
            content: nextContent,
          })
          return { credential: { configured: true, updatedAt: result.metadata.updatedAt, ...(credentialHint ? { hint: credentialHint } : {}) } }
        }
        const created = await secrets.create({
          ...secretWriteContext(requestContext, 'application.replaceProviderCredential'),
          owner,
          purpose: 'provider.credentials',
          label: existing.content.displayName,
          plaintext: { values: providerCredential },
        })
        const nextContent: ProviderProfileContent = { ...existing.content, secretRef: created.metadata.ref, updatedAt: ctx.now() }
        if (credentialHint) nextContent.credentialHint = credentialHint
        else delete nextContent.credentialHint
        try {
          await writeDocument<ProviderProfileContent>(ctx.documents, {
            ...promptResourceWriteContext(requestContext),
            reason: 'application.replaceProviderCredential',
            id: existing.id,
            type: applicationDocumentTypes.providerProfile,
            content: nextContent,
          })
        } catch (error) {
          await secrets.delete({
            ...secretWriteContext(requestContext, 'application.replaceProviderCredential.rollback'),
            ref: created.metadata.ref,
            owner,
          })
          throw error
        }
        return { credential: { configured: true, updatedAt: created.metadata.updatedAt, ...(credentialHint ? { hint: credentialHint } : {}) } }
      }),

    clearProviderCredential: (input: ClearProviderCredentialInput, requestContext?: RuntimeRequestContext): Promise<ClearProviderCredentialResult> =>
      withProfileLock(input.providerProfileId, async () => {
        const existing = await readDocument<ProviderProfileContent>(ctx.documents, input.providerProfileId, applicationDocumentTypes.providerProfile)
        const secretRef = existing.content.secretRef
        const nextContent: ProviderProfileContent = { ...existing.content, updatedAt: ctx.now() }
        delete nextContent.secretRef
        delete nextContent.credentialHint
        if (!secretRef && !existing.content.credentialHint) {
          return { credential: { configured: false }, credentialCleanupPending: false }
        }
        await writeDocument<ProviderProfileContent>(ctx.documents, {
          ...promptResourceWriteContext(requestContext),
          reason: 'application.clearProviderCredential',
          id: existing.id,
          type: applicationDocumentTypes.providerProfile,
          content: nextContent,
        })
        let credentialCleanupPending = false
        if (secretRef) {
          try {
            const cleanup = await requireSecrets(ctx).delete({
              ...secretWriteContext(requestContext, 'application.clearProviderCredential.cleanup'),
              ref: secretRef,
              owner: { type: 'provider-profile', id: existing.id },
            })
            credentialCleanupPending = cleanup.cleanupPending
          } catch {
            credentialCleanupPending = true
          }
        }
        return { credential: { configured: false }, credentialCleanupPending }
      }),

    deleteProviderProfile: (input: DeleteProviderProfileInput, requestContext?: RuntimeRequestContext): Promise<DeleteProviderProfileResult> =>
      withProfileLock(input.providerProfileId, async () => {
        const existing = await readDocument<ProviderProfileContent>(ctx.documents, input.providerProfileId, applicationDocumentTypes.providerProfile)
        const documentParticipant = requireDocumentParticipant(ctx)
        const pending = await ctx.dataEngine.transact({
          ...promptResourceWriteContext(requestContext),
          reason: 'application.deleteProviderProfile',
        }, async dataTx => {
          await documentParticipant.participateTransaction(dataTx, async documents => {
            await documents.delete({ id: existing.id })
          })
          return existing.content.secretRef
            ? requireSecrets(ctx).registerDelete(dataTx, {
                ref: existing.content.secretRef,
                owner: { type: 'provider-profile', id: existing.id },
              })
            : undefined
        })
        const credentialCleanupPending = pending.value
          ? (await pending.value.cleanup(secretWriteContext(requestContext, 'application.deleteProviderProfile.credential'))).cleanupPending
          : false
        return { deleted: true as const, credentialCleanupPending }
      }),

    createAiCapabilityProfile: async (input: CreateAiCapabilityProfileInput, requestContext?: RuntimeRequestContext): Promise<CreateAiCapabilityProfileResult> => {
      assertNonEmpty(input.providerProfileId, 'providerProfileId')
      assertNonEmpty(input.capabilityId, 'capabilityId')
      assertNonEmpty(input.displayName, 'displayName')
      const providerProfile = await readDocument<ProviderProfileContent>(
        ctx.documents,
        input.providerProfileId,
        applicationDocumentTypes.providerProfile,
      )
      const config = requireAiCapabilities(ctx).validateProfileConfig(
        providerProfile.content.providerExtensionId,
        input.capabilityId,
        input.config ?? {},
      )
      const timestamp = ctx.now()
      const profile = await writeDocument<AiCapabilityProfileContent>(ctx.documents, {
        ...promptResourceWriteContext(requestContext),
        reason: 'application.createAiCapabilityProfile',
        id: ctx.createId('ai-capability-profile'),
        type: applicationDocumentTypes.aiCapabilityProfile,
        content: {
          providerProfileId: providerProfile.id,
          capabilityId: input.capabilityId,
          displayName: input.displayName,
          config,
          createdAt: timestamp,
          updatedAt: timestamp,
        },
        ifNotExists: true,
      })
      return { profile: await toAiCapabilityProfileView(ctx, profile) }
    },

    getAiCapabilityProfile: async (input: GetAiCapabilityProfileInput): Promise<GetAiCapabilityProfileResult> => {
      const profile = await readDocument<AiCapabilityProfileContent>(
        ctx.documents,
        input.profileId,
        applicationDocumentTypes.aiCapabilityProfile,
      )
      return { profile: await toAiCapabilityProfileView(ctx, profile) }
    },

    listAiCapabilityProfiles: async (input?: ListAiCapabilityProfilesInput): Promise<ListAiCapabilityProfilesResult> => {
      const result = await ctx.documents.list({
        type: applicationDocumentTypes.aiCapabilityProfile,
        cursor: input?.cursor,
        limit: input?.limit,
      })
      const profiles = result.items as DocumentRecord<AiCapabilityProfileContent>[]
      const filtered = profiles.filter(profile => (
        (!input?.providerProfileId || profile.content.providerProfileId === input.providerProfileId)
        && (!input?.capabilityId || profile.content.capabilityId === input.capabilityId)
      ))
      return {
        profiles: await Promise.all(filtered.map(profile => toAiCapabilityProfileView(ctx, profile))),
        nextCursor: result.nextCursor,
      }
    },

    updateAiCapabilityProfile: async (input: UpdateAiCapabilityProfileInput, requestContext?: RuntimeRequestContext): Promise<UpdateAiCapabilityProfileResult> => {
      const existing = await readDocument<AiCapabilityProfileContent>(
        ctx.documents,
        input.profileId,
        applicationDocumentTypes.aiCapabilityProfile,
      )
      if (input.displayName !== undefined) assertNonEmpty(input.displayName, 'displayName')
      if (input.providerProfileId !== undefined) assertNonEmpty(input.providerProfileId, 'providerProfileId')
      const providerProfileId = input.providerProfileId ?? existing.content.providerProfileId
      let config = existing.content.config
      if (input.config !== undefined || input.providerProfileId !== undefined) {
        const providerProfile = await readDocument<ProviderProfileContent>(
          ctx.documents,
          providerProfileId,
          applicationDocumentTypes.providerProfile,
        )
        config = requireAiCapabilities(ctx).validateProfileConfig(
          providerProfile.content.providerExtensionId,
          existing.content.capabilityId,
          input.config ?? existing.content.config,
        )
      }
      const updated = await writeDocument<AiCapabilityProfileContent>(ctx.documents, {
        ...promptResourceWriteContext(requestContext),
        reason: 'application.updateAiCapabilityProfile',
        id: existing.id,
        type: applicationDocumentTypes.aiCapabilityProfile,
        content: {
          ...existing.content,
          providerProfileId,
          ...(input.displayName !== undefined ? { displayName: input.displayName } : {}),
          config,
          updatedAt: ctx.now(),
        },
      })
      return { profile: await toAiCapabilityProfileView(ctx, updated) }
    },

    deleteAiCapabilityProfile: async (input: DeleteAiCapabilityProfileInput, requestContext?: RuntimeRequestContext): Promise<DeleteAiCapabilityProfileResult> => {
      const existing = await readDocument<AiCapabilityProfileContent>(
        ctx.documents,
        input.profileId,
        applicationDocumentTypes.aiCapabilityProfile,
      )
      await ctx.documents.delete({
        ...promptResourceWriteContext(requestContext),
        reason: 'application.deleteAiCapabilityProfile',
        id: existing.id,
      })
      return { deleted: true as const }
    },

    listProviderModels: async (input: ListProviderModelsInput, requestContext?: RuntimeRequestContext): Promise<ListProviderModelsResult> => {
      if (!ctx.gateway.listModels) throw new Error('AI Gateway does not support model discovery')
      return await ctx.gateway.listModels({
        providerProfileId: input.providerProfileId,
        ...(requestContext ? { context: requestContext } : {}),
      })
    },

    pingProviderModel: async (input: PingProviderModelInput, requestContext?: RuntimeRequestContext): Promise<PingProviderModelResult> => {
      await assertProviderModelExists(ctx.documents, input)
      const result = await ctx.gateway.invokeChat({
        request: {
          messages: [{ role: 'user', content: input.text ?? 'hi' }],
          metadata: { purpose: 'ping' },
        },
        model: { providerProfileId: input.providerProfileId, modelId: input.modelId },
        runId: ctx.createId('run'),
        sessionId: ctx.createId('session'),
        branchId: ctx.createId('branch'),
        ...(requestContext ? { context: requestContext } : {}),
      })

      return {
        text: result.text,
        provider: result.provider,
        model: result.model,
        raw: result.raw,
      }
    },

    getDefaultModel: async (): Promise<{ model?: { providerProfileId: string; modelId: string } }> => {
      const model = await resolveDefaultProviderModel(ctx.documents)
      return { ...(model ? { model } : {}) }
    },

    setDefaultModel: async (
      input: { model: { providerProfileId: string; modelId: string } | null },
      requestContext?: RuntimeRequestContext,
    ): Promise<{ model?: { providerProfileId: string; modelId: string } }> => {
      if (input.model !== null) {
        await assertProviderModelExists(ctx.documents, input.model)
      }
      await writeDocument<{ model?: { providerProfileId: string; modelId: string } }>(ctx.documents, {
        ...promptResourceWriteContext(requestContext),
        reason: 'application.setDefaultModel',
        id: DEFAULT_MODEL_CONFIG_ID,
        type: applicationDocumentTypes.defaultModelConfig,
        content: input.model ? { model: input.model } : {},
      })
      return { ...(input.model ? { model: input.model } : {}) }
    },
  }
}

function normalizeModelIds(modelIds: string[] | undefined): string[] {
  const normalized = [...new Set((modelIds ?? []).map(modelId => modelId.trim()).filter(Boolean))]
  if (normalized.length > 500) throw new Error('Provider Profile enabledModelIds exceeds 500 entries')
  return normalized
}

function normalizeProviderModelIds(providerExtensionId: string, modelIds: string[] | undefined): string[] {
  return isOfficialFakeProvider(providerExtensionId)
    ? [officialFakeModelId]
    : normalizeModelIds(modelIds)
}

function isOfficialFakeProvider(providerExtensionId: string): boolean {
  return providerExtensionId === 'official.fake'
}

function formatCredentialHint(credential?: Record<string, string>): string | undefined {
  if (!credential) return undefined
  const raw = (credential.apiKey ?? Object.values(credential).find(value => typeof value === 'string' && value.trim().length > 0))?.trim()
  if (!raw || raw.length < 10) return undefined
  return `${raw.slice(0, 4)}…${raw.slice(-4)}`
}

async function toProviderProfileView(
  ctx: Pick<ApplicationRuntimeContext, 'secrets'>,
  profile: DocumentRecord<ProviderProfileContent>,
): Promise<ProviderProfileView> {
  const metadata = profile.content.secretRef && ctx.secrets
    ? await ctx.secrets.getMetadata(profile.content.secretRef)
    : undefined
  const configured = metadata?.state === 'active'
  return {
    id: profile.id,
    version: profile.version,
    providerExtensionId: profile.content.providerExtensionId,
    displayName: profile.content.displayName,
    config: profile.content.config,
    enabledModelIds: [...profile.content.enabledModelIds],
    ...(profile.content.tokenMultipliers ? { tokenMultipliers: { ...profile.content.tokenMultipliers } } : {}),
    ...(profile.content.modelConfigs ? { modelConfigs: structuredClone(profile.content.modelConfigs) } : {}),
    credential: {
      configured,
      ...(metadata?.updatedAt ? { updatedAt: metadata.updatedAt } : {}),
      ...(configured && profile.content.credentialHint ? { hint: profile.content.credentialHint } : {}),
    },
    createdAt: profile.content.createdAt,
    updatedAt: profile.content.updatedAt,
  }
}

function pruneModelConfigs<T>(configs: Record<string, T>, enabledModelIds: readonly string[]): Record<string, T> {
  const enabled = new Set(enabledModelIds)
  const result: Record<string, T> = {}
  for (const [modelId, value] of Object.entries(configs)) {
    if (enabled.has(modelId)) result[modelId] = structuredClone(value)
  }
  return result
}

async function toAiCapabilityProfileView(
  ctx: Pick<ApplicationRuntimeContext, 'aiCapabilities' | 'documents'>,
  profile: DocumentRecord<AiCapabilityProfileContent>,
): Promise<AiCapabilityProfileView> {
  const document = await ctx.documents.get(profile.content.providerProfileId, { includeTombstone: true })
  if (document && document.type !== applicationDocumentTypes.providerProfile) {
    throw new Error(`Document type mismatch for Provider Profile: ${document.id}`)
  }
  const providerProfile = document as DocumentRecord<ProviderProfileContent> | null
  const providerExtensionId = providerProfile?.content.providerExtensionId
  const provider = providerExtensionId ? ctx.aiCapabilities?.get(providerExtensionId) : undefined
  const unavailableReason = !providerProfile || providerProfile.meta.tombstone
    ? 'provider-profile-missing' as const
    : !provider ? 'provider-unavailable' as const
      : !provider.capabilities.some(capability => capability.id === profile.content.capabilityId)
        ? 'capability-unavailable' as const : undefined
  return {
    id: profile.id,
    version: profile.version,
    providerProfileId: profile.content.providerProfileId,
    ...(providerExtensionId ? { providerExtensionId } : {}),
    capabilityId: profile.content.capabilityId,
    displayName: profile.content.displayName,
    config: profile.content.config,
    available: unavailableReason === undefined,
    ...(unavailableReason ? { unavailableReason } : {}),
    createdAt: profile.content.createdAt,
    updatedAt: profile.content.updatedAt,
  }
}

function isLoopbackHostname(hostname: string): boolean {
  const lower = hostname.toLowerCase()
  return lower === 'localhost' || lower === '127.0.0.1' || lower === '[::1]' || lower === '::1'
}

function providerRequestError(code: string, message: string, cause?: unknown): Error {
  return Object.assign(new Error(message, cause === undefined ? undefined : { cause }), { code })
}

async function readProviderResponseBody(response: Response, maxBytes: number): Promise<string> {
  const reader = response.body?.getReader()
  if (!reader) return ''
  const decoder = new TextDecoder()
  const chunks: string[] = []
  let received = 0
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      received += value.byteLength
      if (received > maxBytes) {
        await reader.cancel().catch(() => undefined)
        throw providerRequestError('ai.provider.response_too_large', 'Provider response exceeds the size limit')
      }
      chunks.push(decoder.decode(value, { stream: true }))
    }
    chunks.push(decoder.decode())
    return chunks.join('')
  } finally {
    reader.releaseLock()
  }
}


export async function initializeOfficialFakeProviderProfiles(
  ctx: Pick<ApplicationRuntimeContext, 'createId' | 'documents' | 'now' | 'providerAdapters'>,
): Promise<void> {
  const profiles = await listDocuments<ProviderProfileContent>(ctx.documents, applicationDocumentTypes.providerProfile)
  const providerProfileIds = new Set<string>()
  for (const profile of profiles) {
    if (!isOfficialFakeProvider(profile.content.providerExtensionId)) continue
    providerProfileIds.add(profile.id)
    const config = ctx.providerAdapters.validateAccountConfig(profile.content.providerExtensionId, profile.content.config)
    const enabledModelIds = [officialFakeModelId]
    if (
      JSON.stringify(config) === JSON.stringify(profile.content.config)
      && profile.content.enabledModelIds.length === 1
      && profile.content.enabledModelIds[0] === officialFakeModelId
    ) continue
    await writeDocument<ProviderProfileContent>(ctx.documents, {
      id: profile.id,
      type: applicationDocumentTypes.providerProfile,
      content: {
        ...profile.content,
        config,
        enabledModelIds,
        updatedAt: ctx.now(),
      },
    })
  }

  if (providerProfileIds.size === 0) {
    const timestamp = ctx.now()
    const providerProfileId = ctx.createId('provider-profile')
    await writeDocument<ProviderProfileContent>(ctx.documents, {
      id: providerProfileId,
      type: applicationDocumentTypes.providerProfile,
      content: {
        providerExtensionId: 'official.fake',
        displayName: 'Fake AI',
        config: {},
        enabledModelIds: [officialFakeModelId],
        createdAt: timestamp,
        updatedAt: timestamp,
      },
      ifNotExists: true,
    })
    providerProfileIds.add(providerProfileId)
  }

  const capabilityProfiles = await listDocuments<AiCapabilityProfileContent>(
    ctx.documents,
    applicationDocumentTypes.aiCapabilityProfile,
  )
  for (const profile of capabilityProfiles) {
    if (!providerProfileIds.has(profile.content.providerProfileId)) continue
    const capabilityId = profile.content.capabilityId === 'text.generate'
      ? 'chat.completions'
      : profile.content.capabilityId
    if (capabilityId === profile.content.capabilityId && Object.keys(profile.content.config).length === 0) continue
    await writeDocument<AiCapabilityProfileContent>(ctx.documents, {
      id: profile.id,
      type: applicationDocumentTypes.aiCapabilityProfile,
      content: {
        ...profile.content,
        capabilityId,
        config: {},
        updatedAt: ctx.now(),
      },
    })
  }
}
