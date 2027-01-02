import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useStudioShortcuts } from '../../../../apps/studio-client/src/pages/studio/use-studio-shortcuts.js'

const hooks = vi.hoisted(() => ({ cursor: 0, values: [] as unknown[], effects: [] as (() => void)[] }))
vi.mock('react', async original => ({
  ...await original<typeof import('react')>(),
  useEffect: (effect: () => void, deps: unknown[]) => {
    const index = hooks.cursor++
    const previous = hooks.values[index] as unknown[] | undefined
    if (!previous || !deps.every((value, i) => Object.is(value, previous[i]))) {
      hooks.values[index] = deps
      hooks.effects.push(effect)
    }
  },
}))

beforeEach(() => { hooks.cursor = 0; hooks.values = []; hooks.effects = [] })
afterEach(() => vi.unstubAllGlobals())

describe('useStudioShortcuts', () => {
  it('does not turn unavailable redo into undo', () => {
    const addEventListener = vi.fn()
    vi.stubGlobal('window', { addEventListener, removeEventListener: vi.fn() })
    vi.stubGlobal('document', { querySelector: () => null })
    vi.stubGlobal('HTMLElement', class {})
    const onUndo = vi.fn()
    const onRedo = vi.fn()
    hooks.cursor = 0
    useStudioShortcuts({
      mobileDrawerOpen: false, closeMobileDrawer: vi.fn(),
      activePanel: null, assetMetadataOpen: false, busy: false, canRedo: false, canUndo: true,
      dockOpen: false, isImmersive: false, onRedo, onUndo, closeDock: vi.fn(), closePanel: vi.fn(),
      onToggleWorkspace: vi.fn(), onToggleAgentPanel: vi.fn(), onOpenPanel: vi.fn(),
      onOpenDashboard: vi.fn(), onHistoryBack: vi.fn(), onHistoryForward: vi.fn(),
      setAssetMetadataOpen: vi.fn(), togglePanelWindowMode: vi.fn(),
    })
    for (const effect of hooks.effects.splice(0)) effect()
    const keydown = addEventListener.mock.calls[0]![1]
    const event = { key: 'z', metaKey: true, ctrlKey: false, shiftKey: true, target: null, preventDefault: vi.fn() }
    keydown(event)
    expect(onUndo).not.toHaveBeenCalled()
    expect(onRedo).not.toHaveBeenCalled()
    keydown({ ...event, shiftKey: false })
    expect(onUndo).toHaveBeenCalledTimes(1)
  })
})
