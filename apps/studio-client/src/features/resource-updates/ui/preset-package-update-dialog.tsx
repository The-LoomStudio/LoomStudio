import { t as defaultDialogT } from '../../../shared/i18n/index.js'
import { useEffect, useRef, useState } from 'react'
import { Button, Dialog } from '@loom-studio/ui'
import type { PromptResourceArtifact } from '../../../entities/workspace.js'
import { ResourceUpdateReview, type Resolution, type ResourceCopyResult } from './resource-update-review.js'
import { formatPromptResourceForReview } from './prompt-resource-review-text.js'
import { t as defaultT, type Translator } from '../../../shared/i18n/index.js'
import type { ResourceCopyInput } from './package-resource-review-dialog.js'
import styles from './package-resource-review-dialog.module.scss'

export type PresetPackageUpdatePreview = {
  resourceId: string
  expectedVersion: number
  fingerprint: string
  local: PromptResourceArtifact
  incoming: PromptResourceArtifact
  blockingChanges: string[]
}
export type PresetPackageUpdateApi = {
  previewPromptUpdate(input: { id: string; resourceId: string }): Promise<PresetPackageUpdatePreview>
  applyPromptUpdate(input: { id: string; resourceId: string; expectedVersion: number; fingerprint: string; keepLocal?: boolean }): Promise<{ warning?: string }>
}

export function PresetPackageUpdateDialog(props: {
  api: PresetPackageUpdateApi
  taskId: string
  resourceId: string
  onClose(): void
  onApplied(): void | Promise<unknown>
  onSaveCopy?(input: ResourceCopyInput): Promise<ResourceCopyResult>
  onOpenCopy?(copy: ResourceCopyResult): void
  t?: Translator
}) {
  const t = props.t ?? defaultT
  const [preview, setPreview] = useState<PresetPackageUpdatePreview>()
  const [error, setError] = useState('')
  const [busy, setBusy] = useState(false)
  const [copyBusy, setCopyBusy] = useState(false)
  const [revision, setRevision] = useState(0)
  const [query, setQuery] = useState('')
  const [resolutions, setResolutions] = useState<Record<string, Resolution>>({})
  const [applied, setApplied] = useState(false)
  const [warning, setWarning] = useState('')
  const committing = useRef(false)
  useEffect(() => {
    let active = true
    setPreview(undefined); setError(''); setResolutions({}); setQuery(''); setApplied(false); setWarning('')
    void props.api.previewPromptUpdate({ id: props.taskId, resourceId: props.resourceId }).then(value => {
      if (active) setPreview(value)
    }).catch(cause => { if (active) setError(cause instanceof Error ? cause.message : String(cause)) })
    return () => { active = false }
  }, [props.api, props.taskId, props.resourceId, revision])
  const item = preview ? {
    id: preview.resourceId, kind: t('downloads.review.resourceKind.preset'), title: preview.local.rootNode.label,
    local: formatPromptResourceForReview(preview.local, t), incoming: formatPromptResourceForReview(preview.incoming, t),
    copyResourceId: preview.resourceId, copyResourceTitle: preview.local.rootNode.label,
  } : undefined
  const unresolved = !!item && item.local !== item.incoming && !resolutions[item.id]
  async function saveCopy(resourceId: string, name: string): Promise<ResourceCopyResult> {
    if (!props.onSaveCopy || !preview) throw new Error(t('downloads.preset.reloadRequired'))
    setCopyBusy(true)
    try { return await props.onSaveCopy({ resourceId, name, expectedVersion: preview.expectedVersion }) }
    finally { setCopyBusy(false) }
  }
  async function refreshAfterApplied(close: boolean) {
    setBusy(true); setError('')
    try { await props.onApplied(); if (close) props.onClose() }
    catch (cause) { setError(t('downloads.preset.refreshFailed', { error: cause instanceof Error ? cause.message : String(cause) })) }
    finally { setBusy(false) }
  }
  async function apply() {
    if (!preview || preview.blockingChanges.length || unresolved || copyBusy || committing.current) return
    committing.current = true; setBusy(true); setError('')
    try {
      const result = await props.api.applyPromptUpdate({ id: props.taskId, resourceId: props.resourceId, expectedVersion: preview.expectedVersion, fingerprint: preview.fingerprint, keepLocal: resolutions[props.resourceId]?.choice === 'local' })
      setApplied(true); setWarning(result.warning ?? '')
      await refreshAfterApplied(!result.warning)
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { committing.current = false; setBusy(false) }
  }
  return <Dialog closeLabel={defaultDialogT('common.close')} open title={t('downloads.preset.updateTitle')} layout="workbench" className={styles.dialog} dismissible={!busy && !copyBusy} onClose={props.onClose} actions={<>
    <span className={styles.result}>{applied ? t('downloads.preset.applied') : unresolved ? t('downloads.preset.chooseToKeep') : t('downloads.preset.selectionForUpdate')}</span>
    <Button variant="ghost" disabled={busy || copyBusy} onClick={props.onClose}>{applied ? t('downloads.preset.close') : t('downloads.review.cancelUpdate')}</Button>
    {applied ? error ? <Button disabled={busy} onClick={() => void refreshAfterApplied(!warning)}>{t('downloads.preset.reloadList')}</Button> : null : <Button disabled={busy || copyBusy || !preview || unresolved || !!preview.blockingChanges.length} onClick={() => void apply()}>{busy ? t('downloads.review.updating') : t('downloads.review.finishUpdate')}</Button>}
  </>}>
    <div className={styles.body}>
      <div className={styles.header}>{t('downloads.preset.compareHeader')}</div>
      {error && <div className={styles.error} role="alert"><span>{error}</span>{!applied && <Button disabled={busy || copyBusy} onClick={() => setRevision(value => value + 1)}>{t('downloads.review.reloadDiff')}</Button>}</div>}
      {warning && <p className={styles.error} role="status">{warning}</p>}
      {!!preview?.blockingChanges.length && <div className={styles.error} role="alert"><div><strong>{t('downloads.preset.blockingTitle')}</strong><ul>{preview.blockingChanges.map((change, index) => <li key={index}>{change}</li>)}</ul><p>{t('downloads.preset.blockingHint')}</p></div></div>}
      {!preview && !error && <p role="status">{t('downloads.preset.loading')}</p>}
      {item && !applied && <div className={styles.review}><ResourceUpdateReview items={[item]} selected={item.id} onSelect={() => {}} resolutions={resolutions} onResolve={(id, value) => setResolutions(current => ({ ...current, [id]: value }))} query={query} onQuery={setQuery} busy={busy} onSaveCopy={props.onSaveCopy ? saveCopy : undefined} onOpenCopy={props.onOpenCopy} t={t} /></div>}
      {applied && <p role="status">{t('downloads.preset.appliedHint')}</p>}
    </div>
  </Dialog>
}
