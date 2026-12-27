import { useEffect, useMemo, useState } from 'react'
import { AlertTriangle, Keyboard, RotateCcw, Search, X } from 'lucide-react'
import { Button, IconButton, Kbd } from '@loom-studio/ui'
import type { MessageKey, Translator } from '../../shared/i18n/index.js'
import { confirm } from '../../shared/ui/confirm-dialog/index.js'
import { useAppearanceStore } from '../../shared/studio-shell/appearance-store.js'
import {
  areBindingsEqual,
  BindingKbd,
  findConflicts,
  formatKeyBindingText,
  getCommandDefinition,
  isCommandCustomized,
  isMacPlatform,
  isReservedBrowserBinding,
  resolveBinding,
  useCommandDefinitions,
  useKeymapStore,
  type CommandCategory,
  type CommandDefinition,
  type CommandId,
  type ConflictInfo,
  type KeyBinding,
  type ShortcutScope,
} from '../../shared/shortcuts/index.js'
import { captureEventToBinding, isImeComposing } from '../../shared/shortcuts/shortcuts-engine.js'
import styles from './shortcuts-settings-view.module.scss'

const CATEGORY_ORDER: readonly CommandCategory[] = ['global', 'narrative', 'workspace', 'editor', 'extensions']

const CATEGORY_LABEL_KEY: Record<CommandCategory, MessageKey> = {
  global: 'shortcuts.group.global',
  narrative: 'shortcuts.group.narrative',
  workspace: 'shortcuts.group.workspace',
  editor: 'shortcuts.group.editor',
  extensions: 'shortcuts.group.extensions',
}

function readCommandLabel(def: CommandDefinition | undefined, t: Translator): string {
  if (!def) return ''
  if (def.labelKey) return t(def.labelKey)
  return def.label ?? def.id
}

function readCommandDescription(def: CommandDefinition, t: Translator): string {
  if (def.descriptionKey) return t(def.descriptionKey)
  return def.description ?? ''
}

const SCOPE_LABEL_KEY: Record<ShortcutScope, MessageKey> = {
  global: 'shortcuts.scope.global',
  narrative: 'shortcuts.scope.narrative',
  composer: 'shortcuts.scope.composer',
  panel: 'shortcuts.scope.panel',
  tree: 'shortcuts.scope.tree',
  editor: 'shortcuts.scope.editor',
  inspector: 'shortcuts.scope.inspector',
  modal: 'shortcuts.scope.modal',
}

type PendingConflict = {
  commandId: CommandId
  binding: KeyBinding
  conflicts: ConflictInfo[]
}

