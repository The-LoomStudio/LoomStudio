import { useMemo } from 'react'
import { useCommandDefinitions } from './command-registry.js'
import { formatKeyBindingParts, formatKeyBindingText } from './format-shortcut.js'
import { resolveBinding, useKeymapStore } from './keymap-store.js'
import { isMacPlatform } from './platform.js'
import { useShortcutCapability } from './use-shortcut-capability.js'
import type { CommandId, KeyBinding } from './types.js'

export function useShortcutBinding(commandId: CommandId): KeyBinding | null {
  const overrides = useKeymapStore(state => state.overrides)
  const definitions = useCommandDefinitions()
  return useMemo(() => resolveBinding(commandId, overrides), [commandId, overrides, definitions])
}

export function useShortcutParts(commandId: CommandId): { parts: string[]; isMac: boolean; enabled: boolean } {
  const enabled = useShortcutCapability()
  const binding = useShortcutBinding(commandId)
  const isMac = useMemo(() => isMacPlatform(), [])
  const parts = useMemo(
    () => (enabled && binding ? formatKeyBindingParts(binding, isMac) : []),
    [enabled, binding, isMac],
  )
  return { parts, isMac, enabled }
}

/**
 * Returns formatted shortcut text (e.g. "⌘K" on macOS, "Ctrl+K" on Windows) when shortcuts are enabled,
 * or empty string on touch-only mobile devices or when unbound.
 */
export function useShortcutHintText(commandId: CommandId): string {
  const enabled = useShortcutCapability()
  const binding = useShortcutBinding(commandId)
  const isMac = useMemo(() => isMacPlatform(), [])
  return useMemo(
    () => (enabled && binding ? formatKeyBindingText(binding, isMac) : ''),
    [enabled, binding, isMac],
  )
}

export function formatTitleWithShortcut(label: string, shortcutText: string): string {
  return shortcutText ? `${label} (${shortcutText})` : label
}
