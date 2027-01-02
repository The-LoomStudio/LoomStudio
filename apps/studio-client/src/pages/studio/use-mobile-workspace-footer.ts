import { useEffect, useState, type RefObject } from 'react'

const EDITING_SELECTOR = 'input, textarea, select, [contenteditable="true"], .cm-editor'
const HIDE_DELTA_PX = 20
const REVEAL_DELTA_PX = 12
const TOP_PIN_PX = 10

function isEditingFocused(): boolean {
  if (typeof document === 'undefined') return false
  if (document.documentElement.dataset.keyboardOpen === 'true') return true
  const active = document.activeElement
  return active instanceof Element && Boolean(active.closest(EDITING_SELECTOR))
}

/**
 * Controls auto-hide visibility for the mobile workspace floating bottom bar:
 * - Hides on downward scroll inside workspace panes, reveals on upward scroll or near top.
 * - Immediately hides whenever an input/editor is focused or the soft keyboard is open.
 */
export function useMobileWorkspaceFooter(
  containerRef: RefObject<HTMLElement | null>,
  enabled: boolean,
  scope: string,
): boolean {
  const [hidden, setHidden] = useState(false)

  useEffect(() => {
    if (!enabled) {
      setHidden(false)
      return
    }

    const container = containerRef.current
    if (!container) return

    let scrollHidden = false
    let editingHidden = isEditingFocused()
    let activeScroller: HTMLElement | null = null
    let lastScrollTop = 0
    let accumulatedDelta = 0

    const syncHidden = () => {
      setHidden(scrollHidden || editingHidden)
    }

    syncHidden()

    const handleScroll = (event: Event) => {
      if (editingHidden) return
      const target = event.target
      if (!(target instanceof HTMLElement) || !container.contains(target)) return
      if (target.scrollHeight <= target.clientHeight + 24) return

      const currentTop = Math.max(0, target.scrollTop)
      if (activeScroller !== target) {
        activeScroller = target
        lastScrollTop = currentTop
        accumulatedDelta = 0
        return
      }

      const delta = currentTop - lastScrollTop
      lastScrollTop = currentTop

      if (currentTop <= TOP_PIN_PX) {
        accumulatedDelta = 0
        if (scrollHidden) {
          scrollHidden = false
          syncHidden()
        }
        return
      }

      if (Math.abs(delta) < 0.5) return

      if ((delta > 0 && accumulatedDelta < 0) || (delta < 0 && accumulatedDelta > 0)) {
        accumulatedDelta = 0
      }
      accumulatedDelta += delta

      if (!scrollHidden && accumulatedDelta >= HIDE_DELTA_PX && currentTop > 20) {
        scrollHidden = true
        accumulatedDelta = 0
        syncHidden()
      } else if (scrollHidden && accumulatedDelta <= -REVEAL_DELTA_PX) {
        scrollHidden = false
        accumulatedDelta = 0
        syncHidden()
      }
    }

    const syncEditing = () => {
      const next = isEditingFocused()
      if (next !== editingHidden) {
        editingHidden = next
        if (!next) {
          scrollHidden = false
          accumulatedDelta = 0
        }
        syncHidden()
      }
    }

    const handleFocusOut = () => {
      window.setTimeout(syncEditing, 40)
    }

    const observer = new MutationObserver(syncEditing)
    observer.observe(document.documentElement, {
      attributes: true,
      attributeFilter: ['data-keyboard-open'],
    })

    container.addEventListener('scroll', handleScroll, { passive: true, capture: true })
    document.addEventListener('focusin', syncEditing, true)
    document.addEventListener('focusout', handleFocusOut, true)

    return () => {
      observer.disconnect()
      container.removeEventListener('scroll', handleScroll, true)
      document.removeEventListener('focusin', syncEditing, true)
      document.removeEventListener('focusout', handleFocusOut, true)
    }
  }, [containerRef, enabled, scope])

  return hidden
}
