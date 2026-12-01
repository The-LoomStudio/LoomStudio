import { isValidElement, type FunctionComponent, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTranslator } from '../../../../apps/studio-client/src/shared/i18n/index.js'
import { ProviderAccountList } from '../../../../apps/studio-client/src/widgets/model-panel/provider-account-list.js'

const hooks = vi.hoisted(() => ({ cursor: 0, values: [] as unknown[], effects: [] as (() => void)[] }))
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useState: (initial: unknown) => {
    const index = hooks.cursor++
    if (!(index in hooks.values)) hooks.values[index] = typeof initial === 'function' ? initial() : initial
    return [hooks.values[index], (value: unknown) => {
      hooks.values[index] = typeof value === 'function' ? value(hooks.values[index]) : value
    }]
  },
  useRef: (initial: unknown) => {
    const index = hooks.cursor++
    if (!(index in hooks.values)) hooks.values[index] = { current: initial }
    return hooks.values[index]
  },
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void, deps: unknown[]) => {
    const index = hooks.cursor++
    const previous = hooks.values[index] as unknown[] | undefined
    if (!previous || !deps.every((value, i) => Object.is(value, previous[i]))) {
      hooks.values[index] = deps
      hooks.effects.push(effect)
    }
  },
}))

type Element = ReactElement<Record<string, any>>
function elements(value: unknown): Element[] {
  if (Array.isArray(value)) return value.flatMap(elements)
  if (!isValidElement<Record<string, any>>(value)) return []
  return [value, ...Object.values(value.props).flatMap(elements)]
}
function render<T>(fn: () => T) {
  hooks.cursor = 0
  const result = fn()
  for (const effect of hooks.effects.splice(0)) effect()
  return result
}
beforeEach(() => { hooks.cursor = 0; hooks.values = []; hooks.effects = [] })
afterEach(() => vi.unstubAllGlobals())

describe('ProviderAccountList', () => {
  it.each(['resolve', 'reject'] as const)('ignores old model catalog %s after saving the connection', async outcome => {
    vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn() })
    const pending = Promise.withResolvers<string[]>()
    const onListModels = vi.fn(() => pending.promise)
    const props: Parameters<typeof ProviderAccountList>[0] = {
      accounts: [{
        id: 'account', version: 1, displayName: 'Provider', providerExtensionId: 'official.openai-compatible',
        config: { baseUrl: 'https://old.test' }, enabledModelIds: [], credential: { configured: true },
        createdAt: '', updatedAt: '',
      }],
      modelProfiles: [], busy: false, onListModels,
      onUpdateConnection: vi.fn(async () => true),
      onCreateModel: vi.fn(), onDelete: vi.fn(), onDeleteModel: vi.fn(), t: createTranslator('en-US'),
    }
    const item = elements(ProviderAccountList(props)).find(element => typeof element.type === 'function'
      && element.type.name === 'ProviderAccountItem')!
    hooks.values = []; hooks.effects = []
    const view = () => elements(render(() => (item.type as FunctionComponent<Record<string, unknown>>)(item.props)))
    const first = view()
    const picker = first.find(element => element.props.onFocus)!
    picker.props.onFocus()
    expect(onListModels).toHaveBeenCalledTimes(1)
    const forms = view().filter(element => element.type === 'form')
    await forms[0]!.props.onSubmit({ preventDefault() {} })
    if (outcome === 'resolve') pending.resolve(['stale-model'])
    else pending.reject(new Error('Old connection failed'))
    await Promise.resolve()
    await Promise.resolve()
    const next = view()
    expect(JSON.stringify(next.map(element => element.props.children))).not.toContain('stale-model')
    next.find(element => element.props.onFocus)!.props.onFocus()
    expect(onListModels).toHaveBeenCalledTimes(2)
  })
})
