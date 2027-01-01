import { useVirtualizer } from '@tanstack/react-virtual'
import { Bot, Cable, Copy, Eye, EyeOff, Loader2, Plus, Server, SlidersHorizontal, Star, Trash2, Wrench } from 'lucide-react'
import { useEffect, useRef, useState, type FormEvent } from 'react'
import { Button, Dialog, IconButton, SearchField } from '@loom-studio/ui'
import type { AgentPreset, AiCapabilityProfile, ModelGenerationConfig, ModelProfile, ProviderAccount } from '../../entities/index.js'
import { ModelConfigDialog } from './model-config-dialog.js'
import { clearCatalogSnapshot, diffAndSaveCatalogSnapshot } from '../../features/provider-settings/model/catalog-snapshot.js'
import { mergeModelCatalog } from '../../features/provider-settings/model/model-catalog.js'
import { resolveModelBrand, resolveProviderBrand } from '../../features/provider-settings/model/model-brand.js'
import {
  isLikelyProviderEndpoint,
  normalizeOpenAICompatibleBaseUrl,
  readChatCompletionsEndpoint,
} from '../../features/provider-settings/model/provider-base-url.js'
import { ModelBrandIcon } from '../../features/provider-settings/ui/model-brand-icon.js'
import { ModelQuickFilters } from '../../features/provider-settings/ui/model-quick-filters.js'
import { tryWriteClipboardText } from '../../shared/browser/clipboard.js'
import type { Translator } from '../../shared/i18n/index.js'
import { notify } from '../../shared/notifications/index.js'
import { useProviderConnectionStatus } from '../../shared/notifications/provider-connection-store.js'
import styles from './model-panel.module.scss'

type CatalogSyncInfo =
  | { status: 'ok'; count: number; ms: number; newCount: number }
  | { status: 'error'; message: string }

type ProviderAccountDetailProps = {
  account: ProviderAccount
  agentPresets?: AgentPreset[]
  aiCapabilityProfiles?: AiCapabilityProfile[]
  busy: boolean
  defaultModel?: { providerProfileId: string; modelId: string } | null
  models: ModelProfile[]
  onCreateModel(providerAccountId: string, providerModelId: string): Promise<void>
  onDelete(id: string): Promise<void>
  onDeleteModel(id: string): Promise<void>
  onListModels(providerAccountId: string): Promise<string[]>
  onOpenPreset?(presetId: string): void
  onSetDefaultModel?(model: { providerProfileId: string; modelId: string } | null): Promise<void>
  onUpdateConnection(providerAccountId: string, connection: { displayName: string; baseUrl: string; apiKey?: string }): Promise<boolean>
  onReplaceCredential?(providerAccountId: string, apiKey: string): Promise<boolean>
  onClearCredential?(providerAccountId: string): Promise<boolean>
  onUpdateTokenMultiplier?(modelProfileId: string, multiplier: number): Promise<void>
  onUpdateModelConfig?(modelProfileId: string, config: ModelGenerationConfig): Promise<void>
  t: Translator
}

function formatCredentialDate(iso?: string): string | undefined {
  if (!iso) return undefined
  const date = new Date(iso)
  if (Number.isNaN(date.getTime())) return undefined
  const yyyy = date.getFullYear()
  const mm = String(date.getMonth() + 1).padStart(2, '0')
  const dd = String(date.getDate()).padStart(2, '0')
  return `${yyyy}-${mm}-${dd}`
}

