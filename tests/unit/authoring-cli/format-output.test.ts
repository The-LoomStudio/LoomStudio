import { describe, expect, it } from 'vitest'
import {
  formatCliErrorOutput,
  formatCliOutput,
  resolveOutputMode,
} from '../../../packages/authoring-cli/src/format-output.js'

describe('authoring-cli output formatting', () => {
  it('auto-selects human mode in TTY and json mode when piped', () => {
    expect(resolveOutputMode({}, true)).toBe('human')
    expect(resolveOutputMode({}, false)).toBe('json')
    expect(resolveOutputMode({ json: true }, true)).toBe('json')
    expect(resolveOutputMode({ human: true }, false)).toBe('human')
    expect(resolveOutputMode({ json: true, human: true }, true)).toBe('json')
  })

  it('produces valid JSON in json mode', () => {
    const payload = { ok: true, cardId: 'card_123', cardName: '白樱夜社' }
    const out = formatCliOutput(payload, 'json', { command: 'import' })
    expect(JSON.parse(out)).toEqual(payload)
  })

  it('produces clean human-readable output for lint, pack, import, and push', () => {
    const lintOut = formatCliOutput({
      ok: false,
      target: '/tmp/demo',
      kind: 'card',
      summary: { errors: 1, warnings: 1 },
      issues: [
        { severity: 'error', code: 'card.missing_name', path: 'authoring/card/card.yaml', message: 'Missing card name', hint: 'Add name field' },
        { severity: 'warning', code: 'lore.unused', path: 'authoring/lore/a.md', message: 'Unused entry' },
      ],
    }, 'human', { command: 'lint', color: false })
    expect(lintOut).toContain('✗ Lint failed (1 error, 1 warning)')
    expect(lintOut).toContain('ERR [card.missing_name] authoring/card/card.yaml: Missing card name')
    expect(lintOut).toContain('hint: Add name field')
    expect(lintOut).toContain('WRN [lore.unused] authoring/lore/a.md: Unused entry')

    const packOut = formatCliOutput({
      kind: 'card',
      carrier: 'zip',
      packageId: 'demo.card',
      version: '1.0.0',
      displayName: 'Demo Card',
      out: '/tmp/demo.loom.zip',
      contextAssetCount: 14,
      stateVariableCount: 8,
      ruleCount: 2,
    }, 'human', { command: 'pack', color: false })
    expect(packOut).toContain('✓ Packed card (zip)')
    expect(packOut).toContain('demo.card@1.0.0')
    expect(packOut).toContain('14 worldbook/context · 8 state vars · 2 rules')

    const importOut = formatCliOutput({
      ok: true,
      cardId: 'card_abc',
      cardName: '白樱夜社',
      endpoint: 'http://localhost:18010',
      source: '/tmp/hakuzakura',
      sourceKind: 'directory',
      boundDevTarget: '/tmp/hakuzakura/.loom/dev-target.json',
    }, 'human', { command: 'import', color: false })
    expect(importOut).toContain('✓ Imported card into LoomStudio')
    expect(importOut).toContain('白樱夜社 (card_abc)')
    expect(importOut).toContain('/tmp/hakuzakura/.loom/dev-target.json')

    const pushOut = formatCliOutput({
      ok: true,
      endpoint: 'http://localhost:18010',
      devCardId: 'card_abc',
      updatedCard: { cardId: 'card_abc', version: 3, updatedMedia: ['avatar', 'background'] },
      appliedResources: [],
      refreshedScriptMounts: ['mount_1'],
      reloadedModules: [],
      warnings: [],
    }, 'human', { command: 'push', color: false })
    expect(pushOut).toContain('✓ Pushed dev target')
    expect(pushOut).toContain('card_abc (v3)')
    expect(pushOut).toContain('avatar, background')
    expect(pushOut).toContain('1 mount refreshed')
  })

  it('formats errors cleanly for human and json modes', () => {
    const err = { code: 'auth.developer_bridge_disabled', message: 'Disabled in Settings', exitCode: 1 as const }
    expect(formatCliErrorOutput(err, 'human', false)).toBe('✗ Error [auth.developer_bridge_disabled]: Disabled in Settings')
    expect(JSON.parse(formatCliErrorOutput(err, 'json', false))).toEqual({ error: err })
  })
})
