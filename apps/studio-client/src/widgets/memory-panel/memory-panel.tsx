import { LayoutDashboard, Settings, Database } from 'lucide-react'
import { cardMediaUrl } from '../../shared/lib/card-media.js'
import { UserRound } from 'lucide-react'
import { useEffect, useRef, useState, useSyncExternalStore } from 'react'
import { Button } from '@loom-studio/ui'
import type { ClientRendererHost } from '../../shared/extension-renderer-runtime/client-renderer-host.js'
import { rendererContributionKey } from '../../shared/extension-renderer-runtime/renderer-registry.js'
import { RendererSurfaceHost } from '../../features/extension-renderers/ui/renderer-surface-host.js'
import { GitBranch } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import type { StudioApi } from '../../shared/api/studio-api.js'
import { PanelTabs } from '../../shared/ui/panel-tabs/index.js'
import { WorkspaceBrowser } from './workspace-browser.js'
import { t as defaultT, type Translator } from '../../shared/i18n/index.js'
import styles from './memory-panel.module.scss'

type Props = {
  rendererHost: ClientRendererHost
  onOpenStoryExtensions(): void
  endpoint: string
  api: StudioApi
  timelineId?: string
  defaultTimelineId?: string
  branchId?: string
  view: 'plot' | 'workspace'
  onNavigate(target: { timelineId?: string; branchId?: string; view: 'plot' | 'workspace' }): void
  t?: Translator
}

