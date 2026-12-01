import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useRestorableScroll } from '../../../../apps/studio-client/src/shared/hooks/use-restorable-scroll.js'

const hooks = vi.hoisted(() => ({ cursor: 0, values: [] as unknown[] }))
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useRef: (initial: unknown) => {
    const index = hooks.cursor++
    if (!(index in hooks.values)) hooks.values[index] = { current: initial }
    return hooks.values[index]
  },
  useCallback: (callback: unknown) => callback,
}))

beforeEach(() => { hooks.cursor = 0; hooks.values = [] })
afterEach(() => vi.unstubAllGlobals())

describe('useRestorableScroll', () => {
  it('restores scroll on a late mount and again after returning to the list', () => {
    hooks.cursor = 0
    const scroll = useRestorableScroll<HTMLDivElement>('late-mount-test')
    expect(scroll.ref.current).toBeNull()
    const first = { scrollLeft: 5, scrollTop: 140, scrollTo: vi.fn() } as unknown as HTMLDivElement
    const detach = scroll.attach(first)
    expect(scroll.ref.current).toBe(first)
    detach?.()
    const next = { scrollLeft: 0, scrollTop: 0, scrollTo: vi.fn() } as unknown as HTMLDivElement
    const detachNext = scroll.attach(next)
    expect(next.scrollTo).toHaveBeenCalledWith({ left: 5, top: 140 })
    detachNext?.()
    expect(scroll.ref.current).toBeNull()
  })
})
