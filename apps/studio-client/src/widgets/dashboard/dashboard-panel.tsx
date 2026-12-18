import { t as defaultDialogT } from '../../shared/i18n/index.js'
import { InfoDialog } from '../../shared/ui/info-dialog/info-dialog.js'
import { useWorkbenchView } from '../../shared/studio-shell/use-workbench-view.js'
import { useEffect, useMemo, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Button, Dialog, SearchField, Tabs } from '@loom-studio/ui'
import { formatDate, formatDateTime, formatNumber, t as defaultT, type MessageKey, type Translator } from '../../shared/i18n/index.js'
import { ArrowLeft, ArrowUpRight, Bot, ChartNoAxesCombined, ChevronRight, Database, HardDrive, Layers3, MessageSquare, RotateCcw, Server, Sparkles, Trash2 } from 'lucide-react'
import { confirm } from '../../shared/ui/confirm-dialog/index.js'
import { resolveModelBrand, resolveProviderBrand } from '../../features/provider-settings/model/model-brand.js'
import { ModelBrandIcon } from '../../features/provider-settings/ui/model-brand-icon.js'
import { isDashboardExtensionView, type DashboardAction, type DashboardBackupEntry, type DashboardPeriod, type DashboardSnapshot, type DashboardTone, type DashboardTrashEntityKind, type DashboardTrashItem, type DashboardView, type DashboardViewItem, type PlayRow, type StorageGroup, type UsageDay, type UsageRow } from './dashboard-view.js'
import styles from './dashboard-panel.module.scss'

type Props = {
  data: DashboardSnapshot
  period: DashboardPeriod
  views?: readonly DashboardViewItem[]
  extensionContent?: ReactNode
  onPeriodChange(period: DashboardPeriod): void
  onAction(action: DashboardAction): void
  onViewChange?(view: DashboardView): void
  onCreateBackup?(): Promise<void> | void
  creatingBackup?: boolean
  onRestoreTrash?(id: string): Promise<void> | void
  onDeleteTrash?(id: string, displayName: string): Promise<void> | void
  onEmptyTrash?(): Promise<void> | void
  trashBusy?: boolean
  t?: Translator
}
type Detail = { kind: 'provider' | 'card' | 'storage'; id: string }
const number = (value: number) => formatNumber(value)
const tokens = (value: number) => value >= 1000000 ? `${(value / 1000000).toFixed(2)}M` : value >= 1000 ? `${(value / 1000).toFixed(1)}k` : number(value)
const bytes = (value: number) => value >= 1024 ** 3 ? `${(value / 1024 ** 3).toFixed(2)} GiB` : `${(value / 1024 ** 2).toFixed(value ? 1 : 0)} MiB`
const totalTokens = (row: UsageRow) => row.total ?? row.input + row.output
const toneStyle = (tone: DashboardTone) => ({ '--category-color': `var(--dashboard-${tone})` }) as CSSProperties
export const dashboardViews = [
  { id: 'overview', label: 'dashboard.views.overview' }, { id: 'usage', label: 'dashboard.views.usage' },
  { id: 'play', label: 'dashboard.views.play' }, { id: 'resources', label: 'dashboard.views.resources' }, { id: 'storage', label: 'dashboard.views.storage' },
] as const

const builtinViewKeys = [
  'dashboard.views.overview', 'dashboard.views.usage', 'dashboard.views.play', 'dashboard.views.resources', 'dashboard.views.storage',
] as const
function localizeViews(views: readonly DashboardViewItem[], t: Translator): readonly DashboardViewItem[] {
  const labels: Record<string, typeof builtinViewKeys[number]> = {
    overview: builtinViewKeys[0], usage: builtinViewKeys[1], play: builtinViewKeys[2], resources: builtinViewKeys[3], storage: builtinViewKeys[4],
  }
  return views.map(item => labels[item.id] ? { ...item, label: t(labels[item.id]) } : item)
}

const resourceGroups: Array<{ title: MessageKey; ids: string[] }> = [
  { title: 'dashboard.resourceGroup.creative', ids: ['character', 'resource', 'preset', 'media'] },
  { title: 'dashboard.resourceGroup.extensions', ids: ['extensions', 'scripts', 'text-transform', 'extractors'] },
  { title: 'dashboard.resourceGroup.stories', ids: ['timelines', 'sessions'] },
]

function CharacterAvatar({ row }: { row: PlayRow }) {
  const [failed, setFailed] = useState(false)
  return <span className={styles.avatar} style={toneStyle(row.tone)}>{row.canOpen && !failed
    ? <img src={`/cards/${encodeURIComponent(row.id)}/media/avatar`} alt="" loading="lazy" onError={() => setFailed(true)} />
    : row.name.slice(0, 1)}</span>
}

