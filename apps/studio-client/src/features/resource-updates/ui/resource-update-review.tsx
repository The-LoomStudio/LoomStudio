import { t as defaultDialogT } from '../../../shared/i18n/index.js'
import { useState } from 'react'
import { Button, Dialog } from '@loom-studio/ui'
import { Copy, Check } from 'lucide-react'
import { MasterDetailWorkbench } from '../../../shared/ui/master-detail-workbench/master-detail-workbench.js'
import { t as defaultT, type Translator } from '../../../shared/i18n/index.js'
import styles from './resource-update-review.module.scss'

export type ReviewItem = {
  id: string
  kind: string
  title: string
  local: string | null
  incoming: string | null
  /** Whole resource identity, shared by its entries. Copy never extracts an entry. */
  copyResourceId?: string
  copyResourceTitle?: string
}
export type ReviewChoice = 'local' | 'incoming'
export type Resolution = { choice: ReviewChoice }
export type ResourceCopyResult = { id: string; label: string }

export function reviewStatus(item: ReviewItem, t: Translator = defaultT): string {
  if (item.local === item.incoming) return t('downloads.review.same')
  if (item.local === null) return t('downloads.review.added')
  if (item.incoming === null) return t('downloads.review.removed')
  return t('downloads.review.changed')
}

export function ResourceUpdateReview(props: {
  items: ReviewItem[]
  selected: string
  onSelect(id: string): void
  resolutions: Record<string, Resolution>
  onResolve(id: string, value: Resolution): void
  query: string
  onQuery(value: string): void
  busy?: boolean
  onSaveCopy?(resourceId: string, name: string): Promise<ResourceCopyResult>
  onOpenCopy?(result: ResourceCopyResult): void
  t?: Translator
}) {
  const t = props.t ?? defaultT
  const [pane, setPane] = useState<'master' | 'detail'>('master')
  const [copy, setCopy] = useState<{ resourceId: string; title: string }>()
  const [copyName, setCopyName] = useState('')
  const [copyBusy, setCopyBusy] = useState(false)
  const [copyError, setCopyError] = useState('')
  const [savedCopy, setSavedCopy] = useState<ResourceCopyResult>()
  const item = props.items.find(entry => entry.id === props.selected)
  const visible = props.items.filter(entry => `${entry.title}${entry.kind}`.toLocaleLowerCase().includes(props.query.toLocaleLowerCase()))
  const resolution = item ? props.resolutions[item.id] : undefined
  function prepareCopy() {
    if (!item?.copyResourceId || !props.onSaveCopy) return
    const title = item.copyResourceTitle ?? item.title
    setCopy({ resourceId: item.copyResourceId, title })
    setCopyName(`${title} · ${t('downloads.review.myVersion')}`)
    setCopyError('')
  }
  async function saveCopy() {
    if (!copy || !copyName.trim() || !props.onSaveCopy || copyBusy) return
    setCopyBusy(true)
    setCopyError('')
    try {
      const result = await props.onSaveCopy(copy.resourceId, copyName.trim())
      setSavedCopy(result)
      setCopy(undefined)
    } catch (error) {
      setCopyError(error instanceof Error ? error.message : String(error))
    } finally { setCopyBusy(false) }
  }
  return <>
    <MasterDetailWorkbench navigationScope="local" defaultMasterWidth={290} t={t} hasSelection={!!item} mobilePane={pane} onMobilePaneChange={setPane} backLabel={t('downloads.review.list')} master={<div className={styles.catalog}>
      <h2>{t('downloads.review.title')}</h2><p>{t('downloads.review.selectContent')}</p>
      <input aria-label={t('downloads.review.searchAria')} placeholder={t('downloads.review.searchPlaceholder')} value={props.query} onChange={event => props.onQuery(event.target.value)} />
      <div className={styles.list}>{visible.map(entry => <button key={entry.id} className={styles.row} aria-pressed={entry.id === props.selected} onClick={() => { props.onSelect(entry.id); setPane('detail') }}>
        <small>{entry.kind}</small><strong>{entry.title}</strong><span>{props.resolutions[entry.id]?.choice === 'local' ? t('downloads.review.keepLocal') : props.resolutions[entry.id]?.choice === 'incoming' ? t('downloads.review.useIncoming') : reviewStatus(entry, t)}</span>
      </button>)}{!visible.length && <p role="status">{t('downloads.review.noMatches')}</p>}</div>
    </div>}>
      {item ? <article className={styles.detail}>
        <small>{item.kind} · {reviewStatus(item, t)}</small><h2>{item.title}</h2>
        <p>{t('downloads.review.description')}</p>
        <div className={styles.compare}>
          <section><h3>{t('downloads.review.current')}</h3><pre>{item.local ?? t('downloads.review.currentEmpty')}</pre></section>
          <section><h3>{t('downloads.review.incoming')}</h3><pre>{item.incoming ?? t('downloads.review.incomingEmpty')}</pre></section>
        </div>
        {item.local !== item.incoming && <div className={styles.actions}>
          <Button disabled={props.busy} variant={resolution?.choice === 'local' ? 'default' : 'secondary'} onClick={() => props.onResolve(item.id, { choice: 'local' })}>{resolution?.choice === 'local' && <Check size={14} />}{t('downloads.review.keepLocal')}</Button>
          <Button disabled={props.busy} variant={resolution?.choice === 'incoming' ? 'default' : 'secondary'} onClick={() => props.onResolve(item.id, { choice: 'incoming' })}>{resolution?.choice === 'incoming' && <Check size={14} />}{t('downloads.review.useIncoming')}</Button>
        </div>}
        {item.copyResourceId && props.onSaveCopy && <div className={styles.copyAction}><Button variant="ghost" disabled={props.busy || copyBusy} onClick={prepareCopy}><Copy size={14} />{t('downloads.review.saveAsCopy')}</Button><small>{t('downloads.review.copyHint', { kind: item.kind.includes('Lore') ? t('downloads.review.resourceKind.lore') : t('downloads.review.resource') })}</small></div>}
        {savedCopy && <div className={styles.savedCopy} role="status"><span>{t('downloads.review.savedTo', { name: savedCopy.label })}</span>{props.onOpenCopy && <Button variant="ghost" size="small" onClick={() => props.onOpenCopy?.(savedCopy)}>{t('downloads.review.viewCopy')}</Button>}</div>}
      </article> : <div className={styles.detail}><p>{t('downloads.review.chooseItem')}</p></div>}
    </MasterDetailWorkbench>
    <Dialog closeLabel={defaultDialogT('common.close')} open={!!copy} title={t('downloads.review.copyTitle')} dismissible={!copyBusy} onClose={() => setCopy(undefined)} actions={<><Button variant="ghost" disabled={copyBusy} onClick={() => setCopy(undefined)}>{t('downloads.action.cancel')}</Button><Button disabled={copyBusy || !copyName.trim()} onClick={() => void saveCopy()}>{copyBusy ? t('downloads.review.saving') : t('downloads.review.saveCopy')}</Button></>}>
      <div className={styles.copyDialog}><p>{t('downloads.review.copyText', { title: copy?.title ?? '' })}</p><label>{t('downloads.review.copyName')}<input autoFocus value={copyName} disabled={copyBusy} onChange={event => setCopyName(event.target.value)} /></label><p>{t('downloads.review.copyRetainedHint')}</p>{copyError && <p role="alert">{copyError}</p>}</div>
    </Dialog>
  </>
}
