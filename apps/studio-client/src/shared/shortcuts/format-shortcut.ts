import type { KeyBinding } from './types.js'

const CODE_LABELS_MAC: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: '↩',
  NumpadEnter: '↩',
  Escape: 'Esc',
  Backspace: '⌫',
  Delete: '⌦',
  Tab: '⇥',
  Space: 'Space',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
}

const CODE_LABELS_WIN: Record<string, string> = {
  ArrowUp: '↑',
  ArrowDown: '↓',
  ArrowLeft: '←',
  ArrowRight: '→',
  Enter: 'Enter',
  NumpadEnter: 'Enter',
  Escape: 'Esc',
  Backspace: 'Backspace',
  Delete: 'Del',
  Tab: 'Tab',
  Space: 'Space',
  Comma: ',',
  Period: '.',
  Slash: '/',
  Backslash: '\\',
  BracketLeft: '[',
  BracketRight: ']',
  Minus: '-',
  Equal: '=',
  Semicolon: ';',
  Quote: "'",
  Backquote: '`',
}

export function formatCodeLabel(code: string, isMac: boolean): string {
  const table = isMac ? CODE_LABELS_MAC : CODE_LABELS_WIN
  if (code in table) return table[code]!
  if (code.startsWith('Key') && code.length === 4) return code.slice(3)
  if (code.startsWith('Digit') && code.length === 6) return code.slice(5)
  if (code.startsWith('Numpad') && code.length > 6) return code.slice(6)
  return code
}

/**
 * Formats a KeyBinding into ordered keycap labels.
 * macOS follows strict Apple HIG physical modifier order: ⌃ ⌥ ⇧ ⌘ + Key (no '+' separator).
 * Windows/Linux follows: Ctrl + Alt + Shift + Key.
 */
export function formatKeyBindingParts(binding: KeyBinding, isMac: boolean): string[] {
  const parts: string[] = []
  if (isMac) {
    if (binding.ctrl) parts.push('⌃')
    if (binding.alt) parts.push('⌥')
    if (binding.shift) parts.push('⇧')
    if (binding.mod) parts.push('⌘')
  } else {
    if (binding.mod || binding.ctrl) parts.push('Ctrl')
    if (binding.alt) parts.push('Alt')
    if (binding.shift) parts.push('Shift')
  }
  parts.push(formatCodeLabel(binding.code, isMac))
  return parts
}

export function formatKeyBindingText(binding: KeyBinding | null, isMac: boolean): string {
  if (!binding) return ''
  const parts = formatKeyBindingParts(binding, isMac)
  return isMac ? parts.join('') : parts.join('+')
}

const RESERVED_MOD_CODES = new Set([
  'KeyW', // Close tab
  'KeyT', // New tab
  'KeyN', // New window
  'KeyQ', // Quit browser
  'KeyR', // Reload page
  'KeyL', // Focus address bar
  'KeyH', // History / Hide app
  'KeyM', // Minimize window (macOS)
  'Digit1',
  'Digit2',
  'Digit3',
  'Digit4',
  'Digit5',
  'Digit6',
  'Digit7',
  'Digit8',
  'Digit9',
])

const RESERVED_MOD_SHIFT_CODES = new Set([
  'KeyT', // Reopen closed tab
  'KeyN', // Incognito window
  'KeyW', // Close window
  'KeyQ', // Quit
  'KeyR', // Hard reload
])

/**
 * Checks whether a key binding conflicts with un-overridable browser/OS shortcuts.
 */
export function isReservedBrowserBinding(binding: KeyBinding, isMac: boolean): boolean {
  const hasMod = Boolean(binding.mod)
  const hasCtrl = Boolean(binding.ctrl)
  const hasAlt = Boolean(binding.alt)
  const hasShift = Boolean(binding.shift)

  if (hasMod && !hasAlt && !hasCtrl && !hasShift && RESERVED_MOD_CODES.has(binding.code)) {
    return true
  }
  if (hasMod && hasShift && !hasAlt && !hasCtrl && RESERVED_MOD_SHIFT_CODES.has(binding.code)) {
    return true
  }
  if (!isMac && hasAlt && !hasMod && !hasCtrl && !hasShift && binding.code === 'F4') {
    return true
  }
  if (!hasMod && !hasCtrl && !hasAlt && !hasShift && (binding.code === 'F5' || binding.code === 'F11' || binding.code === 'F12')) {
    return true
  }
  return false
}
