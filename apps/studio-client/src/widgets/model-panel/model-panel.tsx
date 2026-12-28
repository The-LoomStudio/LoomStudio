import { Eye, EyeOff, Layers, Plus, Server, Star, Wrench, X } from 'lucide-react'
import { useEffect, useState, type FormEvent } from 'react'
import { TextInput, Tabs } from '@loom-studio/ui'
import type { AgentPreset, AiCapabilityProfile, ModelGenerationConfig, ModelProfile, ProviderAccount } from '../../entities/index.js'
import { officialChatProviderIds } from '../../features/provider-settings/model/chat-provider.js'
import { resolveProviderBrand } from '../../features/provider-settings/model/model-brand.js'
import { PROVIDER_TEMPLATES } from '../../features/provider-settings/model/provider-templates.js'
import {
  isLikelyProviderEndpoint,
  normalizeOpenAICompatibleBaseUrl,
  readChatCompletionsEndpoint,
} from '../../features/provider-settings/model/provider-base-url.js'
import { ModelBrandIcon } from '../../features/provider-settings/ui/model-brand-icon.js'
import type { StudioApi } from '../../shared/api/studio-api.js'
import type { Translator } from '../../shared/i18n/index.js'
import { notify } from '../../shared/notifications/index.js'
import { MasterDetailWorkbench } from '../../shared/ui/master-detail-workbench/master-detail-workbench.js'
import { AllProvidersModelsView } from './all-providers-view.js'
import { ExtensionConnectionsPane } from './extension-connections-pane.js'
import { ProviderAccountDetail } from './provider-account-list.js'
import styles from './model-panel.module.scss'

type ProviderAccountDraft = {
  apiKey: string
  baseUrl: string
  displayName: string
  providerExtensionId?: string
  authMode?: 'static' | 'none'
}

export type DefaultModelSelection = {
  providerProfileId: string
  modelId: string
}

export type ModelPanelProps = {
  selectedProviderId?: string
  defaultModel?: DefaultModelSelection | null
  agentPresets?: AgentPreset[]
  aiCapabilityProfiles?: AiCapabilityProfile[]
  onOpenPreset?(presetId: string): void
  onSetDefaultModel?(model: DefaultModelSelection | null): Promise<void>
  onUpdateTokenMultiplier?(modelProfileId: string, multiplier: number): Promise<void>
  onUpdateModelConfig?(modelProfileId: string, config: ModelGenerationConfig): Promise<void>
  busy: boolean
  providerAccountDraft: ProviderAccountDraft
  modelProfiles: ModelProfile[]
  onChangeProviderAccountDraft(value: ProviderAccountDraft): void
  onCreateModelProfile(providerAccountId: string, providerModelId: string): Promise<void>
  onCreateProviderAccount(event: FormEvent): Promise<void>
  onDeleteModelProfile(id: string): Promise<void>
  onDeleteProviderAccount(id: string): Promise<void>
  onListProviderModels(providerAccountId: string): Promise<string[]>
  onUpdateProviderConnection(providerAccountId: string, connection: { displayName: string; baseUrl: string; apiKey?: string }): Promise<boolean>
  onReplaceProviderCredential?(providerAccountId: string, apiKey: string): Promise<boolean>
  onClearProviderCredential?(providerAccountId: string): Promise<boolean>
  providerAccounts: ProviderAccount[]
  connectionsApi?: StudioApi['extensionConnections']
  t: Translator
}

type ModelPanelTab = 'models' | 'connections'

const ALL_PROVIDERS_ID = '__all__'

