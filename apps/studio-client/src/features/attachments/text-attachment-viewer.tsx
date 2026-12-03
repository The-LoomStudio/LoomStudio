import { useEffect, useRef, useState, type ReactNode } from 'react'
import { Download, FileText } from 'lucide-react'
import { Dialog } from '@loom-studio/ui'
import type { ChatAttachment } from '@loom-studio/shared'
import { t } from '../../shared/i18n/index.js'
import styles from './attachment-cards.module.scss'

const previewLimit = 200_000

export function TextAttachmentViewer({ attachment, onClose, navigation, onPrevious, onNext }: { attachment: ChatAttachment; onClose(): void; navigation?: ReactNode; onPrevious?(): void; onNext?(): void }) {
  const swipe = useRef<{ x: number; y: number } | undefined>(undefined)
  const [result, setResult] = useState<{ text: string; truncated: boolean }>()
  const [error, setError] = useState<string>()
  const [attempt, setAttempt] = useState(0)
  const url = `/assets/${encodeURIComponent(attachment.assetId)}`
  useEffect(() => {
    const controller = new AbortController()
    setResult(undefined)
    setError(undefined)
    void fetch(url, { signal: controller.signal }).then(async response => {
      if (!response.ok) throw new Error(t('misc.attachments.readFailed', { status: response.status }))
      const text = await response.text()
      if (!controller.signal.aborted) setResult({ text: text.slice(0, previewLimit), truncated: text.length > previewLimit })
    }).catch(cause => {
      if (!controller.signal.aborted) setError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => controller.abort()
  }, [url, attempt])

  return <Dialog open layout="media" title={attachment.name} titleIcon={<FileText size={18} />} closeLabel={t('misc.attachments.closePreview')} onClose={onClose}
    headerActions={<a className={styles.download} href={url} download={attachment.name} aria-label={t('misc.attachments.downloadNamed', { name: attachment.name })}><Download size={16} />{t('misc.attachments.download')}</a>}>
    <div className={styles.textViewer}
      onTouchStart={event => { const touch = event.touches[0]; swipe.current = event.touches.length === 1 && touch ? { x: touch.clientX, y: touch.clientY } : undefined }}
      onTouchEnd={event => { const start = swipe.current; swipe.current = undefined; const end = event.changedTouches[0]; if (start && end && Math.abs(end.clientX - start.x) > 60 && Math.abs(end.clientX - start.x) > Math.abs(end.clientY - start.y) * 2) { if (end.clientX < start.x) onNext?.(); else onPrevious?.() } }}
      onTouchCancel={() => { swipe.current = undefined }}>
      {error ? <div className={styles.textNotice} role="alert"><p>{error}</p><button type="button" onClick={() => setAttempt(value => value + 1)}>{t('misc.attachments.reload')}</button></div>
        : !result ? <p className={styles.textNotice} role="status">{t('misc.attachments.reading')}</p>
          : <>
            {result.truncated ? <p className={styles.textNotice}>{t('misc.attachments.previewPrefix')} {previewLimit.toLocaleString()} {t('misc.attachments.previewSuffix')}</p> : null}
            {result.text ? <pre className={styles.textContent} tabIndex={0} aria-label={t('misc.attachments.contentNamed', { name: attachment.name })}>{result.text}</pre>
              : <p className={styles.textNotice}>{t('misc.attachments.emptyFile')}</p>}
          </>}
    </div>
    {navigation}
  </Dialog>
}
