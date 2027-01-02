// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  COMMAND_BY_ID,
  extensionShortcutCommandId,
  findConflicts,
  formatKeyBindingParts,
  formatKeyBindingText,
  getCommandDefinition,
  isCommandCustomized,
  isReservedBrowserBinding,
  registerCommandHandler,
  registerDynamicCommand,
  resolveBinding,
  useKeymapStore,
} from '../../../../apps/studio-client/src/shared/shortcuts/index.js'
import { createClientRendererHost } from '../../../../apps/studio-client/src/shared/extension-renderer-runtime/client-renderer-host.js'
import { createClientExtensionHost, type ClientExtensionDataApi, type ManagedClientExtensionPackage } from '../../../../apps/studio-client/src/features/extension-renderers/model/client-extension-host.js'
import { createExtensionShortcutsBridge, syncExtensionShortcutCommands } from '../../../../apps/studio-client/src/features/extension-renderers/model/extension-shortcuts-bridge.js'
import type { ClientCommandInvocationContext, ClientShortcutSnapshot } from '@loom-studio/extension-sdk'
import {
  captureEventToBinding,
  handleGlobalKeyDown,
  isImeComposing,
  matchesBinding,
  matchesCommandBinding,
} from '../../../../apps/studio-client/src/shared/shortcuts/shortcuts-engine.js'

function createKeyEvent(init: Partial<KeyboardEvent> & { code: string; target?: EventTarget | null }): KeyboardEvent {
  const event = new KeyboardEvent('keydown', {
    code: init.code,
    key: init.key ?? '',
    metaKey: init.metaKey ?? false,
    ctrlKey: init.ctrlKey ?? false,
    altKey: init.altKey ?? false,
    shiftKey: init.shiftKey ?? false,
    cancelable: true,
    bubbles: true,
  })
  if (init.isComposing) {
    Object.defineProperty(event, 'isComposing', { value: true })
  }
  if (typeof init.keyCode === 'number') {
    Object.defineProperty(event, 'keyCode', { value: init.keyCode })
  }
  if (init.target !== undefined) {
    Object.defineProperty(event, 'target', { value: init.target })
  }
  return event
}

describe('shortcuts formatting (Apple HIG & Windows)', () => {
  it('formats macOS modifiers strictly in physical order ⌃ ⌥ ⇧ ⌘ + Key without plus signs', () => {
    const binding = { code: 'KeyK', mod: true, shift: true, alt: true, ctrl: true }
    expect(formatKeyBindingParts(binding, true)).toEqual(['⌃', '⌥', '⇧', '⌘', 'K'])
    expect(formatKeyBindingText(binding, true)).toBe('⌃⌥⇧⌘K')
  })

  it('formats Windows/Linux modifiers in Ctrl + Alt + Shift + Key order with plus separator', () => {
    const binding = { code: 'KeyZ', mod: true, shift: true }
    expect(formatKeyBindingParts(binding, false)).toEqual(['Ctrl', 'Shift', 'Z'])
    expect(formatKeyBindingText(binding, false)).toBe('Ctrl+Shift+Z')
  })

  it('formats arrows, slash, comma, and Tab cleanly on both platforms', () => {
    expect(formatKeyBindingText({ code: 'ArrowLeft', alt: true }, true)).toBe('⌥←')
    expect(formatKeyBindingText({ code: 'ArrowLeft', alt: true }, false)).toBe('Alt+←')
    expect(formatKeyBindingText({ code: 'Slash' }, true)).toBe('/')
    expect(formatKeyBindingText({ code: 'Tab', shift: true }, true)).toBe('⇧⇥')
    expect(formatKeyBindingText({ code: 'Tab', shift: true }, false)).toBe('Shift+Tab')
  })
})

