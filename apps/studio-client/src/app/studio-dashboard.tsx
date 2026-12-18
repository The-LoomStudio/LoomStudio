import { useMemo, useRef, useState } from 'react'
import { useInfiniteQuery } from '@tanstack/react-query'
import { Button } from '@loom-studio/ui'
import { ArrowLeft, RefreshCw } from 'lucide-react'
import { useDashboard } from '../features/dashboard/model/use-dashboard.js'
import { useStatisticsExtensionPages } from './use-statistics-extension-pages.js'
import { isDashboardExtensionView, type DashboardAction, type DashboardView, type DashboardViewItem } from '../widgets/dashboard/dashboard-view.js'
import { notify } from '../shared/notifications/index.js'
import { formatDateTime, t as defaultT, type Translator } from '../shared/i18n/index.js'
import { useWorkbenchView } from '../shared/studio-shell/use-workbench-view.js'
import { DashboardDialog, dashboardViews } from '../widgets/dashboard/dashboard-panel.js'
import type { StudioApi } from '../shared/api/studio-api.js'
import type { ClientRendererHost } from '../shared/extension-renderer-runtime/client-renderer-host.js'
import { RendererSurfaceHost } from '../features/extension-renderers/ui/renderer-surface-host.js'
import styles from '../widgets/dashboard/dashboard-panel.module.scss'

function formatBackupSize(sizeBytes: number): string {
  if (sizeBytes >= 1024 ** 2) return `${(sizeBytes / 1024 ** 2).toFixed(1)} MiB`
  return `${Math.max(1, Math.round(sizeBytes / 1024))} KiB`
}

export function StudioDashboard(props: {
  api: StudioApi
  endpoint: string
  open: boolean
  rendererHost?: ClientRendererHost
  onClose(): void
  onAction(action: DashboardAction): void
  onTrashRestored?(entityKind: 'card' | 'preset' | 'lore' | 'timeline'): Promise<void> | void
  t?: Translator
}) {
  const t = props.t ?? defaultT
  const statisticsExtensions = useStatisticsExtensionPages(props.rendererHost)
  const views = useMemo<readonly DashboardViewItem[]>(() => [
    ...dashboardViews,
    ...statisticsExtensions.map(page => ({ id: page.id, label: page.label })),
  ], [statisticsExtensions])
  const [view, setView] = useWorkbenchView<DashboardView>('dashboard.tab', 'overview', views.map(item => item.id))
  const dashboard = useDashboard(props.api, props.endpoint, props.open, view, t)
  const [providerId, setProviderId] = useState<string>()
  const extensionPage = isDashboardExtensionView(view)
    ? statisticsExtensions.find(page => page.id === view)
    : undefined
  const extensionContent = props.rendererHost && extensionPage
    ? <RendererSurfaceHost host={props.rendererHost} surface="statistics.page" scope={{ kind: 'workspace', key: 'workspace' }} activeContributionKey={extensionPage.contributionKey} />
    : undefined
  const backupInFlightRef = useRef(false)
  const onAction = (action: DashboardAction) => {
    if (action.kind === 'calls') { setProviderId(action.id); return }
    props.onAction(action)
  }
  const handleCreateBackup = async () => {
    if (backupInFlightRef.current) return
    backupInFlightRef.current = true
    try {
      const result = await dashboard.createBackup()
      notify.success(t('dashboard.backup.created', { filename: result.filename }), {
        description: `${formatBackupSize(result.sizeBytes)} · ${result.path}`,
      })
    } catch (error) {
      notify.failure(t('dashboard.backup.failed'), error)
    } finally {
      backupInFlightRef.current = false
    }
  }
  const handleRestoreTrash = async (id: string) => {
    try {
      const result = await dashboard.restoreTrash(id)
      await props.onTrashRestored?.(result.entityKind)
      notify.success(`已恢复「${result.displayName}」`)
    } catch (error) {
      notify.failure('恢复失败', error)
    }
  }
  const handleDeleteTrash = async (id: string, displayName: string) => {
    try {
      await dashboard.deleteTrash(id)
      notify.success(`已彻底删除「${displayName}」`)
    } catch (error) {
      notify.failure('彻底删除失败', error)
    }
  }
  const handleEmptyTrash = async () => {
    try {
      const result = await dashboard.emptyTrash()
      notify.success(`已清空回收站，共清理 ${result.deletedCount} 项`)
    } catch (error) {
      notify.failure('清空回收站失败', error)
    }
  }
  return <DashboardDialog open={props.open} onClose={props.onClose} view={view} data={dashboard.data} period={dashboard.period}
    views={views} extensionContent={extensionContent}
    onPeriodChange={dashboard.setPeriod} onViewChange={setView} onAction={onAction}
    onCreateBackup={handleCreateBackup} creatingBackup={dashboard.creatingBackup}
    onRestoreTrash={handleRestoreTrash} onDeleteTrash={handleDeleteTrash} onEmptyTrash={handleEmptyTrash} trashBusy={dashboard.trashBusy}
    detailContent={providerId && <DashboardCalls api={props.api} endpoint={props.endpoint} open={props.open}
      providerId={providerId} range={dashboard.range} rangeLabel={dashboard.data.rangeLabel}
      providerName={dashboard.data.usage.find(row => row.providerProfileId === providerId)?.provider}
      onBack={() => setProviderId(undefined)} t={t} />}
    headerActions={isDashboardExtensionView(view) ? undefined : <Button aria-label={t('dashboard.refresh')} title={t('dashboard.refresh')} disabled={dashboard.refreshing} onClick={dashboard.refresh}><RefreshCw size={15} /></Button>} t={t} />
}

