import { t as defaultDialogT } from '../../shared/i18n/index.js'
import { PresetPackageUpdateDialog } from '../../features/resource-updates/ui/preset-package-update-dialog.js'
import { CardPackageUpdateDialog } from '../../features/resource-updates/ui/card-package-update-dialog.js'
import { useEffect, useRef, useState } from 'react'
import { Button, Dialog } from '@loom-studio/ui'
import { Download } from 'lucide-react'
import type { StudioApi } from '../../shared/api/studio-api.js'
import type { ResourceKind, ResourceDownloadTask } from '../../../../studio-server/src/resource-downloads/types.js'
import { t as defaultT, type Translator } from '../../shared/i18n/index.js'
import { ResourceDownloadsDialog } from './resource-downloads-dialog.js'

type UsePreview = Awaited<ReturnType<StudioApi['resourceDownloads']['previewUse']>>

export function ResourceDownloadsLauncher(props: {
  api: StudioApi['resourceDownloads']
  kind: ResourceKind
  onChanged?(): void | Promise<unknown>
  onOpenLogs?(taskId: string): void
  initiallyOpen?: boolean
  compact?: boolean
  cardId?: string
  promptResourceApi?: StudioApi['promptResources']
  t?: Translator
}) {
  const t = props.t ?? defaultT
  const [presetUpdate, setPresetUpdate] = useState<{ taskId: string; resourceId: string }>()
  const [presetTargets, setPresetTargets] = useState<Array<{ id: string; label: string }>>()
  const [presetTarget, setPresetTarget] = useState('')
  const [cardUpdate, setCardUpdate] = useState<string>()
  const [open, setOpen] = useState(props.initiallyOpen ?? false)
  const [prepared, setPrepared] = useState<{ task: ResourceDownloadTask; preview: UsePreview }>()
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [message, setMessage] = useState('')
  const [revision, setRevision] = useState(0)
  const committing = useRef(false)
  const visible = useRef(open)
  visible.current = open
  useEffect(() => () => { visible.current = false }, [])
  useEffect(() => { if (props.initiallyOpen) setOpen(true) }, [props.initiallyOpen])
  async function previewUse(task: ResourceDownloadTask) {
    if (task.dependencyTarget === 'card' && !props.cardId) throw new Error(t('downloads.launcher.cardDependencyError'))
    const preview = await props.api.previewUse(task.id, task.dependencyTarget === 'card' ? props.cardId : undefined)
    if (visible.current) { setError(''); setPresetTargets(undefined); setPresetTarget(''); setPrepared({ task, preview }) }
  }
  async function choosePresetTarget() {
    if (!props.promptResourceApi || busy) return
    setBusy(true); setError('')
    try {
      const result = await props.promptResourceApi.list('preset')
      if (!visible.current) return
      const targets = result.resources.filter(resource => !resource.origin && !resource.sourceArtifactRef).map(resource => ({ id: resource.id, label: resource.rootNode.label }))
      setPresetTargets(targets); setPresetTarget(targets[0]?.id ?? '')
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }
  async function reprepare() {
    if (!prepared || busy) return
    setBusy(true)
    try { await previewUse(prepared.task) }
    catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { setBusy(false) }
  }
  async function commitUse() {
    if (!prepared || committing.current) return
    committing.current = true; setBusy(true); setError('')
    try {
      const result = await props.api.commitUse(prepared.task.id, prepared.preview.token)
      setPrepared(undefined); setMessage(result.message); setRevision(value => value + 1)
      try { await props.onChanged?.() }
      catch (cause) { setMessage(t('downloads.launcher.refreshFailed', { message: result.message, error: cause instanceof Error ? cause.message : String(cause) })) }
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { committing.current = false; setBusy(false) }
  }
  return <>
    <Button variant="ghost" size="small" title={t('downloads.title')} aria-label={t('downloads.title')} onClick={() => setOpen(true)}><Download size={15} />{!props.compact && t('downloads.launcher.short')}</Button>
    <ResourceDownloadsDialog key={revision} open={open} onClose={() => setOpen(false)} api={props.api} kind={props.kind} onUseTask={previewUse} onOpenLogs={props.onOpenLogs} t={t} />
    {prepared && <Dialog closeLabel={defaultDialogT('common.close')} open title={prepared.task.dependencyTarget === 'card' ? t('downloads.confirm.attachCard') : prepared.preview.kind === 'extension' ? t('downloads.confirm.installExtension') : t('downloads.confirm.importResource')} dismissible={!busy} onClose={() => setPrepared(undefined)} actions={<>
      <Button variant="ghost" disabled={busy} onClick={() => setPrepared(undefined)}>{t('downloads.action.cancel')}</Button>
      {error && <Button disabled={busy} onClick={() => void reprepare()}>{t('downloads.action.reprepare')}</Button>}
      <Button disabled={busy || !!error} onClick={() => void commitUse()}>{busy ? t('downloads.processing') : prepared.task.dependencyTarget === 'card' ? t('downloads.action.attachCurrent') : prepared.task.kind === 'extension' ? t('downloads.action.confirmInstall') : t('downloads.action.importCopy')}</Button>
    </>}>
      <p><strong>{prepared.preview.name}</strong>{prepared.preview.version ? ` · ${prepared.preview.version}` : ''}</p>
      <p>{prepared.preview.action}</p>
      {prepared.task.kind === 'card' && props.cardId && <Button disabled={busy} onClick={() => { setCardUpdate(prepared.task.id); setPrepared(undefined) }}>{t('downloads.action.updateCurrentCard')}</Button>}
      {prepared.task.kind === 'preset' && props.promptResourceApi && <>
        {presetTargets === undefined ? <Button disabled={busy} onClick={() => void choosePresetTarget()}>{t('downloads.action.chooseExistingPreset')}</Button> : presetTargets.length ? <div>
          <label>{t('downloads.targetPreset')} <select aria-label={t('downloads.targetPresetAria')} disabled={busy} value={presetTarget} onChange={event => setPresetTarget(event.target.value)}>{presetTargets.map(target => <option key={target.id} value={target.id}>{target.label}</option>)}</select></label>
          <Button disabled={busy || !presetTarget} onClick={() => { setPresetUpdate({ taskId: prepared.task.id, resourceId: presetTarget }); setPrepared(undefined) }}>{t('downloads.action.compareAndUpdate')}</Button>
          <p>{t('downloads.presetUpdateHint')}</p>
        </div> : <p>{t('downloads.noPersonalPreset')}</p>}
      </>}
      {prepared.preview.packages.length > 0 && <ul>{prepared.preview.packages.map(item => <li key={item.packageId}>{item.displayName} · {item.version}{item.replacing ? ` · ${t('downloads.replacingInstalled')}` : ''}</li>)}</ul>}
      <p>{t('downloads.permissionHint')}</p>
      {error && <p role="alert">{error}</p>}
    </Dialog>}
    {cardUpdate && props.cardId && <CardPackageUpdateDialog api={props.api} taskId={cardUpdate} cardId={props.cardId} t={t} onClose={() => setCardUpdate(undefined)} onApplied={async () => { await props.onChanged?.(); setRevision(value => value + 1) }}
      onSaveCopy={props.promptResourceApi ? async input => { const result = await props.promptResourceApi!.duplicate(input); return { id: result.resource.id, label: result.resource.rootNode.label } } : undefined} />}
    {presetUpdate && <PresetPackageUpdateDialog api={props.api} taskId={presetUpdate.taskId} resourceId={presetUpdate.resourceId} t={t}
      onClose={() => setPresetUpdate(undefined)} onApplied={async () => { await props.onChanged?.(); setRevision(value => value + 1) }}
      onSaveCopy={props.promptResourceApi ? async input => { const result = await props.promptResourceApi!.duplicate(input); return { id: result.resource.id, label: result.resource.rootNode.label } } : undefined} />}
    {!!message && <Dialog closeLabel={defaultDialogT('common.close')} open title={t('downloads.resultTitle')} onClose={() => setMessage('')} actions={<Button onClick={() => setMessage('')}>{t('downloads.gotIt')}</Button>}><p role="status">{message}</p></Dialog>}
  </>
}
