// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import {
  STARTUP_THEME_SNAPSHOT_KEY,
  STARTUP_THEME_STYLE_ID,
  clearStartupThemeSnapshot,
  syncStartupThemeSnapshot,
} from '../../../../apps/studio-client/src/features/themes/model/startup-theme-snapshot.js'

describe('startup theme snapshot', () => {
  beforeEach(() => {
    localStorage.clear()
    document.head.replaceChildren()
    document.documentElement.removeAttribute('style')
  })

  afterEach(() => {
    localStorage.clear()
    document.head.replaceChildren()
    document.documentElement.removeAttribute('style')
  })

  it('persists computed background and color-scheme and removes the temporary startup style', () => {
    const temp = document.createElement('style')
    temp.id = STARTUP_THEME_STYLE_ID
    document.head.append(temp)

    document.documentElement.style.setProperty('--loom-color-background', '#ffffff')
    document.documentElement.style.setProperty('color-scheme', 'light')

    syncStartupThemeSnapshot(true)

    expect(document.getElementById(STARTUP_THEME_STYLE_ID)).toBeNull()
    expect(JSON.parse(localStorage.getItem(STARTUP_THEME_SNAPSHOT_KEY) ?? 'null')).toEqual({
      background: '#ffffff',
      colorScheme: 'light',
    })
  })

  it('clears persisted snapshot and temporary style when returning to native appearance', () => {
    const temp = document.createElement('style')
    temp.id = STARTUP_THEME_STYLE_ID
    document.head.append(temp)
    localStorage.setItem(STARTUP_THEME_SNAPSHOT_KEY, JSON.stringify({ background: '#ffffff', colorScheme: 'light' }))

    syncStartupThemeSnapshot(false)

    expect(document.getElementById(STARTUP_THEME_STYLE_ID)).toBeNull()
    expect(localStorage.getItem(STARTUP_THEME_SNAPSHOT_KEY)).toBeNull()
  })

  it('clearStartupThemeSnapshot wipes both style element and storage', () => {
    const temp = document.createElement('style')
    temp.id = STARTUP_THEME_STYLE_ID
    document.head.append(temp)
    localStorage.setItem(STARTUP_THEME_SNAPSHOT_KEY, JSON.stringify({ background: '#14101f', colorScheme: 'dark' }))

    clearStartupThemeSnapshot()

    expect(document.getElementById(STARTUP_THEME_STYLE_ID)).toBeNull()
    expect(localStorage.getItem(STARTUP_THEME_SNAPSHOT_KEY)).toBeNull()
  })
})
