import { useSyncExternalStore } from 'react'
import { isReservedBrowserBinding } from './format-shortcut.js'
import type { CommandDefinition, CommandId, KeyBinding, ShortcutScope } from './types.js'

export const SCOPE_PRIORITY: Record<ShortcutScope, number> = {
  modal: 60,
  inspector: 50,
  tree: 45,
  editor: 40,
  panel: 30,
  composer: 25,
  narrative: 20,
  global: 10,
}

export const COMMAND_DEFINITIONS: readonly CommandDefinition[] = [
  // Global
  {
    id: 'search.open',
    category: 'global',
    scope: 'global',
    labelKey: 'shortcuts.cmd.searchOpen',
    defaultBinding: { code: 'KeyK', mod: true },
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'editor.save',
    category: 'global',
    scope: 'global',
    labelKey: 'shortcuts.cmd.saveDraft',
    defaultBinding: { code: 'KeyS', mod: true },
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'edit.undo',
    category: 'global',
    scope: 'global',
    labelKey: 'shortcuts.cmd.undo',
    defaultBinding: { code: 'KeyZ', mod: true },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'edit.redo',
    category: 'global',
    scope: 'global',
    labelKey: 'shortcuts.cmd.redo',
    defaultBinding: { code: 'KeyZ', mod: true, shift: true },
    windowsAltDefault: { code: 'KeyY', ctrl: true },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'workspace.toggleSidebar',
    category: 'global',
    scope: 'global',
    labelKey: 'shortcuts.cmd.toggleSidebar',
    defaultBinding: { code: 'KeyB', mod: true },
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'workspace.toggleAgentPanel',
    category: 'global',
    scope: 'global',
    labelKey: 'shortcuts.cmd.toggleAgentPanel',
    defaultBinding: { code: 'KeyJ', mod: true },
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'workspace.openSettings',
    category: 'global',
    scope: 'global',
    labelKey: 'shortcuts.cmd.openSettings',
    defaultBinding: { code: 'Comma', mod: true },
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'ui.dismiss',
    category: 'global',
    scope: 'global',
    labelKey: 'shortcuts.cmd.dismiss',
    descriptionKey: 'shortcuts.cmd.dismissDesc',
    defaultBinding: { code: 'Escape' },
    allowInInput: false,
    allowInModal: false,
    readonly: true,
  },

  // Narrative & Composer
  {
    id: 'composer.focus',
    category: 'narrative',
    scope: 'narrative',
    labelKey: 'shortcuts.cmd.focusComposer',
    defaultBinding: { code: 'Slash' },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'composer.toggleInputMode',
    category: 'narrative',
    scope: 'composer',
    labelKey: 'shortcuts.cmd.toggleInputMode',
    descriptionKey: 'shortcuts.cmd.toggleInputModeDesc',
    defaultBinding: { code: 'Tab', shift: true },
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'composer.editLastMessage',
    category: 'narrative',
    scope: 'composer',
    labelKey: 'shortcuts.cmd.editLastMessage',
    descriptionKey: 'shortcuts.cmd.editLastMessageDesc',
    defaultBinding: { code: 'ArrowUp' },
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'narrative.swipePrev',
    category: 'narrative',
    scope: 'narrative',
    labelKey: 'shortcuts.cmd.swipePrev',
    descriptionKey: 'shortcuts.cmd.swipeDesc',
    defaultBinding: { code: 'ArrowLeft' },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'narrative.swipeNext',
    category: 'narrative',
    scope: 'narrative',
    labelKey: 'shortcuts.cmd.swipeNext',
    descriptionKey: 'shortcuts.cmd.swipeDesc',
    defaultBinding: { code: 'ArrowRight' },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'composer.previewPrompt',
    category: 'narrative',
    scope: 'narrative',
    labelKey: 'shortcuts.cmd.previewPrompt',
    defaultBinding: null,
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'narrative.scrollToLatest',
    category: 'narrative',
    scope: 'narrative',
    labelKey: 'shortcuts.cmd.scrollToLatest',
    defaultBinding: null,
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'narrative.regenerate',
    category: 'narrative',
    scope: 'narrative',
    labelKey: 'shortcuts.cmd.regenerate',
    defaultBinding: null,
    allowInInput: false,
    allowInModal: false,
  },

  // Workspace
  {
    id: 'workspace.goBack',
    category: 'workspace',
    scope: 'panel',
    labelKey: 'shortcuts.cmd.workspaceBack',
    descriptionKey: 'shortcuts.cmd.workspaceNavDesc',
    defaultBinding: { code: 'ArrowLeft', alt: true },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'workspace.goForward',
    category: 'workspace',
    scope: 'panel',
    labelKey: 'shortcuts.cmd.workspaceForward',
    descriptionKey: 'shortcuts.cmd.workspaceNavDesc',
    defaultBinding: { code: 'ArrowRight', alt: true },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'workspace.toggleImmersive',
    category: 'workspace',
    scope: 'panel',
    labelKey: 'shortcuts.cmd.toggleImmersive',
    defaultBinding: null,
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'panel.openResources',
    category: 'workspace',
    scope: 'global',
    labelKey: 'shortcuts.cmd.openResources',
    defaultBinding: null,
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'panel.openPresets',
    category: 'workspace',
    scope: 'global',
    labelKey: 'shortcuts.cmd.openPresets',
    defaultBinding: null,
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'panel.openMemory',
    category: 'workspace',
    scope: 'global',
    labelKey: 'shortcuts.cmd.openMemory',
    defaultBinding: null,
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'panel.openInspector',
    category: 'workspace',
    scope: 'global',
    labelKey: 'shortcuts.cmd.openInspector',
    defaultBinding: null,
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'panel.openDashboard',
    category: 'workspace',
    scope: 'global',
    labelKey: 'shortcuts.cmd.openDashboard',
    defaultBinding: null,
    allowInInput: false,
    allowInModal: false,
  },

  // File Tree
  {
    id: 'tree.rename',
    category: 'workspace',
    scope: 'tree',
    labelKey: 'shortcuts.cmd.treeRename',
    descriptionKey: 'shortcuts.cmd.treeRenameDesc',
    defaultBinding: { code: 'Enter' },
    windowsAltDefault: { code: 'F2' },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'tree.duplicate',
    category: 'workspace',
    scope: 'tree',
    labelKey: 'shortcuts.cmd.treeDuplicate',
    defaultBinding: { code: 'KeyD', shift: true },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'tree.copy',
    category: 'workspace',
    scope: 'tree',
    labelKey: 'shortcuts.cmd.treeCopy',
    descriptionKey: 'shortcuts.cmd.treeCopyDesc',
    defaultBinding: { code: 'KeyC', mod: true },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'tree.paste',
    category: 'workspace',
    scope: 'tree',
    labelKey: 'shortcuts.cmd.treePaste',
    defaultBinding: { code: 'KeyV', mod: true },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'tree.delete',
    category: 'workspace',
    scope: 'tree',
    labelKey: 'shortcuts.cmd.treeDelete',
    descriptionKey: 'shortcuts.cmd.treeDeleteDesc',
    defaultBinding: { code: 'Backspace', mod: true },
    windowsAltDefault: { code: 'Delete' },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'tree.toggleEnabled',
    category: 'workspace',
    scope: 'tree',
    labelKey: 'shortcuts.cmd.treeToggleEnabled',
    defaultBinding: { code: 'Space' },
    allowInInput: false,
    allowInModal: false,
  },
  {
    id: 'tree.selectAll',
    category: 'workspace',
    scope: 'tree',
    labelKey: 'shortcuts.cmd.treeSelectAll',
    descriptionKey: 'shortcuts.cmd.treeSelectAllDesc',
    defaultBinding: { code: 'KeyA', mod: true },
    allowInInput: false,
    allowInModal: false,
    readonly: true,
  },

  // Editor & Inspector
  {
    id: 'editor.togglePreview',
    category: 'editor',
    scope: 'editor',
    labelKey: 'shortcuts.cmd.togglePreview',
    defaultBinding: { code: 'KeyE', mod: true },
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'editor.submitInline',
    category: 'editor',
    scope: 'editor',
    labelKey: 'shortcuts.cmd.submitInline',
    defaultBinding: { code: 'Enter', mod: true },
    allowInInput: true,
    allowInModal: false,
    readonly: true,
  },
  {
    id: 'inspector.quickJump',
    category: 'editor',
    scope: 'inspector',
    labelKey: 'shortcuts.cmd.inspectorQuickJump',
    defaultBinding: { code: 'KeyP', mod: true },
    allowInInput: true,
    allowInModal: false,
  },
  {
    id: 'inspector.find',
    category: 'editor',
    scope: 'inspector',
    labelKey: 'shortcuts.cmd.inspectorFind',
    defaultBinding: { code: 'KeyF', mod: true },
    allowInInput: true,
    allowInModal: false,
  },
] as const

