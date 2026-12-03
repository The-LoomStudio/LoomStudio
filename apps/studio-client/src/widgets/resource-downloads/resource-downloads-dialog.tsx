import { t as defaultDialogT } from '../../shared/i18n/index.js'
import { useCallback, useEffect, useRef, useState } from 'react'
import { Button, Dialog } from '@loom-studio/ui'
import { Download, RefreshCw } from 'lucide-react'
import type { ResourceCandidate, ResourceDownloadTask, ResourceKind, ResourceUpdateRecord, ResourceDependency } from '../../../../studio-server/src/resource-downloads/types.js'
import { MasterDetailWorkbench } from '../../shared/ui/master-detail-workbench/master-detail-workbench.js'
import { formatDateTime, t as defaultT, type Translator } from '../../shared/i18n/index.js'
import styles from './resource-downloads-dialog.module.scss'

export type ResourceDownloadsApi = {
  resolve(input: { url: string; kind: ResourceKind; ref?: string; adapterId?: string }): Promise<{ candidates: ResourceCandidate[]; adapters?: { id: string }[] }>
  start(input: { candidateId: string }): Promise<ResourceDownloadTask>
  list(): Promise<ResourceDownloadTask[]>
  cancel(id: string): Promise<ResourceDownloadTask>
  retry(id: string): Promise<ResourceDownloadTask>
  prepareDependencies(id: string): Promise<{ dependencies: ResourceDependency[]; candidates: ResourceCandidate[]; unsupported?: string }>
  listUpdates(): Promise<ResourceUpdateRecord[]>
  checkUpdates(input?: { force?: boolean }): Promise<ResourceUpdateRecord[]>
  ignore(input: { id: string; candidateId?: string }): Promise<ResourceUpdateRecord>
  acknowledge(id: string): Promise<ResourceUpdateRecord>
  updatePolicy(input: { id: string; prerelease?: boolean; fixed?: boolean }): Promise<ResourceUpdateRecord>
}

function bytes(value: number): string {
  if (value < 1024) return `${value} B`
  if (value < 1024 * 1024) return `${(value / 1024).toFixed(1)} KB`
  return `${(value / (1024 * 1024)).toFixed(1)} MB`
}

export function ResourceDownloadsDialog(props: {
  open: boolean
  onClose(): void
  api: ResourceDownloadsApi
  kind: ResourceKind
  onUseTask(task: ResourceDownloadTask): Promise<void>
  onOpenLogs?(taskId: string): void
  t?: Translator
}) {
  const t = props.t ?? defaultT
  return <Dialog closeLabel={defaultDialogT('common.close')} open={props.open} onClose={props.onClose} title={t('downloads.title')} layout="workbench" className={styles.dialog}>
    {props.open && <ResourceDownloadsPanel api={props.api} kind={props.kind} onUseTask={props.onUseTask} onOpenLogs={props.onOpenLogs} t={t} />}
  </Dialog>
}

