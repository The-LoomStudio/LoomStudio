import { dispatchCommand, hasRegisteredHandler } from './command-bus.js'
import { getAllCommandDefinitions, SCOPE_PRIORITY } from './command-registry.js'
import { resolveBinding, useKeymapStore } from './keymap-store.js'
import { isMacPlatform } from './platform.js'
import type { CommandDefinition, KeyBinding, ShortcutScope } from './types.js'

const MODIFIER_ONLY_CODES = new Set([
  'MetaLeft',
  'MetaRight',
  'ControlLeft',
  'ControlRight',
  'AltLeft',
  'AltRight',
  'ShiftLeft',
  'ShiftRight',
  'CapsLock',
])

export type KeyEventLike = Pick<
  KeyboardEvent,
  'code' | 'key' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'keyCode' | 'defaultPrevented' | 'target'
>

export function isImeComposing(event: Pick<KeyboardEvent, 'isComposing' | 'keyCode'>): boolean {
  return event.isComposing || event.keyCode === 229
}

export function isEditableElement(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  if (target.closest('input, textarea, select, [contenteditable="true"], .cm-editor')) return true
  if (target instanceof HTMLElement && target.isContentEditable) return true
  return false
}

export function isInsideMainComposer(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('[data-loom-component="chat-composer"]'))
}

export function isInsideLongTextEditor(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('[data-loom-component="long-text-editor"], .cm-editor'))
}

export function isInsideFileTree(target: EventTarget | null): boolean {
  if (!(target instanceof Element)) return false
  return Boolean(target.closest('[data-loom-component="file-tree"] [role="treeitem"]'))
}

export function isModalDialogOpen(): boolean {
  if (typeof document === 'undefined') return false
  const dialogs = document.querySelectorAll('dialog[open], [role="dialog"], [role="alertdialog"]')
  for (const element of dialogs) {
    if (element.tagName === 'DIALOG') {
      if (element.hasAttribute('open')) return true
      continue
    }
    if (
      element.getAttribute('aria-hidden') === 'true' ||
      element.hasAttribute('hidden') ||
      (element instanceof HTMLElement && element.dataset.state === 'closed')
    ) {
      continue
    }
    return true
  }
  return false
}

export function matchesBinding(
  event: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  binding: KeyBinding,
  isMac: boolean,
): boolean {
  if (event.code !== binding.code) return false

  const expectedMeta = isMac ? Boolean(binding.mod) : false
  const expectedCtrl = isMac ? Boolean(binding.ctrl) : Boolean(binding.mod || binding.ctrl)
  const expectedAlt = Boolean(binding.alt)
  const expectedShift = Boolean(binding.shift)

  return (
    event.metaKey === expectedMeta &&
    event.ctrlKey === expectedCtrl &&
    event.altKey === expectedAlt &&
    event.shiftKey === expectedShift
  )
}

export function matchesCommandBinding(
  event: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey'>,
  definition: CommandDefinition,
  resolved: KeyBinding | null,
  isMac: boolean,
  isCustomized: boolean,
): boolean {
  if (resolved && matchesBinding(event, resolved, isMac)) return true
  if (!isMac && !isCustomized && definition.windowsAltDefault && matchesBinding(event, definition.windowsAltDefault, isMac)) {
    return true
  }
  return false
}

/**
 * Captures a real KeyboardEvent into a normalized KeyBinding for Settings recording / reverse-lookup.
 * Returns null for modifier-only presses or IME composition events.
 */
export function captureEventToBinding(
  event: Pick<KeyboardEvent, 'code' | 'metaKey' | 'ctrlKey' | 'altKey' | 'shiftKey' | 'isComposing' | 'keyCode'>,
  isMac: boolean,
): KeyBinding | null {
  if (isImeComposing(event)) return null
  if (!event.code || MODIFIER_ONLY_CODES.has(event.code)) return null

  const binding: KeyBinding = { code: event.code }
  if (isMac) {
    if (event.metaKey) binding.mod = true
    if (event.ctrlKey) binding.ctrl = true
  } else if (event.ctrlKey) {
    binding.mod = true
  }
  if (event.altKey) binding.alt = true
  if (event.shiftKey) binding.shift = true
  return binding
}

function isScopeActive(
  scope: ShortcutScope,
  scopeCounts: Partial<Record<ShortcutScope, number>>,
  target: EventTarget | null,
): boolean {
  if (scope === 'global') return true
  if (scope === 'tree') return isInsideFileTree(target)
  if (scope === 'composer') return isInsideMainComposer(target)
  if (scope === 'editor') return (scopeCounts.editor ?? 0) > 0 || isInsideLongTextEditor(target)
  if (scope === 'narrative') {
    // Narrative canvas is active when no workspace panel is covering it or narrative scope is mounted
    return (scopeCounts.panel ?? 0) === 0
  }
  return (scopeCounts[scope] ?? 0) > 0
}

export function handleGlobalKeyDown(event: KeyboardEvent, isMac = isMacPlatform()): boolean {
  if (event.defaultPrevented || isImeComposing(event)) return false

  const state = useKeymapStore.getState()
  if (state.recording) return false

  const modalOpen = isModalDialogOpen()
  const editable = isEditableElement(event.target)

  // Collect matching commands with active scope and registered handlers, sorted by scope priority desc
  const candidates: CommandDefinition[] = []
  for (const def of getAllCommandDefinitions()) {
    if (!hasRegisteredHandler(def.id)) continue
    if (modalOpen && !def.allowInModal && def.scope !== 'modal') continue
    if (editable && !def.allowInInput) continue
    if (!isScopeActive(def.scope, state.scopeCounts, event.target)) continue
    if (def.when && !def.when()) continue

    const isCustomized = Object.prototype.hasOwnProperty.call(state.overrides, def.id)
    const resolved = resolveBinding(def.id, state.overrides)
    if (matchesCommandBinding(event, def, resolved, isMac, isCustomized)) {
      candidates.push(def)
    }
  }

  if (candidates.length === 0) return false
  candidates.sort((a, b) => SCOPE_PRIORITY[b.scope] - SCOPE_PRIORITY[a.scope])

  for (const candidate of candidates) {
    if (dispatchCommand(candidate.id, event)) {
      event.preventDefault()
      return true
    }
  }

  return false
}

export function mountShortcutsEngine(): () => void {
  if (typeof window === 'undefined') return () => {}
  const isMac = isMacPlatform()
  const onKeyDown = (event: KeyboardEvent) => {
    handleGlobalKeyDown(event, isMac)
  }
  window.addEventListener('keydown', onKeyDown)
  return () => {
    window.removeEventListener('keydown', onKeyDown)
  }
}