describe('shortcuts matching, capture, IME guard & browser blocklist', () => {
  it('matches cross-platform Mod (Cmd on macOS, Ctrl on Windows)', () => {
    const binding = { code: 'KeyK', mod: true }
    expect(matchesBinding(createKeyEvent({ code: 'KeyK', metaKey: true }), binding, true)).toBe(true)
    expect(matchesBinding(createKeyEvent({ code: 'KeyK', ctrlKey: true }), binding, true)).toBe(false)
    expect(matchesBinding(createKeyEvent({ code: 'KeyK', ctrlKey: true }), binding, false)).toBe(true)
    expect(matchesBinding(createKeyEvent({ code: 'KeyK', metaKey: true }), binding, false)).toBe(false)
  })

  it('uses physical event.code so macOS Option+Key dead-key characters still match and capture', () => {
    const macOptionK = createKeyEvent({ code: 'KeyK', key: '˚', altKey: true })
    expect(matchesBinding(macOptionK, { code: 'KeyK', alt: true }, true)).toBe(true)
    expect(captureEventToBinding(macOptionK, true)).toEqual({ code: 'KeyK', alt: true })
  })

  it('supports Windows Ctrl+Y default fallback for edit.redo unless customized', () => {
    const def = COMMAND_BY_ID['edit.redo']
    const ctrlY = createKeyEvent({ code: 'KeyY', ctrlKey: true })
    expect(matchesCommandBinding(ctrlY, def, def.defaultBinding, false, false)).toBe(true)
    expect(matchesCommandBinding(ctrlY, def, def.defaultBinding, true, false)).toBe(false)
    expect(matchesCommandBinding(ctrlY, def, def.defaultBinding, false, true)).toBe(false)
  })

  it('ignores IME composing events (isComposing or keyCode 229) and modifier-only presses', () => {
    expect(isImeComposing({ isComposing: true, keyCode: 0 })).toBe(true)
    expect(isImeComposing({ isComposing: false, keyCode: 229 })).toBe(true)
    expect(captureEventToBinding(createKeyEvent({ code: 'KeyK', metaKey: true, isComposing: true }), true)).toBeNull()
    expect(captureEventToBinding(createKeyEvent({ code: 'MetaLeft', metaKey: true }), true)).toBeNull()
    expect(captureEventToBinding(createKeyEvent({ code: 'ShiftLeft', shiftKey: true }), false)).toBeNull()
  })

  it('blocks browser-reserved shortcuts while allowing safe Loom Studio bindings', () => {
    expect(isReservedBrowserBinding({ code: 'KeyW', mod: true }, true)).toBe(true)
    expect(isReservedBrowserBinding({ code: 'KeyT', mod: true }, false)).toBe(true)
    expect(isReservedBrowserBinding({ code: 'KeyR', mod: true }, true)).toBe(true)
    expect(isReservedBrowserBinding({ code: 'Digit1', mod: true }, true)).toBe(true)
    expect(isReservedBrowserBinding({ code: 'F4', alt: true }, false)).toBe(true)
    expect(isReservedBrowserBinding({ code: 'F5' }, false)).toBe(true)

    expect(isReservedBrowserBinding({ code: 'KeyK', mod: true }, true)).toBe(false)
    expect(isReservedBrowserBinding({ code: 'KeyS', mod: true }, true)).toBe(false)
    expect(isReservedBrowserBinding({ code: 'ArrowLeft', alt: true }, true)).toBe(false)
    expect(isReservedBrowserBinding({ code: 'Slash' }, true)).toBe(false)
  })
})

