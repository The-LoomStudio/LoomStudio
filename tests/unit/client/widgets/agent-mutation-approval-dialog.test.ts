import { isValidElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createTranslator } from '../../../../apps/studio-client/src/shared/i18n/index.js'
import { AgentMutationApprovalDialog } from '../../../../apps/studio-client/src/widgets/agent-chat-panel/agent-mutation-approval-dialog.js'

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

describe('AgentMutationApprovalDialog', () => {
  it('keeps failed approval reasons, blocks duplicate submissions, and configures a non-dismissible dialog', async () => {
    const pending = Promise.withResolvers<boolean>()
    const onApprove = vi.fn(() => pending.promise)
    const props: Parameters<typeof AgentMutationApprovalDialog>[0] = {
      approval: { requestId: 'request', preview: { action: 'replace', path: '/test', kind: 'state', before: '1', after: '2' } },
      onApprove, t: createTranslator('en-US'),
    }
    const dialog = () => render(() => AgentMutationApprovalDialog(props))
    const controls = () => elements(dialog())
    expect(dialog().props.dismissible).toBe(false)
    dialog().props.onClose()
    expect(onApprove).not.toHaveBeenCalled()
    controls().find(element => element.type === 'input')!.props.onChange({ target: { value: 'Keep my reason' } })
    const deny = controls().find(element => element.props.children === 'Deny')!
    deny.props.onClick()
    deny.props.onClick()
    expect(onApprove).toHaveBeenCalledExactlyOnceWith(false, 'Keep my reason')
    expect(controls().find(element => element.type === 'input')!.props.disabled).toBe(true)
    pending.reject(new Error('Approval failed'))
    await vi.waitFor(() => expect(controls().find(element => element.props.role === 'alert')?.props.children).toBe('Approval failed'))
    expect(controls().find(element => element.type === 'input')!.props.value).toBe('Keep my reason')
    onApprove.mockResolvedValueOnce(true)
    controls().find(element => element.props.children === 'Deny')!.props.onClick()
    await vi.waitFor(() => expect(controls().find(element => element.type === 'input')!.props.value).toBe(''))
  })

  it('renders authorSummary grid for author-mode approval and resourceMeta badges for mutations', () => {
    const t = createTranslator('zh-CN')
    const authorElements = elements(render(() => AgentMutationApprovalDialog({
      approval: {
        requestId: 'req-author',
        preview: {
          action: 'author-mode',
          authorScope: 'global',
          path: '/resources',
          kind: 'prompt-resource',
          before: '',
          after: '',
          authorSummary: {
            mountedCount: 2,
            libraryPresetCount: 3,
            libraryLoreCount: 4,
            cardCount: 5,
            cardResourceCount: 6,
          },
        },
      },
      onApprove: vi.fn(async () => true),
      t,
    })))
    expect(authorElements.some(element => element.props['data-testid'] === 'author-summary-grid')).toBe(true)

    hooks.cursor = 0
    hooks.values = []
    hooks.effects = []
    const mutationElements = elements(render(() => AgentMutationApprovalDialog({
      approval: {
        requestId: 'req-mut',
        preview: {
          action: 'move',
          path: '/resources/mounted/lore-a/entry.md',
          kind: 'prompt-resource',
          before: '',
          after: '',
          resourceMeta: {
            scope: 'mounted',
            resourceKind: 'lore',
            origin: 'user',
            referencedByCards: ['Alice', 'Bob'],
            destinationPath: '/resources/library/lore/shared/entry.md',
          },
        },
      },
      onApprove: vi.fn(async () => true),
      t,
    })))
    expect(mutationElements.some(element => element.props['data-testid'] === 'resource-meta-bar')).toBe(true)
  })
})
