import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type KeyboardEvent, type PointerEvent, type WheelEvent } from 'react'
import {
  readNarrativeTimelinePreview,
  readNarrativeTimelineTickWidth,
  readNarrativeTimelineTrackOffset,
  readNarrativeTimelineWindow,
  readNarrativeTimelineWheelStep,
  type NarrativeTimelineMarker,
} from './narrative-timeline-navigator-model.js'
import styles from './narrative-timeline-navigator.module.scss'

export type NarrativeTimelineNavigatorItem = {
  id: string
  meta: string
  preview: string
  role: string
}

type NarrativeTimelineNavigatorProps = {
  activeId?: string
  items: NarrativeTimelineNavigatorItem[]
  label: string
  markers?: NarrativeTimelineMarker[]
  renderPreview?(text: string): string
  onNavigate(id: string): void
}

export function NarrativeTimelineNavigator(props: NarrativeTimelineNavigatorProps) {
  const [hoveredIndex, setHoveredIndex] = useState<number>()
  const [browsingIndex, setBrowsingIndex] = useState<number>()
  const [visibleCapacity, setVisibleCapacity] = useState(60)
  const [tickStep, setTickStep] = useState(9)
  const navigatorRef = useRef<HTMLElement>(null)
  const wheelDeltaRef = useRef(0)
  const hoverFrameRef = useRef<number | null>(null)
  const pendingHoverRef = useRef<{ target: HTMLElement; clientY: number } | null>(null)
  const hoverLayoutRef = useRef({ trackOffset: 0, tickStep: 9, items: props.items })

  useEffect(() => () => {
    if (hoverFrameRef.current !== null) cancelAnimationFrame(hoverFrameRef.current)
  }, [])
  const activeIndex = Math.max(0, props.items.findIndex(item => item.id === props.activeId))
  const trackCenterIndex = browsingIndex ?? activeIndex
  const previewIndex = hoveredIndex ?? activeIndex
  const previewItem = props.items[previewIndex]
  const markerByEntryId = new Map(props.markers?.map(marker => [marker.entryId, marker.kind]))
  const visibleSlotCount = Math.min(visibleCapacity, Math.max(12, props.items.length))
  const trackOffset = readNarrativeTimelineTrackOffset(visibleSlotCount, trackCenterIndex, tickStep)
  hoverLayoutRef.current = { trackOffset, tickStep, items: props.items }
  const visibleWindow = readNarrativeTimelineWindow(props.items.length, trackCenterIndex, visibleSlotCount)
  const visibleItems = props.items.slice(visibleWindow.start, visibleWindow.end)

  useLayoutEffect(() => {
    const navigatorElement = navigatorRef.current
    if (!navigatorElement) return

    function updateCapacity() {
      const currentElement = navigatorRef.current
      if (!currentElement) return
      const styles = getComputedStyle(currentElement)
      const nextTickStep = Number.parseFloat(styles.getPropertyValue('--narrative-timeline-tick-step')) || 9
      const nextCapacity = Math.min(100, Math.max(12, Math.floor(currentElement.clientHeight * 0.78 / nextTickStep)))
      setTickStep(nextTickStep)
      setVisibleCapacity(nextCapacity)
    }

    updateCapacity()
    const observer = new ResizeObserver(updateCapacity)
    observer.observe(navigatorElement)
    return () => observer.disconnect()
  }, [props.items.length > 0])

  function updateHoveredIndex(event: PointerEvent<HTMLElement>) {
    pendingHoverRef.current = { target: event.currentTarget, clientY: event.clientY }
    if (hoverFrameRef.current !== null) return
    hoverFrameRef.current = requestAnimationFrame(() => {
      hoverFrameRef.current = null
      const pending = pendingHoverRef.current
      if (!pending) return
      const { trackOffset: currentOffset, tickStep: currentStep, items } = hoverLayoutRef.current
      const bounds = pending.target.getBoundingClientRect()
      const index = Math.floor((pending.clientY - bounds.top - currentOffset) / currentStep)
      setHoveredIndex(items[index] ? index : undefined)
    })
  }

  function browseTimeline(event: WheelEvent<HTMLElement>) {
    event.preventDefault()
    wheelDeltaRef.current += event.deltaY
    const step = readNarrativeTimelineWheelStep(wheelDeltaRef.current)
    if (step === 0) return
    wheelDeltaRef.current = 0
    const nextIndex = Math.min(props.items.length - 1, Math.max(0, (browsingIndex ?? activeIndex) + step))
    setBrowsingIndex(nextIndex)
    setHoveredIndex(current => current === undefined
      ? nextIndex
      : Math.min(props.items.length - 1, Math.max(0, current + step)))
  }

  function navigateByKeyboard(event: KeyboardEvent<HTMLElement>) {
    if (!['ArrowUp', 'ArrowDown', 'Home', 'End'].includes(event.key)) return
    event.preventDefault()
    const nextIndex = event.key === 'Home'
      ? 0
      : event.key === 'End'
        ? props.items.length - 1
        : Math.min(props.items.length - 1, Math.max(0, activeIndex + (event.key === 'ArrowUp' ? -1 : 1)))
    const item = props.items[nextIndex]
    if (item) props.onNavigate(item.id)
  }

  if (props.items.length === 0) return null

  const previewPosition = `${((previewIndex + 0.5) * tickStep + trackOffset) / (visibleSlotCount * tickStep) * 100}%`

  return (
    <nav
      aria-label={props.label}
      className={styles.navigator}
      data-hovering={hoveredIndex === undefined ? 'false' : 'true'}
      ref={navigatorRef}
      onKeyDown={navigateByKeyboard}
      onPointerLeave={() => {
        if (hoverFrameRef.current !== null) {
          cancelAnimationFrame(hoverFrameRef.current)
          hoverFrameRef.current = null
        }
        pendingHoverRef.current = null
        wheelDeltaRef.current = 0
        setHoveredIndex(undefined)
        setBrowsingIndex(undefined)
      }}
      onWheel={browseTimeline}
    >
      <div
        className={styles.scale}
        style={{ height: `${visibleSlotCount * tickStep}px` }}
        onPointerMove={updateHoveredIndex}
      >
        <div className={styles.ticksViewport}>
          <div
            className={styles.ticks}
            style={{ transform: `translateY(${trackOffset + visibleWindow.start * tickStep}px)` }}
          >
          {visibleItems.map((item, localIndex) => {
            const index = visibleWindow.start + localIndex
            const distance = hoveredIndex === undefined ? Number.POSITIVE_INFINITY : Math.abs(index - hoveredIndex)
            const marker = markerByEntryId.get(item.id)
            return (
              <button
                aria-label={`${item.meta} · ${item.role}`}
                aria-current={item.id === props.activeId ? 'true' : undefined}
                className={styles.tick}
                data-active={item.id === props.activeId ? 'true' : 'false'}
                data-marker={marker}
                key={item.id}
                style={{ '--narrative-timeline-tick-scale': readNarrativeTimelineTickWidth(distance) / 6 } as CSSProperties}
                tabIndex={item.id === props.activeId ? 0 : -1}
                type="button"
                onClick={() => props.onNavigate(item.id)}
                onFocus={() => setHoveredIndex(index)}
              >
                <span className={styles.tickMark} />
              </button>
            )
          })}
          </div>
        </div>
        {hoveredIndex !== undefined && previewItem ? (
          <aside className={styles.preview} style={{ top: previewPosition }}>
            <strong>{previewItem.meta}</strong>
            <span>{previewItem.role}</span>
            <p>{readNarrativeTimelinePreview(props.renderPreview ? props.renderPreview(previewItem.preview) : previewItem.preview)}</p>
          </aside>
        ) : null}
      </div>
    </nav>
  )
}