export const COMMAND_BY_ID: Readonly<Record<string, CommandDefinition>> = Object.fromEntries(
  COMMAND_DEFINITIONS.map(definition => [definition.id, definition]),
)

const dynamicCommands = new Map<CommandId, CommandDefinition>()
const registryListeners = new Set<() => void>()
let cachedAllCommands: readonly CommandDefinition[] = COMMAND_DEFINITIONS

function rebuildAllCommands(): void {
  cachedAllCommands = dynamicCommands.size === 0
    ? COMMAND_DEFINITIONS
    : [...COMMAND_DEFINITIONS, ...dynamicCommands.values()]
}

function notifyRegistryListeners(): void {
  rebuildAllCommands()
  for (const listener of registryListeners) listener()
}

export function normalizeBinding(binding: KeyBinding): KeyBinding {
  return {
    code: binding.code,
    ...(binding.mod ? { mod: true } : {}),
    ...(binding.ctrl ? { ctrl: true } : {}),
    ...(binding.alt ? { alt: true } : {}),
    ...(binding.shift ? { shift: true } : {}),
  }
}

export function areBindingsEqual(a: KeyBinding | null | undefined, b: KeyBinding | null | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.code === b.code &&
    Boolean(a.mod) === Boolean(b.mod) &&
    Boolean(a.ctrl) === Boolean(b.ctrl) &&
    Boolean(a.alt) === Boolean(b.alt) &&
    Boolean(a.shift) === Boolean(b.shift)
  )
}

