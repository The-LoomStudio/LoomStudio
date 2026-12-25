import type { MessageKey } from '../i18n/index.js'

export type KeyBinding = {
  /** Physical KeyboardEvent.code (e.g. 'KeyK', 'ArrowLeft', 'Slash', 'Comma', 'Tab'). */
  code: string
  /** Cross-platform primary modifier: Cmd (metaKey) on macOS, Ctrl (ctrlKey) on Windows/Linux. */
  mod?: boolean
  /** Explicit Control modifier (used on macOS for Ctrl+Key or non-Mac Ctrl-only fallbacks). */
  ctrl?: boolean
  /** Alt / Option modifier. */
  alt?: boolean
  /** Shift modifier. */
  shift?: boolean
}

export type ShortcutScope =
  | 'modal'
  | 'inspector'
  | 'tree'
  | 'editor'
  | 'panel'
  | 'composer'
  | 'narrative'
  | 'global'

export type CommandCategory =
  | 'global'
  | 'narrative'
  | 'workspace'
  | 'editor'

export type CommandId =
  | 'search.open'
  | 'editor.save'
  | 'edit.undo'
  | 'edit.redo'
  | 'workspace.toggleSidebar'
  | 'workspace.toggleAgentPanel'
  | 'workspace.openSettings'
  | 'ui.dismiss'
  | 'composer.focus'
  | 'composer.toggleInputMode'
  | 'composer.editLastMessage'
  | 'composer.previewPrompt'
  | 'narrative.swipePrev'
  | 'narrative.swipeNext'
  | 'narrative.scrollToLatest'
  | 'narrative.regenerate'
  | 'workspace.goBack'
  | 'workspace.goForward'
  | 'workspace.toggleImmersive'
  | 'panel.openResources'
  | 'panel.openPresets'
  | 'panel.openMemory'
  | 'panel.openInspector'
  | 'panel.openDashboard'
  | 'tree.rename'
  | 'tree.duplicate'
  | 'tree.copy'
  | 'tree.paste'
  | 'tree.delete'
  | 'tree.toggleEnabled'
  | 'tree.selectAll'
  | 'editor.togglePreview'
  | 'editor.submitInline'
  | 'inspector.quickJump'
  | 'inspector.find'

export type CommandDefinition = {
  id: CommandId
  category: CommandCategory
  scope: ShortcutScope
  labelKey: MessageKey
  descriptionKey?: MessageKey
  defaultBinding: KeyBinding | null
  /** Optional non-Mac secondary default binding (e.g. Ctrl+Y for redo on Windows). */
  windowsAltDefault?: KeyBinding
  /** Allow firing while focus is inside an input, textarea, or CodeMirror editor. */
  allowInInput?: boolean
  /** Allow firing while a modal dialog is open. */
  allowInModal?: boolean
  /** Read-only system/fixed shortcut displayed in Settings for discoverability without rebinding. */
  readonly?: boolean
}

export type ConflictInfo = {
  commandId: CommandId
  scope: ShortcutScope
  binding: KeyBinding
}
