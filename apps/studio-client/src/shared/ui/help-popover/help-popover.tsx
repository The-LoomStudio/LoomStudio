import { useId, type ReactNode } from 'react'
import { CircleHelp, ExternalLink } from 'lucide-react'
import { toast } from 'sonner'
import styles from './help-popover.module.scss'

export type HelpPopoverSide = 'top' | 'bottom' | 'left' | 'right'
export type HelpPopoverAlign = 'start' | 'center' | 'end'

export type HelpPopoverProps = {
  /** Accessible label for the `?` trigger button (also used as fallback toast title). */
  label: string
  /** Optional short title shown above the explanation. */
  title?: ReactNode
  /** Concise plain-language explanation or legend content. */
  children: ReactNode
  /** Optional recommended setting or default note. */
  recommended?: ReactNode
  /** Optional external documentation URL. */
  docHref?: string
  /** Link label when `docHref` is provided. */
  docLabel?: string
  /** Retained for backward compatibility with existing callers. */
  side?: HelpPopoverSide
  /** Retained for backward compatibility with existing callers. */
  align?: HelpPopoverAlign
  /** Optional custom trigger content; defaults to a low-contrast `?` icon. */
  trigger?: ReactNode
  /** Trigger button size. */
  size?: 'sm' | 'md'
  className?: string
  contentClassName?: string
}

const HELP_TOAST_ID = 'loom-help-tip'
const HELP_TOAST_DURATION_MS = 10000

let activeTriggerId: string | null = null

export function HelpPopover(props: HelpPopoverProps) {
  const {
    label,
    title,
    children,
    recommended,
    docHref,
    docLabel,
    trigger,
    size = 'sm',
    className,
    contentClassName,
  } = props

  const triggerId = useId()

  function handleToggle(event: React.MouseEvent<HTMLButtonElement>) {
    event.preventDefault()
    event.stopPropagation()

    if (activeTriggerId === triggerId) {
      activeTriggerId = null
      toast.dismiss(HELP_TOAST_ID)
      return
    }

    activeTriggerId = triggerId
    const heading = title ?? label

    const descriptionNode = (
      <div
        data-loom-component="help-popover"
        className={[styles.toastBody, contentClassName].filter(Boolean).join(' ')}
      >
        <div className={styles.body}>{children}</div>
        {recommended ? <div className={styles.recommended}>{recommended}</div> : null}
        {docHref ? (
          <a
            className={styles.docLink}
            href={docHref}
            target="_blank"
            rel="noopener noreferrer"
            onClick={e => e.stopPropagation()}
          >
            <span>{docLabel ?? '查看文档'}</span>
            <ExternalLink aria-hidden="true" className={styles.docIcon} />
          </a>
        ) : null}
      </div>
    )

    toast(heading, {
      id: HELP_TOAST_ID,
      icon: <CircleHelp aria-hidden="true" />,
      description: descriptionNode,
      duration: HELP_TOAST_DURATION_MS,
      onDismiss: () => {
        if (activeTriggerId === triggerId) activeTriggerId = null
      },
      onAutoClose: () => {
        if (activeTriggerId === triggerId) activeTriggerId = null
      },
    })
  }

  return (
    <button
      type="button"
      aria-label={label}
      data-loom-component="help-popover-trigger"
      data-size={size}
      data-custom-trigger={trigger ? 'true' : undefined}
      className={[styles.trigger, className].filter(Boolean).join(' ')}
      onClick={handleToggle}
    >
      {trigger ?? <CircleHelp aria-hidden="true" className={styles.triggerIcon} />}
    </button>
  )
}
