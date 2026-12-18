import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type CSSProperties,
  type ReactNode,
} from 'react'
import { createPortal } from 'react-dom'
import { CircleHelp, ExternalLink } from 'lucide-react'
import styles from './help-popover.module.scss'

export type HelpPopoverSide = 'top' | 'bottom' | 'left' | 'right'
export type HelpPopoverAlign = 'start' | 'center' | 'end'

export type HelpPopoverProps = {
  /** Accessible label for the `?` trigger button. */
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
  /** Preferred placement relative to the trigger. Auto-flips if clipped. */
  side?: HelpPopoverSide
  /** Alignment along the cross axis. */
  align?: HelpPopoverAlign
  /** Optional custom trigger content; defaults to a low-contrast `?` icon. */
  trigger?: ReactNode
  /** Trigger button size. */
  size?: 'sm' | 'md'
  className?: string
  contentClassName?: string
}

const VIEWPORT_MARGIN = 8
const SIDE_OFFSET = 6
const HOVER_OPEN_DELAY_MS = 90
const HOVER_CLOSE_DELAY_MS = 140

function supportsHover(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia('(hover: hover) and (pointer: fine)').matches
}

export function HelpPopover(props: HelpPopoverProps) {
  const {
    label,
    title,
    children,
    recommended,
    docHref,
    docLabel,
    side = 'top',
    align = 'center',
    trigger,
    size = 'sm',
    className,
    contentClassName,
  } = props

  const contentId = useId()
  const triggerRef = useRef<HTMLButtonElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const openTimerRef = useRef<number | null>(null)
  const closeTimerRef = useRef<number | null>(null)

  const [hovered, setHovered] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [position, setPosition] = useState<{ top: number; left: number; placedSide: HelpPopoverSide } | null>(null)

  const open = pinned || hovered

  const clearTimers = useCallback(() => {
    if (openTimerRef.current !== null) {
      window.clearTimeout(openTimerRef.current)
      openTimerRef.current = null
    }
    if (closeTimerRef.current !== null) {
      window.clearTimeout(closeTimerRef.current)
      closeTimerRef.current = null
    }
  }, [])

  useEffect(() => clearTimers, [clearTimers])

  const closeAll = useCallback(() => {
    clearTimers()
    setPinned(false)
    setHovered(false)
  }, [clearTimers])

  const scheduleHoverOpen = useCallback(() => {
    if (!supportsHover()) return
    clearTimers()
    openTimerRef.current = window.setTimeout(() => {
      openTimerRef.current = null
      setHovered(true)
    }, HOVER_OPEN_DELAY_MS)
  }, [clearTimers])

  const scheduleHoverClose = useCallback(() => {
    if (!supportsHover() || pinned) return
    clearTimers()
    closeTimerRef.current = window.setTimeout(() => {
      closeTimerRef.current = null
      setHovered(false)
    }, HOVER_CLOSE_DELAY_MS)
  }, [clearTimers, pinned])

  const updatePosition = useCallback(() => {
    const trigger = triggerRef.current
    const content = contentRef.current
    if (!trigger || !content) return

    const triggerRect = trigger.getBoundingClientRect()
    const contentRect = content.getBoundingClientRect()
    const vw = window.innerWidth
    const vh = window.innerHeight

    let placedSide: HelpPopoverSide = side
    if (side === 'top' && triggerRect.top - SIDE_OFFSET - contentRect.height < VIEWPORT_MARGIN) {
      if (triggerRect.bottom + SIDE_OFFSET + contentRect.height <= vh - VIEWPORT_MARGIN) {
        placedSide = 'bottom'
      }
    } else if (side === 'bottom' && triggerRect.bottom + SIDE_OFFSET + contentRect.height > vh - VIEWPORT_MARGIN) {
      if (triggerRect.top - SIDE_OFFSET - contentRect.height >= VIEWPORT_MARGIN) {
        placedSide = 'top'
      }
    } else if (side === 'left' && triggerRect.left - SIDE_OFFSET - contentRect.width < VIEWPORT_MARGIN) {
      if (triggerRect.right + SIDE_OFFSET + contentRect.width <= vw - VIEWPORT_MARGIN) {
        placedSide = 'right'
      }
    } else if (side === 'right' && triggerRect.right + SIDE_OFFSET + contentRect.width > vw - VIEWPORT_MARGIN) {
      if (triggerRect.left - SIDE_OFFSET - contentRect.width >= VIEWPORT_MARGIN) {
        placedSide = 'left'
      }
    }

    let top: number
    let left: number

    if (placedSide === 'top' || placedSide === 'bottom') {
      top = placedSide === 'top'
        ? triggerRect.top - contentRect.height - SIDE_OFFSET
        : triggerRect.bottom + SIDE_OFFSET

      if (align === 'start') left = triggerRect.left
      else if (align === 'end') left = triggerRect.right - contentRect.width
      else left = triggerRect.left + (triggerRect.width - contentRect.width) / 2
    } else {
      left = placedSide === 'left'
        ? triggerRect.left - contentRect.width - SIDE_OFFSET
        : triggerRect.right + SIDE_OFFSET

      if (align === 'start') top = triggerRect.top
      else if (align === 'end') top = triggerRect.bottom - contentRect.height
      else top = triggerRect.top + (triggerRect.height - contentRect.height) / 2
    }

    left = Math.max(VIEWPORT_MARGIN, Math.min(vw - contentRect.width - VIEWPORT_MARGIN, left))
    top = Math.max(VIEWPORT_MARGIN, Math.min(vh - contentRect.height - VIEWPORT_MARGIN, top))

    setPosition({ top, left, placedSide })
  }, [align, side])

  useLayoutEffect(() => {
    if (!open) {
      setPosition(null)
      return
    }
    updatePosition()
    const handleReposition = () => updatePosition()
    window.addEventListener('resize', handleReposition)
    window.addEventListener('scroll', handleReposition, true)
    return () => {
      window.removeEventListener('resize', handleReposition)
      window.removeEventListener('scroll', handleReposition, true)
    }
  }, [open, updatePosition])

  useEffect(() => {
    if (!open) return
    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null
      if (!target) return
      if (triggerRef.current?.contains(target) || contentRef.current?.contains(target)) return
      closeAll()
    }
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.stopPropagation()
        closeAll()
        triggerRef.current?.focus()
      }
    }
    document.addEventListener('pointerdown', handlePointerDown, true)
    document.addEventListener('keydown', handleKeyDown, true)
    return () => {
      document.removeEventListener('pointerdown', handlePointerDown, true)
      document.removeEventListener('keydown', handleKeyDown, true)
    }
  }, [open, closeAll])

  const portalContainer = typeof document === 'undefined'
    ? null
    : triggerRef.current?.closest('dialog') ?? document.body

  const popoverStyle: CSSProperties = position
    ? { top: `${position.top}px`, left: `${position.left}px`, visibility: 'visible' }
    : { top: 0, left: 0, visibility: 'hidden' }

  return (
    <>
      <button
        ref={triggerRef}
        type="button"
        aria-label={label}
        aria-expanded={open}
        aria-controls={open ? contentId : undefined}
        aria-haspopup="dialog"
        data-loom-component="help-popover-trigger"
        data-open={open || undefined}
        data-size={size}
        data-custom-trigger={trigger ? 'true' : undefined}
        className={[styles.trigger, className].filter(Boolean).join(' ')}
        onMouseEnter={scheduleHoverOpen}
        onMouseLeave={scheduleHoverClose}
        onClick={event => {
          event.stopPropagation()
          clearTimers()
          setPinned(current => {
            const next = !current
            if (!next) setHovered(false)
            return next
          })
        }}
      >
        {trigger ?? <CircleHelp aria-hidden="true" className={styles.triggerIcon} />}
      </button>

      {open && portalContainer
        ? createPortal(
            <div
              ref={contentRef}
              id={contentId}
              role="dialog"
              aria-label={label}
              data-loom-component="help-popover"
              data-side={position?.placedSide ?? side}
              className={[styles.popover, contentClassName].filter(Boolean).join(' ')}
              style={popoverStyle}
              onMouseEnter={() => {
                if (supportsHover()) clearTimers()
              }}
              onMouseLeave={scheduleHoverClose}
              onClick={event => event.stopPropagation()}
            >
              {title ? <div className={styles.title}>{title}</div> : null}
              <div className={styles.body}>{children}</div>
              {recommended ? <div className={styles.recommended}>{recommended}</div> : null}
              {docHref ? (
                <a
                  className={styles.docLink}
                  href={docHref}
                  target="_blank"
                  rel="noopener noreferrer"
                >
                  <span>{docLabel ?? '查看文档'}</span>
                  <ExternalLink aria-hidden="true" className={styles.docIcon} />
                </a>
              ) : null}
            </div>,
            portalContainer,
          )
        : null}
    </>
  )
}