export function ResourceDownloadsPanel(props: {
  api: ResourceDownloadsApi
  kind: ResourceKind
  onUseTask(task: ResourceDownloadTask): Promise<void>
  onOpenLogs?(taskId: string): void
  t?: Translator
}) {
  const t = props.t ?? defaultT
  const statusLabels: Record<ResourceDownloadTask['status'], string> = {
    queued: t('downloads.task.status.queued'), downloading: t('downloads.task.status.downloading'), ready: t('downloads.task.status.ready'), failed: t('downloads.task.status.failed'), cancelled: t('downloads.task.status.cancelled'), interrupted: t('downloads.task.status.interrupted'),
  }
  const phaseLabels: Record<ResourceDownloadTask['phase'], string> = {
    waiting: t('downloads.phase.waiting'), fetching: t('downloads.phase.fetching'), validating: t('downloads.phase.validating'), staged: t('downloads.phase.staged'), failed: t('downloads.phase.failed'), cancelled: t('downloads.phase.cancelled'),
  }
  const updateLabels: Record<ResourceUpdateRecord['status'], string> = {
    unchecked: t('downloads.update.unchecked'), available: t('downloads.update.available'), current: t('downloads.update.current'), unsupported: t('downloads.update.unsupported'), failed: t('downloads.update.failed'), unavailable: t('downloads.update.unavailable'),
  }
  const time = formatDateTime
  const [url, setUrl] = useState('')
  const [ref, setRef] = useState('')
  const [candidates, setCandidates] = useState<ResourceCandidate[]>([])
  const [adapters, setAdapters] = useState<Array<{ id: string }>>([])
  const [candidateId, setCandidateId] = useState('')
  const [tasks, setTasks] = useState<ResourceDownloadTask[]>([])
  const [updates, setUpdates] = useState<ResourceUpdateRecord[]>([])
  const [selectedId, setSelectedId] = useState('')
  const [pane, setPane] = useState<'master' | 'detail'>('master')
  const [tab, setTab] = useState<'tasks' | 'updates'>('tasks')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [loadError, setLoadError] = useState('')
  const [updateLoadError, setUpdateLoadError] = useState('')
  const [message, setMessage] = useState('')
  const [dependencies, setDependencies] = useState<ResourceCandidate[]>([])
  const mounted = useRef(true)
  const operation = useRef(false)
  const resolveGeneration = useRef(0)
  const tasksRef = useRef(tasks)
  tasksRef.current = tasks
  const task = tasks.find(item => item.id === selectedId)
  const candidate = candidates.find(item => item.id === candidateId)

  const refreshTasks = useCallback(async () => {
    try {
      const nextTasks = await props.api.list()
      if (!mounted.current) return
      setTasks(nextTasks)
      setLoadError('')
    } catch (cause) { if (mounted.current) setLoadError(cause instanceof Error ? cause.message : String(cause)) }
  }, [props.api])
  const refreshUpdates = useCallback(async () => {
    try {
      const nextUpdates = await props.api.listUpdates()
      if (!mounted.current) return
      setUpdates(nextUpdates)
      setUpdateLoadError('')
    } catch (cause) { if (mounted.current) setUpdateLoadError(cause instanceof Error ? cause.message : String(cause)) }
  }, [props.api])
  const refresh = useCallback(async () => {
    await Promise.all([refreshTasks(), refreshUpdates()])
  }, [refreshTasks, refreshUpdates])
  useEffect(() => {
    mounted.current = true
    void refresh()
    let timer: ReturnType<typeof setTimeout>
    let stopped = false
    async function tick() {
      if (stopped) return
      if (document.visibilityState === 'visible' && tasksRef.current.some(item => item.status === 'queued' || item.status === 'downloading')) await refreshTasks()
      if (!stopped) timer = setTimeout(() => void tick(), 1200)
    }
    timer = setTimeout(() => void tick(), 1200)
    const onFocus = () => { if (document.visibilityState === 'visible') void refresh() }
    window.addEventListener('focus', onFocus)
    document.addEventListener('visibilitychange', onFocus)
    return () => { mounted.current = false; stopped = true; clearTimeout(timer); window.removeEventListener('focus', onFocus); document.removeEventListener('visibilitychange', onFocus) }
  }, [refresh, refreshTasks])
  async function run(work: () => Promise<void>) {
    if (operation.current) return
    operation.current = true; setBusy(true); setError(''); setMessage('')
    try { await work() }
    catch (cause) { if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { operation.current = false; if (mounted.current) setBusy(false) }
  }
  function selectTask(id: string) { setSelectedId(id); setDependencies([]); setPane('detail'); setError(''); setMessage('') }
  async function resolve(adapterId?: string) {
    const generation = ++resolveGeneration.current
    const result = await props.api.resolve({ url: url.trim(), kind: props.kind, ...(ref.trim() ? { ref: ref.trim() } : {}), ...(adapterId ? { adapterId } : {}) })
    if (!mounted.current || resolveGeneration.current !== generation) return
    setCandidates(result.candidates); setCandidateId((result.candidates.find(candidate => candidate.recommended) ?? result.candidates[0])?.id ?? ''); setAdapters(result.adapters ?? [])
    if (!result.candidates.length && !result.adapters?.length) setMessage(t('downloads.candidatesEmpty'))
  }
  async function start(id: string) {
    const next = await props.api.start({ candidateId: id })
    if (!mounted.current) return
    setTasks(current => [next, ...current.filter(item => item.id !== next.id)])
    selectTask(next.id); setTab('tasks')
  }
  async function taskAction(action: (id: string) => Promise<ResourceDownloadTask>, id: string) {
    const next = await action(id)
    if (mounted.current) setTasks(current => [next, ...current.filter(item => item.id !== next.id)])
  }
  async function updatePolicy(id: string, policy: { prerelease?: boolean; fixed?: boolean }) {
    const record = await props.api.updatePolicy({ id, ...policy })
    if (!mounted.current) return
    setUpdates(current => current.map(item => item.id === id ? record : item))
    setMessage(t('downloads.policySaved'))
  }
  const available = updates.filter(item => item.kind === props.kind && item.status === 'available' && item.candidate?.id !== item.ignoredCandidate)
  const showUpdatesTab = props.kind !== 'extension'
  return <div className={styles.panel}>
    <MasterDetailWorkbench navigationScope="local" defaultMasterWidth={300} t={t} hasSelection={(showUpdatesTab && tab === 'updates') || !!task} mobilePane={pane} onMobilePaneChange={setPane} backLabel={t('downloads.list')} master={<div className={styles.master}>
      {showUpdatesTab ? (
        <div className={styles.tabs}>
          <Button variant={tab === 'tasks' ? 'default' : 'ghost'} onClick={() => setTab('tasks')}>{t('downloads.tab.tasks')}</Button>
          <Button variant={tab === 'updates' ? 'default' : 'ghost'} onClick={() => { setTab('updates'); setPane('detail') }}>{t('downloads.tab.updates', { count: available.length || '' })}</Button>
        </div>
      ) : null}
      <form className={styles.source} onSubmit={event => { event.preventDefault(); void run(() => resolve()) }}>
        <label>{t('downloads.sourceLink')}<input type="url" required value={url} disabled={busy} placeholder={t('downloads.urlPlaceholder')} onChange={event => { resolveGeneration.current++; setUrl(event.target.value); setCandidates([]); setAdapters([]) }} /></label>
        <details><summary>{t('downloads.gitVersion')}</summary><input aria-label={t('downloads.gitRefAria')} value={ref} disabled={busy} placeholder={t('downloads.gitRefPlaceholder')} onChange={event => { resolveGeneration.current++; setRef(event.target.value); setCandidates([]) }} /></details>
        <Button type="submit" disabled={busy || !url.trim()}>{busy ? t('downloads.processing') : t('downloads.identify')}</Button>
        {!!adapters.length && <div><p>{t('downloads.chooseAdapter')}</p>{adapters.map(adapter => <Button key={adapter.id} disabled={busy} onClick={() => void run(() => resolve(adapter.id))}>{adapter.id}</Button>)}</div>}
        {!!candidates.length && <><label>{t('downloads.version')}<select value={candidateId} disabled={busy} onChange={event => setCandidateId(event.target.value)}>{candidates.map(item => <option key={item.id} value={item.id}>{item.name} · {item.version ?? item.revision?.slice(0, 12) ?? t('downloads.file')}{item.prerelease ? ` · ${t('downloads.prerelease')}` : ''}{item.recommended ? ` · ${t('downloads.recommended')}` : ''}{item.dependencyTarget === 'card' ? ` · ${t('downloads.cardDependency')}` : item.dependencyTarget === 'global' ? ` · ${t('downloads.globalDependency')}` : ''}</option>)}</select></label>{candidate?.description && <p>{candidate.description}</p>}<Button disabled={busy || !candidate} onClick={() => void run(() => start(candidateId))}><Download size={14} />{t('downloads.downloadToStaging')}</Button></>}
      </form>
      {loadError && <div role="alert"><p>{loadError}</p><Button disabled={busy} onClick={() => void refresh()}>{t('downloads.reload')}</Button></div>}
      {updateLoadError && <div role="alert"><p>{updateLoadError}</p><Button disabled={busy} onClick={() => void refreshUpdates()}>{t('downloads.reloadUpdates')}</Button></div>}
      <div className={styles.taskList}>{tasks.filter(item => (item.kind === props.kind || (props.kind === 'card' && item.dependencyTarget === 'card'))).map(item => <button key={item.id} className={styles.taskRow} aria-pressed={selectedId === item.id} onClick={() => { setTab('tasks'); selectTask(item.id) }}><strong>{item.name}</strong><span>{item.version ?? t('downloads.versionUndeclared')} · {statusLabels[item.status]}{item.dependencyTarget === 'card' ? ` · ${t('downloads.cardDependency')}` : item.dependencyTarget === 'global' ? ` · ${t('downloads.globalDependency')}` : ''}</span></button>)}{!tasks.some(item => item.kind === props.kind || (props.kind === 'card' && item.dependencyTarget === 'card')) && <p>{t('downloads.noTasks')}</p>}</div>
    </div>}>
      <div className={styles.detail}>
        {error && <p role="alert" className={styles.feedback}>{error}</p>}{message && <p role="status" className={styles.feedback}>{message}</p>}
        {tab === 'updates' ? <>
          <div className={styles.title}><h2>{t('downloads.updates.title')}</h2><Button disabled={busy} onClick={() => void run(async () => { const result = await props.api.checkUpdates({ force: true }); if (mounted.current) setUpdates(result) })}><RefreshCw size={14} />{t('downloads.checkUpdates')}</Button></div>
          <p>{t('downloads.checkHint')}</p>
          {updates.filter(item => item.kind === props.kind).map(item => {
            const next = item.candidate
            const existing = next && tasks.find(download => download.dependencyTarget === next.dependencyTarget && (download.candidateId === next.id || (download.source.adapterId === next.source.adapterId && download.source.resourceId === next.source.resourceId && download.source.url === next.source.url && !!(next.version || next.revision) && download.version === next.version && download.revision === next.revision)) && ['ready', 'queued', 'downloading'].includes(download.status))
            return <section className={styles.update} key={item.id}>
              <h3>{item.name}</h3><p>{t('downloads.current')} {item.installedVersion} · {item.fixed ? t('downloads.fixedVersion') : updateLabels[item.status]}</p>
              {item.checkedAt && <small>{t('downloads.lastChecked', { time: time(item.checkedAt) })}</small>}
              {item.error && <p role="alert">{item.error}</p>}
              <details className={styles.policy}>
                <summary>{t('downloads.updateOptions')}</summary>
                <label><input type="checkbox" checked={item.prerelease} disabled={busy} onChange={event => { const prerelease = event.currentTarget.checked; void run(() => updatePolicy(item.id, { prerelease })) }} />{t('downloads.acceptPrerelease')}</label>
                <label><input type="checkbox" checked={item.fixed} disabled={busy || item.sourcePinned} onChange={event => { const fixed = event.currentTarget.checked; void run(() => updatePolicy(item.id, { fixed })) }} />{t('downloads.fixCurrent')}</label>
                <small>{item.sourcePinned ? t('downloads.sourcePinnedHint') : t('downloads.unfixHint')}</small>
              </details>
              {next && item.status === 'available' && <>
                <p>{t('downloads.availableVersion')} {next.version ?? t('downloads.undeclared')}{next.prerelease ? ` · ${t('downloads.prerelease')}` : ''}{existing?.status === 'ready' ? ` · ${t('downloads.downloadedPending')}` : ''}</p>
                <div className={styles.actions}>
                  <Button disabled={busy} onClick={() => { if (existing) { setTab('tasks'); selectTask(existing.id) } else void run(() => start(next.id)) }}>{existing ? t('downloads.viewTask') : t('downloads.downloadNew')}</Button>
                  <Button variant="ghost" disabled={busy} onClick={() => void run(async () => { await props.api.acknowledge(item.id); if (mounted.current) setMessage(t('downloads.ackMessage')); await refresh() })}>{t('downloads.ackLater')}</Button>
                  <Button variant="ghost" disabled={busy || item.ignoredCandidate === next.id} onClick={() => void run(async () => { await props.api.ignore({ id: item.id, candidateId: next.id }); await refresh() })}>{item.ignoredCandidate === next.id ? t('downloads.ignored') : t('downloads.ignore')}</Button>
                </div>
              </>}
            </section>
          })}
          {!updates.some(item => item.kind === props.kind) && <p>{t('downloads.updatesEmpty')}</p>}
        </> : task ? <>
          <small>{t(task.kind === 'extension' ? 'downloads.kind.extension' : task.kind === 'card' ? 'downloads.kind.card' : 'downloads.kind.preset')}</small><h2>{task.name}</h2>{task.dependencyTarget && <p>{task.dependencyTarget === 'card' ? t('downloads.cardPrivateHint') : t('downloads.globalDependencyHint')}</p>}<p role="status">{statusLabels[task.status]} · {phaseLabels[task.phase]}</p>
          {(task.status === 'queued' || task.status === 'downloading') && <progress aria-label={t('downloads.downloadProgress')} max={task.totalBytes || undefined} value={task.totalBytes ? task.receivedBytes : undefined} />}
          <p>{bytes(task.receivedBytes)}{task.totalBytes ? ` / ${bytes(task.totalBytes)}` : ''}</p>
          <dl className={styles.metadata}><dt>{t('downloads.meta.source')}</dt><dd>{task.source.url}</dd>{task.version && <><dt>{t('downloads.meta.packageVersion')}</dt><dd>{task.version}</dd></>}<dt>{t('downloads.meta.startedAt')}</dt><dd>{time(task.createdAt)}</dd><dt>{t('downloads.meta.lastStatus')}</dt><dd>{time(task.updatedAt)}</dd></dl>
          {task.error && <p role="alert">{task.error}</p>}
          <div className={styles.actions}>{(task.status === 'queued' || task.status === 'downloading') && <Button disabled={busy} onClick={() => void run(() => taskAction(id => props.api.cancel(id), task.id))}>{t('downloads.cancelDownload')}</Button>}{['failed', 'cancelled', 'interrupted'].includes(task.status) && <Button disabled={busy} onClick={() => void run(() => taskAction(id => props.api.retry(id), task.id))}>{t('downloads.redownload')}</Button>}{task.status === 'ready' && <Button disabled={busy} onClick={() => void run(async () => { await props.onUseTask(task); await refresh() })}>{task.kind === 'extension' ? t('downloads.viewInstallConfirm') : t('downloads.continueImport')}</Button>}{props.onOpenLogs && <Button variant="ghost" onClick={() => props.onOpenLogs?.(task.id)}>{t('downloads.viewTaskLogs')}</Button>}</div>
          {task.status === 'ready' && <p>{t('downloads.stagingHint')}</p>}
          {task.status === 'ready' && <section className={styles.dependencies}><h3>{t('downloads.dependencies.title')}</h3><ul>{task.dependencies.map((item, index) => <li key={`${item.id}:${item.target ?? ''}:${item.requestedBy ?? ''}:${index}`}>{item.id} · {item.version ?? t('downloads.dependencies.versionUndeclared')}{item.target ? ` · ${item.target === 'card' ? t('downloads.dependencies.currentCharacter') : t('downloads.dependencies.global')}` : ''}{item.requestedBy ? ` · ${t('downloads.dependencies.from', { name: item.requestedBy })}` : ''}{item.embedded ? ` · ${t('downloads.dependencies.embedded')}` : !item.source ? ` · ${t('downloads.dependencies.noSource')}` : ''}</li>)}</ul><Button disabled={busy} onClick={() => void run(async () => { const result = await props.api.prepareDependencies(task.id); if (mounted.current) { setDependencies(result.candidates); setTasks(current => current.map(item => item.id === task.id ? { ...item, dependencies: result.dependencies } : item)); if (result.unsupported) setMessage(result.unsupported); else if (!result.candidates.length) setMessage(t('downloads.dependencies.noCandidates')) } })}>{t('downloads.prepareDependencies')}</Button>{dependencies.map(item => <div key={item.id} className={styles.dependency}><span>{item.name} · {item.version ?? t('downloads.specifiedVersion')}{item.dependencyTarget === 'card' ? ` · ${t('downloads.cardDependency')}` : item.dependencyTarget === 'global' ? ` · ${t('downloads.globalDependency')}` : ''}</span><Button disabled={busy} onClick={() => void run(() => start(item.id))}>{t('downloads.action.download')}</Button></div>)}</section>}
        </> : <div className={styles.empty}><Download size={26} /><h2>{t('downloads.empty.title')}</h2><p>{t('downloads.empty.description')}</p></div>}
      </div>
    </MasterDetailWorkbench>
  </div>
}
