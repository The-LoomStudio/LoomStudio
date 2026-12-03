import { useQuery, useQueryClient } from '@tanstack/react-query'
import { StudioPanelActive } from '../../../shared/studio-shell/studio-panel-active.js'
import { MobileTabPageActive } from '../../../shared/ui/mobile-tab-pages/mobile-tab-pages.js'
import { InfoDialog } from '../../../shared/ui/info-dialog/info-dialog.js'
import { ExtensionIcon, useExtensionIdentities } from '../../../shared/ui/extension-icon/extension-icon.js'
import { useContext, useEffect, useMemo, useState, type ReactNode } from 'react'
import { BookOpen, Database, Folder, RefreshCw } from 'lucide-react'
import { playerEntityPath, playerProfilePath, type StateContribution } from '@loom-studio/shared'
import type { Card } from '../../../entities/card.js'
import type { ExtensionInstallationSource } from '../../../entities/extension.js'
import type { StateSourcesInspection, StateTarget } from '../../../entities/state.js'
import { subscribeDataCommits } from '../../../shared/api/data-commit-events.js'
import { subscribeExtensionEvents } from '../../../shared/api/extension-events.js'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import type { Translator } from '../../../shared/i18n/index.js'
import { FileTree, type FileTreeNode } from '../../../shared/ui/file-tree/file-tree.js'
import { MasterDetailWorkbench } from '../../../shared/ui/master-detail-workbench/master-detail-workbench.js'
import { objectToYaml } from '../model/state-variable-editor.js'
import styles from './state-sources-panel.module.scss'

type Props = {
  api: Pick<StudioApi['states'], 'inspectSources'>
  card?: Pick<Card, 'id' | 'version'>
  timelineTarget?: Extract<StateTarget, { scope: 'timeline' }>
  refreshToken?: string
  t: Translator
  header?: ReactNode
}
type ExtensionSource = StateSourcesInspection['extensions'][number]

const apiScopeIds = new WeakMap<Props['api'], number>()
let nextApiScopeId = 1

function getApiScopeId(api: Props['api']): number {
  let id = apiScopeIds.get(api)
  if (id === undefined) {
    id = nextApiScopeId++
    apiScopeIds.set(api, id)
  }
  return id
}