export function DashboardDialog(props: Props & { open: boolean; onClose(): void; view?: DashboardView; headerActions?: ReactNode; detailContent?: ReactNode }) {
  const t = props.t ?? defaultT
  const views = useMemo(() => localizeViews(props.views ?? dashboardViews, t), [props.views, t])
  const [storedView, setStoredView] = useWorkbenchView<DashboardView>('dashboard.tab', 'overview', views.map(item => item.id))
  const view = props.view ?? storedView
  const extensionView = isDashboardExtensionView(view)
  const snapshot = !extensionView && (view === 'resources' || view === 'storage')
  const rangeHelp = props.data.collectionStartedAt ? t('dashboard.rangeHelpStarted', { date: formatDate(props.data.collectionStartedAt) }) : undefined
  const changeView = (next: DashboardView) => {
    if (props.view === undefined) setStoredView(next)
    props.onViewChange?.(next)
  }
  const hasLoaded = useRef(false)
  if (props.data.ready) hasLoaded.current = true
  const initialLoading = !extensionView && !hasLoaded.current && props.data.ready === false
  const returnFocusRef = useRef<HTMLElement | null>(null)
  const wasOpenRef = useRef(false)
  const actionTriggeredRef = useRef(false)
  useEffect(() => {
    if (props.open && !wasOpenRef.current) {
      actionTriggeredRef.current = false
      const active = document.activeElement
      returnFocusRef.current = active instanceof HTMLElement && active !== document.body && !active.closest('dialog') ? active : null
    } else if (!props.open && wasOpenRef.current && !actionTriggeredRef.current) {
      const target = returnFocusRef.current
      returnFocusRef.current = null
      const frame = requestAnimationFrame(() => {
        const current = document.activeElement
        if (current && current !== document.body && current !== document.documentElement) return
        const fallback = target?.isConnected ? target : document.querySelector<HTMLElement>('[data-loom-component="utility-rail"] button[aria-haspopup="dialog"]')
        fallback?.focus()
      })
      wasOpenRef.current = props.open
      return () => cancelAnimationFrame(frame)
    }
    wasOpenRef.current = props.open
  }, [props.open])
  const handleAction = (action: DashboardAction) => {
    if (action.kind !== 'calls') actionTriggeredRef.current = true
    props.onAction(action)
  }
  return <Dialog closeLabel={defaultDialogT('common.close')} open={props.open} onClose={props.onClose} title={<span className={styles.dialogTitle}><span>{t('dashboard.title')}</span><span className={styles.headerMeta} title={snapshot || extensionView ? undefined : rangeHelp}>{extensionView ? t('dashboard.extension.badge') : snapshot ? t('dashboard.snapshot') : props.data.rangeLabel}</span></span>} titleIcon={<ChartNoAxesCombined size={19} />} layout="workbench" className={styles.dialog} headerActions={props.headerActions}>
    {initialLoading && <div className={styles.empty} role="status">{props.data.notices?.map(notice => <p key={notice}>{notice}</p>)}</div>}
    {props.detailContent}
    <div style={initialLoading || props.detailContent ? { display: 'none' } : { height: '100%', minHeight: 0 }}><DashboardPanel view={view} views={views} extensionContent={props.extensionContent} data={props.data} period={props.period} onPeriodChange={props.onPeriodChange} onAction={handleAction} onViewChange={changeView} onCreateBackup={props.onCreateBackup} creatingBackup={props.creatingBackup} onRestoreTrash={props.onRestoreTrash} onDeleteTrash={props.onDeleteTrash} onEmptyTrash={props.onEmptyTrash} trashBusy={props.trashBusy} t={t} /></div>
  </Dialog>
}