describe('keymap-store diff persistence & conflict detection', () => {
  beforeEach(() => {
    useKeymapStore.getState().resetAll()
    useKeymapStore.getState().setRecording(false)
  })

  it('stores only diffs against defaults and deletes override when set back to default', () => {
    const store = useKeymapStore.getState()
    expect(store.overrides).toEqual({})

    store.setBinding('search.open', { code: 'KeyP', mod: true, shift: true })
    expect(useKeymapStore.getState().overrides['search.open']).toEqual({ code: 'KeyP', mod: true, shift: true })
    expect(isCommandCustomized('search.open', useKeymapStore.getState().overrides)).toBe(true)

    // Setting back to default removes the override entry cleanly
    store.setBinding('search.open', { code: 'KeyK', mod: true })
    expect(Object.prototype.hasOwnProperty.call(useKeymapStore.getState().overrides, 'search.open')).toBe(false)
    expect(isCommandCustomized('search.open', useKeymapStore.getState().overrides)).toBe(false)
  })

  it('detects conflicts across overlapping scopes and replaces cleanly', () => {
    const overrides = useKeymapStore.getState().overrides
    // Global Mod+K conflicts with panel-scoped command trying to bind Mod+K
    const conflicts = findConflicts({ code: 'KeyK', mod: true }, 'workspace.goBack', overrides)
    expect(conflicts.map(c => c.commandId)).toEqual(['search.open'])

    useKeymapStore.getState().replaceBinding(
      'workspace.goBack',
      { code: 'KeyK', mod: true },
      conflicts.map(c => c.commandId),
    )
    const nextOverrides = useKeymapStore.getState().overrides
    expect(resolveBinding('workspace.goBack', nextOverrides)).toEqual({ code: 'KeyK', mod: true })
    expect(resolveBinding('search.open', nextOverrides)).toBeNull()
  })

  it('clears bound commands to null and resets single or all commands', () => {
    const store = useKeymapStore.getState()
    store.clearBinding('workspace.toggleSidebar')
    expect(resolveBinding('workspace.toggleSidebar', useKeymapStore.getState().overrides)).toBeNull()

    store.resetCommand('workspace.toggleSidebar')
    expect(resolveBinding('workspace.toggleSidebar', useKeymapStore.getState().overrides)).toEqual({ code: 'KeyB', mod: true })

    store.setBinding('composer.focus', { code: 'KeyI', mod: true })
    store.resetAll()
    expect(useKeymapStore.getState().overrides).toEqual({})
  })
})

