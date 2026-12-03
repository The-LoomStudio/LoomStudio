import { useRef, type ReactNode } from 'react'
import { ChevronDown } from 'lucide-react'
import { useSmoothFollow } from './use-smooth-follow.js'
import { t } from '../../i18n/index.js'
import styles from './streaming-viewport.module.scss'

export function StreamingViewport({ children, label, active = true, onInspect, className, showLatest = true, streaming = false }: {
  children: ReactNode
  label: string
  active?: boolean
  onInspect?(): void
  className?: string
  streaming?: boolean
  showLatest?: boolean
}) {
  const scrollRef = useRef<HTMLDivElement>(null)
  const contentRef = useRef<HTMLDivElement>(null)
  const follow = useSmoothFollow({ scrollRef, contentRef, enabled: active && streaming, growthOnly: true })
  return <div className={styles.shell}>
    <div ref={scrollRef} className={`${styles.viewport} ${className ?? ''}`} tabIndex={active ? 0 : -1}
      role="region" aria-label={label} onWheel={event => { event.stopPropagation(); if (event.deltaY < 0) onInspect?.() }}
      onTouchMove={event => { event.stopPropagation(); onInspect?.() }} onKeyDown={event => event.stopPropagation()}
      onFocus={() => onInspect?.()}>
      <div ref={contentRef}>{children}</div>
    </div>
    {showLatest && !follow.following && active && <button type="button" className={styles.latest} onClick={follow.resume}>
      <ChevronDown aria-hidden="true" />{t('misc.streaming.backToLatest')}
    </button>}
  </div>
}
