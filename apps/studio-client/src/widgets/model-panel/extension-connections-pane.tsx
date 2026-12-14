import { ChevronRight, Cookie, ExternalLink, Globe, KeyRound, Plug, RefreshCw, ShieldCheck, Trash2 } from 'lucide-react'
import { useCallback, useEffect, useId, useMemo, useRef, useState, type FormEvent } from 'react'
import type {
  ExtensionConnectionAuthContribution,
  ExtensionConnectionCategory,
  ExtensionConnectionConfigField,
  ExtensionConnectionContribution,
  ExtensionConnectionProfileSummary,
  ExtensionConnectionSecretField,
} from '@loom-studio/extension-sdk'
import { Button, Dialog, Toggle } from '@loom-studio/ui'
import type { StudioApi } from '../../shared/api/studio-api.js'
import type { Translator } from '../../shared/i18n/index.js'
import { notify } from '../../shared/notifications/index.js'
import styles from './model-panel.module.scss'

type ConnectionsApi = StudioApi['extensionConnections']

type ContributionItem = Awaited<ReturnType<ConnectionsApi['list']>>['contributions'][number]

type ConfigDraft = Record<string, string | boolean>
type CredentialDraft = Record<string, string>

export type ExtensionConnectionsPaneProps = {
  connectionsApi?: ConnectionsApi
  busy: boolean
  t: Translator
}

function contributionKey(item: Pick<ContributionItem, 'packageId' | 'target' | 'connection'>): string {
  const targetKey = item.target.kind === 'card' ? `card:${item.target.cardId}` : 'global'
  return `${item.packageId}::${targetKey}::${item.connection.id}`
}

function buildConfigDraft(
  fields: ExtensionConnectionConfigField[] | undefined,
  existing?: Record<string, string | number | boolean>,
): ConfigDraft {
  const draft: ConfigDraft = {}
  for (const field of fields ?? []) {
    const raw = existing?.[field.id] ?? field.defaultValue
    if (field.type === 'boolean') {
      draft[field.id] = Boolean(raw)
    } else if (raw !== undefined) {
      draft[field.id] = String(raw)
    } else {
      draft[field.id] = ''
    }
  }
  return draft
}

