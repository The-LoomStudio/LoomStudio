import { t as defaultDialogT } from '../../shared/i18n/index.js'
import { InfoDialog } from '../../shared/ui/info-dialog/info-dialog.js'
import { useCallback, useEffect, useRef, useState, useId, type ReactNode, type FormEvent } from 'react'
import { Button, Checkbox, Dialog } from '@loom-studio/ui'
import { BookOpen, RefreshCw, Settings2, Sparkles, X } from 'lucide-react'
import type { StudioApi } from '../../shared/api/studio-api.js'
import { LongTextEditor } from '../../shared/ui/long-text-editor/long-text-editor.js'
import { useSessionSummaryStatus } from '../../features/sessions/model/use-session-summary-status.js'
import styles from './session-memory.module.scss'
import { useTokenCounts } from '../../shared/tokenizer/use-token-counts.js'
import { formatTime, t as defaultT, type MessageKey, type Translator } from '../../shared/i18n/index.js'

type Props = { navigation?: ReactNode; api: StudioApi; sessionId: string; branchId?: string; onSaved?(sessionId: string): Promise<void>; t?: Translator }
type Memory = Awaited<ReturnType<StudioApi['agentSessions']['memory']>>
type Policy = Memory['policy']
const fields: ReadonlyArray<{ key: 'maxTokens' | 'bufferFloors' | 'triggerFloors' | 'triggerTokens'; label: MessageKey; min: number }> = [
  { key: 'maxTokens', label: 'sessionMemory.field.maxTokens', min: 1 },
  { key: 'bufferFloors', label: 'sessionMemory.field.bufferFloors', min: 0 },
  { key: 'triggerFloors', label: 'sessionMemory.field.triggerFloors', min: 1 },
  { key: 'triggerTokens', label: 'sessionMemory.field.triggerTokens', min: 1 },
] as const

export function SessionMemory(props: Props) {
  return <SessionMemoryContent key={`${props.sessionId}:${props.branchId ?? ''}`} {...props} />
}

