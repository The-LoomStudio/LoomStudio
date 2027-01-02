import { useEffect, useRef, useState, type MouseEvent as ReactMouseEvent, type PointerEvent as ReactPointerEvent } from 'react'
import { createPortal } from 'react-dom'
import { Check, Copy } from 'lucide-react'
import { Dialog, Button } from '@loom-studio/ui'
import { useNotificationDetails } from '../../notifications/notification-details-store.js'
import { Toaster } from 'sonner'
import 'sonner/dist/styles.css'
import { tryWriteClipboardText } from '../../browser/clipboard.js'
import { t } from '../../i18n/index.js'
import styles from './notification-toaster.module.scss'

function isModalDialog(dialog: HTMLDialogElement): boolean {
  if (!dialog.isConnected || !dialog.open) return false
  try {
    return dialog.matches(':modal')
  } catch {
    return true
  }
}

export function NotificationToaster(props: { label: string }) {
  const { detail, close } = useNotificationDetails()
  const lastDetailRef = useRef(detail)
  if (detail) lastDetailRef.current = detail
  const renderedDetail = detail ?? lastDetailRef.current
  const [copied, setCopied] = useState(false)
  const copyTimerRef = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  const [portalHost] = useState<HTMLDivElement | null>(() => {
    if (typeof document === 'undefined') return null
    const el = document.createElement('div')
    el.className = styles.topLayer
    return el
  })

  useEffect(() => {
    setCopied(false)
    return () => {
      if (copyTimerRef.current) clearTimeout(copyTimerRef.current)
    }
  }, [detail])

  useEffect(() => {
    if (!portalHost) return

    const openDialogs: HTMLDialogElement[] = Array.from(document.querySelectorAll<HTMLDialogElement>('dialog[open]'))
      .filter(isModalDialog)

    const syncMount = () => {
      for (let i = openDialogs.length - 1; i >= 0; i -= 1) {
        if (!isModalDialog(openDialogs[i]!)) openDialogs.splice(i, 1)
      }
      const target = openDialogs[openDialogs.length - 1] ?? document.body
      if (portalHost.parentElement !== target) {
        target.appendChild(portalHost)
      }
    }

    syncMount()

    const observer = new MutationObserver(mutations => {
      let changed = false
      for (const mutation of mutations) {
        if (mutation.type === 'attributes' && mutation.target instanceof HTMLDialogElement) {
          const dialog = mutation.target
          const existingIndex = openDialogs.indexOf(dialog)
          if (isModalDialog(dialog)) {
            if (existingIndex !== -1) openDialogs.splice(existingIndex, 1)
            openDialogs.push(dialog)
          } else if (existingIndex !== -1) {
            openDialogs.splice(existingIndex, 1)
          }
          changed = true
        } else if (mutation.type === 'childList') {
          changed = true
        }
      }
      if (changed) syncMount()
    })

    observer.observe(document.body, {
      subtree: true,
      childList: true,
      attributes: true,
      attributeFilter: ['open'],
    })

    return () => {
      observer.disconnect()
      portalHost.remove()
    }
  }, [portalHost])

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

  const toasterNode = (
    <div onClick={copyToast} onPointerDownCapture={preventToastDrag}>
      <Toaster
        closeButton
        containerAriaLabel={props.label}
        duration={8000}
        expand={false}
        gap={10}
        mobileOffset={{ top: 'calc(max(6px, env(safe-area-inset-top, 0px)) + 44px)', right: 12, left: 12 }}
        offset={{ top: 48 }}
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
  )

  return (
    <>
    {portalHost ? createPortal(toasterNode, portalHost) : toasterNode}
    {renderedDetail && (
      <Dialog
        open={Boolean(detail)}
        title={renderedDetail.title}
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
        <pre className={styles.detailPre}>{renderedDetail.text}</pre>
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