export function ShortcutsSettingsView(props: { t: Translator }) {
  const { t } = props
  const isMac = useMemo(() => isMacPlatform(), [])
  const sendShortcut = useAppearanceStore(state => state.sendShortcut)
  const setSendShortcut = useAppearanceStore(state => state.setSendShortcut)
  const commandDefinitions = useCommandDefinitions()

  const overrides = useKeymapStore(state => state.overrides)
  const setRecording = useKeymapStore(state => state.setRecording)
  const setBinding = useKeymapStore(state => state.setBinding)
  const replaceBinding = useKeymapStore(state => state.replaceBinding)
  const clearBinding = useKeymapStore(state => state.clearBinding)
  const resetCommand = useKeymapStore(state => state.resetCommand)
  const resetAll = useKeymapStore(state => state.resetAll)

  const [query, setQuery] = useState('')
  const [reverseLookupActive, setReverseLookupActive] = useState(false)
  const [reverseLookupBinding, setReverseLookupBinding] = useState<KeyBinding | null>(null)
  const [recordingCommandId, setRecordingCommandId] = useState<CommandId | null>(null)
  const [reservedWarningFor, setReservedWarningFor] = useState<CommandId | null>(null)
  const [pendingConflict, setPendingConflict] = useState<PendingConflict | null>(null)

  const hasAnyOverride = Object.keys(overrides).length > 0

  // Suspend global shortcuts whenever recording a binding or capturing a reverse-lookup combo
  useEffect(() => {
    const active = recordingCommandId !== null || reverseLookupActive
    setRecording(active)
    return () => {
      setRecording(false)
    }
  }, [recordingCommandId, reverseLookupActive, setRecording])

  // Global keydown listener while recording a command binding
  useEffect(() => {
    if (!recordingCommandId) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return
      event.preventDefault()
      event.stopPropagation()

      if (event.code === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        setRecordingCommandId(null)
        setReservedWarningFor(null)
        setPendingConflict(null)
        return
      }

      if (
        (event.code === 'Backspace' || event.code === 'Delete') &&
        !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey
      ) {
        clearBinding(recordingCommandId)
        setRecordingCommandId(null)
        setReservedWarningFor(null)
        setPendingConflict(null)
        return
      }

      const captured = captureEventToBinding(event, isMac)
      if (!captured) return

      if (isReservedBrowserBinding(captured, isMac)) {
        setReservedWarningFor(recordingCommandId)
        setPendingConflict(null)
        return
      }

      setReservedWarningFor(null)
      const conflicts = findConflicts(captured, recordingCommandId, useKeymapStore.getState().overrides)
      if (conflicts.length > 0) {
        // If conflicting with a readonly system command (e.g. Escape), block replacement cleanly
        if (conflicts.some(item => getCommandDefinition(item.commandId)?.readonly)) {
          setReservedWarningFor(recordingCommandId)
          return
        }
        setPendingConflict({ commandId: recordingCommandId, binding: captured, conflicts })
        setRecordingCommandId(null)
        return
      }

      setBinding(recordingCommandId, captured)
      setRecordingCommandId(null)
      setPendingConflict(null)
    }

    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [recordingCommandId, isMac, clearBinding, setBinding])

  // Global keydown listener while reverse-lookup key filter is active
  useEffect(() => {
    if (!reverseLookupActive) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (isImeComposing(event)) return
      event.preventDefault()
      event.stopPropagation()

      if (event.code === 'Escape' && !event.metaKey && !event.ctrlKey && !event.altKey && !event.shiftKey) {
        setReverseLookupActive(false)
        return
      }

      const captured = captureEventToBinding(event, isMac)
      if (!captured) return
      setReverseLookupBinding(captured)
      setReverseLookupActive(false)
    }

    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [reverseLookupActive, isMac])

  const filteredByCategory = useMemo(() => {
    const normalizedQuery = query.trim().toLowerCase()
    const grouped = new Map<CommandCategory, CommandDefinition[]>()

    for (const def of commandDefinitions) {
      const binding = resolveBinding(def.id, overrides)

      if (reverseLookupBinding) {
        if (!areBindingsEqual(binding, reverseLookupBinding)) continue
      }

      if (normalizedQuery) {
        const label = readCommandLabel(def, t).toLowerCase()
        const desc = readCommandDescription(def, t).toLowerCase()
        const groupLabel = def.groupLabel?.toLowerCase() ?? ''
        const scopeLabel = t(SCOPE_LABEL_KEY[def.scope]).toLowerCase()
        const keyText = formatKeyBindingText(binding, isMac).toLowerCase()
        if (
          !label.includes(normalizedQuery) &&
          !desc.includes(normalizedQuery) &&
          !groupLabel.includes(normalizedQuery) &&
          !scopeLabel.includes(normalizedQuery) &&
          !keyText.includes(normalizedQuery)
        ) {
          continue
        }
      }

      const list = grouped.get(def.category) ?? []
      list.push(def)
      grouped.set(def.category, list)
    }

    return CATEGORY_ORDER
      .map(category => ({ category, items: grouped.get(category) ?? [] }))
      .filter(section => section.items.length > 0)
  }, [commandDefinitions, query, reverseLookupBinding, overrides, t, isMac])

  async function handleResetAll() {
    const approved = await confirm({
      title: t('shortcuts.resetAllTitle'),
      message: t('shortcuts.resetAllDescription'),
      confirmText: t('shortcuts.resetAllConfirm'),
      danger: true,
    })
    if (!approved) return
    resetAll()
    setRecordingCommandId(null)
    setReservedWarningFor(null)
    setPendingConflict(null)
  }

  return (
    <div className={styles.container} data-loom-component="shortcuts-settings">
      {/* Send message shortcut mode selector */}
      <section className={styles.sendModeSection}>
        <div className={styles.sectionHeader}>
          <h4 className={styles.sectionTitle}>{t('shortcuts.sendModeTitle')}</h4>
        </div>
        <div className={styles.sendModeGrid} role="radiogroup" aria-label={t('shortcuts.sendModeTitle')}>
          <button
            type="button"
            role="radio"
            aria-checked={sendShortcut === 'enter'}
            className={styles.sendModeCard}
            data-selected={sendShortcut === 'enter' || undefined}
            onClick={() => setSendShortcut('enter')}
          >
            <span className={styles.sendModeTitle}>{t('shortcuts.sendModeEnterTitle')}</span>
            <span className={styles.sendModeMeta}>
              <Kbd keys={[isMac ? '↩' : 'Enter']} size="sm" />
              <span className={styles.sendModeSlash}>/</span>
              <Kbd keys={isMac ? ['⇧', '↩'] : ['Shift', 'Enter']} separator={isMac ? undefined : '+'} size="sm" />
              <span className={styles.sendModeDesc}>{t('shortcuts.sendModeEnterDesc')}</span>
            </span>
          </button>
          <button
            type="button"
            role="radio"
            aria-checked={sendShortcut === 'mod-enter'}
            className={styles.sendModeCard}
            data-selected={sendShortcut === 'mod-enter' || undefined}
            onClick={() => setSendShortcut('mod-enter')}
          >
            <span className={styles.sendModeTitle}>{t('shortcuts.sendModeModEnterTitle')}</span>
            <span className={styles.sendModeMeta}>
              <Kbd keys={isMac ? ['⌘', '↩'] : ['Ctrl', 'Enter']} separator={isMac ? undefined : '+'} size="sm" />
              <span className={styles.sendModeSlash}>/</span>
              <Kbd keys={[isMac ? '↩' : 'Enter']} size="sm" />
              <span className={styles.sendModeDesc}>{t('shortcuts.sendModeModEnterDesc')}</span>
            </span>
          </button>
        </div>
      </section>

      {/* Dual search bar: text filter + reverse key lookup + reset all */}
      <div className={styles.toolbar}>
        <div className={styles.searchWrap} data-recording={reverseLookupActive || undefined}>
          <Search aria-hidden="true" size={14} className={styles.searchIcon} />
          {reverseLookupBinding ? (
            <span className={styles.keyFilterChip}>
              <BindingKbd binding={reverseLookupBinding} isMac={isMac} size="sm" />
              <button
                type="button"
                className={styles.chipClear}
                aria-label={t('shortcuts.reverseLookupClear')}
                onClick={() => setReverseLookupBinding(null)}
              >
                <X aria-hidden="true" size={12} />
              </button>
            </span>
          ) : null}
          <input
            type="text"
            className={styles.searchInput}
            placeholder={reverseLookupActive ? t('shortcuts.reverseLookupOn') : t('shortcuts.searchPlaceholder')}
            value={query}
            readOnly={reverseLookupActive}
            onChange={event => setQuery(event.target.value)}
          />
          {query ? (
            <button
              type="button"
              className={styles.clearButton}
              aria-label={t('shortcuts.reverseLookupClear')}
              onClick={() => setQuery('')}
            >
              <X aria-hidden="true" size={13} />
            </button>
          ) : null}
          <IconButton
            size="small"
            className={reverseLookupActive ? styles.reverseActiveButton : undefined}
            aria-pressed={reverseLookupActive}
            aria-label={t('shortcuts.reverseLookupToggle')}
            title={t('shortcuts.reverseLookupToggle')}
            onClick={() => {
              setRecordingCommandId(null)
              setPendingConflict(null)
              setReservedWarningFor(null)
              setReverseLookupActive(prev => !prev)
            }}
          >
            <Keyboard aria-hidden="true" size={14} />
          </IconButton>
        </div>

        <Button
          type="button"
          size="small"
          disabled={!hasAnyOverride}
          onClick={() => { void handleResetAll() }}
        >
          <RotateCcw aria-hidden="true" size={13} />
          {t('shortcuts.resetAllButton')}
        </Button>
      </div>

      {/* Grouped command rows */}
      {filteredByCategory.length === 0 ? (
        <div className={styles.emptyState}>{t('shortcuts.emptySearch')}</div>
      ) : (
        <div className={styles.groups}>
          {filteredByCategory.map(section => (
            <section key={section.category} className={styles.group}>
              <h4 className={styles.groupTitle}>{t(CATEGORY_LABEL_KEY[section.category])}</h4>
              <div className={styles.rowList}>
                {section.items.map(def => {
                  const binding = resolveBinding(def.id, overrides)
                  const customized = isCommandCustomized(def.id, overrides)
                  const isRecording = recordingCommandId === def.id
                  const hasReservedWarning = reservedWarningFor === def.id
                  const conflict = pendingConflict?.commandId === def.id ? pendingConflict : null

                  return (
                    <div key={def.id} className={styles.rowBlock}>
                      <div className={styles.row} data-recording={isRecording || undefined}>
                        <div className={styles.rowInfo}>
                          <div className={styles.rowHeading}>
                            <span className={styles.rowLabel}>{readCommandLabel(def, t)}</span>
                            {def.groupLabel ? (
                              <span className={styles.scopeBadge}>{def.groupLabel}</span>
                            ) : null}
                            {def.scope !== 'global' ? (
                              <span className={styles.scopeBadge}>{t(SCOPE_LABEL_KEY[def.scope])}</span>
                            ) : null}
                            {customized ? <span className={styles.modifiedDot} aria-hidden="true" /> : null}
                          </div>
                          {readCommandDescription(def, t) ? (
                            <p className={styles.rowDesc}>{readCommandDescription(def, t)}</p>
                          ) : null}
                        </div>

                        <div className={styles.rowControls}>
                          {customized && !isRecording ? (
                            <IconButton
                              size="small"
                              aria-label={t('shortcuts.resetSingle')}
                              title={t('shortcuts.resetSingle')}
                              onClick={() => {
                                resetCommand(def.id)
                                if (pendingConflict?.commandId === def.id) setPendingConflict(null)
                              }}
                            >
                              <RotateCcw aria-hidden="true" size={13} />
                            </IconButton>
                          ) : null}

                          {def.readonly ? (
                            <span className={styles.readonlyWrap} title={t('shortcuts.readonlyHint')}>
                              <BindingKbd binding={binding} isMac={isMac} size="md" variant="subtle" />
                            </span>
                          ) : (
                            <button
                              type="button"
                              className={styles.bindingButton}
                              data-recording={isRecording || undefined}
                              data-unbound={!binding || undefined}
                              aria-pressed={isRecording}
                              onClick={() => {
                                setReverseLookupActive(false)
                                setPendingConflict(null)
                                setReservedWarningFor(null)
                                setRecordingCommandId(prev => (prev === def.id ? null : def.id))
                              }}
                            >
                              {isRecording ? (
                                <span className={styles.recordingText}>
                                  <span>{t('shortcuts.recordingPrompt')}</span>
                                  <small>{t('shortcuts.recordingHint')}</small>
                                </span>
                              ) : binding ? (
                                <BindingKbd binding={binding} isMac={isMac} size="md" />
                              ) : (
                                <span className={styles.unboundText}>{t('shortcuts.unbound')}</span>
                              )}
                            </button>
                          )}
                        </div>
                      </div>

                      {hasReservedWarning ? (
                        <div className={styles.inlineAlert} role="alert">
                          <AlertTriangle aria-hidden="true" size={14} />
                          <span>{t('shortcuts.reservedWarning')}</span>
                        </div>
                      ) : null}

                      {conflict ? (
                        <div className={styles.conflictBar} role="alert">
                          <div className={styles.conflictInfo}>
                            <AlertTriangle aria-hidden="true" size={14} />
                            <BindingKbd binding={conflict.binding} isMac={isMac} size="sm" />
                            <span>
                              {t('shortcuts.conflictMessage', {
                                command: conflict.conflicts.map(c => readCommandLabel(getCommandDefinition(c.commandId), t) || c.commandId).join('、'),
                              })}
                            </span>
                          </div>
                          <div className={styles.conflictActions}>
                            <Button
                              type="button"
                              size="small"
                              onClick={() => setPendingConflict(null)}
                            >
                              {t('shortcuts.conflictCancel')}
                            </Button>
                            <Button
                              type="button"
                              size="small"
                              variant="danger"
                              onClick={() => {
                                replaceBinding(
                                  conflict.commandId,
                                  conflict.binding,
                                  conflict.conflicts.map(c => c.commandId),
                                )
                                setPendingConflict(null)
                              }}
                            >
                              {t('shortcuts.conflictReplace')}
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            </section>
          ))}
        </div>
      )}
    </div>
  )
}

export default ShortcutsSettingsView