export function StateSourcesPanel(props: Props) {
  const queryClient = useQueryClient()
  const panelActive = useContext(StudioPanelActive)
  const pageActive = useContext(MobileTabPageActive)
  const visible = panelActive && pageActive
  const identities = useExtensionIdentities()
  const [selectedId, setSelectedId] = useState('timeline')
  const [expandedIds, setExpandedIds] = useState(['definitions', 'extensions'])
  const [mobilePane, setMobilePane] = useState<'master' | 'detail'>('master')
  const { api, t, timelineTarget: target } = props
  const apiScope = getApiScopeId(api)
  const queryKey = useMemo(
    () => ['state-sources', apiScope, props.card?.id, props.card?.version, target?.timelineId, target?.branchId, props.refreshToken] as const,
    [apiScope, props.card?.id, props.card?.version, target?.timelineId, target?.branchId, props.refreshToken],
  )
  const sourcesQuery = useQuery({
    queryKey,
    enabled: visible,
    queryFn: () => api.inspectSources({ cardId: props.card?.id, target }),
    refetchInterval: 5000,
    refetchIntervalInBackground: false,
  })
  const current = !sourcesQuery.isPending
  const data = sourcesQuery.data
  const error = sourcesQuery.error ? (sourcesQuery.error instanceof Error ? sourcesQuery.error.message : String(sourcesQuery.error)) : undefined

  useEffect(() => {
    if (!visible) return
    const invalidate = () => {
      void queryClient.invalidateQueries({ exact: true, queryKey })
    }
    const unsubscribeData = subscribeDataCommits(
      operations => {
        const hasRelevantChange = operations.some(op =>
          op.entityType.startsWith('state.')
          || op.entityType === 'airp.cardSource'
          || op.entityType === 'airp.stateDefinition'
          || op.entityType === 'airp.extensionInstallation'
          || op.entityType === 'airp.timelineExtensionParticipation'
          || op.entityType === 'airp.timelineRuntimeContext'
          || op.entityType === 'narrative.timeline'
          || op.entityType === 'narrative.branch',
        )
        if (!hasRelevantChange) return
        invalidate()
      },
      invalidate,
    )
    const unsubscribeState = subscribeExtensionEvents({
      events: { 'state.changed': invalidate },
    })
    return () => {
      unsubscribeData()
      unsubscribeState()
    }
  }, [queryClient, queryKey, visible])

  const nodes: FileTreeNode[] = data ? [
    ...(data.timeline ? [{ id: 'section:timeline', isSection: true, label: 'Timeline', children: [
      { id: 'timeline', kind: 'entry', label: t('stateSources.accepted'), meta: data.timeline.target.timelineId },
    ] }] : []),
    { id: 'section:card', isSection: true, label: t('registrySource.card'), children: [
      { id: 'card', kind: 'entry', label: data.card?.name ?? t('stateSources.noCard') },
    ] },
    ...(data.extensions.length ? [{ id: 'extensions', isSection: true, label: t('registrySource.extension'),
      children: data.extensions.map(source => ({
        id: source.installationId, kind: 'entry', label: identities.find(item => item.packageId === source.packageId)?.displayName ?? source.packageId,
        meta: `${scopeLabel(source, t)} · ${participationLabel(source, Boolean(data.timeline), t)}`,
      })) }] : []),
    ...(data.definitions.length ? [{ id: 'definitions', isSection: true, label: t('registrySource.personal'),
      children: data.definitions.map(definition => ({
        id: `definition:${definition.id}`, kind: 'entry', label: definition.label || definition.id,
        meta: definition.kind === 'global' ? t('stateVariables.globalState') : t('stateSources.template'),
      })) }] : []),
  ] : []
  const selectedDefinition = data?.definitions.find(item => `definition:${item.id}` === selectedId)
  const selectedExtension = data?.extensions.find(item => item.installationId === selectedId)
  const selection = selectedDefinition || selectedExtension || selectedId === 'card'
    ? selectedId : data?.timeline ? 'timeline' : 'card'

  return <section className={styles.panel} aria-busy={!current} data-loom-component="state-sources-panel">
    <MasterDetailWorkbench
      t={t}
      dataComponent="state-sources-workbench" defaultMasterWidth={280} detailMinWidth={280}
      mobilePane={mobilePane} onMobilePaneChange={setMobilePane}
      backLabel={t('stateAuthoring.backToList')} resizeLabel={t('stateVariables.resizeSidebar')}
      master={<div className={styles.masterPane}>
        <header className={styles.masterHeader}>
          {props.header}
        </header>
        {error && <div className={styles.masterToolbar}>
          <button type="button" className={styles.toolbarIconBtn} disabled={!current}
            aria-label={t('stateVariables.refresh')} title={t('stateVariables.refresh')} onClick={() => void sourcesQuery.refetch()}>
            <RefreshCw size={14} aria-hidden="true" />
          </button>
        </div>}
        <div className={styles.masterBody}><FileTree
          ariaLabel={t('stateSources.title')} nodes={nodes} selectedId={selection}
          expandedIds={expandedIds} onExpandedIdsChange={setExpandedIds}
          getDisclosureLabel={(node, expanded) => `${t(expanded ? 'stateVariables.collapse' : 'stateVariables.expand')}: ${node.label}`}
          getDragLabel={node => node.label} moreActionsLabel={t('stateVariables.actions')}
          renderIcon={node => node.kind === 'folder' ? <Folder size={16} /> : node.id === 'card' ? <BookOpen size={16} />
            : data?.extensions.some(item => item.installationId === node.id) ? <ExtensionIcon packageId={data.extensions.find(item => item.installationId === node.id)?.packageId} size={16} /> : <Database size={16} />}
          onSelect={node => {
            if (node.kind === 'folder') return
            setSelectedId(node.id)
            setMobilePane('detail')
          }}
        /></div>
      </div>}
    >
      {!current ? <p className={styles.message} role="status">{t('participation.loading')}</p>
        : error ? <p className={styles.error} role="alert">{error}</p>
          : !data ? null
          : <div className={styles.detail}>
            {selectedExtension ? <ExtensionDetail source={selectedExtension} timeline={data.timeline} t={t} />
              : selectedDefinition ? <>
                <h3>{selectedDefinition.label || selectedDefinition.id}</h3>
                <p>{t('stateSources.definitions')} · {selectedDefinition.kind === 'global' ? t('stateVariables.globalState') : t('stateSources.template')}</p>
                <SourceCode value={selectedDefinition} />
              </> : selection === 'timeline' && data.timeline ? <>
                <h3>{t('stateSources.accepted')} {data.timeline.context && <InfoDialog title={t('stateSources.acceptedContext')}><SourceCode value={data.timeline.context} /></InfoDialog>}</h3>
                <dl className={styles.facts}>
                  <dt>Timeline</dt><dd>{data.timeline.target.timelineId}</dd>
                  <dt>Branch</dt><dd>{data.timeline.target.branchId}</dd>
                  <dt>{t('stateVariables.revision')}</dt><dd>{data.timeline.revisionId}</dd>
                  <dt>{t('stateSources.cardAtCreation')}</dt><dd>{data.timeline.context
                    ? `${data.timeline.context.cardName ?? data.timeline.context.sourceCardId} · v${data.timeline.context.sourceCardVersion}`
                    : t('stateSources.contextMissing')}</dd>
                </dl>
                <PathList paths={data.timeline.paths} t={t} />

              </> : data ? <CardDetail data={data} t={t} /> : null}
          </div>}
    </MasterDetailWorkbench>
  </section>
}