function DashboardCalls(props: {
  api: StudioApi; endpoint: string; open: boolean; providerId: string
  range: ReturnType<typeof useDashboard>['range']; rangeLabel: string; providerName?: string; onBack(): void; t: Translator
}) {
  const calls = useInfiniteQuery({
    queryKey: ['dashboard', props.endpoint, 'calls', props.providerId, props.range],
    enabled: props.open,
    initialPageParam: undefined as { startedAt: string; id: string } | undefined,
    queryFn: ({ pageParam }) => props.api.dashboard.usageRequests({ ...props.range, providerProfileId: props.providerId, limit: 30, cursor: pageParam }),
    getNextPageParam: page => page.nextCursor,
  })
  const statusLabels = { completed: props.t('dashboard.calls.status.completed'), failed: props.t('dashboard.calls.status.failed'), cancelled: props.t('dashboard.calls.status.cancelled'), running: props.t('dashboard.calls.status.running'), unknown: props.t('dashboard.calls.status.unknown') } as Record<string, string>
  return <section className={styles.scroll} aria-label={props.t('dashboard.calls.aria')}>
    <Button size="small" variant="ghost" onClick={props.onBack}><ArrowLeft size={15} />{props.t('dashboard.calls.back')}</Button>
    <h2>{props.t('dashboard.calls.title')}</h2><p className={styles.note}>{props.rangeLabel} · {props.providerName}</p>
    {calls.isPending && <p role="status">{props.t('dashboard.calls.loading')}</p>}
    {calls.isError && <p role="alert">{props.t('dashboard.calls.loadFailed')}<Button size="small" onClick={() => void calls.refetch()}>{props.t('dashboard.action.retry')}</Button></p>}
    {calls.data && <div className={styles.tableWrap}><table className={styles.table}>
      <thead><tr><th>{props.t('dashboard.calls.timeModel')}</th><th>{props.t('dashboard.calls.status')}</th><th>{props.t('dashboard.calls.input')}</th><th>{props.t('dashboard.calls.output')}</th><th>{props.t('dashboard.calls.totalTokens')}</th></tr></thead>
      <tbody>{calls.data.pages.flatMap(page => page.items).map(call => <tr key={call.id}>
        <td>{formatDateTime(call.startedAt)}<small>{call.modelId ?? call.capabilityId ?? props.t('dashboard.calls.unknownModel')}</small></td>
        <td>{statusLabels[call.status] ?? call.status}</td>
        <td>{call.usage?.inputTokens?.toLocaleString() ?? '—'}</td><td>{call.usage?.outputTokens?.toLocaleString() ?? '—'}</td>
        <td>{(call.usage?.totalTokens ?? (call.usage?.inputTokens !== undefined && call.usage.outputTokens !== undefined ? call.usage.inputTokens + call.usage.outputTokens : undefined))?.toLocaleString() ?? '—'}</td>
      </tr>)}</tbody>
    </table>{calls.data.pages[0]?.items.length === 0 && <p>{props.t('dashboard.calls.empty')}</p>}</div>}
    {calls.hasNextPage && <Button disabled={calls.isFetchingNextPage} onClick={() => void calls.fetchNextPage()}>{props.t('dashboard.calls.loadMore')}</Button>}
  </section>
}
