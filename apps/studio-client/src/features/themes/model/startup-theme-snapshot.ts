import { safeLocalStorage } from '../../../shared/browser/safe-local-storage.js'

export const STARTUP_THEME_SNAPSHOT_KEY = 'loom-studio-startup-theme'
export const STARTUP_THEME_STYLE_ID = 'loom-startup-theme'

export type StartupThemeSnapshot = {
  background: string
  colorScheme?: 'light' | 'dark'
}

const UNSAFE_CSS_VALUE = /[;{}<>\\]/

export function clearStartupThemeStyle(): void {
  if (typeof document === 'undefined') return
  document.getElementById(STARTUP_THEME_STYLE_ID)?.remove()
}

export function clearStartupThemeSnapshot(): void {
  clearStartupThemeStyle()
  safeLocalStorage.removeItem(STARTUP_THEME_SNAPSHOT_KEY)
}

export function syncStartupThemeSnapshot(hasCustomAppearance: boolean): void {
  clearStartupThemeStyle()
  if (!hasCustomAppearance) {
    safeLocalStorage.removeItem(STARTUP_THEME_SNAPSHOT_KEY)
    return
  }
  if (typeof document === 'undefined' || typeof getComputedStyle !== 'function') return
  const computed = getComputedStyle(document.documentElement)
  const background = computed.getPropertyValue('--loom-color-background').trim() || computed.backgroundColor.trim()
  if (!background || UNSAFE_CSS_VALUE.test(background)) {
    safeLocalStorage.removeItem(STARTUP_THEME_SNAPSHOT_KEY)
    return
  }
  const rawScheme = computed.colorScheme.trim().split(/\s+/)[0]
  const snapshot: StartupThemeSnapshot = rawScheme === 'light' || rawScheme === 'dark'
    ? { background, colorScheme: rawScheme }
    : { background }
  safeLocalStorage.setItem(STARTUP_THEME_SNAPSHOT_KEY, JSON.stringify(snapshot))
}