describe('shortcuts runtime dispatch & scope priority', () => {
  const cleanups: Array<() => void> = []

  beforeEach(() => {
    useKeymapStore.getState().resetAll()
    useKeymapStore.getState().setRecording(false)
  })

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    useKeymapStore.setState({ scopeCounts: {}, recording: false })
  })

  it('suspends all global shortcuts while recording mode is active', () => {
    const spy = vi.fn()
    cleanups.push(registerCommandHandler('search.open', spy))
    useKeymapStore.getState().setRecording(true)

    const event = createKeyEvent({ code: 'KeyK', metaKey: true })
    expect(handleGlobalKeyDown(event, true)).toBe(false)
    expect(spy).not.toHaveBeenCalled()
    expect(event.defaultPrevented).toBe(false)
  })

  it('yields non-allowInInput shortcuts when focus is inside an input, while allowing allowInInput commands', () => {
    const focusSpy = vi.fn()
    const saveSpy = vi.fn()
    cleanups.push(registerCommandHandler('composer.focus', focusSpy))
    cleanups.push(registerCommandHandler('editor.save', saveSpy))

    const input = document.createElement('input')
    document.body.appendChild(input)
    try {
      const slashEvent = createKeyEvent({ code: 'Slash', target: input })
      expect(handleGlobalKeyDown(slashEvent, true)).toBe(false)
      expect(focusSpy).not.toHaveBeenCalled()

      const saveEvent = createKeyEvent({ code: 'KeyS', metaKey: true, target: input })
      expect(handleGlobalKeyDown(saveEvent, true)).toBe(true)
      expect(saveSpy).toHaveBeenCalledTimes(1)
      expect(saveEvent.defaultPrevented).toBe(true)
    } finally {
      input.remove()
    }
  })

  it('falls through to lower-priority command-bus handler when top handler returns false', () => {
    const highHandler = vi.fn(() => false)
    const lowHandler = vi.fn(() => true)
    cleanups.push(registerCommandHandler('ui.dismiss', lowHandler, 0))
    cleanups.push(registerCommandHandler('ui.dismiss', highHandler, 20))

    const escEvent = createKeyEvent({ code: 'Escape' })
    expect(handleGlobalKeyDown(escEvent, true)).toBe(true)
    expect(highHandler).toHaveBeenCalledTimes(1)
    expect(lowHandler).toHaveBeenCalledTimes(1)
    expect(escEvent.defaultPrevented).toBe(true)
  })

  it('activates inspector-scoped shortcuts only while inspector scope is mounted', () => {
    const jumpSpy = vi.fn()
    cleanups.push(registerCommandHandler('inspector.quickJump', jumpSpy))

    const eventBefore = createKeyEvent({ code: 'KeyP', metaKey: true })
    expect(handleGlobalKeyDown(eventBefore, true)).toBe(false)
    expect(jumpSpy).not.toHaveBeenCalled()

    useKeymapStore.getState().pushScope('inspector')
    const eventDuring = createKeyEvent({ code: 'KeyP', metaKey: true })
    expect(handleGlobalKeyDown(eventDuring, true)).toBe(true)
    expect(jumpSpy).toHaveBeenCalledTimes(1)

    useKeymapStore.getState().popScope('inspector')
    const eventAfter = createKeyEvent({ code: 'KeyP', metaKey: true })
    expect(handleGlobalKeyDown(eventAfter, true)).toBe(false)
  })

  it('dispatches tree-scoped shortcuts only when a file-tree treeitem has focus', () => {
    const renameSpy = vi.fn()
    const deleteSpy = vi.fn()
    const duplicateSpy = vi.fn()
    const copySpy = vi.fn()
    const pasteSpy = vi.fn()
    cleanups.push(registerCommandHandler('tree.rename', renameSpy))
    cleanups.push(registerCommandHandler('tree.delete', deleteSpy))
    cleanups.push(registerCommandHandler('tree.duplicate', duplicateSpy))
    cleanups.push(registerCommandHandler('tree.copy', copySpy))
    cleanups.push(registerCommandHandler('tree.paste', pasteSpy))

    const outside = document.createElement('div')
    document.body.appendChild(outside)

    const tree = document.createElement('div')
    tree.dataset.loomComponent = 'file-tree'
    const item = document.createElement('div')
    item.setAttribute('role', 'treeitem')
    tree.appendChild(item)
    document.body.appendChild(tree)

    try {
      expect(handleGlobalKeyDown(createKeyEvent({ code: 'Enter', target: outside }), true)).toBe(false)
      expect(renameSpy).not.toHaveBeenCalled()

      expect(handleGlobalKeyDown(createKeyEvent({ code: 'Enter', target: item }), true)).toBe(true)
      expect(handleGlobalKeyDown(createKeyEvent({ code: 'F2', target: item }), false)).toBe(true)
      expect(renameSpy).toHaveBeenCalledTimes(2)

      expect(handleGlobalKeyDown(createKeyEvent({ code: 'KeyD', shiftKey: true, target: item }), true)).toBe(true)
      expect(handleGlobalKeyDown(createKeyEvent({ code: 'KeyD', shiftKey: true, target: item }), false)).toBe(true)
      expect(duplicateSpy).toHaveBeenCalledTimes(2)
      expect(handleGlobalKeyDown(createKeyEvent({ code: 'KeyD', metaKey: true, target: item }), true)).toBe(false)

      expect(handleGlobalKeyDown(createKeyEvent({ code: 'KeyC', metaKey: true, target: item }), true)).toBe(true)
      expect(handleGlobalKeyDown(createKeyEvent({ code: 'KeyV', metaKey: true, target: item }), true)).toBe(true)
      expect(copySpy).toHaveBeenCalledTimes(1)
      expect(pasteSpy).toHaveBeenCalledTimes(1)

      expect(handleGlobalKeyDown(createKeyEvent({ code: 'Backspace', metaKey: true, target: item }), true)).toBe(true)
      expect(handleGlobalKeyDown(createKeyEvent({ code: 'Delete', target: item }), false)).toBe(true)
      expect(deleteSpy).toHaveBeenCalledTimes(2)
    } finally {
      outside.remove()
      tree.remove()
    }
  })

  it('does not block shortcuts when closed native <dialog role="dialog"> elements are mounted in the DOM', () => {
    const copySpy = vi.fn()
    cleanups.push(registerCommandHandler('tree.copy', copySpy))

    const closedDialog = document.createElement('dialog')
    closedDialog.setAttribute('role', 'dialog')
    const closedAlertDialog = document.createElement('dialog')
    closedAlertDialog.setAttribute('role', 'alertdialog')
    document.body.appendChild(closedDialog)
    document.body.appendChild(closedAlertDialog)

    const tree = document.createElement('div')
    tree.dataset.loomComponent = 'file-tree'
    const item = document.createElement('div')
    item.setAttribute('role', 'treeitem')
    tree.appendChild(item)
    document.body.appendChild(tree)

    try {
      expect(handleGlobalKeyDown(createKeyEvent({ code: 'KeyC', metaKey: true, target: item }), true)).toBe(true)
      expect(copySpy).toHaveBeenCalledTimes(1)

      // Once a dialog actually has the open attribute, shortcuts with allowInModal: false are blocked.
      closedDialog.setAttribute('open', '')
      expect(handleGlobalKeyDown(createKeyEvent({ code: 'KeyC', metaKey: true, target: item }), true)).toBe(false)
      expect(copySpy).toHaveBeenCalledTimes(1)
    } finally {
      closedDialog.remove()
      closedAlertDialog.remove()
      tree.remove()
    }
  })
})