export function ProviderAccountDetail(props: ProviderAccountDetailProps) {
  const [query, setQuery] = useState('')
  const [pendingModelIds, setPendingModelIds] = useState<Set<string>>(() => new Set())
  const [fetchedModels, setFetchedModels] = useState<string[]>([])
  const [newModelIds, setNewModelIds] = useState<Set<string>>(() => new Set())
  const [catalogSyncInfo, setCatalogSyncInfo] = useState<CatalogSyncInfo>()
  const [modelCatalogState, setModelCatalogState] = useState<'idle' | 'loading' | 'loaded' | 'error'>('idle')
  const [displayNameDraft, setDisplayNameDraft] = useState(props.account.displayName)
  const [baseUrlDraft, setBaseUrlDraft] = useState(() => typeof props.account.config.baseUrl === 'string' ? props.account.config.baseUrl : '')
  const [apiKeyDraft, setApiKeyDraft] = useState('')
  const [editingKey, setEditingKey] = useState(false)
  const [revealKey, setRevealKey] = useState(false)
  const [confirmingClearKey, setConfirmingClearKey] = useState(false)
  const [keyBusy, setKeyBusy] = useState(false)
  const [copied, setCopied] = useState(false)
  const [actionError, setActionError] = useState<string>()
  const [confirmingDelete, setConfirmingDelete] = useState(false)
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [configuringModelId, setConfiguringModelId] = useState<string>()
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const copyRequestRef = useRef(0)
  const mountedRef = useRef(true)
  const catalogRequestRef = useRef(0)
  const availableScrollRef = useRef<HTMLDivElement | null>(null)

  const baseUrl = typeof props.account.config.baseUrl === 'string' ? props.account.config.baseUrl : ''
  const providerBrand = resolveProviderBrand(props.account.displayName, baseUrl, props.account.providerExtensionId)
  const fake = props.account.providerExtensionId === 'official.fake'
  const fetchedModelSet = new Set(fetchedModels)
  const catalog = mergeModelCatalog(props.models.map(profile => profile.providerModelId), fetchedModels, query)
  const rawAvailableModels = catalog.filter(item => !item.enabled).map(item => item.id)
  const availableModels = newModelIds.size > 0
    ? [
      ...rawAvailableModels.filter(id => newModelIds.has(id)),
      ...rawAvailableModels.filter(id => !newModelIds.has(id)),
    ]
    : rawAvailableModels
  const normalizedQuery = query.trim().toLowerCase()
  const filteredEnabledModels = normalizedQuery
    ? props.models.filter(profile => profile.providerModelId.toLowerCase().includes(normalizedQuery))
    : props.models

  const availableVirtualizer = useVirtualizer({
    count: availableModels.length,
    getScrollElement: () => availableScrollRef.current,
    estimateSize: () => 32,
    overscan: 12,
  })

  const chatEndpoint = readChatCompletionsEndpoint(baseUrlDraft)
  const endpointWarning = isLikelyProviderEndpoint(baseUrlDraft)
  const boundPresets = (props.agentPresets ?? []).filter(preset => preset.model?.providerProfileId === props.account.id)
  const attachedCapabilities = (props.aiCapabilityProfiles ?? []).filter(cap => cap.providerProfileId === props.account.id)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [])

  useEffect(() => {
    setBaseUrlDraft(baseUrl)
  }, [baseUrl])

  useEffect(() => {
    setDisplayNameDraft(props.account.displayName)
  }, [props.account.displayName])

  async function enableModel(modelId: string) {
    const model = modelId.trim()
    if (!model || props.models.some(profile => profile.providerModelId === model) || pendingModelIds.has(model)) return false
    setPendingModelIds(prev => new Set(prev).add(model))
    setActionError(undefined)
    try {
      await props.onCreateModel(props.account.id, model)
      notify.success(props.t('notify.success.created'))
      return true
    } catch (error) {
      notify.providerError(error, props.t)
      if (mountedRef.current) setActionError(error instanceof Error ? error.message : String(error))
      return false
    } finally {
      if (mountedRef.current) {
        setPendingModelIds(prev => {
          const next = new Set(prev)
          next.delete(model)
          return next
        })
      }
    }
  }

  async function addModel(event: FormEvent) {
    event.preventDefault()
    if (!query.trim()) return
    if (await enableModel(query.trim())) {
      setQuery(current => current === query ? '' : current)
    }
  }

  async function loadModelCatalog(force = false) {
    if (fake || modelCatalogState === 'loading') return
    if (!force && modelCatalogState === 'loaded') return
    const request = ++catalogRequestRef.current
    setModelCatalogState('loading')
    const startedAt = performance.now()
    try {
      const modelIds = await props.onListModels(props.account.id)
      if (!mountedRef.current || request !== catalogRequestRef.current) return
      const ms = Math.max(1, Math.round(performance.now() - startedAt))
      const { newIds } = diffAndSaveCatalogSnapshot(props.account.id, modelIds)
      setFetchedModels(modelIds)
      setNewModelIds(newIds)
      setCatalogSyncInfo({ status: 'ok', count: modelIds.length, ms, newCount: newIds.size })
      setModelCatalogState('loaded')
      useProviderConnectionStatus.getState().clearError()
    } catch (error) {
      notify.providerError(error, props.t)
      if (mountedRef.current && request === catalogRequestRef.current) {
        const message = error instanceof Error ? error.message : String(error)
        setCatalogSyncInfo({ status: 'error', message })
        setModelCatalogState('error')
      }
    }
  }

  function resetCatalogAfterConnectionChange() {
    catalogRequestRef.current++
    clearCatalogSnapshot(props.account.id)
    setFetchedModels([])
    setNewModelIds(new Set())
    setCatalogSyncInfo(undefined)
    setModelCatalogState('idle')
  }

  async function saveConnection(event: FormEvent) {
    event.preventDefault()
    setActionError(undefined)
    try {
      const succeeded = await props.onUpdateConnection(props.account.id, {
        displayName: displayNameDraft,
        baseUrl: baseUrlDraft,
      })
      if (!succeeded || !mountedRef.current) return
      resetCatalogAfterConnectionChange()
      useProviderConnectionStatus.getState().clearError()
      notify.success(props.t('notify.success.saved'))
    } catch (error) {
      notify.providerError(error, props.t)
      if (mountedRef.current) setActionError(error instanceof Error ? error.message : String(error))
    }
  }

  async function saveCredential(event: FormEvent) {
    event.preventDefault()
    const apiKey = apiKeyDraft.trim()
    if (!apiKey || keyBusy) return
    setKeyBusy(true)
    setActionError(undefined)
    try {
      const succeeded = props.onReplaceCredential
        ? await props.onReplaceCredential(props.account.id, apiKey)
        : await props.onUpdateConnection(props.account.id, {
          displayName: displayNameDraft,
          baseUrl: baseUrlDraft,
          apiKey,
        })
      if (!succeeded || !mountedRef.current) return
      resetCatalogAfterConnectionChange()
      setApiKeyDraft('')
      setEditingKey(false)
      setRevealKey(false)
      setConfirmingClearKey(false)
      useProviderConnectionStatus.getState().clearError()
      notify.success('密钥已保存')
    } catch (error) {
      notify.providerError(error, props.t)
      if (mountedRef.current) setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      if (mountedRef.current) setKeyBusy(false)
    }
  }

  async function clearCredential() {
    if (!props.onClearCredential || keyBusy) return
    setKeyBusy(true)
    setActionError(undefined)
    try {
      const succeeded = await props.onClearCredential(props.account.id)
      if (!succeeded || !mountedRef.current) return
      resetCatalogAfterConnectionChange()
      setConfirmingClearKey(false)
      setEditingKey(false)
      setApiKeyDraft('')
      notify.success('密钥已清除')
    } catch (error) {
      notify.providerError(error, props.t)
      if (mountedRef.current) setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      if (mountedRef.current) setKeyBusy(false)
    }
  }

  async function copyBaseUrl() {
    if (!baseUrl) return
    const requestId = ++copyRequestRef.current
    if (!await tryWriteClipboardText(baseUrl) || !mountedRef.current || requestId !== copyRequestRef.current) return
    setCopied(true)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => {
      copyTimerRef.current = undefined
      setCopied(false)
    }, 1200)
  }

  async function confirmDelete() {
    if (deleteBusy) return
    setDeleteBusy(true)
    setActionError(undefined)
    try {
      await props.onDelete(props.account.id)
      clearCatalogSnapshot(props.account.id)
      setConfirmingDelete(false)
      notify.success(props.t('notify.success.deleted'))
    } catch (error) {
      setActionError(error instanceof Error ? error.message : String(error))
    } finally {
      if (mountedRef.current) setDeleteBusy(false)
    }
  }

  return (
    <div className={styles.accountDetail}>
      <header className={styles.detailHeader}>
        <div className={styles.detailTitleGroup}>
          {fake ? (
            <Wrench aria-hidden="true" className={styles.brandIconFallback} />
          ) : (
            <ModelBrandIcon brand={providerBrand} fallback={<Server aria-hidden="true" className={styles.brandIconFallback} />} />
          )}
          <h2>{props.account.displayName}</h2>
        </div>
        <div className={styles.detailHeaderActions}>
          <button
            aria-label={props.t('provider.deleteAccount')}
            className={styles.accountSummaryDeleteButton}
            disabled={props.busy}
            title={props.t('provider.deleteAccount')}
            type="button"
            onClick={() => setConfirmingDelete(true)}
          >
            <Trash2 aria-hidden="true" />
          </button>
        </div>
      </header>

      {actionError ? <p role="alert" className={styles.warning}>{actionError}</p> : null}

      <div className={styles.detailColumns}>
        <div className={styles.detailModelsPane}>
          {!fake ? (
            <div className={styles.modelControlsBlock}>
              <div className={styles.modelSearchBar}>
                <button
                  type="button"
                  className={styles.fetchModelsButton}
                  disabled={props.busy || modelCatalogState === 'loading'}
                  onClick={() => void loadModelCatalog(true)}
                  title="拉取远端模型列表并检测 API 延迟"
                >
                  {modelCatalogState === 'loading'
                    ? <Loader2 aria-hidden="true" size={14} className={styles.spinIcon} />
                    : <Cable aria-hidden="true" size={14} />}
                  <span>拉取模型列表</span>
                </button>
                <form className={styles.modelSearchForm} onSubmit={addModel}>
                  <SearchField
                    containerClassName={styles.modelSearchField}
                    clearLabel="清空搜索"
                    aria-label={props.t('provider.modelSearchPlaceholder')}
                    placeholder={props.t('provider.modelSearchPlaceholder')}
                    value={query}
                    onFocus={() => { if (modelCatalogState === 'idle') void loadModelCatalog() }}
                    onChange={event => setQuery(event.target.value)}
                    onClear={() => setQuery('')}
                  />
                  <button
                    type="submit"
                    className={styles.inlineTextAction}
                    disabled={props.busy || !query.trim() || props.models.some(profile => profile.providerModelId === query.trim())}
                    title={props.t('provider.modelAdd')}
                    aria-label={props.t('provider.modelAdd')}
                  >
                    <Plus aria-hidden="true" size={14} />
                  </button>
                </form>
              </div>

              {catalogSyncInfo ? (
                <div className={styles.syncStatusRow}>
                  {catalogSyncInfo.status === 'ok' ? (
                    <span className={styles.syncStatusOk}>
                      {catalogSyncInfo.newCount > 0
                        ? `已同步 ${catalogSyncInfo.count} 个模型 · ${catalogSyncInfo.ms} ms · 新增 ${catalogSyncInfo.newCount}`
                        : `已同步 ${catalogSyncInfo.count} 个模型 · ${catalogSyncInfo.ms} ms`}
                    </span>
                  ) : (
                    <span className={styles.syncStatusError} title={catalogSyncInfo.message}>
                      拉取失败：{catalogSyncInfo.message}
                    </span>
                  )}
                </div>
              ) : null}

              <ModelQuickFilters
                query={query}
                onSelectQuery={nextQuery => {
                  setQuery(nextQuery)
                  if (nextQuery && modelCatalogState === 'idle') {
                    void loadModelCatalog()
                  }
                }}
              />
            </div>
          ) : null}

          <section className={styles.modelsSection}>
            <h4>已启用模型 ({filteredEnabledModels.length})</h4>
            {filteredEnabledModels.length === 0 ? (
              <p className={styles.empty}>{normalizedQuery ? '没有匹配的已启用模型。' : props.t('provider.modelSearchPlaceholder')}</p>
            ) : (
              <div className={styles.enabledModels}>
                {filteredEnabledModels.map(profile => {
                  const isDefault = props.defaultModel?.providerProfileId === props.account.id && props.defaultModel?.modelId === profile.providerModelId
                  const missingFromRemote = !fake && modelCatalogState === 'loaded' && !fetchedModelSet.has(profile.providerModelId)
                  return (
                    <div key={profile.id} className={styles.modelRow}>
                      <ModelBrandIcon brand={resolveModelBrand(profile.providerModelId)} fallback={<Bot aria-hidden="true" className={styles.brandIconFallback} />} />
                      <span title={profile.providerModelId}>{profile.providerModelId}</span>
                      {missingFromRemote ? (
                        <span className={styles.modelMissingTag} title="当前 /v1/models 返回结果中不包含此模型，可能已下线或为手动别名。">
                          远端未列出
                        </span>
                      ) : null}
                      {props.onSetDefaultModel && !fake ? (
                        <button
                          type="button"
                          className={isDefault ? styles.defaultModelActive : styles.setDefaultButton}
                          disabled={props.busy || isDefault}
                          title={isDefault ? props.t('provider.isDefaultModel') : props.t('provider.setAsDefault')}
                          onClick={() => {
                            void props.onSetDefaultModel!({ providerProfileId: props.account.id, modelId: profile.providerModelId })
                              .then(() => notify.success(props.t('provider.defaultModelUpdated')))
                              .catch(error => setActionError(error instanceof Error ? error.message : String(error)))
                          }}
                        >
                          <Star aria-hidden="true" size={13} />
                          <span>{isDefault ? props.t('provider.isDefaultModel') : props.t('provider.setAsDefault')}</span>
                        </button>
                      ) : null}
                      {props.onUpdateTokenMultiplier ? (
                        <label className={styles.multiplierField} title={props.t('tokens.modelMultiplierHelp')}>
                          <span>×</span>
                          <input
                            key={`${profile.id}:${profile.version}`}
                            aria-label={props.t('tokens.modelMultiplierLabel', { name: profile.providerModelId })}
                            type="number"
                            min="0.01"
                            step="0.05"
                            defaultValue={profile.tokenMultiplier ?? 1}
                            disabled={props.busy}
                            onBlur={event => {
                              const value = event.currentTarget.valueAsNumber
                              if (!Number.isFinite(value) || value <= 0) {
                                setActionError(props.t('tokens.multiplierPositive'))
                                return
                              }
                              if (value !== (profile.tokenMultiplier ?? 1)) {
                                void props.onUpdateTokenMultiplier!(profile.id, value)
                                  .catch(error => setActionError(String(error)))
                              }
                            }}
                          />
                        </label>
                      ) : null}
                      {!fake && props.onUpdateModelConfig ? (
                        <IconButton
                          size="small"
                          disabled={props.busy}
                          title="配置模型根参数（Temperature / 思考强度 / 缓存 / 透传）"
                          aria-label={`配置模型根参数 ${profile.providerModelId}`}
                          onClick={() => setConfiguringModelId(profile.id)}
                        >
                          <SlidersHorizontal aria-hidden="true" />
                        </IconButton>
                      ) : null}
                      {!fake ? (
                        <IconButton
                          size="small"
                          variant="danger"
                          disabled={props.busy}
                          aria-label={props.t('provider.modelDelete')}
                          onClick={() => {
                            void props.onDeleteModel(profile.id)
                              .then(() => notify.success(props.t('notify.success.deleted')))
                              .catch(error => setActionError(`${props.t('notify.provider.modelDeleteFailed')} · ${error instanceof Error ? error.message : String(error)}`))
                          }}
                        >
                          <Trash2 aria-hidden="true" />
                        </IconButton>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            )}
          </section>

          {!fake && (modelCatalogState !== 'idle' || availableModels.length > 0) ? (
            <section className={styles.availableModelsSection}>
              <h4>可用模型 {availableModels.length > 0 ? `(${availableModels.length})` : ''}</h4>
              {modelCatalogState === 'loading' ? (
                <p className={styles.modelCatalogStatus}>{props.t('provider.modelsLoading')}</p>
              ) : modelCatalogState === 'error' ? (
                <p className={styles.modelCatalogStatus}>{props.t('provider.modelsLoadFailed')}</p>
              ) : availableModels.length === 0 ? (
                <p className={styles.modelCatalogStatus}>{props.t('provider.modelsNoMatches')}</p>
              ) : (
                <div ref={availableScrollRef} className={styles.availableModelsViewport}>
                  <div
                    className={styles.availableModelsVirtualInner}
                    style={{ height: `${availableVirtualizer.getTotalSize()}px` }}
                  >
                    {availableVirtualizer.getVirtualItems().map(virtualRow => {
                      const modelId = availableModels[virtualRow.index]
                      if (!modelId) return null
                      const pending = pendingModelIds.has(modelId)
                      const isNew = newModelIds.has(modelId)
                      return (
                        <button
                          key={modelId}
                          type="button"
                          className={styles.availableModelVirtual}
                          style={{ transform: `translateY(${virtualRow.start}px)` }}
                          disabled={props.busy || pending}
                          onClick={() => void enableModel(modelId)}
                        >
                          <ModelBrandIcon brand={resolveModelBrand(modelId)} fallback={<Bot aria-hidden="true" className={styles.brandIconFallback} />} />
                          <span>{modelId}</span>
                          {isNew ? <span className={styles.modelNewTag}>新</span> : null}
                          <Plus aria-hidden="true" size={14} />
                        </button>
                      )
                    })}
                  </div>
                </div>
              )}
            </section>
          ) : null}
        </div>

        <aside className={styles.detailSideColumn}>
          <section className={styles.sideSection}>
            <h4>连接配置</h4>
            {fake ? (
              <p className={styles.empty}>{props.t('provider.fakeAccountHint')}</p>
            ) : (
              <form autoComplete="off" className={`${styles.connectionForm} loom-underlined-fields`} onSubmit={saveConnection}>
                <label>
                  <span>{props.t('provider.name')}</span>
                  <input
                    autoComplete="off"
                    name={`loom-provider-name-${props.account.id}`}
                    required
                    value={displayNameDraft}
                    onChange={event => setDisplayNameDraft(event.target.value)}
                  />
                </label>
                <label>
                  <span>{props.t('provider.baseUrl')}</span>
                  <div className={styles.connectionInputRow}>
                    <input
                      autoComplete="off"
                      name={`loom-provider-base-url-${props.account.id}`}
                      required
                      value={baseUrlDraft}
                      onChange={event => setBaseUrlDraft(event.target.value)}
                      onBlur={() => setBaseUrlDraft(current => normalizeOpenAICompatibleBaseUrl(current))}
                    />
                    <IconButton size="small" disabled={!baseUrl} aria-label={copied ? props.t('provider.baseUrlCopied') : props.t('provider.copyBaseUrl')} onClick={() => void copyBaseUrl()}>
                      <Copy aria-hidden="true" />
                    </IconButton>
                  </div>
                  {chatEndpoint && baseUrlDraft.trim() ? (
                    <small className={endpointWarning ? styles.warning : styles.hint}>
                      {endpointWarning
                        ? props.t('provider.baseUrlEndpointWarning')
                        : props.t('provider.chatEndpointPreview', { endpoint: chatEndpoint })}
                    </small>
                  ) : null}
                </label>
                <button
                  className={styles.saveConnectionButton}
                  disabled={props.busy || !displayNameDraft.trim() || !baseUrlDraft.trim()}
                  type="submit"
                >
                  {props.t('provider.saveConnection')}
                </button>
              </form>
            )}
          </section>

          {!fake ? (
            <section className={styles.sideSection}>
              <h4>API 密钥</h4>
              {editingKey ? (
                <form autoComplete="off" className={`${styles.credentialEditForm} loom-underlined-fields`} onSubmit={saveCredential}>
                  <div className={styles.secretInputRow}>
                    <input
                      autoFocus
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="off"
                      spellCheck={false}
                      data-1p-ignore="true"
                      data-lpignore="true"
                      name={`loom-provider-key-edit-${props.account.id}`}
                      placeholder={props.account.credential.configured ? '输入新的 API Key' : '输入 API Key'}
                      type="text"
                      className={revealKey ? undefined : styles.secretMaskedInput}
                      value={apiKeyDraft}
                      disabled={props.busy || keyBusy}
                      onChange={event => setApiKeyDraft(event.target.value)}
                    />
                    <button
                      type="button"
                      className={styles.secretRevealButton}
                      aria-label={revealKey ? '隐藏输入' : '显示输入'}
                      title={revealKey ? '隐藏输入' : '显示输入'}
                      onClick={() => setRevealKey(current => !current)}
                    >
                      {revealKey ? <EyeOff aria-hidden="true" size={14} /> : <Eye aria-hidden="true" size={14} />}
                    </button>
                  </div>
                  <div className={styles.credentialActions}>
                    <button
                      type="submit"
                      className={styles.credentialActionPrimary}
                      disabled={props.busy || keyBusy || !apiKeyDraft.trim()}
                    >
                      保存密钥
                    </button>
                    <button
                      type="button"
                      className={styles.credentialAction}
                      disabled={keyBusy}
                      onClick={() => {
                        setEditingKey(false)
                        setRevealKey(false)
                        setApiKeyDraft('')
                      }}
                    >
                      取消
                    </button>
                  </div>
                </form>
              ) : (
                <div className={styles.credentialBlock}>
                  <div className={styles.credentialStatusRow}>
                    <span className={props.account.credential.configured ? styles.credentialConfigured : styles.credentialMissing}>
                      {props.account.credential.configured ? '已配置' : '未配置'}
                    </span>
                    {props.account.credential.configured && props.account.credential.hint ? (
                      <code className={styles.credentialHintCode}>{props.account.credential.hint}</code>
                    ) : null}
                  </div>
                  {props.account.credential.configured && formatCredentialDate(props.account.credential.updatedAt) ? (
                    <span className={styles.credentialMetaDate}>
                      更新于 {formatCredentialDate(props.account.credential.updatedAt)} · 存储于系统钥匙串
                    </span>
                  ) : props.account.credential.configured ? (
                    <span className={styles.credentialMetaDate}>已存储于系统钥匙串，不会回显明文</span>
                  ) : (
                    <span className={styles.credentialMetaDate}>本地免密端点可留空</span>
                  )}
                  <div className={styles.credentialActions}>
                    {confirmingClearKey ? (
                      <>
                        <button
                          type="button"
                          className={styles.credentialActionDanger}
                          disabled={props.busy || keyBusy}
                          onClick={() => void clearCredential()}
                        >
                          确认清除
                        </button>
                        <button
                          type="button"
                          className={styles.credentialAction}
                          disabled={keyBusy}
                          onClick={() => setConfirmingClearKey(false)}
                        >
                          取消
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          type="button"
                          className={styles.credentialActionPrimary}
                          disabled={props.busy || keyBusy}
                          onClick={() => {
                            setConfirmingClearKey(false)
                            setApiKeyDraft('')
                            setRevealKey(false)
                            setEditingKey(true)
                          }}
                        >
                          {props.account.credential.configured ? '更换密钥' : '设置密钥'}
                        </button>
                        {props.account.credential.configured && props.onClearCredential ? (
                          <button
                            type="button"
                            className={styles.credentialActionDanger}
                            disabled={props.busy || keyBusy}
                            onClick={() => setConfirmingClearKey(true)}
                          >
                            清除
                          </button>
                        ) : null}
                      </>
                    )}
                  </div>
                </div>
              )}
            </section>
          ) : null}

          <section className={styles.sideSection}>
            <h4>使用情况</h4>
            <div className={styles.usageGroup}>
              <span className={styles.usageSubheading}>
                关联预设 ({boundPresets.length})
              </span>
              {boundPresets.length === 0 ? (
                <p className={styles.empty}>当前没有预设直接绑定此提供商的模型。</p>
              ) : (
                <div className={styles.usageList}>
                  {boundPresets.map(preset => (
                    props.onOpenPreset ? (
                      <button
                        key={preset.id}
                        type="button"
                        className={styles.usagePresetButton}
                        onClick={() => props.onOpenPreset!(preset.id)}
                      >
                        <span className={styles.usagePrimary}>{preset.rootNode.label}</span>
                        {preset.model?.modelId ? <span className={styles.usageSecondary}>{preset.model.modelId}</span> : null}
                      </button>
                    ) : (
                      <div key={preset.id} className={styles.usageRow}>
                        <span className={styles.usagePrimary}>{preset.rootNode.label}</span>
                        {preset.model?.modelId ? <span className={styles.usageSecondary}>{preset.model.modelId}</span> : null}
                      </div>
                    )
                  ))}
                </div>
              )}
            </div>

            {attachedCapabilities.length > 0 ? (
              <div className={styles.usageGroup}>
                <span className={styles.usageSubheading}>
                  挂载的扩展能力 ({attachedCapabilities.length})
                </span>
                <div className={styles.usageList}>
                  {attachedCapabilities.map(cap => (
                    <div key={cap.id} className={styles.usageRow}>
                      <span className={styles.usagePrimary}>{cap.displayName}</span>
                      <span className={styles.usageSecondary}>{cap.capabilityId}</span>
                    </div>
                  ))}
                </div>
              </div>
            ) : null}
          </section>
        </aside>
      </div>

      <Dialog
        open={confirmingDelete}
        title={props.t('provider.deleteAccount')}
        description={props.t('provider.confirmDeleteAccount', { name: props.account.displayName })}
        dismissible={!deleteBusy}
        closeOnBackdrop={false}
        closeLabel={props.t('agentTasks.close')}
        onClose={() => setConfirmingDelete(false)}
        actions={
          <>
            <Button disabled={deleteBusy} onClick={() => setConfirmingDelete(false)}>{props.t('provider.cancelDelete')}</Button>
            <Button disabled={deleteBusy || props.busy} variant="danger" onClick={() => { void confirmDelete() }}>{props.t('provider.deleteAccount')}</Button>
          </>
        }
      >
        {actionError ? <p role="alert">{props.t('notify.provider.accountDeleteFailed')} · {actionError}</p> : null}
      </Dialog>
      {props.onUpdateModelConfig ? (
        <ModelConfigDialog
          open={Boolean(configuringModelId)}
          profile={props.models.find(m => m.id === configuringModelId)}
          busy={props.busy}
          onClose={() => setConfiguringModelId(undefined)}
          onSave={async (id, config) => {
            await props.onUpdateModelConfig!(id, config)
            notify.success(props.t('notify.success.saved'))
          }}
        />
      ) : null}
    </div>
  )
}
