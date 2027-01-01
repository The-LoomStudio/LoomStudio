import { describe, expect, it } from 'vitest'
import { resolveNetworkSettingsPayload, searchSettings } from '../../../../apps/studio-client/src/widgets/settings-panel/settings-panel.js'
import { readStudioRoute } from '../../../../apps/studio-client/src/shared/studio-shell/studio-route.js'
import { createTranslator, supportedLocales, localeLabels } from '../../../../apps/studio-client/src/shared/i18n/index.js'

describe('Settings panel navigation and model rules', () => {
  it('resolves the settings panel from studio route', () => {
    expect(readStudioRoute('/studio/settings')).toEqual({ panel: 'settings' })
  })

  it('resolves network payload accurately based on proxyMode', () => {
    // system mode drops proxyUrl
    expect(resolveNetworkSettingsPayload('system', 'http://127.0.0.1:7890')).toEqual({
      proxyMode: 'system',
    })

    // direct mode drops proxyUrl
    expect(resolveNetworkSettingsPayload('direct', 'http://127.0.0.1:7890')).toEqual({
      proxyMode: 'direct',
    })

    // manual mode includes proxyUrl
    expect(resolveNetworkSettingsPayload('manual', 'http://127.0.0.1:7890')).toEqual({
      proxyMode: 'manual',
      proxyUrl: 'http://127.0.0.1:7890',
    })
  })

  it('guarantees supported locales have valid display labels', () => {
    expect(supportedLocales).toContain('zh-CN')
    expect(supportedLocales).toContain('en-US')
    for (const locale of supportedLocales) {
      expect(localeLabels[locale]).toBeDefined()
      expect(localeLabels[locale].length).toBeGreaterThan(0)
    }
  })

  it('searches settings grouped by category and respects capability filters', () => {
    const t = createTranslator('zh-CN')
    const categories = [
      { id: 'general' as const, label: t('settings.general') },
      { id: 'appearance' as const, label: t('settings.appearance') },
      { id: 'shortcuts' as const, label: t('settings.shortcuts') },
      { id: 'network' as const, label: t('settings.network') },
      { id: 'data' as const, label: t('settings.data') },
      { id: 'developer' as const, label: t('settings.developer') },
      { id: 'about' as const, label: t('settings.about') },
    ]

    const cssMatches = searchSettings('css', categories, t, { shortcutsEnabled: true, hasDataTools: true })
    expect(cssMatches).toHaveLength(1)
    expect(cssMatches[0]?.category).toBe('appearance')
    expect(cssMatches[0]?.items.some(item => item.entry.id === 'customCss' && item.entry.expandAdvanced)).toBe(true)

    const glassMatches = searchSettings('毛玻璃', categories, t, { shortcutsEnabled: true, hasDataTools: true })
    expect(glassMatches.some(group => group.category === 'appearance' && group.items.some(item => item.entry.subTab === 'material'))).toBe(true)

    // When data tools are unavailable, data entries should not appear.
    const backupMatchesHidden = searchSettings('冷备', categories, t, { shortcutsEnabled: true, hasDataTools: false })
    expect(backupMatchesHidden).toHaveLength(0)

    const backupMatchesVisible = searchSettings('冷备', categories, t, { shortcutsEnabled: true, hasDataTools: true })
    expect(backupMatchesVisible[0]?.category).toBe('data')
    expect(backupMatchesVisible[0]?.items[0]?.entry.id).toBe('autoBackupEnabled')
  })
})