export function MemoryPanel(props: Props) {
  const t = props.t ?? defaultT
  const panelRef = useRef<HTMLElement>(null)
  const [memoryPage, setMemoryPage] = useState('dashboard')
  useEffect(() => {
    const panel = panelRef.current
    const navigate = (event: Event) => { const page = (event as CustomEvent).detail?.page; if (typeof page === 'string') setMemoryPage(page) }
    panel?.addEventListener('loom:memory-navigation', navigate)
    return () => panel?.removeEventListener('loom:memory-navigation', navigate)
  }, [])
  useSyncExternalStore(props.rendererHost.subscribe, props.rendererHost.renderRevision, props.rendererHost.renderRevision)
  const currentScope = props.rendererHost.scopeSnapshot()
  const requestedTimelineId = props.timelineId ?? props.defaultTimelineId
  const fallbackTimelineId = props.timelineId && props.defaultTimelineId && props.timelineId !== props.defaultTimelineId
    ? props.defaultTimelineId : undefined
  const requestedTimelineQuery = useQuery({
    queryKey: ['memory-timeline-owner', props.endpoint, requestedTimelineId],
    queryFn: () => props.api.narratives.get(requestedTimelineId!), enabled: Boolean(requestedTimelineId), retry: false,
  })
  const missingRequestedTimeline = requestedTimelineQuery.error instanceof Error
    && /timeline not found/i.test(requestedTimelineQuery.error.message)
  const useFallbackTimeline = Boolean(missingRequestedTimeline && fallbackTimelineId)
  const fallbackTimelineQuery = useQuery({
    queryKey: ['memory-timeline-owner', props.endpoint, fallbackTimelineId],
    queryFn: () => props.api.narratives.get(fallbackTimelineId!), enabled: useFallbackTimeline, retry: false,
  })
  const timelineQuery = useFallbackTimeline ? fallbackTimelineQuery : requestedTimelineQuery
  const timelineId = useFallbackTimeline ? fallbackTimelineId : requestedTimelineId
  const timeline = timelineQuery.data?.timeline
  const cardId = timeline?.createdFrom?.cardId
  const cardQuery = useQuery({ queryKey: ['memory-card-owner', props.endpoint, cardId],
    queryFn: () => props.api.cards.get(cardId!), enabled: Boolean(cardId), retry: false })
  const card = cardQuery.data?.card
  const avatar = card ? cardMediaUrl(card.id, 'avatar', card.media?.avatarAssetId, card.version, card.updatedAt) : undefined
  const timelineBranches = timelineQuery.data?.branches
  const branchExists = (id?: string) => Boolean(id && timelineBranches?.some(branch => branch.id === id))
  const branchId = (branchExists(props.branchId) ? props.branchId : undefined)
    ?? (timelineId === currentScope.timelineId && branchExists(currentScope.branchId) ? currentScope.branchId : undefined)
    ?? timeline?.activeBranchId
  const scope = { kind: 'timeline' as const, key: timelineId ?? '' }
  const currentTarget = timelineId === currentScope.timelineId && branchId === currentScope.branchId
  const hasMemoryRenderer = currentTarget && props.rendererHost.list('memory.panel').some(renderer =>
    renderer.definition.instanceScope === 'timeline' && props.rendererHost.canUse(rendererContributionKey(renderer), scope))
  // A stale persisted target must not trap the whole Memory panel. Once the
  // valid owner is known, rewrite the route to the fallback Timeline and branch.
  useEffect(() => {
    if (!timeline || timelineId === undefined || branchId === undefined) return
    const timelineChanged = props.timelineId !== undefined && props.timelineId !== timelineId
    const branchChanged = props.branchId !== undefined && props.branchId !== branchId
    if (timelineChanged || branchChanged) props.onNavigate({ timelineId, branchId, view: props.view })
  }, [branchId, props.branchId, props.onNavigate, props.timelineId, props.view, timeline, timelineId])
  return <section ref={panelRef} data-memory-detail={props.view === 'plot' && memoryPage === 'detail'} data-loom-mobile-tab-scope="" className={styles.panel} aria-label={t('memory.aria')}>
    <header className={styles.header}>
      <PanelTabs activeId={props.view} ariaLabel={t('memory.typeAria')} items={[
        { id: 'plot', label: t('memory.plot') }, { id: 'workspace', label: t('memory.workspace') },
      ]} onChange={view => props.onNavigate({ timelineId, branchId, view })} />
      {props.view === 'plot' && <nav className={styles.pageTabs} aria-label={t('memory.pageAria')} role="tablist">{[
        { id:'dashboard', label:t('memory.page.dashboard'), icon:<LayoutDashboard size={18} /> },
        { id:'settings', label:t('memory.page.settings'), icon:<Settings size={18} /> },
        { id:'list', label:t('memory.page.list'), icon:<Database size={18} /> },
      ].map(tab => <button type="button" key={tab.id} role="tab" title={tab.label} aria-label={tab.label}
        aria-selected={(memoryPage === 'detail' ? 'list' : memoryPage) === tab.id}
        onClick={() => window.dispatchEvent(new CustomEvent('loom:memory-page', { detail:{ timelineId, page:tab.id } }))}>{tab.icon}</button>)}</nav>}
      {props.view === 'plot' && memoryPage === 'dashboard' && <div className={styles.owner}>
        {avatar ? <img src={avatar} alt="" /> : <UserRound size={24} aria-hidden="true" />}
        <div className={styles.ownerLabels}><strong>{card?.name ?? (cardId ? t('memory.cardUnavailable') : t('memory.standaloneStory'))}</strong><span title={timeline?.title}><GitBranch size={12} aria-hidden="true" />{timeline?.title || t('memory.noTimeline')}</span></div>
      </div>}
    </header>
    {props.view === 'plot' ? timelineQuery.error
      ? <div className={styles.empty} role="alert"><p>{timelineQuery.error.message}</p><button onClick={() => void timelineQuery.refetch()}>{t('memory.retry')}</button></div>
      : timelineId && timelineQuery.isPending ? <p className={styles.empty} role="status">{t('memory.loadingPlot')}</p>
      : !timelineId || !branchId ? <p className={styles.empty}>{t('memory.enterTimelinePlot')}</p>
      : !currentTarget ? <p className={styles.empty}>{t('memory.switchTargetPlot')}</p>
      : hasMemoryRenderer ? <RendererSurfaceHost key={`${timelineId}:${branchId}`} host={props.rendererHost} surface="memory.panel" scope={scope} />
      : <div className={styles.empty}><p>{t('memory.noRenderer')}</p><p>{t('memory.noRendererHint')}</p><Button onClick={props.onOpenStoryExtensions}>{t('memory.openStoryExtensions')}</Button></div>
      : timelineQuery.error ? <div className={styles.empty} role="alert"><p>{timelineQuery.error.message}</p><button onClick={() => void timelineQuery.refetch()}>{t('memory.retry')}</button></div>
      : timelineId && timelineQuery.isPending ? <p className={styles.empty} role="status">{t('memory.loadingWorkspace')}</p>
      : timelineId && branchId ? <WorkspaceBrowser key={`${timelineId}:${branchId}`} api={props.api} timelineId={timelineId} branchId={branchId} t={t} />
      : <p className={styles.empty}>{t('memory.enterTimelineWorkspace')}</p>}
  </section>
}