export function DashboardPanel({ data, period, views: rawViews = dashboardViews, extensionContent, onPeriodChange, onAction, onViewChange, onCreateBackup, creatingBackup, onRestoreTrash, onDeleteTrash, onEmptyTrash, trashBusy, view, t: propT }: Props & { view: DashboardView; views?: readonly DashboardViewItem[] }) {
  const t = propT ?? defaultT
  const views = localizeViews(rawViews, t)
  const [detail, setDetail] = useState<Detail>()
  const [search, setSearch] = useState('')
  const [sort, setSort] = useState<'sends' | 'activeDays'>('sends')
  const [providerFilter, setProviderFilter] = useState('all')
  const [usageGrouping, setUsageGrouping] = useState<'model' | 'provider'>('model')
  const [dataSubView, setDataSubView] = useState<'storage' | 'backups' | 'trash'>('storage')
  const [trashFilter, setTrashFilter] = useState<'all' | DashboardTrashEntityKind>('all')
  const heading = useRef<HTMLHeadingElement>(null)
  const origin = useRef<HTMLButtonElement | null>(null)
  useEffect(() => {
    if (detail) heading.current?.focus()
    else if (origin.current?.isConnected) origin.current.focus()
  }, [detail])

  const providerOptions = useMemo(() => {
    const map = new Map<string, { id: string; name: string }>()
    for (const row of data.usage) {
      const key = row.providerProfileId ?? row.provider
      if (!map.has(key)) {
        map.set(key, { id: key, name: row.provider })
      }
    }
    return Array.from(map.values())
  }, [data.usage])

  const providerAggregated = useMemo(() => {
    const map = new Map<string, {
      id: string
      providerProfileId?: string
      provider: string
      tone: DashboardTone
      input: number
      output: number
      total?: number
      requests: number
      unreported: number
      inputReported: number
      outputReported: number
      totalReported: number
      modelsCount: number
    }>()
    for (const row of data.usage) {
      const key = row.providerProfileId ?? row.provider
      const existing = map.get(key)
      if (existing) {
        existing.input += row.input
        existing.output += row.output
        existing.requests += row.requests
        existing.unreported += row.unreported
        existing.modelsCount += 1
        if (row.total !== undefined) {
          existing.total = (existing.total ?? 0) + row.total
        }
        if (row.inputReported !== 0) existing.inputReported = 1
        if (row.outputReported !== 0) existing.outputReported = 1
        if (row.totalReported !== 0) existing.totalReported = 1
      } else {
        map.set(key, {
          id: key,
          providerProfileId: row.providerProfileId,
          provider: row.provider,
          tone: row.tone,
          input: row.input,
          output: row.output,
          total: row.total,
          requests: row.requests,
          unreported: row.unreported,
          inputReported: row.inputReported ?? 0,
          outputReported: row.outputReported ?? 0,
          totalReported: row.totalReported ?? 0,
          modelsCount: 1,
        })
      }
    }
    return Array.from(map.values())
  }, [data.usage])

  const input = data.usage.reduce((sum, row) => sum + row.input, 0)
  const inputKnown = !data.usage.length || data.usage.some(row => row.inputReported !== 0)
  const outputKnown = !data.usage.length || data.usage.some(row => row.outputReported !== 0)
  const totalKnown = !data.usage.length || data.usage.some(row => row.totalReported !== 0)
  const output = data.usage.reduce((sum, row) => sum + row.output, 0)
  const requests = data.usage.reduce((sum, row) => sum + row.requests, 0)
  const unreported = data.usage.reduce((sum, row) => sum + row.unreported, 0)
  const sends = data.play.reduce((sum, row) => sum + row.sends, 0)
  const storageBytes = data.storage.reduce((sum, row) => sum + row.bytes, 0)
  const characters = data.play.filter(row => `${row.name} ${row.subtitle}`.toLowerCase().includes(search.toLowerCase())).sort((a, b) => b[sort] - a[sort])
  const selectedProvider = detail?.kind === 'provider' ? data.usage.find(row => row.id === detail.id) : undefined
  const selectedCard = detail?.kind === 'card' ? data.play.find(row => row.id === detail.id) : undefined
  const selectedStorage = detail?.kind === 'storage' ? data.storage.find(row => row.id === detail.id) : undefined
  const detailTitle = selectedProvider?.provider ?? selectedCard?.name ?? selectedStorage?.name

  function open(next: Detail, button: HTMLButtonElement) { origin.current = button; setDetail(next) }
  function navigate(next: DashboardView) { setDetail(undefined); onViewChange?.(next) }

  if (isDashboardExtensionView(view)) {
    return <section className={styles.panel} aria-label={t('dashboard.title')}>
      <div className={styles.navigation}><Tabs items={views} activeId={view} onChange={navigate} ariaLabel={t('dashboard.views.aria')} /></div>
      <div className={`${styles.scroll} ${styles.extensionScroll}`}>{extensionContent ?? <Empty title={t('dashboard.extension.unavailableTitle')} description={t('dashboard.extension.unavailableDescription')} />}</div>
    </section>
  }

  const providerList = (compact: boolean) => <div>{data.usage.map(row => {
    const brand = resolveModelBrand(row.model) ?? resolveProviderBrand(row.providerProfileId ?? row.provider)
    return <button type="button" key={row.id} className={styles.providerRow} onClick={event => open({ kind: 'provider', id: row.id }, event.currentTarget)} style={toneStyle(row.tone)}>
      <span className={styles.tableEntityIcon}><ModelBrandIcon brand={brand} fallback={<Bot size={15} />} /></span>
      <span className={styles.rowCopy}><strong>{row.model}</strong><small>{row.provider}</small><span className={styles.meter}><i style={{ width: `${data.usage.some(item => totalTokens(item) > 0) ? totalTokens(row) / (data.usage.reduce((sum, item) => sum + totalTokens(item), 0) || 1) * 100 : 0}%` }} /></span></span>
      <span className={styles.rowValue}><strong>{row.totalReported === 0 ? '—' : tokens(totalTokens(row))}</strong><small>{compact ? `${Math.round(totalTokens(row) / (data.usage.reduce((sum, item) => sum + totalTokens(item), 0) || 1) * 100)}%` : t('dashboard.requests', { count: number(row.requests) })}</small></span><ChevronRight size={14} />
    </button>
  })}</div>

  const playList = (rows: PlayRow[]) => rows.length ? <div>{rows.map((row, index) => <button type="button" key={row.id} className={styles.playRow} onClick={event => open({ kind: 'card', id: row.id }, event.currentTarget)}>
    <span className={styles.rank}>{String(index + 1).padStart(2, '0')}</span><CharacterAvatar row={row} />
    <span className={styles.rowCopy}><strong>{row.name}</strong><small>{t('dashboard.play.summary', { stories: number(row.stories.length), sends: number(row.sends) })}</small></span><span className={styles.rowValue}><strong>{t('dashboard.play.sends', { count: number(row.sends) })}</strong><small>{t('dashboard.play.activeDays', { count: number(row.activeDays) })}</small></span><ChevronRight size={14} />
  </button>)}</div> : <Empty title={search ? t('dashboard.play.emptySearchTitle') : t('dashboard.play.emptyTitle')} description={search ? t('dashboard.play.emptySearchDescription') : t('dashboard.play.emptyDescription')} />

  return <section className={styles.panel} aria-label={t('dashboard.title')}>
    <div className={styles.navigation}><Tabs items={views} activeId={view} onChange={navigate} ariaLabel={t('dashboard.views.aria')} /><div className={styles.period}>{view === 'usage' && data.collectionStartedAt && <InfoDialog title={t('dashboard.rangeHelpTitle')}><p>{t('dashboard.rangeHelpText', { date: formatDate(data.collectionStartedAt) })}</p></InfoDialog>}
      {view === 'storage' || view === 'resources' ? null : <><span className={styles.periodLabel}>{t('dashboard.rangeLabel')}</span><select aria-label={t('dashboard.rangeAria')} value={period} onChange={event => onPeriodChange(event.target.value as DashboardPeriod)}><option value="7">{t('dashboard.range.thisWeek')}</option><option value="30">{t('dashboard.range.last30Days')}</option><option value="all">{t('dashboard.range.all')}</option></select></>}
    </div></div>
    <div className={styles.scroll}>
      {detailTitle ? <div>
        <Button size="small" variant="ghost" onClick={() => setDetail(undefined)}><ArrowLeft size={15} />{t('dashboard.backTo', { view: views.find(item => item.id === view)?.label ?? '' })}</Button>
        <div className={styles.detailHeading}><div><span className={styles.eyebrow}>{selectedStorage ? t('dashboard.eyebrow.storage') : selectedCard ? t('dashboard.eyebrow.play') : t('dashboard.eyebrow.usage')}</span><h2 tabIndex={-1} ref={heading}>{detailTitle}</h2><p>{selectedStorage?.description ?? selectedCard?.subtitle ?? selectedProvider?.model}</p></div>
          {(!selectedStorage || selectedStorage.action) && selectedCard?.canOpen !== false && <Button onClick={() => onAction({ kind: detail!.kind, id: selectedProvider?.providerProfileId ?? detail!.id, label: selectedStorage?.action ?? (selectedCard ? t('dashboard.action.openCharacter') : t('dashboard.action.configureProvider')) })}><ArrowUpRight size={16} />{selectedStorage?.action ?? (selectedCard ? t('dashboard.action.openCharacter') : t('dashboard.action.configureProvider'))}</Button>}
        </div>
        {selectedProvider && <>
          <div className={styles.metrics}><Metric label={t('dashboard.metric.inputTokens')} value={selectedProvider.inputReported === 0 ? '—' : tokens(selectedProvider.input)} note={t('dashboard.metric.reported')} icon={<Layers3 />} /><Metric label={t('dashboard.metric.outputTokens')} value={selectedProvider.outputReported === 0 ? '—' : tokens(selectedProvider.output)} note={t('dashboard.metric.reported')} icon={<Sparkles />} /><Metric label={t('dashboard.metric.requests')} value={number(selectedProvider.requests)} note={t('dashboard.metric.totalRequests')} icon={<MessageSquare />} /><Metric label={t('dashboard.metric.unreportedUsage')} value={number(selectedProvider.unreported)} note={t('dashboard.metric.noData')} icon={<ChartNoAxesCombined />} /></div>
          <Section title={t('dashboard.section.usageBreakdown')} subtitle={data.rangeLabel}><div className={styles.tokenSplit} role="img" aria-label={t('dashboard.composition.aria', { input: number(selectedProvider.input), output: number(selectedProvider.output) })}><span style={{ flex: selectedProvider.input }} /><span style={{ flex: selectedProvider.output }} /></div><div className={styles.chartCaption}><span className={styles.inputLegend}>{t('dashboard.legend.input', { value: tokens(selectedProvider.input) })}</span><span className={styles.outputLegend}>{t('dashboard.legend.output', { value: tokens(selectedProvider.output) })}</span></div><Button size="small" onClick={() => onAction({ kind: 'calls', id: selectedProvider.providerProfileId ?? selectedProvider.id, label: t('dashboard.action.viewCalls') })}>{t('dashboard.action.viewCalls')}<ArrowUpRight size={14} /></Button></Section>
        </>}
        {selectedCard && <>
          <div className={styles.metrics}><Metric label={t('dashboard.metric.userSends')} value={number(selectedCard.sends)} note={t('dashboard.metric.selectedRange')} icon={<MessageSquare />} /><Metric label={t('dashboard.metric.sendingDays')} value={number(selectedCard.activeDays)} note={t('dashboard.metric.daysWithSends')} icon={<ChartNoAxesCombined />} /><Metric label={t('dashboard.metric.relatedStories')} value={number(selectedCard.stories.length)} note={t('dashboard.metric.retainedStories')} icon={<Layers3 />} /></div>
          <Section title={t('dashboard.section.continueStory')} subtitle={data.rangeLabel}>{selectedCard.stories.map(story => <div className={styles.storyRow} key={story.id}><span className={styles.rowCopy}><strong>{story.name}</strong><small>{t('dashboard.story.summary', { sends: number(story.sends), updated: story.updated })}</small></span><Button size="small" onClick={() => onAction({ kind: 'story', id: story.id, label: t('dashboard.action.continueNamed', { name: story.name }) })}>{t('dashboard.action.continuePlaying')}<ArrowUpRight size={14} /></Button></div>)}</Section>
        </>}
        {selectedStorage && <>
          <div className={styles.storageHero}><HardDrive size={26} /><strong>{bytes(selectedStorage.bytes)}</strong><span>{t('dashboard.storage.percentOfApp', { percent: (selectedStorage.bytes / (storageBytes || 1) * 100).toFixed(1) })}</span></div>
          <Section title={selectedStorage.id === 'database' ? t('dashboard.storage.databaseDetails') : t('dashboard.storage.usageDetails')}>
            <div className={styles.tableWrap}><table className={styles.table}><thead><tr><th>{t('dashboard.table.content')}</th>{selectedStorage.items.some(item => item.count !== undefined) && <th>{t('dashboard.table.recordsFiles')}</th>}<th>{selectedStorage.id === 'database' ? t('dashboard.table.logicalPages') : t('dashboard.table.fileSize')}</th></tr></thead><tbody>{selectedStorage.items.map(item => <tr key={item.name}><td><strong>{item.name}</strong>{item.description && <small>{item.description}</small>}</td>{selectedStorage.items.some(item => item.count !== undefined) && <td>{item.count === undefined ? '—' : number(item.count)}</td>}<td>{bytes(item.bytes)}</td></tr>)}</tbody></table></div>
          </Section>
        </>}
      </div> : <>
        {view === 'overview' && <>
          <div className={styles.metrics}><Metric label={t('dashboard.metric.reportedTokens')} value={totalKnown ? tokens(data.usage.reduce((sum, row) => sum + totalTokens(row), 0)) : '—'} note={t('dashboard.metric.reportedSplit', { input: inputKnown ? tokens(input) : '—', output: outputKnown ? tokens(output) : '—' })} icon={<Sparkles />} /><Metric label={t('dashboard.metric.userSends')} value={number(sends)} note={t('dashboard.metric.playedCharacters', { count: number(data.play.length) })} icon={<MessageSquare />} /><Metric label={t('dashboard.metric.modelCalls')} value={number(requests)} note={t('dashboard.metric.hostCalls')} icon={<ChartNoAxesCombined />} /><Metric label={t('dashboard.metric.appFileSize')} value={data.storage.length ? bytes(storageBytes) : '—'} note={t('dashboard.table.fileSize')} icon={<HardDrive />} /></div>
          <div className={styles.overviewGrid}>
            <Section title={t('dashboard.section.usageTrend')} action={<More t={t} onClick={() => navigate('usage')} />}><UsageChart days={data.days} t={t} /></Section>
            <Section title={t('dashboard.section.usageSources')} subtitle={t('dashboard.requests', { count: number(requests) })} action={<More t={t} onClick={() => navigate('usage')} />}>{data.usage.length ? providerList(true) : <Empty title={t('dashboard.empty.noUsageTitle')} description={t('dashboard.empty.noUsageDescription')} />}{unreported ? <p className={styles.note}>{t('dashboard.note.unreportedRequests', { count: number(unreported) })}</p> : null}</Section>
            <Section title={t('dashboard.section.recentStoryTrail')} action={<More t={t} onClick={() => navigate('play')} />}>{playList(data.play.slice(0, 3))}</Section>
            <Section title={t('dashboard.section.storage')} action={<More t={t} onClick={() => navigate('storage')} />}><StorageBar groups={data.storage} t={t} onSelect={(group, button) => open({ kind: 'storage', id: group.id }, button)} /></Section>
          </div>
        </>}
        {view === 'usage' && <>
          <div className={styles.metrics}><Metric label={t('dashboard.metric.inputTokens')} value={inputKnown ? tokens(input) : '—'} note={t('dashboard.metric.reported')} icon={<Layers3 />} /><Metric label={t('dashboard.metric.outputTokens')} value={outputKnown ? tokens(output) : '—'} note={t('dashboard.metric.reported')} icon={<Sparkles />} /><Metric label={t('dashboard.metric.modelRequests')} value={number(requests)} note={t('dashboard.metric.totalRequests')} icon={<MessageSquare />} /><Metric label={t('dashboard.metric.unreportedUsage')} value={number(unreported)} note={t('dashboard.metric.noData')} icon={<ChartNoAxesCombined />} /></div>
          <Section title={t('dashboard.section.usage')} action={<div className={styles.sectionActions}>
            {usageGrouping === 'model' && <select className={styles.cleanSelect} aria-label={t('dashboard.filter.providerAria')} value={providerFilter} onChange={event => setProviderFilter(event.target.value)}>
              <option value="all">{t('dashboard.filter.allProviders')}</option>
              {providerOptions.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>}
            <div className={styles.viewToggle} role="group" aria-label={t('dashboard.filter.groupingAria')}>
              <button type="button" className={styles.viewToggleBtn} data-active={usageGrouping === 'model'} onClick={() => setUsageGrouping('model')}>{t('dashboard.filter.byModel')}</button>
              <button type="button" className={styles.viewToggleBtn} data-active={usageGrouping === 'provider'} onClick={() => setUsageGrouping('provider')}>{t('dashboard.filter.byProvider')}</button>
            </div>
          </div>}>
            <UsageChart days={data.days} grouping={usageGrouping} t={t} />
            {data.usage.length ? <div className={styles.tableWrap} style={{ marginTop: 18 }}><table className={styles.table}>
              <thead><tr><th>{usageGrouping === 'model' ? t('dashboard.table.modelProvider') : t('dashboard.table.provider')}</th><th>{t('dashboard.table.inputTokens')}</th><th>{t('dashboard.table.outputTokens')}</th><th>{t('dashboard.table.requests')}</th><th>{t('dashboard.table.unreported')}</th><th><span className={styles.srOnly}>{t('dashboard.table.actions')}</span></th></tr></thead>
              <tbody>
                {usageGrouping === 'model' ? data.usage.filter(row => providerFilter === 'all' || (row.providerProfileId ?? row.provider) === providerFilter).map(row => {
                  const brand = resolveModelBrand(row.model) ?? resolveProviderBrand(row.providerProfileId ?? row.provider)
                  return <tr key={row.id}>
                    <td><div className={styles.tableEntity}><span className={styles.tableEntityIcon}><ModelBrandIcon brand={brand} fallback={<Bot size={15} />} /></span><div className={styles.tableEntityText}><strong className={styles.tableEntityPrimary}>{row.model}</strong><small className={styles.tableEntitySecondary}>{row.provider}</small></div></div></td>
                    <td>{row.inputReported === 0 ? '—' : tokens(row.input)}</td>
                    <td>{row.outputReported === 0 ? '—' : tokens(row.output)}</td>
                    <td>{number(row.requests)}</td>
                    <td>{row.unreported || '—'}</td>
                    <td><Button size="small" aria-label={t('dashboard.action.viewNamedDetails', { name: row.model })} onClick={event => open({ kind: 'provider', id: row.id }, event.currentTarget)}>{t('dashboard.action.details')}<ChevronRight size={14} /></Button></td>
                  </tr>
                }) : providerAggregated.map(row => {
                  const brand = resolveProviderBrand(row.providerProfileId ?? row.provider)
                  return <tr key={row.id}>
                    <td><div className={styles.tableEntity}><span className={styles.tableEntityIcon}><ModelBrandIcon brand={brand} fallback={<Server size={15} />} /></span><div className={styles.tableEntityText}><strong className={styles.tableEntityPrimary}>{row.provider}</strong><small className={styles.tableEntitySecondary}>{t('dashboard.metric.modelsCount', { count: number(row.modelsCount) })}</small></div></div></td>
                    <td>{row.inputReported === 0 ? '—' : tokens(row.input)}</td>
                    <td>{row.outputReported === 0 ? '—' : tokens(row.output)}</td>
                    <td>{number(row.requests)}</td>
                    <td>{row.unreported || '—'}</td>
                    <td><Button size="small" aria-label={t('dashboard.action.configureNamed', { name: row.provider })} onClick={() => onAction({ kind: 'provider', id: row.providerProfileId ?? row.id, label: t('dashboard.action.configureNamed', { name: row.provider }) })}>{t('dashboard.action.configure')}<ArrowUpRight size={14} /></Button></td>
                  </tr>
                })}
              </tbody>
            </table></div> : <Empty title={t('dashboard.empty.noUsageTitle')} description={t('dashboard.empty.noCalls')} />}
          </Section>
        </>}
        {view === 'play' && <>
          <div className={styles.metrics}><Metric label={t('dashboard.metric.playedCharactersLabel')} value={number(data.play.length)} note={t('dashboard.metric.selectedRange')} icon={<Layers3 />} /><Metric label={t('dashboard.metric.userSends')} value={number(sends)} note={t('dashboard.metric.excludesTools')} icon={<MessageSquare />} /><Metric label={t('dashboard.metric.relatedStories')} value={number(data.play.reduce((sum, row) => sum + row.stories.length, 0))} note={t('dashboard.metric.retainedStories')} icon={<ChartNoAxesCombined />} /></div>
          <Section title={t('dashboard.section.characterTrail')}><div className={styles.filters}><SearchField value={search} onChange={event => setSearch(event.target.value)} onClear={() => setSearch('')} clearLabel={t('dashboard.search.clearCharacter')} aria-label={t('dashboard.search.character')} placeholder={t('dashboard.search.characterPlaceholder')} /><select aria-label={t('dashboard.sort.characterAria')} value={sort} onChange={event => setSort(event.target.value as 'sends' | 'activeDays')}><option value="activeDays">{t('dashboard.sort.byActiveDays')}</option><option value="sends">{t('dashboard.sort.bySends')}</option></select></div>{playList(characters)}</Section>
        </>}
        {view === 'resources' && <Section title={t('dashboard.resources.internal')}>
          {data.resources?.length ? <div className={styles.resourceGroups}>{resourceGroups.map(group => {
            const items = group.ids.flatMap(id => data.resources?.filter(item => item.id === id) ?? [])
            if (!items.length) return null
            return <section className={styles.resourceGroup} key={group.title}>
              <h3>{t(group.title)}</h3>
              <table className={`${styles.table} ${styles.resourceTable}`} aria-label={t(group.title)}>
                <thead><tr><th scope="col">{t('dashboard.table.type')}</th><th scope="col">{t('dashboard.table.count')}</th><th scope="col"><span className={styles.srOnly}>{t('dashboard.table.action')}</span></th></tr></thead>
                <tbody>{items.map(item => <tr key={item.id}>
                  <td><strong>{item.label}</strong>{item.detail && <small>{item.detail}</small>}</td>
                  <td><strong>{number(item.count)}</strong><span className={styles.resourceUnit}>{item.unit}</span></td>
                  <td>{item.id !== 'media' && <Button size="small" variant="ghost" aria-label={t('dashboard.resource.manageNamed', { name: item.label })} onClick={() => onAction({ kind: 'resource', id: item.id, label: item.label })}>{t('dashboard.resource.manage')}<ArrowUpRight size={14} /></Button>}</td>
                </tr>)}</tbody>
              </table>
            </section>
          })}</div> : <Empty title={t('dashboard.empty.noResourcesTitle')} description={t('dashboard.empty.noResourcesDescription')} />}
        </Section>}
        {view === 'storage' && <>
          <div className={styles.dataSubNav}>
            <div className={styles.viewToggle} role="tablist" aria-label="数据管理视图">
              <button type="button" role="tab" aria-selected={dataSubView === 'storage'} className={styles.viewToggleBtn} data-active={dataSubView === 'storage'} onClick={() => setDataSubView('storage')}>存储占用</button>
              <button type="button" role="tab" aria-selected={dataSubView === 'backups'} className={styles.viewToggleBtn} data-active={dataSubView === 'backups'} onClick={() => setDataSubView('backups')}>历史备份{data.backups?.length ? <span className={styles.subTabCount}>{data.backups.length}</span> : null}</button>
              <button type="button" role="tab" aria-selected={dataSubView === 'trash'} className={styles.viewToggleBtn} data-active={dataSubView === 'trash'} onClick={() => setDataSubView('trash')}>回收站{data.trash?.length ? <span className={styles.subTabCount}>{data.trash.length}</span> : null}</button>
            </div>
          </div>
          {dataSubView === 'storage' && <>
            <Section
              title={t('dashboard.section.appStorage')}
              subtitle={t('dashboard.storage.snapshotSubtitle', { time: data.storageUpdatedAt })}
              action={onCreateBackup ? <Button size="small" disabled={creatingBackup} onClick={() => void onCreateBackup()}>{creatingBackup ? t('dashboard.action.backingUp') : t('dashboard.action.backupDatabase')}</Button> : undefined}
            ><div className={styles.storageHero}><HardDrive size={26} /><strong>{data.storage.length ? bytes(storageBytes) : '—'}</strong><span>{t('dashboard.storage.diskFree', { size: data.diskFreeBytes === undefined ? '—' : bytes(data.diskFreeBytes) })}</span></div><StorageBar groups={data.storage} t={t} onSelect={(group, button) => open({ kind: 'storage', id: group.id }, button)} /></Section>
            <Section title={t('dashboard.section.categoryManagement')}>{data.storage.length ? data.storage.map(group => <button type="button" className={styles.storageRow} key={group.id} onClick={event => open({ kind: 'storage', id: group.id }, event.currentTarget)} style={toneStyle(group.tone)}><span className={styles.dot} /><span className={styles.rowCopy}><strong>{group.name}</strong><small>{group.description}</small></span><span className={styles.rowValue}><strong>{bytes(group.bytes)}</strong><small>{(group.bytes / (storageBytes || 1) * 100).toFixed(1)}%</small></span><ChevronRight size={15} /></button>) : <Empty title={t('dashboard.empty.noStorageTitle')} description={t('dashboard.empty.noStorageDescription')} />}</Section>
          </>}
          {dataSubView === 'backups' && (
            <BackupsSection
              backups={data.backups ?? []}
              creatingBackup={creatingBackup}
              onCreateBackup={onCreateBackup}
              t={t}
            />
          )}
          {dataSubView === 'trash' && (
            <TrashSection
              items={data.trash ?? []}
              filter={trashFilter}
              onFilterChange={setTrashFilter}
              busy={trashBusy}
              onRestore={onRestoreTrash}
              onDelete={onDeleteTrash}
              onEmpty={onEmptyTrash}
            />
          )}
        </>}
      </>}
      {!!data.notices?.length && <aside className={styles.notices} aria-label={t('dashboard.noticesAria')} role="status">{data.notices.map(notice => <p key={notice}>{notice}</p>)}</aside>}

    </div>
  </section>
}

function Metric({ label, value, note, icon }: { label: string; value: string; note: string; icon: ReactNode }) {
  return <div className={styles.metric}><span className={styles.metricLabel}>{icon}{label}</span><strong>{value}</strong><small>{note}</small></div>
}
function Section({ title, subtitle, action, children }: { title: string; subtitle?: string; action?: ReactNode; children: ReactNode }) {
  return <section className={styles.section}><header className={styles.sectionHeader}><div><h2>{title}</h2>{subtitle && <p>{subtitle}</p>}</div>{action}</header>{children}</section>
}
function More({ onClick, t = defaultT }: { onClick(): void; t?: Translator }) { return <Button size="small" variant="ghost" onClick={onClick}>{t('dashboard.action.viewAll')}<ArrowUpRight size={14} /></Button> }
function Empty({ title, description }: { title: string; description: string }) { return <div className={styles.empty}><Database size={24} /><strong>{title}</strong><p>{description}</p></div> }

function UsageChart({ days, grouping = 'model', t = defaultT }: { days: UsageDay[]; grouping?: 'model' | 'provider'; t?: Translator }) {
  const [selection, setSelection] = useState<string>()
  const selectedDay = useMemo(() => {
    if (selection) {
      const found = days.find(day => day.date === selection)
      if (found) return found
    }
    for (let i = days.length - 1; i >= 0; i--) {
      if ((days[i]!.total ?? 0) > 0 || days[i]!.requests > 0) {
        return days[i]
      }
    }
    return days.at(-1)
  }, [days, selection])
  const max = Math.max(...days.map(day => day.total ?? day.input + day.output), 1)

  if (!days.length) return <Empty title={t('dashboard.empty.noTrendTitle')} description={t('dashboard.empty.noTrendDescription')} />

  const getSlices = (day: UsageDay) => {
    if (grouping === 'provider') {
      return day.providerSlices ?? day.slices ?? []
    }
    return day.modelSlices ?? day.slices ?? []
  }

  const slices = selectedDay ? getSlices(selectedDay) : []
  const selectedTotal = selectedDay ? (selectedDay.total ?? selectedDay.input + selectedDay.output) : 0

  return <div className={styles.chartContainer}>
    <div className={styles.chartMain}>
      <div className={styles.chartToolbar}>
        <span className={styles.chartScale}>{t('dashboard.chart.peak', { value: tokens(max) })}</span>
      </div>
      <div className={styles.plot} style={{ gridTemplateColumns: `repeat(${days.length}, minmax(0, 1fr))` }}>
        {days.map(day => {
          const dayVal = day.total ?? day.input + day.output
          const isSelected = selectedDay?.date === day.date
          const daySlices = getSlices(day)
          return <button
            type="button"
            key={day.date}
            className={styles.day}
            aria-pressed={isSelected}
            aria-label={t('dashboard.chart.dayAria', { date: day.date, input: number(day.input), output: number(day.output), requests: number(day.requests) })}
            title={`${day.date} · ${tokens(dayVal)} Tokens`}
            onClick={() => setSelection(day.date)}
          >
            <span className={styles.bar} style={{ height: `${dayVal / max * 100}%` }}>
              {daySlices && daySlices.length > 0 ? (
                daySlices.map(slice => (
                  <i
                    key={slice.id}
                    style={{ flex: slice.total, background: slice.color }}
                    title={`${slice.name}: ${tokens(slice.total)}`}
                  />
                ))
              ) : (
                <i style={{ flex: 1, background: 'var(--loom-color-accent, #e6c188)' }} />
              )}
            </span>
          </button>
        })}
      </div>
      <div className={styles.axis}>
        <span>{days[0]!.date.slice(5).replace('-', '/')}</span>
        {days.length > 2 && <span>{days[Math.floor(days.length / 2)]!.date.slice(5).replace('-', '/')}</span>}
        {days.length > 1 && <span>{days.at(-1)!.date.slice(5).replace('-', '/')}</span>}
      </div>
    </div>
    <div className={styles.chartSidePanel}>
      <div className={styles.sideHeader}>
        <strong>{selectedDay ? selectedDay.date.replace(/-/g, '/') : '—'}</strong>
        <span>{selectedDay ? t('dashboard.requests', { count: number(selectedDay.requests) }) : ''}</span>
      </div>
      {slices.length > 0 ? (
        <div className={styles.sliceList}>
          {slices.map(slice => {
            const brand = grouping === 'provider'
              ? resolveProviderBrand(slice.id === 'others' ? '' : (slice.provider || slice.name))
              : (resolveModelBrand(slice.name) ?? resolveProviderBrand(slice.provider))
            const fallback = grouping === 'provider' ? <Server size={13} /> : <Bot size={13} />
            return (
              <div key={slice.id} className={styles.sliceRow} title={`${slice.name} · ${tokens(slice.total)} Token`}>
                <span className={styles.sliceColorBar} style={{ background: slice.color }} />
                <span className={styles.sliceIcon}>
                  <ModelBrandIcon brand={brand} fallback={fallback} />
                </span>
                <span className={styles.sliceName}>{slice.name}</span>
                <span className={styles.sliceTokens}>{tokens(slice.total)}</span>
              </div>
            )
          })}
        </div>
      ) : (
        <div className={styles.sliceEmpty}>
          <span>{selectedDay && selectedTotal > 0 ? (grouping === 'provider' ? t('dashboard.chart.noProviderBreakdown') : t('dashboard.chart.noModelBreakdown')) : t('dashboard.chart.noUsageDay')}</span>
        </div>
      )}
      <div className={styles.sideTotal}>
        <span>{t('dashboard.chart.dayTotal')}</span>
        <strong>{tokens(selectedTotal)}</strong>
      </div>
    </div>
  </div>
}

function StorageBar({ groups, onSelect, t = defaultT }: { groups: StorageGroup[]; onSelect(group: StorageGroup, button: HTMLButtonElement): void; t?: Translator }) {
  const total = groups.reduce((sum, group) => sum + group.bytes, 0)
  if (!groups.length) return <Empty title={t('dashboard.chart.storageEmptyTitle')} description={t('dashboard.chart.storageEmptyDescription')} />
  return <div><div className={styles.storageBar} aria-label={t('dashboard.chart.storageBarAria')}>{groups.map(group => <button type="button" key={group.id} style={{ ...toneStyle(group.tone), flex: group.bytes / (total || 1) }} title={`${group.name} · ${bytes(group.bytes)}`} aria-label={t('dashboard.chart.storageItemAria', { name: group.name, size: bytes(group.bytes) })} onClick={event => onSelect(group, event.currentTarget)} />)}</div><div className={styles.legend}>{groups.map(group => <button type="button" key={group.id} style={toneStyle(group.tone)} onClick={event => onSelect(group, event.currentTarget)}><span className={styles.dot} /><span>{group.name}</span><strong>{bytes(group.bytes)}</strong></button>)}</div></div>
}

const backupKindLabels: Record<DashboardBackupEntry['kind'], string> = {
  auto: '每日自动',
  manual: '手动备份',
  migration: '迁移前快照',
}

function formatBackupBytes(sizeBytes: number): string {
  if (sizeBytes >= 1024 ** 2) return `${(sizeBytes / 1024 ** 2).toFixed(1)} MiB`
  return `${Math.max(1, Math.round(sizeBytes / 1024))} KiB`
}

function BackupsSection({ backups, creatingBackup, onCreateBackup, t }: {
  backups: DashboardBackupEntry[]
  creatingBackup?: boolean
  onCreateBackup?(): Promise<void> | void
  t: Translator
}) {
  return (
    <Section
      title="历史备份"
      subtitle="自动冷备策略可在「设置 → 常规 → 维护」中配置"
      action={onCreateBackup ? <Button size="small" disabled={creatingBackup} onClick={() => void onCreateBackup()}>{creatingBackup ? t('dashboard.action.backingUp') : t('dashboard.action.backupDatabase')}</Button> : undefined}
    >
      {backups.length ? (
        <div>
          {backups.map(entry => (
            <div className={styles.dataRow} key={entry.path}>
              <span className={styles.rowCopy}>
                <span className={styles.dataRowTitle}>
                  <strong>{entry.filename}</strong>
                  <span className={`${styles.dataBadge} ${entry.kind === 'auto' ? styles.dataBadgeAccent : ''}`}>{backupKindLabels[entry.kind]}</span>
                </span>
                <small>{formatDateTime(entry.createdAt)}</small>
                <span className={styles.dataPath} title={entry.path}>{entry.path}</span>
              </span>
              <span className={styles.rowValue}>
                <strong>{formatBackupBytes(entry.sizeBytes)}</strong>
              </span>
            </div>
          ))}
        </div>
      ) : (
        <Empty title="暂无历史备份" description="点击右上角立即备份，或在设置中开启每日自动冷备。" />
      )}
    </Section>
  )
}

const trashKindLabels: Record<DashboardTrashEntityKind, string> = {
  card: '角色卡',
  preset: '预设',
  lore: '世界书',
  timeline: '剧情线',
}

function remainingDaysText(expiresAt: string): string {
  const remainingMs = Date.parse(expiresAt) - Date.now()
  if (Number.isNaN(remainingMs) || remainingMs <= 0) return '即将自动清理'
  const days = Math.max(1, Math.ceil(remainingMs / (24 * 60 * 60 * 1000)))
  return `剩余 ${days} 天自动清理`
}

function TrashSection({ items, filter, onFilterChange, busy, onRestore, onDelete, onEmpty }: {
  items: DashboardTrashItem[]
  filter: 'all' | DashboardTrashEntityKind
  onFilterChange(next: 'all' | DashboardTrashEntityKind): void
  busy?: boolean
  onRestore?(id: string): Promise<void> | void
  onDelete?(id: string, displayName: string): Promise<void> | void
  onEmpty?(): Promise<void> | void
}) {
  const filtered = filter === 'all' ? items : items.filter(item => item.entityKind === filter)
  const handleEmpty = async () => {
    if (!onEmpty || !items.length) return
    const ok = await confirm({
      title: '清空回收站',
      message: `确定要彻底删除回收站中的全部 ${items.length} 个项目吗？此操作无法撤销。`,
      confirmText: '清空回收站',
      danger: true,
    })
    if (ok) await onEmpty()
  }
  const handleDelete = async (item: DashboardTrashItem) => {
    if (!onDelete) return
    const ok = await confirm({
      title: '彻底删除',
      message: `确定要彻底删除「${item.displayName}」吗？此操作无法撤销。`,
      confirmText: '彻底删除',
      danger: true,
    })
    if (ok) await onDelete(item.id, item.displayName)
  }
  return (
    <Section
      title="回收站"
      subtitle="软删除的项目会在此保留 30 天，期间可随时恢复"
      action={(
        <div className={styles.sectionActions}>
          <select
            className={styles.cleanSelect}
            aria-label="筛选回收站资产类型"
            value={filter}
            onChange={event => onFilterChange(event.target.value as 'all' | DashboardTrashEntityKind)}
          >
            <option value="all">全部类型</option>
            <option value="card">角色卡</option>
            <option value="preset">预设</option>
            <option value="lore">世界书</option>
            <option value="timeline">剧情线</option>
          </select>
          {onEmpty && items.length > 0 ? (
            <Button size="small" variant="ghost" disabled={busy} onClick={() => void handleEmpty()}>
              <Trash2 size={14} />清空回收站
            </Button>
          ) : null}
        </div>
      )}
    >
      {filtered.length ? (
        <div>
          {filtered.map(item => (
            <div className={styles.dataRow} key={item.id}>
              <span className={styles.rowCopy}>
                <span className={styles.dataRowTitle}>
                  <strong>{item.displayName}</strong>
                  <span className={styles.dataBadge}>{trashKindLabels[item.entityKind]}</span>
                </span>
                <small>删除于 {formatDateTime(item.deletedAt)} · {remainingDaysText(item.expiresAt)}</small>
              </span>
              <span className={styles.dataRowActions}>
                {onRestore ? (
                  <Button size="small" disabled={busy} onClick={() => void onRestore(item.id)}>
                    <RotateCcw size={13} />恢复
                  </Button>
                ) : null}
                {onDelete ? (
                  <Button size="small" variant="ghost" disabled={busy} onClick={() => void handleDelete(item)}>
                    彻底删除
                  </Button>
                ) : null}
              </span>
            </div>
          ))}
        </div>
      ) : (
        <Empty
          title={items.length ? '该分类下暂无项目' : '回收站为空'}
          description={items.length ? '切换上方筛选条件可查看其他类型的已删除项目。' : '删除的角色卡、预设、世界书和剧情线会先进入这里保留 30 天。'}
        />
      )}
    </Section>
  )
}
