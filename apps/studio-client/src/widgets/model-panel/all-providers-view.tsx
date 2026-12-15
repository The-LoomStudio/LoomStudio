import { Bot, Cable, ChevronRight, Layers, Loader2, Plus, Server, Star, Wrench } from 'lucide-react'
import { useState } from 'react'
import { SearchField } from '@loom-studio/ui'
import type { ModelProfile, ProviderAccount } from '../../entities/index.js'
import { diffAndSaveCatalogSnapshot } from '../../features/provider-settings/model/catalog-snapshot.js'
import { resolveModelBrand, resolveProviderBrand } from '../../features/provider-settings/model/model-brand.js'
import { ModelBrandIcon } from '../../features/provider-settings/ui/model-brand-icon.js'
import { ModelQuickFilters } from '../../features/provider-settings/ui/model-quick-filters.js'
import type { Translator } from '../../shared/i18n/index.js'
import { notify } from '../../shared/notifications/index.js'
import { useProviderConnectionStatus } from '../../shared/notifications/provider-connection-store.js'
import styles from './model-panel.module.scss'

type AccountCatalogState = {
  loading?: boolean
  models?: string[]
  newIds?: Set<string>
  ms?: number
  error?: string
}

export function AllProvidersModelsView(props: {
  accounts: ProviderAccount[]
  busy: boolean
  defaultModel?: { providerProfileId: string; modelId: string } | null
  modelProfiles: ModelProfile[]
  onCreateModel(providerAccountId: string, providerModelId: string): Promise<void>
  onListModels(providerAccountId: string): Promise<string[]>
  onSelectAccount(accountId: string): void
  onSetDefaultModel?(model: { providerProfileId: string; modelId: string } | null): Promise<void>
  t: Translator
}) {
  const [query, setQuery] = useState('')
  const [catalogs, setCatalogs] = useState<Record<string, AccountCatalogState>>({})
  const [pendingKeys, setPendingKeys] = useState<Set<string>>(() => new Set())

  const normalizedQuery = query.trim().toLowerCase()

  async function pullAccountModels(accountId: string) {
    if (catalogs[accountId]?.loading) return
    setCatalogs(prev => ({ ...prev, [accountId]: { ...prev[accountId], loading: true, error: undefined } }))
    const startedAt = performance.now()
    try {
      const models = await props.onListModels(accountId)
      const ms = Math.max(1, Math.round(performance.now() - startedAt))
      const { newIds } = diffAndSaveCatalogSnapshot(accountId, models)
      useProviderConnectionStatus.getState().clearError()
      setCatalogs(prev => ({ ...prev, [accountId]: { loading: false, models, newIds, ms } }))
    } catch (error) {
      notify.providerError(error, props.t)
      const message = error instanceof Error ? error.message : String(error)
      setCatalogs(prev => ({ ...prev, [accountId]: { ...prev[accountId], loading: false, error: message } }))
    }
  }

  async function enableFromAll(accountId: string, modelId: string) {
    const key = `${accountId}:${modelId}`
    if (pendingKeys.has(key)) return
    setPendingKeys(prev => new Set(prev).add(key))
    try {
      await props.onCreateModel(accountId, modelId)
      notify.success(props.t('notify.success.created'))
    } catch (error) {
      notify.providerError(error, props.t)
    } finally {
      setPendingKeys(prev => {
        const next = new Set(prev)
        next.delete(key)
        return next
      })
    }
  }

  const sections = props.accounts.map(account => {
    const baseUrl = typeof account.config.baseUrl === 'string' ? account.config.baseUrl : ''
    const brand = resolveProviderBrand(account.displayName, baseUrl, account.providerExtensionId)
    const fake = account.providerExtensionId === 'official.fake'
    const enabled = props.modelProfiles.filter(profile => profile.providerAccountId === account.id)
    const enabledSet = new Set(enabled.map(profile => profile.providerModelId))
    const state = catalogs[account.id]
    const accountMatches = normalizedQuery ? account.displayName.toLowerCase().includes(normalizedQuery) : false

    const matchedEnabled = normalizedQuery && !accountMatches
      ? enabled.filter(profile => profile.providerModelId.toLowerCase().includes(normalizedQuery))
      : enabled

    const remoteAvailable = (state?.models ?? []).filter(id => !enabledSet.has(id))
    const matchedAvailable = normalizedQuery && !accountMatches
      ? remoteAvailable.filter(id => id.toLowerCase().includes(normalizedQuery))
      : remoteAvailable

    const sortedAvailable = state?.newIds?.size
      ? [
        ...matchedAvailable.filter(id => state.newIds!.has(id)),
        ...matchedAvailable.filter(id => !state.newIds!.has(id)),
      ]
      : matchedAvailable

    return {
      account,
      brand,
      fake,
      state,
      matchedEnabled,
      sortedAvailable,
    }
  })

  const visibleSections = normalizedQuery
    ? sections.filter(s => s.matchedEnabled.length > 0 || s.sortedAvailable.length > 0 || s.account.displayName.toLowerCase().includes(normalizedQuery))
    : sections

  return (
    <div className={styles.allProvidersView}>
      <header className={styles.detailHeader}>
        <div className={styles.detailTitleGroup}>
          <Layers aria-hidden="true" className={styles.brandIconFallback} />
          <h2>全部提供商</h2>
        </div>
      </header>

      <div className={styles.modelControlsBlock}>
        <div className={styles.modelSearchBar}>
          <div className={styles.modelSearchForm}>
            <SearchField
              containerClassName={styles.modelSearchField}
              clearLabel="清空搜索"
              aria-label="跨提供商搜索模型或提供商名称"
              placeholder="跨提供商搜索模型或提供商名称"
              value={query}
              onChange={event => setQuery(event.target.value)}
              onClear={() => setQuery('')}
            />
          </div>
        </div>
        <ModelQuickFilters
          query={query}
          onSelectQuery={nextQuery => {
            setQuery(nextQuery)
            if (nextQuery) {
              for (const account of props.accounts) {
                if (account.providerExtensionId === 'official.fake') continue
                const state = catalogs[account.id]
                if (!state?.models && !state?.loading && !state?.error) {
                  void pullAccountModels(account.id)
                }
              }
            }
          }}
        />
      </div>

      <div className={styles.allProvidersList}>
        {visibleSections.length === 0 ? (
          <p className={styles.empty}>没有匹配的提供商或模型。</p>
        ) : visibleSections.map(section => {
          const { account, brand, fake, state, matchedEnabled, sortedAvailable } = section
          const previewAvailable = sortedAvailable.slice(0, 60)
          const hiddenCount = sortedAvailable.length - previewAvailable.length
          return (
            <section key={account.id} className={styles.allProviderGroup}>
              <div className={styles.allProviderGroupHeader}>
                <button
                  type="button"
                  className={styles.allProviderTitleButton}
                  onClick={() => props.onSelectAccount(account.id)}
                >
                  {fake ? (
                    <Wrench aria-hidden="true" className={styles.brandIconFallback} />
                  ) : (
                    <ModelBrandIcon brand={brand} fallback={<Server aria-hidden="true" className={styles.brandIconFallback} />} />
                  )}
                  <span>{account.displayName}</span>
                  <ChevronRight aria-hidden="true" size={14} className={styles.allProviderChevron} />
                </button>
                <div className={styles.allProviderMeta}>
                  {state?.ms !== undefined && !state.error ? (
                    <span className={styles.syncStatusOk}>
                      {state.models?.length ?? 0} 个模型 · {state.ms} ms
                    </span>
                  ) : state?.error ? (
                    <span className={styles.syncStatusError} title={state.error}>拉取失败</span>
                  ) : null}
                  {!fake ? (
                    <button
                      type="button"
                      className={styles.inlineTextAction}
                      disabled={props.busy || state?.loading}
                      onClick={() => void pullAccountModels(account.id)}
                    >
                      {state?.loading
                        ? <Loader2 aria-hidden="true" size={13} className={styles.spinIcon} />
                        : <Cable aria-hidden="true" size={13} />}
                      <span>拉取列表</span>
                    </button>
                  ) : null}
                </div>
              </div>

              {matchedEnabled.length === 0 && previewAvailable.length === 0 ? (
                <p className={styles.empty}>暂无已启用模型</p>
              ) : (
                <div className={styles.enabledModels}>
                  {matchedEnabled.map(profile => {
                    const isDefault = props.defaultModel?.providerProfileId === account.id && props.defaultModel?.modelId === profile.providerModelId
                    return (
                      <div key={profile.id} className={styles.modelRow}>
                        <ModelBrandIcon brand={resolveModelBrand(profile.providerModelId)} fallback={<Bot aria-hidden="true" className={styles.brandIconFallback} />} />
                        <span title={profile.providerModelId}>{profile.providerModelId}</span>
                        {props.onSetDefaultModel && !fake ? (
                          <button
                            type="button"
                            className={isDefault ? styles.defaultModelActive : styles.setDefaultButton}
                            disabled={props.busy || isDefault}
                            onClick={() => {
                              void props.onSetDefaultModel!({ providerProfileId: account.id, modelId: profile.providerModelId })
                                .then(() => notify.success(props.t('provider.defaultModelUpdated')))
                            }}
                          >
                            <Star aria-hidden="true" size={13} />
                            <span>{isDefault ? '默认模型' : '设为默认'}</span>
                          </button>
                        ) : null}
                      </div>
                    )
                  })}
                  {previewAvailable.map(modelId => {
                    const pending = pendingKeys.has(`${account.id}:${modelId}`)
                    const isNew = state?.newIds?.has(modelId)
                    return (
                      <button
                        key={modelId}
                        type="button"
                        className={styles.availableModel}
                        disabled={props.busy || pending}
                        onClick={() => void enableFromAll(account.id, modelId)}
                      >
                        <ModelBrandIcon brand={resolveModelBrand(modelId)} fallback={<Bot aria-hidden="true" className={styles.brandIconFallback} />} />
                        <span>{modelId}</span>
                        {isNew ? <span className={styles.modelNewTag}>新</span> : null}
                        <Plus aria-hidden="true" size={14} />
                      </button>
                    )
                  })}
                  {hiddenCount > 0 ? (
                    <button
                      type="button"
                      className={styles.inlineTextAction}
                      onClick={() => props.onSelectAccount(account.id)}
                    >
                      还有 {hiddenCount} 个可用模型，进入 {account.displayName} 查看全部
                    </button>
                  ) : null}
                </div>
              )}
            </section>
          )
        })}
      </div>
    </div>
  )
}
