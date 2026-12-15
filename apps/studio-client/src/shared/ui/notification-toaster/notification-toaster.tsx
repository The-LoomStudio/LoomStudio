import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { Check, Copy } from 'lucide-react'
import { Dialog, Button } from '@loom-studio/ui'
import { useNotificationDetails } from '../../notifications/notification-details-store.js'
import { Toaster } from 'sonner'
import 'sonner/dist/styles.css'
import { tryWriteClipboardText } from '../../browser/clipboard.js'
import { t } from '../../i18n/index.js'
import styles from './notification-toaster.module.scss'

export function NotificationToaster(props: { label: string }) {
  const { detail, close } = useNotificationDetails()
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    setCopied(false)
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [detail])

  function preventToastDrag(event: ReactPointerEvent<HTMLDivElement>) {
    const target = event.target as Element
    if (target.closest('button')) return
    if (target.closest('[data-sonner-toast]')) event.stopPropagation()
  }

  function copyToast(event: ReactMouseEvent<HTMLDivElement>) {
    const target = event.target as Element
    if (target.closest('button') || globalThis.getSelection?.()?.toString()) return
    const toast = target.closest('[data-sonner-toast]')
    const content = toast ? readToastCopyText(toast) : ''
    if (content) void tryWriteClipboardText(content)
  }

  async function handleCopyDetails() {
    if (!detail) return
    const ok = await tryWriteClipboardText(detail.text)
    if (!ok) return
    setCopied(true)
    if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    copyTimerRef.current = setTimeout(() => setCopied(false), 1600)
  }

  return (
    <>
    <div onClick={copyToast} onPointerDownCapture={preventToastDrag}>
      <Toaster
        closeButton
        containerAriaLabel={props.label}
        duration={8000}
        expand={false}
        gap={10}
        mobileOffset={{ top: 12, right: 12, left: 12 }}
        offset={{ top: 16 }}
        position="top-center"
        swipeDirections={[]}
        theme="dark"
        toastOptions={{
          unstyled: true,
          classNames: {
            actionButton: styles.actionButton,
            cancelButton: styles.cancelButton,
            closeButton: styles.closeButton,
            content: styles.content,
            description: styles.description,
            error: styles.error,
            icon: styles.icon,
            info: styles.info,
            loader: styles.loader,
            loading: styles.loading,
            success: styles.success,
            title: styles.title,
            toast: styles.toast,
            warning: styles.warning,
          },
        }}
        visibleToasts={4}
      />
    </div>
    {detail && (
      <Dialog
        open
        title={detail.title}
        closeLabel={t('misc.toast.close')}
        onClose={close}
        actions={
          <div className={styles.detailActions}>
            <Button variant="ghost" onClick={close}>{t('misc.toast.close')}</Button>
            <Button onClick={() => { void handleCopyDetails() }}>
              {copied ? <Check size={14} aria-hidden="true" /> : <Copy size={14} aria-hidden="true" />}
              <span>{copied ? t('logs.copied') : t('misc.toast.copyDetails')}</span>
            </Button>
          </div>
        }
      >
        <pre className={styles.detailPre}>{detail.text}</pre>
      </Dialog>
    )}
    </>
  )
}

export function readToastCopyText(toast: Element): string {
  return [toast.querySelector('[data-title]')?.textContent, toast.querySelector('[data-description]')?.textContent]
    .map(value => value?.trim())
    .filter((value): value is string => Boolean(value))
    .join('\n')
}
