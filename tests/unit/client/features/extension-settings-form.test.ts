import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { describe, expect, it, vi } from 'vitest'
import { ExtensionSettingsForm } from '../../../../apps/studio-client/src/features/extension-renderers/ui/extension-settings-form.js'

describe('ExtensionSettingsForm', () => {
  it('renders the supported Host controls without a page-level save action', () => {
    const html = renderToStaticMarkup(createElement(ExtensionSettingsForm, {
      api: {
        getConfig: vi.fn(),
        listConfigs: vi.fn(),
        upsertConfig: vi.fn(),
        getCredentialStatus: vi.fn(async () => ({ configured: false })),
        setCredential: vi.fn(async () => ({ configured: true })),
        deleteCredential: vi.fn(async () => ({ configured: false })),
      },
      configRevision: 0,
      packageId: 'example.settings',
      target: { kind: 'global' },
      scopeContext: {},
      settings: [
        { id: 'enabled', type: 'boolean', label: 'Enabled', default: true },
        { id: 'name', type: 'text', label: 'Name', default: '' },
        { id: 'notes', type: 'multiline', label: 'Notes', default: '' },
        { id: 'count', type: 'number', label: 'Count', default: 1 },
        { id: 'mode', type: 'select', label: 'Mode', default: 'quiet', options: [{ value: 'quiet', label: 'Quiet' }] },
        { id: 'level', type: 'range', label: 'Level', default: 5, min: 0, max: 10 },
      ],
      t: key => key,
    }))

    expect(html).toContain('type="checkbox"')
    expect(html).toContain('type="text"')
    expect(html).toContain('<textarea')
    expect(html).toContain('type="number"')
    expect(html).toContain('<select')
    expect(html).toContain('type="range"')
    expect(html).not.toContain('<button')
    expect([...html.matchAll(/<(?:input|select|textarea)\b[^>]*>/g)].every(match => match[0].includes('disabled=""'))).toBe(true)
  })


  it('renders secret settings as write-only password controls', () => {
    const html = renderToStaticMarkup(createElement(ExtensionSettingsForm, {
      api: {
        getConfig: vi.fn(),
        listConfigs: vi.fn(),
        upsertConfig: vi.fn(),
        getCredentialStatus: vi.fn(async () => ({ configured: false })),
        setCredential: vi.fn(async () => ({ configured: true })),
        deleteCredential: vi.fn(async () => ({ configured: false })),
      },
      configRevision: 0,
      packageId: 'example.settings',
      target: { kind: 'global' },
      scopeContext: {},
      settings: [{ id: 'apiKey', type: 'secret', label: 'API Key', required: true }],
      t: key => key,
    }))
    expect(html).toContain('type="password"')
    expect(html).toContain('renderer.secretNotConfigured')
    expect(html).not.toContain('sk-')
  })
})
