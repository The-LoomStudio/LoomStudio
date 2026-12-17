import { describe, expect, it } from 'vitest'
import { extensionInstallationId } from '@loom-studio/extension-sdk'
import { isPromptResourceArtifact, normalizePromptResourceArtifact } from '../../../packages/application-runtime/src/cards/card-bundle-codec.js'

describe('Unified Package v3 — Pure Single-File Prompt Resource JSON Contract', () => {
  const validPreset = {
    format: 'loom.promptResource' as const,
    schemaVersion: 2 as const,
    resourceKind: 'preset' as const,
    rootNode: {
      id: 'preset-root',
      kind: 'module' as const,
      label: 'Pure Preset',
      children: [{ id: 'entry-1', kind: 'entry' as const, label: 'System', body: 'Hello' }],
    },
  }

  it('accepts pure single-file loom.promptResource v2 JSON without inline mounts', () => {
    expect(isPromptResourceArtifact(validPreset)).toBe(true)
    const normalized = normalizePromptResourceArtifact(validPreset)
    expect(normalized.format).toBe('loom.promptResource')
    expect(normalized.schemaVersion).toBe(2)
  })

  it.each([
    { field: 'loreMounts', extra: { loreMounts: [{ kind: 'package', contributionId: 'lore-1' }] } },
    { field: 'toolMounts', extra: { toolMounts: [{ toolId: 'official/search' }] } },
    { field: 'scriptMounts', extra: { scriptMounts: [{ scriptId: 's1' }] } },
    { field: 'textUses', extra: { textUses: [{ id: 'rule-1', kind: 'rule', enabled: true }] } },
  ])('rejects inline $field in Prompt Resource JSON', ({ extra }) => {
    expect(isPromptResourceArtifact({ ...validPreset, ...extra })).toBe(false)
    expect(() => normalizePromptResourceArtifact({ ...validPreset, ...extra }))
      .toThrow('Prompt Resource JSON cannot inline mounts')
  })

  it('generates distinct card-scoped installation IDs for forked cards (independent ownership)', () => {
    const origId = extensionInstallationId('author.custom-ui', { kind: 'card', cardId: 'card-orig' })
    const forkId = extensionInstallationId('author.custom-ui', { kind: 'card', cardId: 'card-fork' })
    expect(origId).not.toBe(forkId)
  })
})
