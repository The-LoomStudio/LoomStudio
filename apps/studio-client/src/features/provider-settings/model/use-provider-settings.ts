import { t } from '../../../shared/i18n/index.js'
import type { JsonValue as ClientJsonValue } from '@loom-studio/shared'
import { isCancelledError, useQuery, useQueryClient } from '@tanstack/react-query'
import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import { subscribeDataCommits } from '../../../shared/api/data-commit-events.js'
import type {
  AiGatewayInvokeInput,
  AiGatewayInvokeResult,
  ModelGenerationConfig,
  ModelProfile,
  ProviderAccount,
} from '../../../entities/index.js'
import { normalizeOpenAICompatibleBaseUrl } from './provider-base-url.js'
import { notify } from '../../../shared/notifications/index.js'
import { collectPages } from '../../../shared/api/collect-pages.js'

type ProviderAccountDraft = {
  displayName: string
  baseUrl: string
  apiKey: string
  providerExtensionId?: string
  authMode?: 'static' | 'none'
}

type UseProviderSettingsInput = {
  api: StudioApi
  endpoint: string
  initialProviderAccountDraft: ProviderAccountDraft
  runAction: (action: () => Promise<void>) => Promise<void>
}

export function useProviderSettings(input: UseProviderSettingsInput) {
  const [providerAccountDraft, setProviderAccountDraft] = useState(input.initialProviderAccountDraft)
  const modelQueueRef = useRef(Promise.resolve())
  const queryClient = useQueryClient()
  const accountsKey = useMemo(() => ['provider-settings', input.endpoint, 'accounts'] as const, [input.endpoint])
  const providersKey = useMemo(() => ['provider-settings', input.endpoint, 'providers'] as const, [input.endpoint])
  const capabilitiesKey = useMemo(() => ['provider-settings', input.endpoint, 'capabilities'] as const, [input.endpoint])
  const defaultModelKey = useMemo(() => ['provider-settings', input.endpoint, 'defaultModel'] as const, [input.endpoint])

  function readProviderAccounts() {
    return collectPages(async cursor => {
      const result = await input.api.providerAccounts.list({ cursor, limit: 100 })
      return { items: result.providerProfiles, nextCursor: result.nextCursor }
    })
  }

  function readAiCapabilityProfiles() {
    return collectPages(async cursor => {
      const result = await input.api.aiCapabilityProfiles.list({ cursor, limit: 100 })
      return { items: result.profiles, nextCursor: result.nextCursor }
    })
  }

  const accountsQuery = useQuery({ queryKey: accountsKey, queryFn: readProviderAccounts, enabled: false })
  const providersQuery = useQuery({ queryKey: providersKey, queryFn: () => input.api.aiGateway.listProviders(), enabled: false })
  const capabilitiesQuery = useQuery({ queryKey: capabilitiesKey, queryFn: readAiCapabilityProfiles, enabled: false })
  const defaultModelQuery = useQuery({ queryKey: defaultModelKey, queryFn: () => input.api.providerModels.getDefault(), enabled: false })

  const providerAccounts = accountsQuery.data ?? []
  const modelProfiles = projectModelProfiles(providerAccounts)

  async function fetchCatalog<T>(queryKey: readonly string[], queryFn: () => Promise<T>) {
    void queryClient.cancelQueries({ queryKey, exact: true })
    try {
      await queryClient.fetchQuery({ queryKey, queryFn, retry: false, staleTime: 0 })
    } catch (error) {
      if (!isCancelledError(error)) throw error
    }
  }

  const refreshProviderAccounts = () => fetchCatalog(accountsKey, readProviderAccounts)
  const refreshAiProviders = () => fetchCatalog(providersKey, () => input.api.aiGateway.listProviders())
  const refreshAiCapabilityProfiles = () => fetchCatalog(capabilitiesKey, readAiCapabilityProfiles)
  const refreshDefaultModel = () => fetchCatalog(defaultModelKey, () => input.api.providerModels?.getDefault?.() ?? Promise.resolve({ model: null }))

  function setProviderAccounts(update: (items: ProviderAccount[]) => ProviderAccount[]) {
    void queryClient.cancelQueries({ queryKey: accountsKey, exact: true })
    queryClient.setQueryData<ProviderAccount[]>(accountsKey, current => update(current ?? []))
  }

  function setAiCapabilityProfiles(update: (items: NonNullable<typeof capabilitiesQuery.data>) => NonNullable<typeof capabilitiesQuery.data>) {
    void queryClient.cancelQueries({ queryKey: capabilitiesKey, exact: true })
    queryClient.setQueryData(capabilitiesKey, (current: NonNullable<typeof capabilitiesQuery.data> | undefined) => update(current ?? []))
  }

  async function refreshProviderSettings() {
    await Promise.all([refreshProviderAccounts(), refreshAiProviders(), refreshAiCapabilityProfiles(), refreshDefaultModel()])
  }

  const refreshRef = useRef({
    refreshProviderAccounts,
    refreshAiCapabilityProfiles,
    refreshDefaultModel,
    refreshProviderSettings,
  })
  refreshRef.current = {
    refreshProviderAccounts,
    refreshAiCapabilityProfiles,
    refreshDefaultModel,
    refreshProviderSettings,
  }

  useEffect(() => {
    if (typeof EventSource === 'undefined') return
    return subscribeDataCommits(
      operations => {
        if (operations.some(op =>
          op.entityType === 'airp.providerProfile'
          || op.entityType === 'documents.*'
          || op.scope?.entityType === 'airp.providerProfile'
          || op.scope?.entityType === 'documents.*',
        )) {
          void refreshRef.current.refreshProviderAccounts().catch(() => {})
          void refreshRef.current.refreshDefaultModel().catch(() => {})
        }
        if (operations.some(op =>
          op.entityType === 'airp.defaultModelConfig'
          || op.scope?.entityType === 'airp.defaultModelConfig',
        )) {
          void refreshRef.current.refreshDefaultModel().catch(() => {})
        }
        if (operations.some(op =>
          op.entityType === 'airp.aiCapabilityProfile'
          || op.entityType === 'documents.*'
          || op.scope?.entityType === 'airp.aiCapabilityProfile'
          || op.scope?.entityType === 'documents.*',
        )) {
          void refreshRef.current.refreshAiCapabilityProfiles().catch(() => {})
        }
      },
      () => {
        void refreshRef.current.refreshProviderSettings().catch(() => {})
      },
    )
  }, [input.endpoint, input.api])

  async function invokeAiCapability(
    request: Omit<AiGatewayInvokeInput, 'signal' | 'caller'>,
  ): Promise<AiGatewayInvokeResult> {
    return await input.api.aiGateway.invoke(request)
  }

  async function createProviderAccount(event: FormEvent) {
    event.preventDefault()
    const providerExtensionId = providerAccountDraft.providerExtensionId || 'official.openai-compatible'
    const normalizedBaseUrl = providerExtensionId === 'official.openai-compatible'
      ? normalizeOpenAICompatibleBaseUrl(providerAccountDraft.baseUrl)
      : providerAccountDraft.baseUrl.trim().replace(/\/+$/, '')
    setProviderAccountDraft(current => ({ ...current, baseUrl: normalizedBaseUrl }))
    const apiKey = providerAccountDraft.apiKey.trim()
    const authMode = providerAccountDraft.authMode ?? (!apiKey && providerExtensionId === 'official.openai-compatible' ? 'none' : undefined)

    await input.runAction(async () => {
      await commitAccountCreation({
        providerExtensionId,
        displayName: providerAccountDraft.displayName.trim(),
        config: {
          baseUrl: normalizedBaseUrl,
          ...(authMode === 'none' ? { authMode: 'none' } : {}),
        },
        enabledModelIds: [],
        ...(apiKey
          ? { credential: { apiKey } }
          : {}),
      })
      setProviderAccountDraft({
        displayName: '',
        baseUrl: '',
        apiKey: '',
      })
      await refreshProviderSettings()
    })
  }

  async function createAiProviderAccount(request: {
    providerExtensionId: string
    displayName: string
    config: Record<string, ClientJsonValue>
    credential?: Record<string, string>
  }): Promise<string | undefined> {
    let providerProfileId: string | undefined
    try {
      await input.runAction(async () => {
        providerProfileId = (await commitAccountCreation(request)).id
        await refreshProviderAccounts()
      })
    } catch (error) {
      // A refresh failure is already reported and must not invite duplicate creation.
      if (!providerProfileId) throw error
    }
    return providerProfileId
  }

  async function createAiCapabilityProfile(request: {
    providerProfileId: string
    capabilityId: string
    displayName: string
    config: Record<string, ClientJsonValue>
  }): Promise<string | undefined> {
    let profileId: string | undefined
    try {
      await input.runAction(async () => {
        const result = await input.api.aiCapabilityProfiles.create(request)
        profileId = result.profile.id
        setAiCapabilityProfiles(current => [result.profile, ...current.filter(profile => profile.id !== result.profile.id)])
        await refreshAiCapabilityProfiles()
      })
    } catch (error) {
      if (!profileId) throw error
    }
    return profileId
  }

  async function updateAiProviderAccount(request: {
    providerProfileId: string
    displayName: string
    config: Record<string, ClientJsonValue>
    credential?: Record<string, string>
  }): Promise<void> {
    await input.runAction(async () => {
      await commitAccountUpdate({
        providerProfileId: request.providerProfileId,
        displayName: request.displayName,
        config: request.config,
      }, request.credential)
      await refreshProviderAccounts()
    })
  }

  async function updateAiCapabilityProfile(request: {
    profileId: string
    providerProfileId?: string
    displayName: string
    config: Record<string, ClientJsonValue>
  }): Promise<void> {
    await input.runAction(async () => {
      const result = await input.api.aiCapabilityProfiles.update(request)
      setAiCapabilityProfiles(current => [result.profile, ...current.filter(profile => profile.id !== result.profile.id)])
      await refreshAiCapabilityProfiles()
    })
  }

  async function createModelProfile(providerAccountId: string, providerModelId: string) {
    const model = providerModelId.trim()
    if (!model) return
    const task = modelQueueRef.current.then(async () => {
      await input.runAction(async () => {
        const profiles = await readProviderAccounts()
        const account = profiles.find(item => item.id === providerAccountId)
        if (!account) throw new Error(`Provider Profile not found: ${providerAccountId}`)
        if (account.enabledModelIds.includes(model)) return
        await commitAccountUpdate({
          providerProfileId: providerAccountId,
          enabledModelIds: [...new Set([...account.enabledModelIds, model])],
        })
        await refreshProviderAccounts()
        if (!queryClient.getQueryData(defaultModelKey)) {
          try {
            const saved = await input.api.providerModels.setDefault({ providerProfileId: providerAccountId, modelId: model })
            queryClient.setQueryData(defaultModelKey, saved ?? null)
          } catch {
            // Non-blocking: adding a model should still succeed even if setting global default fails.
          }
        }
      })
    })
    modelQueueRef.current = task.catch(() => {})
    await task
  }

  async function updateProviderAccount(providerAccountId: string, updates: { displayName?: string; config?: Record<string, ClientJsonValue> }) {
    await input.runAction(async () => {
      await commitAccountUpdate({ providerProfileId: providerAccountId, ...updates })
      await refreshProviderAccounts()
    })
  }

  async function updateProviderConnection(providerAccountId: string, connection: { displayName: string; baseUrl: string; apiKey?: string }): Promise<boolean> {
    const normalizedBaseUrl = normalizeOpenAICompatibleBaseUrl(connection.baseUrl)
    let succeeded = false
    await input.runAction(async () => {
      const account = providerAccounts.find(item => item.id === providerAccountId)
      if (!account) throw new Error(`Provider Profile not found: ${providerAccountId}`)
      await commitAccountUpdate({
        providerProfileId: providerAccountId,
        displayName: connection.displayName.trim(),
        config: { ...account.config, baseUrl: normalizedBaseUrl },
      }, connection.apiKey?.trim() ? { apiKey: connection.apiKey.trim() } : undefined)
      await refreshProviderAccounts()
      succeeded = true
    })
    return succeeded
  }

  async function replaceProviderCredential(providerAccountId: string, apiKey: string): Promise<boolean> {
    const trimmed = apiKey.trim()
    if (!trimmed) return false
    let succeeded = false
    await input.runAction(async () => {
      await input.api.providerAccounts.replaceCredential(providerAccountId, { apiKey: trimmed })
      await refreshProviderAccounts()
      succeeded = true
    })
    return succeeded
  }

  async function clearProviderCredential(providerAccountId: string): Promise<boolean> {
    let succeeded = false
    await input.runAction(async () => {
      const result = await input.api.providerAccounts.clearCredential(providerAccountId)
      await refreshProviderAccounts()
      if (result.credentialCleanupPending) notify.warning(t('misc.provider.credentialCleanup'))
      succeeded = true
    })
    return succeeded
  }

  async function deleteProviderAccount(providerAccountId: string) {
    await input.runAction(async () => {
      await input.api.providerAccounts.delete(providerAccountId)
      setProviderAccounts(current => current.filter(profile => profile.id !== providerAccountId))
      await refreshProviderAccounts()
    })
  }

  async function updateModelProfile(modelProfileId: string, updates: {
    displayName?: string
    providerModelId?: string
    config?: Record<string, ClientJsonValue>
    tokenMultiplier?: number
    modelConfig?: ModelGenerationConfig
  }) {
    await input.runAction(async () => {
      const current = modelProfiles.find(model => model.id === modelProfileId)
      const account = current && providerAccounts.find(item => item.id === current.providerAccountId)
      if (!current || !account) throw new Error(`Provider model not found: ${modelProfileId}`)
      const nextModelId = updates.providerModelId?.trim() || current.providerModelId
      let nextModelConfigs: Record<string, ModelGenerationConfig> | undefined
      if (updates.modelConfig !== undefined) {
        nextModelConfigs = { ...(account.modelConfigs ?? {}) }
        if (Object.keys(updates.modelConfig).length === 0) {
          delete nextModelConfigs[current.providerModelId]
        } else {
          nextModelConfigs[current.providerModelId] = updates.modelConfig
        }
      }
      await commitAccountUpdate({
        providerProfileId: account.id,
        ...(updates.tokenMultiplier !== undefined ? {
          tokenMultipliers: { ...account.tokenMultipliers, [current.providerModelId]: updates.tokenMultiplier },
        } : {}),
        ...(nextModelConfigs !== undefined ? { modelConfigs: nextModelConfigs } : {}),
        enabledModelIds: account.enabledModelIds.map(modelId => modelId === current.providerModelId ? nextModelId : modelId),
      })
      await refreshProviderAccounts()
    })
  }

  async function deleteModelProfile(modelProfileId: string) {
    await input.runAction(async () => {
      const current = modelProfiles.find(model => model.id === modelProfileId)
      const account = current && providerAccounts.find(item => item.id === current.providerAccountId)
      if (!current || !account) return
      await commitAccountUpdate({
        providerProfileId: account.id,
        enabledModelIds: account.enabledModelIds.filter(modelId => modelId !== current.providerModelId),
      })
      await refreshProviderAccounts()
    })
  }

  async function commitAccountCreation(request: Parameters<StudioApi['providerAccounts']['create']>[0]) {
    const { providerProfile } = await input.api.providerAccounts.create(request)
    publishProviderAccount(providerProfile)
    return providerProfile
  }

  async function commitAccountUpdate(request: Parameters<StudioApi['providerAccounts']['update']>[0], nextCredential?: Record<string, string>) {
    const { providerProfile, credentialCleanupFailed } = await input.api.providerAccounts.update({
      ...request,
      ...(nextCredential && Object.keys(nextCredential).length > 0 ? { credential: nextCredential } : {}),
    })
    publishProviderAccount(providerProfile)
    if (credentialCleanupFailed) notify.warning(t('misc.provider.credentialCleanup'))
  }

  function publishProviderAccount(profile: ProviderAccount) {
    setProviderAccounts(current => [profile, ...current.filter(item => item.id !== profile.id)])
  }

  async function pingModelProfile(modelProfileId: string): Promise<string> {
    const model = modelProfiles.find(item => item.id === modelProfileId)
    if (!model) throw new Error(`Provider model not found: ${modelProfileId}`)
    return await input.api.providerModels.ping(model.providerAccountId, model.providerModelId)
  }

  async function listProviderModels(providerAccountId: string): Promise<string[]> {
    return await input.api.providerModels.list(providerAccountId)
  }

  async function setDefaultModel(model: { providerProfileId: string; modelId: string } | null): Promise<void> {
    await input.runAction(async () => {
      const saved = await input.api.providerModels.setDefault(model)
      queryClient.setQueryData(defaultModelKey, saved)
    })
  }

  return {
    providerAccountDraft,
    setProviderAccountDraft,
    providerAccounts,
    providerAccountsLoaded: accountsQuery.data !== undefined,
    modelProfiles,
    defaultModel: defaultModelQuery.data,
    setDefaultModel,
    refreshDefaultModel,
    aiProviders: providersQuery.data ?? [],
    aiCapabilityProfiles: capabilitiesQuery.data ?? [],
    refreshProviderSettings,
    refreshAiProviders,
    refreshProviderAccounts,
    refreshModelProfiles: refreshProviderAccounts,
    createProviderAccount,
    createAiProviderAccount,
    createAiCapabilityProfile,
    updateAiProviderAccount,
    updateAiCapabilityProfile,
    createModelProfile,
    updateProviderAccount,
    updateProviderConnection,
    replaceProviderCredential,
    clearProviderCredential,
    deleteProviderAccount,
    updateModelProfile,
    deleteModelProfile,
    listProviderModels,
    pingModelProfile,
    invokeAiCapability,
  }
}

function projectModelProfiles(accounts: ProviderAccount[]): ModelProfile[] {
  return accounts.flatMap(account => account.enabledModelIds.map(modelId => ({
    id: `${account.id}:${modelId}`,
    version: account.version,
    providerAccountId: account.id,
    displayName: modelId,
    providerModelId: modelId,
    tokenMultiplier: account.tokenMultipliers?.[modelId] ?? 1,
    ...(account.modelConfigs?.[modelId] ? { modelConfig: account.modelConfigs[modelId] } : {}),
  })))
}