export function ModelPanel(props: ModelPanelProps) {
  const [activeTab, setActiveTab] = useState<ModelPanelTab>('models')
  const [createError, setCreateError] = useState<string>()
  const [addingAccount, setAddingAccount] = useState(false)
  const [revealCreateKey, setRevealCreateKey] = useState(false)
  const [mobilePane, setMobilePane] = useState<'master' | 'detail'>('master')
  const chatProviderAccounts = props.providerAccounts.filter(account => officialChatProviderIds.has(account.providerExtensionId))
  const [selectedId, setSelectedId] = useState<string | undefined>(() => props.selectedProviderId ?? chatProviderAccounts[0]?.id)

  useEffect(() => {
    if (props.selectedProviderId && chatProviderAccounts.some(a => a.id === props.selectedProviderId)) {
      setSelectedId(props.selectedProviderId)
      setAddingAccount(false)
      setMobilePane('detail')
    }
  }, [props.selectedProviderId, chatProviderAccounts])

  useEffect(() => {
    if (addingAccount) return
    if (selectedId === ALL_PROVIDERS_ID && chatProviderAccounts.length > 0) return
    if (selectedId && chatProviderAccounts.some(a => a.id === selectedId)) return
    if (chatProviderAccounts.length > 0) {
      setSelectedId(chatProviderAccounts[0]?.id)
    } else {
      setSelectedId(undefined)
    }
  }, [addingAccount, chatProviderAccounts, selectedId])

  const showCreateView = addingAccount || chatProviderAccounts.length === 0
  const showAllView = !showCreateView && selectedId === ALL_PROVIDERS_ID
  const selectedAccount = !showCreateView && !showAllView
    ? chatProviderAccounts.find(account => account.id === selectedId) ?? chatProviderAccounts[0]
    : undefined

  const chatEndpoint = readChatCompletionsEndpoint(props.providerAccountDraft.baseUrl)
  const endpointWarning = isLikelyProviderEndpoint(props.providerAccountDraft.baseUrl)

  const tabs = [
    { id: 'models' as const, label: props.t('provider.tabModels') },
    { id: 'connections' as const, label: props.t('provider.tabConnections') },
  ]

  const totalEnabledCount = props.modelProfiles.filter(profile =>
    chatProviderAccounts.some(account => account.id === profile.providerAccountId),
  ).length

  const selectableDefaultModels = props.modelProfiles.filter(profile => {
    const account = chatProviderAccounts.find(item => item.id === profile.providerAccountId)
    return account && account.providerExtensionId !== 'official.fake'
  })
  const defaultModelValue = props.defaultModel
    ? `${props.defaultModel.providerProfileId}::${props.defaultModel.modelId}`
    : ''

  const subTabsBar = (
    <div className={styles.masterTabsRow}>
      <Tabs<ModelPanelTab>
        activeId={activeTab}
        ariaLabel={props.t('provider.tabsAria')}
        items={tabs}
        onChange={setActiveTab}
      />
    </div>
  )

  return (
    <aside className={styles.modelPanel} data-loom-component="model-panel">
      <div className={styles.tabBody}>
        {activeTab === 'models' ? (
          <MasterDetailWorkbench
            t={props.t}
            navigationScope="local"
            masterWidth="minmax(220px, 260px)"
            mobilePane={mobilePane}
            onMobilePaneChange={setMobilePane}
            hasSelection={Boolean(selectedAccount) || showAllView || showCreateView}
            master={(
              <div className={styles.masterPane}>
                {subTabsBar}
                <header className={styles.masterHeader}>
                  <div className={styles.sectionHeaderTitle}>
                    <h2>{props.t('provider.title')}</h2>
                    <span>{chatProviderAccounts.length}</span>
                  </div>
                  <button
                    type="button"
                    className={styles.inlineTextAction}
                    disabled={props.busy}
                    onClick={() => {
                      setCreateError(undefined)
                      setAddingAccount(true)
                      setMobilePane('detail')
                    }}
                  >
                    <Plus aria-hidden="true" size={14} />
                    <span>{props.t('provider.addAccount')}</span>
                  </button>
                </header>
                {props.selectedProviderId && !props.busy && !chatProviderAccounts.some(account => account.id === props.selectedProviderId) ? (
                  <p role="status" className={styles.masterNotice}>{props.t('observation.providerTargetUnavailable')}</p>
                ) : null}
                <div className={styles.masterList} role="listbox" aria-label={props.t('provider.title')}>
                  {chatProviderAccounts.length > 0 ? (
                    <>
                      <button
                        type="button"
                        role="option"
                        aria-selected={showAllView}
                        className={showAllView ? styles.masterItemActive : styles.masterItem}
                        onClick={() => {
                          setAddingAccount(false)
                          setSelectedId(ALL_PROVIDERS_ID)
                          setMobilePane('detail')
                        }}
                      >
                        <Layers aria-hidden="true" className={styles.brandIconFallback} />
                        <span className={styles.masterItemName}>全部提供商</span>
                        <span className={styles.masterItemCount}>{totalEnabledCount}</span>
                      </button>
                      <div className={styles.masterDivider} />
                    </>
                  ) : null}
                  {chatProviderAccounts.length === 0 ? (
                    <p className={styles.empty}>{props.t('provider.noProviderAccounts')}</p>
                  ) : chatProviderAccounts.map(account => {
                    const baseUrl = typeof account.config.baseUrl === 'string' ? account.config.baseUrl : ''
                    const brand = resolveProviderBrand(account.displayName, baseUrl, account.providerExtensionId)
                    const fake = account.providerExtensionId === 'official.fake'
                    const count = props.modelProfiles.filter(profile => profile.providerAccountId === account.id).length
                    const hasDefault = props.defaultModel?.providerProfileId === account.id
                    const active = !showCreateView && !showAllView && selectedAccount?.id === account.id
                    return (
                      <button
                        key={account.id}
                        type="button"
                        role="option"
                        aria-selected={active}
                        className={active ? styles.masterItemActive : styles.masterItem}
                        onClick={() => {
                          setAddingAccount(false)
                          setSelectedId(account.id)
                          setMobilePane('detail')
                        }}
                      >
                        {fake ? (
                          <Wrench aria-hidden="true" className={styles.brandIconFallback} />
                        ) : (
                          <ModelBrandIcon brand={brand} fallback={<Server aria-hidden="true" className={styles.brandIconFallback} />} />
                        )}
                        <span className={styles.masterItemName}>{account.displayName}</span>
                        {hasDefault ? <Star aria-hidden="true" size={12} className={styles.masterDefaultStar} /> : null}
                        <span className={styles.masterItemCount}>{count}</span>
                      </button>
                    )
                  })}
                </div>
                {props.onSetDefaultModel ? (
                  <div className={styles.masterDefaultFooter}>
                    <label className={styles.masterDefaultLabel}>
                      <span className={styles.masterDefaultHeading}>
                        <Star aria-hidden="true" size={12} className={styles.masterDefaultStar} />
                        <span>{props.t('settings.defaultModel')}</span>
                      </span>
                      <select
                        className={styles.masterDefaultSelect}
                        disabled={props.busy || selectableDefaultModels.length === 0}
                        value={defaultModelValue}
                        onChange={event => {
                          const raw = event.target.value
                          if (!raw) {
                            void props.onSetDefaultModel!(null)
                            return
                          }
                          const sep = raw.indexOf('::')
                          if (sep <= 0) return
                          const providerProfileId = raw.slice(0, sep)
                          const modelId = raw.slice(sep + 2)
                          void props.onSetDefaultModel!({ providerProfileId, modelId })
                            .then(() => notify.success(props.t('provider.defaultModelUpdated')))
                        }}
                      >
                        <option value="">{props.t('settings.defaultModelNone')}</option>
                        {selectableDefaultModels.map(profile => {
                          const acc = chatProviderAccounts.find(item => item.id === profile.providerAccountId)
                          const val = `${profile.providerAccountId}::${profile.providerModelId}`
                          return (
                            <option key={profile.id} value={val}>
                              {acc ? `${acc.displayName} · ${profile.providerModelId}` : profile.providerModelId}
                            </option>
                          )
                        })}
                      </select>
                    </label>
                  </div>
                ) : null}
              </div>
            )}
          >
            <div className={styles.detailPane}>
              {showCreateView ? (
                <div className={styles.createPane}>
                  <header className={styles.detailHeader}>
                    <h2>{props.t('provider.addAccount')}</h2>
                    {chatProviderAccounts.length > 0 ? (
                      <button
                        type="button"
                        className={styles.inlineTextAction}
                        onClick={() => setAddingAccount(false)}
                        aria-label={props.t('provider.closeAddAccount')}
                      >
                        <X aria-hidden="true" size={14} />
                        <span>{props.t('provider.closeAddAccount')}</span>
                      </button>
                    ) : null}
                  </header>
                  <div className={styles.templateRow} aria-label={props.t('provider.quickTemplates')}>
                    {PROVIDER_TEMPLATES.map(tpl => (
                      <button
                        key={tpl.id}
                        type="button"
                        className={styles.templateButton}
                        disabled={props.busy}
                        onClick={() => {
                          setCreateError(undefined)
                          props.onChangeProviderAccountDraft({
                            ...props.providerAccountDraft,
                            displayName: tpl.displayName,
                            baseUrl: tpl.baseUrl,
                            providerExtensionId: tpl.providerExtensionId,
                            authMode: tpl.apiKeyOptional ? 'none' : 'static',
                          })
                        }}
                      >
                        {tpl.displayName}
                      </button>
                    ))}
                  </div>
                  <form autoComplete="off" className={`${styles.createAccountForm} loom-underlined-fields`} onSubmit={event => {
                    setCreateError(undefined)
                    void props.onCreateProviderAccount(event)
                      .then(() => setAddingAccount(false))
                      .catch(error => setCreateError(error instanceof Error ? error.message : String(error)))
                  }}>
                    <label>
                      <span>{props.t('provider.name')}</span>
                      <TextInput
                        autoComplete="off"
                        name="loom-provider-display-name"
                        disabled={props.busy}
                        required
                        placeholder={props.t('provider.namePlaceholder')}
                        value={props.providerAccountDraft.displayName}
                        onChange={event => props.onChangeProviderAccountDraft({ ...props.providerAccountDraft, displayName: event.target.value })}
                      />
                    </label>
                    <label>
                      <span>{props.t('provider.baseUrl')}</span>
                      <TextInput
                        autoComplete="off"
                        name="loom-provider-base-url"
                        disabled={props.busy}
                        placeholder={props.t('provider.baseUrlPlaceholder')}
                        required
                        value={props.providerAccountDraft.baseUrl}
                        onChange={event => props.onChangeProviderAccountDraft({ ...props.providerAccountDraft, baseUrl: event.target.value })}
                        onBlur={() => props.onChangeProviderAccountDraft({
                          ...props.providerAccountDraft,
                          baseUrl: normalizeOpenAICompatibleBaseUrl(props.providerAccountDraft.baseUrl),
                        })}
                      />
                      {chatEndpoint && props.providerAccountDraft.baseUrl.trim() ? (
                        <small className={endpointWarning ? styles.warning : styles.hint}>
                          {endpointWarning
                            ? props.t('provider.baseUrlEndpointWarning')
                            : props.t('provider.chatEndpointPreview', { endpoint: chatEndpoint })}
                        </small>
                      ) : null}
                    </label>
                    <label>
                      <span>{props.t('provider.apiKey')}</span>
                      <div className={styles.secretInputRow}>
                        <input
                          autoComplete="off"
                          autoCorrect="off"
                          autoCapitalize="off"
                          spellCheck={false}
                          data-1p-ignore="true"
                          data-lpignore="true"
                          name="loom-provider-api-key-entry"
                          disabled={props.busy}
                          placeholder={props.t('provider.apiKeyPlaceholder')}
                          type="text"
                          className={revealCreateKey ? undefined : styles.secretMaskedInput}
                          value={props.providerAccountDraft.apiKey}
                          onChange={event => props.onChangeProviderAccountDraft({ ...props.providerAccountDraft, apiKey: event.target.value })}
                        />
                        <button
                          type="button"
                          className={styles.secretRevealButton}
                          aria-label={revealCreateKey ? '隐藏输入' : '显示输入'}
                          title={revealCreateKey ? '隐藏输入' : '显示输入'}
                          onClick={() => setRevealCreateKey(current => !current)}
                        >
                          {revealCreateKey ? <EyeOff aria-hidden="true" size={14} /> : <Eye aria-hidden="true" size={14} />}
                        </button>
                      </div>
                    </label>
                    <button
                      disabled={props.busy || !props.providerAccountDraft.displayName.trim() || !props.providerAccountDraft.baseUrl.trim()}
                      type="submit"
                    >
                      {props.t('provider.createAccount')}
                    </button>
                    {createError ? <p role="alert">{createError}</p> : null}
                  </form>
                </div>
              ) : showAllView ? (
                <AllProvidersModelsView
                  accounts={chatProviderAccounts}
                  busy={props.busy}
                  defaultModel={props.defaultModel}
                  modelProfiles={props.modelProfiles}
                  onCreateModel={props.onCreateModelProfile}
                  onListModels={props.onListProviderModels}
                  onSelectAccount={accountId => {
                    setSelectedId(accountId)
                    setMobilePane('detail')
                  }}
                  onSetDefaultModel={props.onSetDefaultModel}
                  t={props.t}
                />
              ) : selectedAccount ? (
                <ProviderAccountDetail
                  key={selectedAccount.id}
                  account={selectedAccount}
                  agentPresets={props.agentPresets}
                  aiCapabilityProfiles={props.aiCapabilityProfiles}
                  busy={props.busy}
                  defaultModel={props.defaultModel}
                  models={props.modelProfiles.filter(profile => profile.providerAccountId === selectedAccount.id)}
                  onCreateModel={props.onCreateModelProfile}
                  onDelete={props.onDeleteProviderAccount}
                  onDeleteModel={props.onDeleteModelProfile}
                  onListModels={props.onListProviderModels}
                  onOpenPreset={props.onOpenPreset}
                  onSetDefaultModel={props.onSetDefaultModel}
                  onUpdateConnection={props.onUpdateProviderConnection}
                  onReplaceCredential={props.onReplaceProviderCredential}
                  onClearCredential={props.onClearProviderCredential}
                  onUpdateTokenMultiplier={props.onUpdateTokenMultiplier}
                  onUpdateModelConfig={props.onUpdateModelConfig}
                  t={props.t}
                />
              ) : null}
            </div>
          </MasterDetailWorkbench>
        ) : (
          <div className={styles.connectionsWrapper}>
            <div className={styles.connectionsTabsBar}>{subTabsBar}</div>
            <div className={styles.connectionsBody}>
              <ExtensionConnectionsPane
                connectionsApi={props.connectionsApi}
                busy={props.busy}
                t={props.t}
              />
            </div>
          </div>
        )}
      </div>
    </aside>
  )
}