describe('dynamic & extension shortcuts extensibility', () => {
  const cleanups: Array<() => void> = []

  beforeEach(() => {
    useKeymapStore.getState().resetAll()
    useKeymapStore.getState().setRecording(false)
  })

  afterEach(() => {
    while (cleanups.length > 0) {
      cleanups.pop()?.()
    }
    useKeymapStore.setState({ scopeCounts: {}, recording: false })
  })

  it('degrades conflicting dynamic default bindings to null while keeping non-conflicting ones active', () => {
    const reservedId = extensionShortcutCommandId('demo/mod/reserved')
    const coreConflictId = extensionShortcutCommandId('demo/mod/core-conflict')
    const firstExtId = extensionShortcutCommandId('demo/mod/first')
    const secondExtId = extensionShortcutCommandId('demo/mod/second')

    cleanups.push(registerDynamicCommand({
      id: reservedId,
      category: 'extensions',
      scope: 'global',
      label: 'Reserved',
      defaultBinding: { code: 'KeyW', mod: true },
    }))
    cleanups.push(registerDynamicCommand({
      id: coreConflictId,
      category: 'extensions',
      scope: 'global',
      label: 'Core Conflict',
      defaultBinding: { code: 'KeyK', mod: true },
    }))
    cleanups.push(registerDynamicCommand({
      id: firstExtId,
      category: 'extensions',
      scope: 'global',
      label: 'First Ext',
      defaultBinding: { code: 'KeyJ', mod: true, shift: true },
    }))
    cleanups.push(registerDynamicCommand({
      id: secondExtId,
      category: 'extensions',
      scope: 'global',
      label: 'Second Ext',
      defaultBinding: { code: 'KeyJ', mod: true, shift: true },
    }))

    expect(getCommandDefinition(reservedId)?.defaultBinding).toBeNull()
    expect(getCommandDefinition(coreConflictId)?.defaultBinding).toBeNull()
    expect(getCommandDefinition(firstExtId)?.defaultBinding).toEqual({ code: 'KeyJ', mod: true, shift: true })
    expect(getCommandDefinition(secondExtId)?.defaultBinding).toBeNull()
  })

  it('respects synchronous when() guards on dynamic commands', () => {
    let enabled = false
    const cmdId = extensionShortcutCommandId('demo/mod/guarded')
    const spy = vi.fn()

    cleanups.push(registerDynamicCommand({
      id: cmdId,
      category: 'extensions',
      scope: 'global',
      label: 'Guarded',
      defaultBinding: { code: 'KeyU', mod: true, shift: true },
      when: () => enabled,
    }))
    cleanups.push(registerCommandHandler(cmdId, spy))

    expect(handleGlobalKeyDown(createKeyEvent({ code: 'KeyU', metaKey: true, shiftKey: true }), true)).toBe(false)
    expect(spy).not.toHaveBeenCalled()

    enabled = true
    expect(handleGlobalKeyDown(createKeyEvent({ code: 'KeyU', metaKey: true, shiftKey: true }), true)).toBe(true)
    expect(spy).toHaveBeenCalledTimes(1)
  })

  it('delivers sanitized shortcut trigger context and reactive ctx.shortcuts snapshots to client extensions', async () => {
    const rendererHost = createClientRendererHost()
    rendererHost.setScopeSnapshot({ workspace: 'workspace', timelineId: 'tl-1', branchId: 'br-1' })

    const receivedContexts: ClientCommandInvocationContext[] = []
    const subscriptionUpdates: ClientShortcutSnapshot[][] = []
    let initialSnapshot: ClientShortcutSnapshot | null = null
    let initialList: ClientShortcutSnapshot[] = []
    let unknownSnapshot: ClientShortcutSnapshot | null = null

    const pkg: ManagedClientExtensionPackage = {
      packageId: 'acme.dice',
      version: '1.0.0',
      displayName: 'Acme Dice',
      available: true,
      tags: [],
      sourceKinds: [],
      modules: [
        {
          packageId: 'acme.dice',
          moduleId: 'dice-client',
          runtimeKind: 'client',
          entryUrl: '/extensions/acme.dice/1.0.0/client.js',
          desired: { enabled: true },
          contributions: {
            commands: [
              {
                id: 'roll-dice',
                title: 'Roll Dice',
                shortcut: {
                  default: { code: 'KeyM', mod: true, shift: true },
                  when: 'global',
                },
              },
            ],
          },
        },
      ],
    }

    const stubData = {} as unknown as ClientExtensionDataApi
    const host = createClientExtensionHost({
      rendererHost,
      data: stubData,
      shortcuts: createExtensionShortcutsBridge(),
      loadModule: async () => ({
        activate: ctx => {
          initialSnapshot = ctx.shortcuts.get('roll-dice')
          unknownSnapshot = ctx.shortcuts.get('not-declared')
          initialList = ctx.shortcuts.list()
          ctx.shortcuts.subscribe(next => {
            subscriptionUpdates.push(next)
          })
          ctx.commands.register('roll-dice', invocation => {
            receivedContexts.push(invocation)
          })
        },
      }),
    })
    cleanups.push(() => { void host.dispose() })

    await host.reconcile([pkg])
    cleanups.push(syncExtensionShortcutCommands({ packages: [pkg], host }))

    // Trigger via keyboard shortcut without any UI action placement
    const keyEvent = createKeyEvent({ code: 'KeyM', metaKey: true, shiftKey: true })
    expect(handleGlobalKeyDown(keyEvent, true)).toBe(true)
    expect(keyEvent.defaultPrevented).toBe(true)

    // Wait for async executeCommand (which lazy-activates the module and invokes handler)
    await vi.waitFor(() => {
      expect(receivedContexts).toHaveLength(1)
    })

    const invocation = receivedContexts[0]!
    expect(invocation.sourceSurface).toBe('shortcut')
    expect(invocation.timelineId).toBe('tl-1')
    expect(invocation.shortcut).toBeDefined()
    expect(invocation.shortcut?.binding).toEqual({ code: 'KeyM', mod: true, shift: true })
    expect(invocation.shortcut?.scope).toBe('global')
    expect(invocation.shortcut?.repeat).toBe(false)
    expect('target' in (invocation.shortcut ?? {})).toBe(false)

    expect(unknownSnapshot).toBeNull()
    expect(initialSnapshot).toMatchObject({
      commandId: 'roll-dice',
      binding: { code: 'KeyM', mod: true, shift: true },
    })
    expect(initialList).toHaveLength(1)

    // Rebinding in keymap store pushes updated snapshot to ctx.shortcuts.subscribe
    const shortcutId = extensionShortcutCommandId('acme.dice/dice-client/roll-dice')
    useKeymapStore.getState().setBinding(shortcutId, { code: 'KeyL', mod: true, shift: true })

    expect(subscriptionUpdates).toHaveLength(1)
    expect(subscriptionUpdates[0]?.[0]?.binding).toEqual({ code: 'KeyL', mod: true, shift: true })
  })
})