function toConfigPayload(
  fields: ExtensionConnectionConfigField[] | undefined,
  draft: ConfigDraft,
): Record<string, string | number | boolean> | undefined {
  if (!fields || fields.length === 0) return undefined
  const result: Record<string, string | number | boolean> = {}
  for (const field of fields) {
    const value = draft[field.id]
    if (field.type === 'boolean') {
      result[field.id] = Boolean(value)
      continue
    }
    const text = typeof value === 'string' ? value.trim() : ''
    if (!text) continue
    if (field.type === 'number') {
      const parsed = Number(text)
      if (Number.isFinite(parsed)) result[field.id] = parsed
    } else {
      result[field.id] = text
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function toCredentialPayload(
  auth: ExtensionConnectionAuthContribution | undefined,
  draft: CredentialDraft,
): Record<string, string> | undefined {
  if (!auth || auth.kind === 'none') return undefined
  const result: Record<string, string> = {}
  if (auth.kind === 'cookie') {
    const cookie = (draft.cookie ?? '').trim()
    if (cookie) result.cookie = cookie
  } else {
    const fields = auth.kind === 'fields' ? auth.fields : (auth.extraFields ?? [])
    for (const field of fields) {
      const value = (draft[field.id] ?? '').trim()
      if (value) result[field.id] = value
    }
  }
  return Object.keys(result).length > 0 ? result : undefined
}

function categoryLabelKey(category?: ExtensionConnectionCategory) {
  switch (category) {
    case 'model-endpoint':
      return 'provider.connections.category.model-endpoint' as const
    case 'resource-platform':
      return 'provider.connections.category.resource-platform' as const
    case 'authorization':
      return 'provider.connections.category.authorization' as const
    default:
      return 'provider.connections.category.custom' as const
  }
}

function AuthKindIcon(props: { authKind: ExtensionConnectionAuthContribution['kind'] }) {
  switch (props.authKind) {
    case 'cookie':
      return <Cookie aria-hidden="true" className={styles.brandIconFallback} />
    case 'oauth2':
      return <ShieldCheck aria-hidden="true" className={styles.brandIconFallback} />
    case 'fields':
      return <KeyRound aria-hidden="true" className={styles.brandIconFallback} />
    default:
      return <Globe aria-hidden="true" className={styles.brandIconFallback} />
  }
}

export function ExtensionConnectionsPane(props: ExtensionConnectionsPaneProps) {
  const [contributions, setContributions] = useState<ContributionItem[]>([])
  const [profiles, setProfiles] = useState<ExtensionConnectionProfileSummary[]>([])
  const [loading, setLoading] = useState(Boolean(props.connectionsApi))
  const [loadError, setLoadError] = useState<string>()
  const [selectedKey, setSelectedKey] = useState('')
  const [deletingProfile, setDeletingProfile] = useState<ExtensionConnectionProfileSummary>()
  const [deleteBusy, setDeleteBusy] = useState(false)
  const [deleteError, setDeleteError] = useState<string>()
  const mountedRef = useRef(true)
  const requestRef = useRef(0)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const loadConnections = useCallback(async () => {
    if (!props.connectionsApi) {
      setContributions([])
      setProfiles([])
      setLoading(false)
      return
    }
    const requestId = ++requestRef.current
    setLoading(true)
    setLoadError(undefined)
    try {
      const result = await props.connectionsApi.list()
      if (!mountedRef.current || requestId !== requestRef.current) return
      setContributions(result.contributions)
      setProfiles(result.profiles)
    } catch (error) {
      if (!mountedRef.current || requestId !== requestRef.current) return
      setLoadError(error instanceof Error ? error.message : String(error))
    } finally {
      if (mountedRef.current && requestId === requestRef.current) {
        setLoading(false)
      }
    }
  }, [props.connectionsApi])

  useEffect(() => {
    void loadConnections()
  }, [loadConnections])

  useEffect(() => {
    if (contributions.length === 0) {
      setSelectedKey('')
      return
    }
    if (!contributions.some(item => contributionKey(item) === selectedKey)) {
      setSelectedKey(contributionKey(contributions[0]!))
    }
  }, [contributions, selectedKey])

  const selectedContribution = useMemo(
    () => contributions.find(item => contributionKey(item) === selectedKey) ?? contributions[0],
    [contributions, selectedKey],
  )

  async function confirmDelete() {
    if (!props.connectionsApi || !deletingProfile || deleteBusy) return
    setDeleteBusy(true)
    setDeleteError(undefined)
    try {
      await props.connectionsApi.deleteProfile({ profileId: deletingProfile.id })
      if (!mountedRef.current) return
      setDeletingProfile(undefined)
      notify.success(props.t('notify.success.deleted'))
      await loadConnections()
    } catch (error) {
      if (mountedRef.current) {
        setDeleteError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (mountedRef.current) setDeleteBusy(false)
    }
  }

  if (!props.connectionsApi || (contributions.length === 0 && profiles.length === 0)) {
    return (
      <section className={styles.connectionsEmptyState} aria-label={props.t('provider.tabConnections')}>
        <Plug aria-hidden="true" className={styles.connectionsEmptyIcon} />
        <h3>{props.t('provider.connections.emptyTitle')}</h3>
        <p>{loadError ?? props.t('provider.connections.emptyDescription')}</p>
        {props.connectionsApi ? (
          <Button size="small" variant="secondary" disabled={loading || props.busy} onClick={() => void loadConnections()}>
            <RefreshCw aria-hidden="true" />
            <span>{props.t('provider.connections.refresh')}</span>
          </Button>
        ) : null}
      </section>
    )
  }

  return (
    <section className={styles.accountsSection} aria-label={props.t('provider.tabConnections')}>
      <div className={styles.stickyCreateSection}>
        <header className={styles.sectionHeader}>
          <h2>{props.t('provider.connections.createTitle')}</h2>
          <span>{contributions.length}</span>
        </header>
        {loadError ? <p className={styles.warning} role="alert">{loadError}</p> : null}
        {selectedContribution ? (
          <CreateConnectionForm
            key={contributionKey(selectedContribution)}
            contributions={contributions}
            selected={selectedContribution}
            onSelect={setSelectedKey}
            existingProfiles={profiles.filter(
              profile => profile.packageId === selectedContribution.packageId
                && profile.connectionId === selectedContribution.connection.id,
            )}
            connectionsApi={props.connectionsApi}
            busy={props.busy || loading}
            onSaved={loadConnections}
            t={props.t}
          />
        ) : (
          <p className={styles.empty}>
            {loading ? props.t('provider.connections.loading') : props.t('provider.connections.emptyDescription')}
          </p>
        )}
      </div>

      <div className={styles.accountsPane}>
        <header className={styles.connectionsListHeader}>
          <div className={styles.connectionsListTitle}>
            <h2>{props.t('provider.connections.listTitle')}</h2>
            <span>{profiles.length}</span>
          </div>
          <Button
            size="small"
            variant="ghost"
            disabled={loading || props.busy}
            onClick={() => void loadConnections()}
          >
            <RefreshCw aria-hidden="true" />
            <span>{props.t('provider.connections.refresh')}</span>
          </Button>
        </header>

        <div className={styles.accountList}>
          {profiles.length === 0 ? (
            <p className={styles.empty}>
              {loading ? props.t('provider.connections.loading') : props.t('provider.connections.noProfiles')}
            </p>
          ) : (
            profiles.map(profile => {
              const contribution = contributions.find(
                item => item.packageId === profile.packageId && item.connection.id === profile.connectionId,
              )
              return (
                <ConnectionProfileItem
                  key={profile.id}
                  profile={profile}
                  contribution={contribution}
                  connectionsApi={props.connectionsApi!}
                  busy={props.busy}
                  onRequestDelete={item => {
                    setDeleteError(undefined)
                    setDeletingProfile(item)
                  }}
                  onRefresh={loadConnections}
                  t={props.t}
                />
              )
            })
          )}
        </div>
      </div>

      <Dialog
        open={Boolean(deletingProfile)}
        title={props.t('provider.connections.deleteAction')}
        description={props.t('provider.connections.confirmDelete', { name: deletingProfile?.displayName ?? '' })}
        dismissible={!deleteBusy}
        closeOnBackdrop={false}
        closeLabel={props.t('agentTasks.close')}
        onClose={() => setDeletingProfile(undefined)}
        actions={(
          <>
            <Button disabled={deleteBusy} onClick={() => setDeletingProfile(undefined)}>
              {props.t('provider.cancelDelete')}
            </Button>
            <Button disabled={deleteBusy || props.busy} variant="danger" onClick={() => void confirmDelete()}>
              {props.t('provider.connections.deleteAction')}
            </Button>
          </>
        )}
      >
        {deleteError ? <p role="alert">{deleteError}</p> : null}
      </Dialog>
    </section>
  )
}

function CreateConnectionForm(props: {
  contributions: ContributionItem[]
  selected: ContributionItem
  onSelect(key: string): void
  existingProfiles: ExtensionConnectionProfileSummary[]
  connectionsApi: ConnectionsApi
  busy: boolean
  onSaved(): Promise<void>
  t: Translator
}) {
  const [displayName, setDisplayName] = useState(props.selected.connection.label)
  const [configDraft, setConfigDraft] = useState<ConfigDraft>(() => buildConfigDraft(props.selected.connection.configFields))
  const [credentialDraft, setCredentialDraft] = useState<CredentialDraft>({})
  const [saving, setSaving] = useState(false)
  const [oauthBusy, setOauthBusy] = useState(false)
  const [oauthNotice, setOauthNotice] = useState<string>()
  const [formError, setFormError] = useState<string>()
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  const singleBlocked = props.selected.connection.allowMultiple === false && props.existingProfiles.length > 0
  const isOAuth = props.selected.connection.auth.kind === 'oauth2'
  const formDisabled = props.busy || saving || oauthBusy || singleBlocked

  async function handleSubmit(event: FormEvent) {
    event.preventDefault()
    if (formDisabled || !displayName.trim()) return
    setSaving(true)
    setFormError(undefined)
    try {
      await props.connectionsApi.saveProfile({
        packageId: props.selected.packageId,
        target: props.selected.target,
        connectionId: props.selected.connection.id,
        displayName: displayName.trim(),
        config: toConfigPayload(props.selected.connection.configFields, configDraft),
        credential: toCredentialPayload(props.selected.connection.auth, credentialDraft),
      })
      if (!mountedRef.current) return
      setCredentialDraft({})
      notify.success(props.t('notify.success.created'))
      await props.onSaved()
    } catch (error) {
      if (mountedRef.current) {
        setFormError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  async function handleStartOAuth() {
    if (formDisabled) return
    setOauthBusy(true)
    setFormError(undefined)
    setOauthNotice(undefined)
    try {
      const result = await props.connectionsApi.startOAuth({
        packageId: props.selected.packageId,
        target: props.selected.target,
        connectionId: props.selected.connection.id,
        displayName: displayName.trim() || props.selected.connection.label,
        config: toConfigPayload(props.selected.connection.configFields, configDraft),
      })
      if (!mountedRef.current) return
      window.open(result.authorizationUrl, '_blank', 'noopener,noreferrer')
      setOauthNotice(props.t('provider.connections.oauthOpened'))
    } catch (error) {
      if (mountedRef.current) {
        setFormError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (mountedRef.current) setOauthBusy(false)
    }
  }

  return (
    <form autoComplete="off" className={`${styles.createAccountForm} loom-underlined-fields`} onSubmit={handleSubmit}>
      <label>
        <span>{props.t('provider.connections.serviceLabel')}</span>
        <select
          className={styles.connectionSelect}
          disabled={props.busy || saving}
          value={contributionKey(props.selected)}
          onChange={event => props.onSelect(event.target.value)}
        >
          {props.contributions.map(item => (
            <option key={contributionKey(item)} value={contributionKey(item)}>
              {item.packageDisplayName} · {item.connection.label}
            </option>
          ))}
        </select>
      </label>

      <div className={styles.connectionMeta}>
        <span className={styles.connectionCategoryBadge}>
          {props.t(categoryLabelKey(props.selected.connection.category))}
        </span>
        {props.selected.connection.description ? (
          <p className={styles.hint}>{props.selected.connection.description}</p>
        ) : null}
      </div>

      {singleBlocked ? (
        <p className={styles.warning} role="status">{props.t('provider.connections.singleProfileHint')}</p>
      ) : null}

      <label>
        <span>{props.t('provider.connections.displayName')}</span>
        <input
          autoComplete="off"
          disabled={formDisabled}
          placeholder={props.t('provider.connections.displayNamePlaceholder')}
          required
          value={displayName}
          onChange={event => setDisplayName(event.target.value)}
        />
      </label>

      <ConnectionFields
        auth={props.selected.connection.auth}
        configDraft={configDraft}
        configFields={props.selected.connection.configFields}
        credentialConfigured={false}
        credentialDraft={credentialDraft}
        disabled={formDisabled}
        idPrefix={`create-${contributionKey(props.selected)}`}
        mode="create"
        onChangeConfig={(id, value) => setConfigDraft(prev => ({ ...prev, [id]: value }))}
        onChangeCredential={(id, value) => setCredentialDraft(prev => ({ ...prev, [id]: value }))}
        t={props.t}
      />

      {isOAuth ? (
        <div className={styles.oauthActionRow}>
          <Button
            size="small"
            variant="secondary"
            disabled={formDisabled}
            onClick={() => void handleStartOAuth()}
          >
            <ExternalLink aria-hidden="true" />
            <span>{props.t('provider.connections.authorizeOAuth')}</span>
          </Button>
          <Button
            size="small"
            variant="ghost"
            disabled={props.busy || saving || oauthBusy}
            onClick={() => void props.onSaved()}
          >
            <RefreshCw aria-hidden="true" />
            <span>{props.t('provider.connections.refreshStatus')}</span>
          </Button>
        </div>
      ) : null}

      <button disabled={formDisabled || !displayName.trim()} type="submit">
        {props.t('provider.connections.createAction')}
      </button>

      {oauthNotice ? <p className={styles.hint} role="status">{oauthNotice}</p> : null}
      {formError ? <p className={styles.warning} role="alert">{formError}</p> : null}
    </form>
  )
}

function ConnectionProfileItem(props: {
  profile: ExtensionConnectionProfileSummary
  contribution?: ContributionItem
  connectionsApi: ConnectionsApi
  busy: boolean
  onRequestDelete(profile: ExtensionConnectionProfileSummary): void
  onRefresh(): Promise<void>
  t: Translator
}) {
  const [displayNameDraft, setDisplayNameDraft] = useState(props.profile.displayName)
  const [configDraft, setConfigDraft] = useState<ConfigDraft>(() =>
    buildConfigDraft(props.contribution?.connection.configFields, props.profile.config),
  )
  const [credentialDraft, setCredentialDraft] = useState<CredentialDraft>({})
  const [saving, setSaving] = useState(false)
  const [oauthBusy, setOauthBusy] = useState(false)
  const [oauthNotice, setOauthNotice] = useState<string>()
  const [actionError, setActionError] = useState<string>()
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
    }
  }, [])

  useEffect(() => {
    setDisplayNameDraft(props.profile.displayName)
  }, [props.profile.displayName])

  useEffect(() => {
    setConfigDraft(buildConfigDraft(props.contribution?.connection.configFields, props.profile.config))
  }, [props.contribution, props.profile.config])

  const contribution: ExtensionConnectionContribution | undefined = props.contribution?.connection
  const isOAuth = (contribution?.auth.kind ?? props.profile.authKind) === 'oauth2'
  const disabled = props.busy || saving || oauthBusy

  async function handleSave(event: FormEvent) {
    event.preventDefault()
    if (disabled || !displayNameDraft.trim()) return
    setSaving(true)
    setActionError(undefined)
    try {
      await props.connectionsApi.saveProfile({
        profileId: props.profile.id,
        packageId: props.profile.packageId,
        ...(props.contribution?.target ? { target: props.contribution.target } : {}),
        connectionId: props.profile.connectionId,
        displayName: displayNameDraft.trim(),
        config: contribution
          ? toConfigPayload(contribution.configFields, configDraft)
          : props.profile.config,
        credential: toCredentialPayload(contribution?.auth, credentialDraft),
      })
      if (!mountedRef.current) return
      setCredentialDraft({})
      notify.success(props.t('notify.success.saved'))
      await props.onRefresh()
    } catch (error) {
      if (mountedRef.current) {
        setActionError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (mountedRef.current) setSaving(false)
    }
  }

  async function handleStartOAuth() {
    if (disabled) return
    setOauthBusy(true)
    setActionError(undefined)
    setOauthNotice(undefined)
    try {
      const result = await props.connectionsApi.startOAuth({
        profileId: props.profile.id,
        packageId: props.profile.packageId,
        ...(props.contribution?.target ? { target: props.contribution.target } : {}),
        connectionId: props.profile.connectionId,
        displayName: displayNameDraft.trim() || props.profile.displayName,
        config: contribution
          ? toConfigPayload(contribution.configFields, configDraft)
          : props.profile.config,
      })
      if (!mountedRef.current) return
      window.open(result.authorizationUrl, '_blank', 'noopener,noreferrer')
      setOauthNotice(props.t('provider.connections.oauthOpened'))
    } catch (error) {
      if (mountedRef.current) {
        setActionError(error instanceof Error ? error.message : String(error))
      }
    } finally {
      if (mountedRef.current) setOauthBusy(false)
    }
  }

  const statusText = isOAuth
    ? props.t(props.profile.credentialConfigured ? 'provider.connections.oauthAuthorized' : 'provider.connections.oauthPending')
    : props.profile.authKind === 'none'
      ? undefined
      : props.t(props.profile.credentialConfigured ? 'provider.connections.credentialConfigured' : 'provider.connections.credentialMissing')

  return (
    <details className={styles.accountCard}>
      <summary className={styles.accountSummary}>
        <ChevronRight aria-hidden="true" />
        <AuthKindIcon authKind={props.profile.authKind} />
        <span className={styles.accountDisplayName}>{props.profile.displayName}</span>
        {statusText ? (
          <span className={props.profile.credentialConfigured ? styles.connectionStatusOk : styles.connectionStatusPending}>
            {statusText}
          </span>
        ) : null}
        <div className={styles.accountSummaryActions}>
          <button
            aria-label={props.t('provider.connections.deleteAction')}
            className={styles.accountSummaryDeleteButton}
            disabled={disabled}
            title={props.t('provider.connections.deleteAction')}
            type="button"
            onClick={event => {
              event.preventDefault()
              event.stopPropagation()
              props.onRequestDelete(props.profile)
            }}
          >
            <Trash2 aria-hidden="true" />
          </button>
        </div>
      </summary>

      <div className={styles.accountBody}>
        <span className={styles.extensionId}>
          {props.contribution?.packageDisplayName ?? props.profile.packageId} · {contribution?.label ?? props.profile.connectionId}
        </span>
        {contribution?.description ? <p className={styles.hint}>{contribution.description}</p> : null}
        {!contribution ? <p className={styles.warning}>{props.t('provider.connections.contributionUnavailable')}</p> : null}
        {actionError ? <p className={styles.warning} role="alert">{actionError}</p> : null}

        <form autoComplete="off" className={`${styles.connectionForm} loom-underlined-fields`} onSubmit={handleSave}>
          <label>
            <span>{props.t('provider.connections.displayName')}</span>
            <input
              autoComplete="off"
              disabled={disabled}
              name={`loom-ext-conn-name-${props.profile.id}`}
              required
              value={displayNameDraft}
              onChange={event => setDisplayNameDraft(event.target.value)}
            />
          </label>

          {contribution ? (
            <ConnectionFields
              auth={contribution.auth}
              configDraft={configDraft}
              configFields={contribution.configFields}
              credentialConfigured={props.profile.credentialConfigured}
              credentialDraft={credentialDraft}
              disabled={disabled}
              idPrefix={`edit-${props.profile.id}`}
              mode="edit"
              onChangeConfig={(id, value) => setConfigDraft(prev => ({ ...prev, [id]: value }))}
              onChangeCredential={(id, value) => setCredentialDraft(prev => ({ ...prev, [id]: value }))}
              t={props.t}
            />
          ) : null}

          {isOAuth ? (
            <div className={styles.oauthActionRow}>
              <Button
                size="small"
                variant="secondary"
                disabled={disabled}
                onClick={() => void handleStartOAuth()}
              >
                <ExternalLink aria-hidden="true" />
                <span>{props.t('provider.connections.authorizeOAuth')}</span>
              </Button>
              <Button
                size="small"
                variant="ghost"
                disabled={props.busy || saving || oauthBusy}
                onClick={() => void props.onRefresh()}
              >
                <RefreshCw aria-hidden="true" />
                <span>{props.t('provider.connections.refreshStatus')}</span>
              </Button>
            </div>
          ) : null}

          {oauthNotice ? <p className={styles.hint} role="status">{oauthNotice}</p> : null}

          <button disabled={disabled || !displayNameDraft.trim()} type="submit">
            {props.t('provider.connections.saveAction')}
          </button>
        </form>
      </div>
    </details>
  )
}

function ConnectionFields(props: {
  idPrefix: string
  mode: 'create' | 'edit'
  configFields?: ExtensionConnectionConfigField[]
  auth: ExtensionConnectionAuthContribution
  configDraft: ConfigDraft
  credentialDraft: CredentialDraft
  credentialConfigured: boolean
  disabled: boolean
  onChangeConfig(id: string, value: string | boolean): void
  onChangeCredential(id: string, value: string): void
  t: Translator
}) {
  const baseId = useId()

  return (
    <>
      {(props.configFields ?? []).map(field => {
        const fieldName = `${props.idPrefix}-cfg-${field.id}`
        if (field.type === 'boolean') {
          const checked = Boolean(props.configDraft[field.id])
          return (
            <div key={field.id} className={styles.connectionToggleRow}>
              <div className={styles.connectionToggleLabel}>
                <span>{field.label}</span>
                {field.description ? <small className={styles.hint}>{field.description}</small> : null}
              </div>
              <Toggle
                checked={checked}
                disabled={props.disabled}
                label={field.label}
                onChange={next => props.onChangeConfig(field.id, next)}
              />
            </div>
          )
        }

        if (field.type === 'select') {
          const value = typeof props.configDraft[field.id] === 'string' ? (props.configDraft[field.id] as string) : ''
          return (
            <label key={field.id}>
              <span>{field.label}</span>
              <select
                className={styles.connectionSelect}
                disabled={props.disabled}
                name={fieldName}
                required={field.required}
                value={value}
                onChange={event => props.onChangeConfig(field.id, event.target.value)}
              >
                {!field.required ? <option value="">{props.t('provider.connections.selectPlaceholder')}</option> : null}
                {(field.options ?? []).map(option => (
                  <option key={option.value} value={option.value}>{option.label}</option>
                ))}
              </select>
              {field.description ? <small className={styles.hint}>{field.description}</small> : null}
            </label>
          )
        }

        const textValue = typeof props.configDraft[field.id] === 'string' ? (props.configDraft[field.id] as string) : ''
        return (
          <label key={field.id}>
            <span>{field.label}</span>
            <input
              autoComplete="off"
              disabled={props.disabled}
              name={fieldName}
              placeholder={field.placeholder}
              required={field.required}
              type={field.type === 'number' ? 'number' : field.type === 'url' ? 'url' : 'text'}
              value={textValue}
              onChange={event => props.onChangeConfig(field.id, event.target.value)}
            />
            {field.description ? <small className={styles.hint}>{field.description}</small> : null}
          </label>
        )
      })}

      {props.auth.kind === 'none' ? (
        <p className={styles.hint}>{props.t('provider.connections.noAuthRequired')}</p>
      ) : null}

      {props.auth.kind === 'cookie' ? (
        <label htmlFor={`${baseId}-cookie`}>
          <span>{props.auth.label ?? props.t('provider.connections.cookieLabel')}</span>
          <textarea
            id={`${baseId}-cookie`}
            autoComplete="off"
            className={styles.connectionTextarea}
            disabled={props.disabled}
            name={`${props.idPrefix}-cookie`}
            placeholder={
              props.mode === 'edit' && props.credentialConfigured
                ? props.t('provider.connections.credentialConfiguredPlaceholder')
                : (props.auth.placeholder ?? props.t('provider.connections.cookiePlaceholder'))
            }
            rows={3}
            value={props.credentialDraft.cookie ?? ''}
            onChange={event => props.onChangeCredential('cookie', event.target.value)}
          />
          {props.mode === 'edit' ? (
            <small className={props.credentialConfigured ? styles.credentialConfigured : styles.credentialMissing}>
              {props.t(props.credentialConfigured ? 'provider.connections.credentialConfigured' : 'provider.connections.credentialMissing')}
            </small>
          ) : null}
        </label>
      ) : null}

      {(props.auth.kind === 'fields' || props.auth.kind === 'oauth2') ? (
        <SecretFieldInputs
          credentialConfigured={props.credentialConfigured}
          credentialDraft={props.credentialDraft}
          disabled={props.disabled}
          fields={props.auth.kind === 'fields' ? props.auth.fields : (props.auth.extraFields ?? [])}
          idPrefix={props.idPrefix}
          mode={props.mode}
          onChangeCredential={props.onChangeCredential}
          t={props.t}
        />
      ) : null}
    </>
  )
}

function SecretFieldInputs(props: {
  idPrefix: string
  mode: 'create' | 'edit'
  fields: ExtensionConnectionSecretField[]
  credentialDraft: CredentialDraft
  credentialConfigured: boolean
  disabled: boolean
  onChangeCredential(id: string, value: string): void
  t: Translator
}) {
  if (props.fields.length === 0) return null
  return (
    <>
      {props.fields.map(field => {
        const isSecret = field.type === 'secret'
        const placeholder = props.mode === 'edit' && props.credentialConfigured
          ? props.t('provider.connections.credentialConfiguredPlaceholder')
          : field.placeholder
        return (
          <label key={field.id}>
            <span>{field.label}</span>
            <input
              autoComplete={isSecret ? 'new-password' : 'off'}
              disabled={props.disabled}
              name={`${props.idPrefix}-cred-${field.id}`}
              placeholder={placeholder}
              required={Boolean(field.required) && !(props.mode === 'edit' && props.credentialConfigured)}
              type={isSecret ? 'password' : 'text'}
              value={props.credentialDraft[field.id] ?? ''}
              onChange={event => props.onChangeCredential(field.id, event.target.value)}
            />
            {field.description ? <small className={styles.hint}>{field.description}</small> : null}
            {props.mode === 'edit' ? (
              <small className={props.credentialConfigured ? styles.credentialConfigured : styles.credentialMissing}>
                {props.t(props.credentialConfigured ? 'provider.connections.credentialConfigured' : 'provider.connections.credentialMissing')}
              </small>
            ) : null}
          </label>
        )
      })}
    </>
  )
}