export function scopesCanConflict(a: ShortcutScope, b: ShortcutScope): boolean {
  if (a === b) return true
  if (a === 'global' || b === 'global') return true
  // Composer lives inside the narrative surface
  if ((a === 'composer' && b === 'narrative') || (a === 'narrative' && b === 'composer')) return true
  return false
}

export function getAllCommandDefinitions(): readonly CommandDefinition[] {
  return cachedAllCommands
}

export function getCommandDefinition(id: CommandId): CommandDefinition | undefined {
  return COMMAND_BY_ID[id] ?? dynamicCommands.get(id)
}

export function extensionShortcutCommandId(commandKey: string): CommandId {
  return `ext:${commandKey}`
}

/**
 * Registers a dynamic or extension-contributed command definition.
 * Extension default bindings that conflict with reserved browser keys, built-in commands,
 * or previously registered commands are silently degraded to null (unbound) to prevent hijacking.
 */
export function registerDynamicCommand(definition: CommandDefinition): () => void {
  if (COMMAND_BY_ID[definition.id]) {
    throw new Error(`Cannot override built-in shortcut command: ${definition.id}`)
  }

  let effectiveDefault = definition.defaultBinding ? normalizeBinding(definition.defaultBinding) : null
  if (effectiveDefault) {
    const conflictsWithBrowser =
      isReservedBrowserBinding(effectiveDefault, true) || isReservedBrowserBinding(effectiveDefault, false)
    const conflictsWithExisting = getAllCommandDefinitions().some(existing =>
      existing.id !== definition.id &&
      existing.defaultBinding !== null &&
      areBindingsEqual(existing.defaultBinding, effectiveDefault) &&
      scopesCanConflict(existing.scope, definition.scope),
    )
    if (conflictsWithBrowser || conflictsWithExisting) {
      effectiveDefault = null
    }
  }

  const stored: CommandDefinition = {
    ...definition,
    defaultBinding: effectiveDefault,
  }
  dynamicCommands.set(definition.id, stored)
  notifyRegistryListeners()

  return () => {
    if (dynamicCommands.get(definition.id) === stored) {
      dynamicCommands.delete(definition.id)
      notifyRegistryListeners()
    }
  }
}

export function unregisterDynamicCommand(id: CommandId): void {
  if (!dynamicCommands.delete(id)) return
  notifyRegistryListeners()
}

export function subscribeCommandRegistry(listener: () => void): () => void {
  registryListeners.add(listener)
  return () => {
    registryListeners.delete(listener)
  }
}

export function useCommandDefinitions(): readonly CommandDefinition[] {
  return useSyncExternalStore(subscribeCommandRegistry, getAllCommandDefinitions, getAllCommandDefinitions)
}