function CardDetail({ data, t }: { data: StateSourcesInspection; t: Translator }) {
  const card = data.card
  if (!card) return <p>{t('stateSources.noCard')}</p>
  return <>
    <h3>{card.name} · v{card.version}</h3>
    <h4>{t('stateSources.card')} <InfoDialog title={t('stateSources.declaration')}><SourceCode value={card.declaration} /></InfoDialog></h4>
    <Declaration declaration={card.declaration} t={t} />
    <h4>{t('stateSources.definitionRefs')}</h4>
    <ul className={styles.references}>{card.definitionIds.map(id => {
      const definition = data.definitions.find(item => item.id === id)
      const status = card.declaration.templates.some(item => item.id === id) ? 'overridden'
        : definition?.kind === 'timeline-template' ? 'available' : definition ? 'wrongKind' : 'missing'
      return <li key={id}><code>{id}</code><span>{t(`stateSources.${status}`)}</span></li>
    })}</ul>
    {!card.definitionIds.length ? <p>{t('participation.none')}</p> : null}
    <h4>{t('stateSources.contributionRefs')}</h4>
    <ul className={styles.references}>{card.contributionIds.map(id => <li key={id}>
      <code>{id}</code><span>{t(data.extensions.some(source => source.registered.some(item => item.contributionId === id))
        ? 'stateSources.available' : 'stateSources.unregistered')}</span>
    </li>)}</ul>
    {!card.contributionIds.length ? <p>{t('participation.none')}</p> : null}
  </>
}

function ExtensionDetail({ source, timeline, t }: { source: ExtensionSource; timeline: StateSourcesInspection['timeline']; t: Translator }) {
  return <>
    <h3>{source.packageId}</h3>
    <dl className={styles.facts}>
      <dt>{t('stateSources.scope')}</dt><dd>{scopeLabel(source, t)}</dd>
      <dt>{t('participation.cardDefaults')}</dt><dd>{t(source.cardDefault ? 'stateSources.selected' : 'stateSources.notSelected')}</dd>
      <dt>{t('participation.timeline')}</dt><dd>{participationLabel(source, Boolean(timeline), t)}</dd>
      <dt>{t('stateSources.installedVersion')}</dt><dd>{source.installation?.packageVersion ?? t('stateSources.installationMissing')}</dd>
      <dt>{t('stateSources.acceptedVersion')}</dt><dd>{source.adoption?.packageVersion ?? t('participation.none')}</dd>
      <dt>{t('participation.source')}</dt><dd>{sourceLabel(source.installation?.source, t)}</dd>
      <dt>{t('participation.previousSource')}</dt><dd>{sourceLabel(source.adoption?.source, t)}</dd>
    </dl>
    {timeline ? <PathList paths={timeline.paths.filter(path => path.installationId === source.installationId)} t={t} /> : null}
    <h4>{t('stateSources.registered')} ({source.registered.length})</h4>
    <Contributions values={source.registered} t={t} />
    {!source.registered.length ? <p>{t('stateSources.unregistered')}</p> : null}
    <h4>{t('stateSources.accepted')} ({source.accepted.length})</h4>
    <Contributions values={source.accepted} t={t} />
    {!source.accepted.length ? <p>{t(timeline ? 'stateSources.notAccepted' : 'stateVariables.noTimeline')}</p> : null}
  </>
}

