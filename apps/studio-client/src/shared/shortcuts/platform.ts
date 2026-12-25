const DESKTOP_POINTER_QUERY = '(hover: hover) and (pointer: fine)'
const ANY_FINE_POINTER_QUERY = '(any-hover: hover) and (any-pointer: fine)'
const TABLET_MIN_WIDTH = 768

export function isMacPlatform(): boolean {
  if (typeof navigator === 'undefined') return false
  const nav = navigator as Navigator & { userAgentData?: { platform?: string } }
  const platform = nav.userAgentData?.platform ?? navigator.platform ?? navigator.userAgent ?? ''
  return /mac|iphone|ipad|ipod/i.test(platform) && !/iphone|ipod/i.test(platform)
}

export function hasDesktopPointerCapability(): boolean {
  if (typeof window === 'undefined' || typeof window.matchMedia !== 'function') return false
  return window.matchMedia(DESKTOP_POINTER_QUERY).matches
}

export function isTabletTouchViewport(): boolean {
  if (typeof window === 'undefined') return false
  return !hasDesktopPointerCapability() && window.innerWidth >= TABLET_MIN_WIDTH
}

/**
 * Watches for desktop pointer capability or a one-shot hardware keyboard probe on tablets.
 * Pure touch phones (< 768px with coarse pointer) mount zero keydown listeners.
 */
export function subscribeShortcutCapability(onChange: (enabled: boolean) => void): () => void {
  if (typeof window === 'undefined') return () => {}
  if (hasDesktopPointerCapability()) {
    onChange(true)
    return () => {}
  }

  let activated = false
  const cleanups: Array<() => void> = []

  const activate = () => {
    if (activated) return
    activated = true
    onChange(true)
    for (const cleanup of cleanups) cleanup()
    cleanups.length = 0
  }

  if (typeof window.matchMedia === 'function') {
    const anyFine = window.matchMedia(ANY_FINE_POINTER_QUERY)
    if (anyFine.matches) {
      activate()
      return () => {}
    }
    const handleMediaChange = (event: MediaQueryListEvent) => {
      if (event.matches) activate()
    }
    if (typeof anyFine.addEventListener === 'function') {
      anyFine.addEventListener('change', handleMediaChange)
      cleanups.push(() => anyFine.removeEventListener('change', handleMediaChange))
    }
  }

  // Only tablets (>= 768px) get a single one-shot passive hardware keyboard probe (e.g. iPad + Magic Keyboard).
  // Pure touch phones (< 768px) register zero keydown listeners.
  if (window.innerWidth >= TABLET_MIN_WIDTH) {
    const handleProbe = (event: KeyboardEvent) => {
      const isHardwareSignal = event.metaKey || event.ctrlKey || event.altKey || event.key === 'Escape' || event.key === 'Tab'
      if (isHardwareSignal) {
        activate()
      } else {
        // Re-arm once only if a regular key fired (e.g. virtual keyboard); stop probing once activated.
        window.addEventListener('keydown', handleProbe, { once: true, capture: true })
      }
    }
    window.addEventListener('keydown', handleProbe, { once: true, capture: true })
    cleanups.push(() => window.removeEventListener('keydown', handleProbe, { capture: true }))
  }

  return () => {
    for (const cleanup of cleanups) cleanup()
    cleanups.length = 0
  }
}
