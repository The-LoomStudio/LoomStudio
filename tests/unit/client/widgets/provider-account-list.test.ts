// @vitest-environment happy-dom
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { describe, expect, it, vi } from 'vitest'
import { createTranslator } from '../../../../apps/studio-client/src/shared/i18n/index.js'
import { ProviderAccountDetail } from '../../../../apps/studio-client/src/widgets/model-panel/provider-account-list.js'

Object.assign(globalThis, { IS_REACT_ACT_ENVIRONMENT: true })

describe('ProviderAccountDetail', () => {
  it.each(['resolve', 'reject'] as const)('ignores old model catalog %s after saving the connection', async outcome => {
    const pending = Promise.withResolvers<string[]>()
    const onListModels = vi.fn(() => pending.promise)
    const t = createTranslator('en-US')
    const container = document.createElement('div')
    document.body.append(container)
    const root = createRoot(container)
    act(() => root.render(createElement(ProviderAccountDetail, {
      account: {
        id: 'account', version: 1, displayName: 'Provider', providerExtensionId: 'official.openai-compatible',
        config: { baseUrl: 'https://old.test' }, enabledModelIds: [], credential: { configured: true },
        createdAt: '', updatedAt: '',
      },
      models: [], busy: false, onListModels,
      onUpdateConnection: vi.fn(async () => true),
      onCreateModel: vi.fn(), onDelete: vi.fn(), onDeleteModel: vi.fn(), t,
    })))
    try {
      const searchInput = container.querySelector<HTMLInputElement>(`input[aria-label="${t('provider.modelSearchPlaceholder')}"]`)!
      act(() => { searchInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
      expect(onListModels).toHaveBeenCalledTimes(1)

      const saveButton = [...container.querySelectorAll('button')].find(button => button.textContent === t('provider.saveConnection'))!
      const connectionForm = saveButton.closest('form')!
      await act(async () => {
        connectionForm.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }))
      })

      if (outcome === 'resolve') pending.resolve(['stale-model'])
      else pending.reject(new Error('Old connection failed'))
      await act(async () => {
        await Promise.resolve()
        await Promise.resolve()
      })

      expect(container.textContent).not.toContain('stale-model')
      act(() => { searchInput.dispatchEvent(new FocusEvent('focusin', { bubbles: true })) })
      expect(onListModels).toHaveBeenCalledTimes(2)
    } finally {
      act(() => root.unmount())
      container.remove()
    }
  })
})
