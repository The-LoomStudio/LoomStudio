import { Kbd, type KbdProps } from '@loom-studio/ui'
import { formatKeyBindingParts } from './format-shortcut.js'
import { isMacPlatform } from './platform.js'
import { useShortcutParts } from './use-shortcut-display.js'
import type { CommandId, KeyBinding } from './types.js'

export function ShortcutKbd(props: {
  commandId: CommandId
  size?: KbdProps['size']
  variant?: KbdProps['variant']
  className?: string
}) {
  const { parts, isMac, enabled } = useShortcutParts(props.commandId)
  if (!enabled || parts.length === 0) return null
  return (
    <Kbd
      className={props.className}
      keys={parts}
      separator={isMac ? undefined : '+'}
      size={props.size ?? 'sm'}
      variant={props.variant ?? 'subtle'}
    />
  )
}

export function BindingKbd(props: {
  binding: KeyBinding | null
  isMac?: boolean
  size?: KbdProps['size']
  variant?: KbdProps['variant']
  className?: string
}) {
  if (!props.binding) return null
  const isMac = props.isMac ?? isMacPlatform()
  const parts = formatKeyBindingParts(props.binding, isMac)
  return (
    <Kbd
      className={props.className}
      keys={parts}
      separator={isMac ? undefined : '+'}
      size={props.size ?? 'md'}
      variant={props.variant ?? 'default'}
    />
  )
}