function SessionMemoryContent({ api, sessionId, branchId, onSaved, navigation, t: propT }: Props) {
  const t = propT ?? defaultT
  const statusLabels: Record<string, string> = { idle: t('sessionMemory.status.idle'), preparing: t('sessionMemory.status.preparing'), ready: t('sessionMemory.status.ready'), adopted: t('sessionMemory.status.adopted'), failed: t('sessionMemory.status.failed') }
  const formId = useId()
  const [settingsOpen, setSettingsOpen] = useState(false)
  const [memory, setMemory] = useState<Memory>()
  const [draft, setDraft] = useState<Policy>()
  const [dirty, setDirty] = useState(false)
  const [error, setError] = useState<string>()
  const [loadError, setLoadError] = useState<string>()
  const [busy, setBusy] = useState<'save' | 'summarize' | 'cancel'>()
  const [edit, setEdit] = useState<{ id: string; entryCount: number; original: string; content: string }>()
  const [savingSummary, setSavingSummary] = useState(false)
  const [editError, setEditError] = useState<string>()
  const [saved, setSaved] = useState(false)
  useEffect(() => {
    if (busy !== 'summarize' || typeof PerformanceObserver === 'undefined'
      || !PerformanceObserver.supportedEntryTypes.includes('longtask')) return
    let count = 0
    let longestMs = 0
    const observer = new PerformanceObserver(list => {
      for (const entry of list.getEntries()) { count++; longestMs = Math.max(longestMs, entry.duration) }
    })
    observer.observe({ type: 'longtask' })
    return () => {
      for (const entry of observer.takeRecords()) { count++; longestMs = Math.max(longestMs, entry.duration) }
      observer.disconnect()
      if (count) console.warn('[Loom Session summary] Main-thread stalls', { count, longestMs: Math.round(longestMs) })
    }
  }, [busy])
  const mounted = useRef(true)
  const request = useRef(0)
  const dirtyRef = useRef(false)
  useEffect(() => {
    mounted.current = true
    return () => { mounted.current = false; request.current++ }
  }, [])
  const refresh = useCallback(async () => {
    const current = ++request.current
    try {
      const next = await api.agentSessions.memory({ agentSessionId: sessionId, branchId })
      if (!mounted.current || current !== request.current) return
      setMemory(next)
      if (!dirtyRef.current) setDraft(next.policy)
      setLoadError(undefined)
    } catch (cause) {
      if (mounted.current && current === request.current) setLoadError(cause instanceof Error ? cause.message : String(cause))
    }
  }, [api, sessionId, branchId])
  const { status, error: statusError } = useSessionSummaryStatus(api, sessionId)
  const active = status.state === 'preparing' || status.state === 'ready'
  useEffect(() => { void refresh() }, [refresh, status.taskId, status.state, status.summaryEntryId])

  async function saveSummary() {
    if (!edit) return
    setSavingSummary(true)
    setEditError(undefined)
    try {
      await api.agentSessions.updateSummary({ agentSessionId: sessionId, branchId, expectedSummaryId: edit.id,
        expectedEntryCount: edit.entryCount, content: edit.content })
      if (!mounted.current) return
      setEdit(undefined)
      await refresh()
      await onSaved?.(sessionId)
    } catch (cause) { if (mounted.current) setEditError(cause instanceof Error ? cause.message : String(cause)) }
    finally { if (mounted.current) setSavingSummary(false) }
  }
  function changePolicy(next: Policy) {
    dirtyRef.current = true
    setDirty(true)
    setSaved(false)
    setDraft(next)
  }
  async function act(action: 'save' | 'summarize' | 'cancel') {
    setBusy(action)
    setError(undefined)
    try {
      if (action === 'save' && draft) {
        await api.agentSessions.update({ agentSessionId: sessionId, summaryPolicy: draft })
        if (!mounted.current) return
        dirtyRef.current = false
        setDirty(false)
        setSaved(true)
      } else if (action === 'summarize') {
        await api.agentSessions.summarize({ agentSessionId: sessionId, branchId })
      } else if (action === 'cancel') {
        await api.agentSessions.cancelSummary(sessionId)
      }
      if (mounted.current) await refresh()
    } catch (cause) {
      if (mounted.current) setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      if (mounted.current) setBusy(undefined)
    }
  }
  function save(event: FormEvent) {
    event.preventDefault()
    void act('save')
  }
  const summary = memory?.summary?.entry.kind === 'work-summary' ? memory.summary.entry : undefined
  return <section className={styles.panel} aria-label={t('sessionMemory.aria')}>
    <header className={styles.header}>
      {navigation ?? <h3>{t('sessionMemory.title')}</h3>}
      <div className={styles.actions}>
        <Button size="small" variant="ghost" disabled={!!busy} onClick={() => void refresh()} title={t('sessionMemory.refresh')} aria-label={t('sessionMemory.refresh')}><RefreshCw size={15} /></Button>
        <Button size="small" variant="ghost" disabled={!memory} onClick={() => setSettingsOpen(true)} title={t('sessionMemory.settings')} aria-label={t('sessionMemory.settings')}><Settings2 size={16} /></Button>
        {active || busy === 'summarize'
          ? <Button size="small" disabled={busy === 'cancel' || busy === 'save'} onClick={() => void act('cancel')}><X size={14} />{t('sessionMemory.cancel')}</Button>
          : <Button size="small" disabled={!memory || !!busy} onClick={() => void act('summarize')}><Sparkles size={14} />{t('sessionMemory.summarizeNow')}</Button>}
      </div>
    </header>
    <div className={styles.body}>
      <div className={styles.bodyContent}>
      {(error || loadError || statusError || status.error) && <p className={styles.error} role="alert">{error || loadError || statusError || status.error}</p>}
      {!memory && !loadError && <div className={styles.empty} role="status"><p>{t('sessionMemory.loading')}</p></div>}
      {memory && (summary ? <article className={styles.summary}>
        <div className={styles.coverageDetails}>
            <span>{t('sessionMemory.summarizedTo', { position: memory.coverage.messages.retired })}{memory.coverage.messages.total > memory.coverage.messages.retired ? ` · ${t('sessionMemory.sourceRetained', { from: memory.coverage.messages.retired + 1, to: memory.coverage.messages.total })}` : ''} · {t('sessionMemory.updatedAt', { time: formatTime(memory.summary!.createdAt, undefined, { hour: '2-digit', minute: '2-digit' }) })}</span>
          <InfoDialog title={t('sessionMemory.coverageTitle')}>
        <div className={styles.coverage} aria-label={t('sessionMemory.coverageAria')}>
          <p role="status">{active || status.state === 'failed' ? statusLabels[status.state] : memory.policy.enabled ? t('sessionMemory.autoOn') : t('sessionMemory.manual')}</p>
          <p><strong>{t('sessionMemory.replacement')}</strong> · {memory.coverage.messages.retired ? t('sessionMemory.replacementText', { retired: memory.coverage.messages.retired }) : t('sessionMemory.noReplacement')}{t('sessionMemory.historyAvailable')}</p>
          <p><strong>{t('sessionMemory.sourceBuffer')}</strong> · {memory.coverage.messages.source > memory.coverage.messages.retired
            ? t('sessionMemory.sourceBufferText', { from: memory.coverage.messages.retired + 1, to: memory.coverage.messages.source })
            : t('sessionMemory.noBuffer')}。</p>
          {memory.coverage.messages.total > memory.coverage.messages.source && <p><strong>{t('sessionMemory.newAfterHandoff')}</strong> · {t('sessionMemory.newAfterHandoffText', { from: memory.coverage.messages.source + 1, to: memory.coverage.messages.total })}</p>}
          <p>{t('sessionMemory.sequenceHint')}</p>
        </div>
          </InfoDialog>
        </div>
        <LongTextEditor key={memory.summary!.id} label={t('sessionMemory.summaryLabel')} hideLabel headerExtra={<SummaryTokenCount text={summary.content} sessionId={sessionId} maxTokens={memory.policy.maxTokens} t={t} />} value={summary.content} disabled={active || !!busy}
          mode="preview" onModeChange={() => {
            if (active || busy) return
            setEditError(undefined)
            setEdit({ id: memory.summary!.id, entryCount: memory.session.entryCount, original: summary.content, content: summary.content })
          }} onChange={() => {}} onCommit={() => {}}
          previewModeLabel={t('sessionMemory.preview')} sourceModeLabel={t('sessionMemory.editSummary')} previewEmptyLabel={t('sessionMemory.summaryEmpty')} disableCodeWrapLabel={t('sessionMemory.disableWrap')} enableCodeWrapLabel={t('sessionMemory.enableWrap')}
          clearLabel={t('sessionMemory.clear')} clearedLabel={t('sessionMemory.cleared')} copiedLabel={t('sessionMemory.copied')} copyFailedLabel={t('sessionMemory.copyFailed')} copyLabel={t('sessionMemory.copyAll')}
          restoreInitialLabel={t('sessionMemory.restoreInitial')} undoEditLabel={t('sessionMemory.undoEdit')} undoLabel={t('sessionMemory.undo')} minHeight={360} />
        {summary.boundary && <footer className={styles.boundary}>{t('sessionMemory.boundaryText', { retired: summary.boundary.retiredThroughSequence, source: summary.boundary.sourceThroughSequence })}</footer>}
      </article> : <div className={styles.empty}>
        <BookOpen size={32} strokeWidth={1.4} />
        <h3>{active ? t('sessionMemory.organizing') : t('sessionMemory.noSummary')}</h3>
        <p>{active ? t('sessionMemory.organizingHint') : t('sessionMemory.noSummaryHint')}</p>
        <span>{t('sessionMemory.sharedHint')}</span>
      </div>)}
      </div>
    </div>
    <Dialog closeLabel={defaultDialogT('common.close')} open={!!edit} title={t('sessionMemory.editTitle')} description={t('sessionMemory.editDescription')}
      onClose={() => { if (!savingSummary && edit?.content === edit?.original) setEdit(undefined) }}
      dismissible={!savingSummary && edit?.content === edit?.original}
      actions={<><Button variant="secondary" disabled={savingSummary} onClick={() => setEdit(undefined)}>{edit?.content !== edit?.original ? t('sessionMemory.discardChanges') : t('sessionMemory.cancelAction')}</Button>
        <Button disabled={savingSummary || active || !edit?.content.trim() || edit.content === edit.original} onClick={() => void saveSummary()}>{savingSummary ? t('sessionMemory.saving') : t('sessionMemory.saveSummary')}</Button></>}>
      {edit && <LongTextEditor key={edit.id} sourceOnly mode="source" label={t('sessionMemory.summaryContent')} headerExtra={<SummaryTokenCount text={edit.content} sessionId={sessionId} maxTokens={memory?.policy.maxTokens} t={t} />} value={edit.content} disabled={savingSummary}
        onChange={content => setEdit(value => value && { ...value, content })} onCommit={content => setEdit(value => value && { ...value, content })}
        clearLabel={t('sessionMemory.clear')} clearedLabel={t('sessionMemory.cleared')} copiedLabel={t('sessionMemory.copied')} copyFailedLabel={t('sessionMemory.copyFailed')} copyLabel={t('sessionMemory.copyAll')}
        restoreInitialLabel={t('sessionMemory.restoreInitial')} undoEditLabel={t('sessionMemory.undoEdit')} undoLabel={t('sessionMemory.undo')} minHeight={360} />}
      <p className={styles.hint}>{t('sessionMemory.summaryLimit', { count: memory?.policy.maxTokens ?? '—' })}</p>
      {editError && <p className={styles.error} role="alert">{editError}</p>}
    </Dialog>
    <Dialog closeLabel={defaultDialogT('common.close')} open={settingsOpen} onClose={() => setSettingsOpen(false)} dismissible={busy !== 'save'} closeOnBackdrop title={t('sessionMemory.settingsTitle')}
      description={t('sessionMemory.settingsDescription')}
      actions={<><Button variant="secondary" disabled={busy === 'save'} onClick={() => setSettingsOpen(false)}>{t('sessionMemory.close')}</Button><Button type="submit" form={formId} disabled={!dirty || !!busy}>{busy === 'save' ? t('sessionMemory.saving') : dirty ? t('sessionMemory.saveSettings') : t('sessionMemory.saved')}</Button></>}>
      {draft && <form id={formId} onSubmit={save} className={styles.settings}>
        <fieldset disabled={busy === 'save'}>
          <div className={styles.option}><Checkbox label={t('sessionMemory.autoSummary')} checked={draft.enabled} onChange={event => changePolicy({ ...draft, enabled: event.target.checked })} /><p>{t('sessionMemory.autoSummaryHint')}</p></div>
          <div className={styles.fields}>{fields.map(field => <label key={field.key}>
            <span>{t(field.label)}</span>
            <input data-loom-ui-text-input="" type="number" min={field.key === 'triggerTokens' ? draft.maxTokens + 1 : field.min} max={field.key === 'bufferFloors' ? draft.triggerFloors - 1 : undefined} step={1} required value={Number.isNaN(draft[field.key]) ? '' : draft[field.key]}
              disabled={!memory?.session.timelineId && (field.key === 'bufferFloors' || field.key === 'triggerFloors')}
              onChange={event => changePolicy({ ...draft, [field.key]: event.target.valueAsNumber })} />
          </label>)}</div>
          <p className={styles.hint}>{t('sessionMemory.triggerHint')}</p>
          <div className={styles.option}><Checkbox label={t('sessionMemory.asyncSummary')} checked={draft.asynchronous} onChange={event => changePolicy({ ...draft, asynchronous: event.target.checked })} /><p>{t('sessionMemory.asyncSummaryHint')}</p></div>
        </fieldset>
        {(error || saved) && <p role={error ? 'alert' : 'status'} className={error ? styles.error : styles.hint}>{error || t('sessionMemory.savedHint')}</p>}
      </form>}
    </Dialog>
  </section>
}

function SummaryTokenCount(props: { text: string; sessionId: string; maxTokens?: number; t: Translator }) {
  const result = useTokenCounts([props.text], `session-summary:${props.sessionId}`)
  const count = result.currentCounts[0]
  const exceeded = count !== undefined && props.maxTokens !== undefined && count > props.maxTokens
  return <span className={styles.tokenCount} data-exceeded={exceeded} role="status"
    title={props.t('sessionMemory.tokenCountTitle')}>
    {result.error ? props.t('sessionMemory.tokenCountError') : `${count?.toLocaleString() ?? '…'} / ${props.maxTokens?.toLocaleString() ?? '…'} Tokens${result.pending ? props.t('sessionMemory.calculating') : ''}${exceeded ? props.t('sessionMemory.overLimit') : ''}`}
  </span>
}
