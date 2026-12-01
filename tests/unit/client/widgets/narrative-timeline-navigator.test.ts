import { isValidElement, type ReactElement } from 'react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { NarrativeTimelineNavigator } from '../../../../apps/studio-client/src/widgets/narrative-timeline/narrative-timeline-navigator.js'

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
  useLayoutEffect: (effect: () => void, deps: unknown[]) => {
    const index = hooks.cursor++
    const previous = hooks.values[index] as unknown[] | undefined
    if (!previous || !deps.every((value, i) => Object.is(value, previous[i]))) {
      hooks.values[index] = deps
      hooks.effects.push(effect)
    }
  },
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

describe('NarrativeTimelineNavigator', () => {
  it('measures and observes the navigator after an initially empty timeline receives content', () => {
    const observe = vi.fn()
    vi.stubGlobal('ResizeObserver', class { observe = observe; disconnect() {} })
    vi.stubGlobal('getComputedStyle', () => ({ getPropertyValue: () => '9px' }))
    const props = { items: [] as Array<{ id: string; meta: string; preview: string; role: string }>, label: 'Timeline', onNavigate: vi.fn() }
    expect(render(() => NarrativeTimelineNavigator(props))).toBeNull()
    expect(observe).not.toHaveBeenCalled()
    props.items = Array.from({ length: 80 }, (_, i) => ({ id: String(i), meta: '', preview: '', role: 'user' }))
    hooks.cursor = 0
    const tree = NarrativeTimelineNavigator(props)!
    const element = { clientHeight: 300 }
    ;(tree.props.ref as { current: unknown }).current = element
    for (const effect of hooks.effects.splice(0)) effect()
    expect(observe).toHaveBeenCalledExactlyOnceWith(element)
    const measured = render(() => NarrativeTimelineNavigator(props))
    expect(elements(measured).some(item => item.props.style?.height === '234px')).toBe(true)
  })
})