function Contributions({ values, t }: { values: ExtensionSource['registered']; t: Translator }) {
  return values.map(value => <section className={styles.contribution} key={value.contributionId}>
    <h5>{value.contributionId} <InfoDialog title={t('stateSources.declaration')}><SourceCode value={value.declaration} /></InfoDialog></h5>
    <p>{value.moduleId} · v{value.packageVersion}</p>
    <Declaration declaration={value.declaration} t={t} />
  </section>)
}

function Declaration({ declaration, t }: { declaration: StateContribution; t: Translator }) {
  return <>
    <dl className={styles.facts}>
      <dt>{t('stateAuthoring.entityTypes')}</dt><dd>{declaration.entityTypes.map(type => type.label || type.id).join(', ') || t('participation.none')}</dd>
      <dt>{t('stateAuthoring.entities')}</dt><dd>{declaration.entities.map(entity => `${entity.typeId} / ${entity.entityId}`).join(', ') || t('participation.none')}</dd>
      <dt>{t('stateAuthoring.templates')}</dt><dd>{declaration.templates.map(template => `${template.label || template.componentKey || template.id} (v${template.templateVersion})`).join(', ') || t('participation.none')}</dd>
      <dt>{t('stateAuthoring.mounts')}</dt><dd>{declaration.componentMounts.length}</dd>
      <dt>{t('stateAuthoring.rawBindings')}</dt><dd>{declaration.bindings.length}</dd>
    </dl>

  </>
}

function PathList({ paths, t }: { paths: NonNullable<StateSourcesInspection['timeline']>['paths']; t: Translator }) {
  return <section>
    <h4>{t('stateSources.branchData')}</h4>
    {!paths.length ? <p>{t('stateSources.noPaths')}</p> : <ul className={styles.paths}>
      {paths.map(path => <li key={`${path.kind}:${path.path}`} data-state-presence={path.present ? 'present' : 'missing'}>
        <code>{path.path}</code>
        <span>{t(`stateSources.${path.kind}`)} · {t(path.present ? 'stateSources.present' : 'stateSources.missing')}{!path.installationId && (path.path === playerEntityPath || path.path === playerProfilePath) ? ` · ${t('directory.builtinResource')}` : ''}</span>
      </li>)}
    </ul>}
  </section>
}

function SourceCode({ value }: { value: unknown }): ReactNode {
  return <pre className={styles.code}>{objectToYaml(value)}</pre>
}

function scopeLabel(source: ExtensionSource, t: Translator): string {
  return t(source.target?.kind === 'global' ? 'participation.globalSource'
    : source.target?.kind === 'card' ? 'participation.cardSource' : 'participation.unknownSource')
}

function participationLabel(source: ExtensionSource, hasTimeline: boolean, t: Translator): string {
  if (!hasTimeline) return t('stateVariables.noTimeline')
  if (!source.installation) return t('stateSources.installationMissing')
  if (!source.adoption) return t(source.installation.participation === 'timeline' ? 'participation.notAdopted' : 'stateSources.shared')
  if (!source.adoption.enabled) return t('participation.paused')
  return t(source.eligible ? 'stateSources.eligible' : 'participation.recoveryRequired')
}

function sourceLabel(source: ExtensionInstallationSource | undefined, t: Translator): string {
  if (!source) return t('participation.unknownSource')
  return source.kind === 'card' ? t('participation.cardSource') : source.kind === 'local' ? source.directory : source.url
}
