import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { CommandMenu, Dialog } from '@loom-studio/ui'
import { Search, X } from 'lucide-react'
import { t as defaultDialogT } from '../../i18n/index.js'
import { useEffectiveMotion } from '../../hooks/use-motion-preference.js'
import styles from './command-palette-shell.module.scss'

export type CommandPaletteShellProps = {
  open: boolean
  title: string
  query: string
  onQueryChange(value: string): void
  placeholder: string
  onClose(): void
  selectedValue?: string
  onSelectedValueChange?(value: string): void
  closeLabel?: string
  leadingAction?: ReactNode
  headerActions?: ReactNode
  filters?: ReactNode
  footer?: ReactNode
  listBusy?: boolean
  dialogClassName?: string
  focusKey?: string
  onKeyDownCapture?(event: KeyboardEvent<HTMLDivElement>): void
  children: ReactNode
}

export function CommandPaletteShell({
  open,
  title,
  query,
  onQueryChange,
  placeholder,
  onClose,
  selectedValue,
  onSelectedValueChange,
  closeLabel,
  leadingAction,
  headerActions,
  filters,
  footer,
  listBusy,
  dialogClassName,
  focusKey,
  onKeyDownCapture,
  children,
}: CommandPaletteShellProps) {
  const motion = useEffectiveMotion()
  const [presented, setPresented] = useState(open)
  const inputRef = useRef<HTMLInputElement>(null)

  useEffect(() => {
    if (open) {
      setPresented(true)
      return
    }
    if (motion === 'reduce' || (typeof window !== 'undefined' && window.innerWidth <= 768)) {
      setPresented(false)
      return
    }
    const timer = window.setTimeout(() => setPresented(false), 380)
    return () => window.clearTimeout(timer)
  }, [open, motion])

  useEffect(() => {
    if (open) inputRef.current?.focus()
  }, [open, focusKey])

  const resolvedCloseLabel = closeLabel ?? defaultDialogT('common.close')

  return (
    <Dialog
      closeLabel={resolvedCloseLabel}
      open={open || presented}
      onClose={onClose}
      title={title}
      closeOnBackdrop
      className={[styles.dialog, dialogClassName, !open ? styles.closing : ''].filter(Boolean).join(' ')}
      headerActions={headerActions}
    >
      <CommandMenu
        shouldFilter={false}
        loop
        vimBindings={false}
        value={selectedValue}
        onValueChange={onSelectedValueChange}
        label={title}
        className={styles.command}
        onKeyDownCapture={event => {
          if (event.key === 'Enter' && (event.nativeEvent.isComposing || event.keyCode === 229)) {
            event.preventDefault()
            event.stopPropagation()
            return
          }
          if (event.key === 'Enter' && event.target instanceof Element) {
            const button = event.target.closest('button')
            if (button && !button.hasAttribute('cmdk-item')) event.stopPropagation()
          }
          onKeyDownCapture?.(event)
        }}
      >
        <div className={styles.inputRow}>
          {leadingAction ?? <Search size={19} aria-hidden="true" className={styles.searchIcon} />}
          <CommandMenu.Input
            ref={inputRef}
            autoFocus
            value={query}
            onValueChange={onQueryChange}
            placeholder={placeholder}
            aria-label={placeholder}
            maxLength={256}
            className={styles.input}
          />
          <button
            type="button"
            className={styles.closeButton}
            onClick={onClose}
            aria-label={resolvedCloseLabel}
          >
            <X size={16} aria-hidden="true" />
          </button>
        </div>
        {filters ? <div className={styles.filters}>{filters}</div> : null}
        <CommandMenu.List className={styles.list} label={title} aria-busy={listBusy}>
          {children}
        </CommandMenu.List>
        {footer ? <footer className={styles.footer}>{footer}</footer> : null}
      </CommandMenu>
    </Dialog>
  )
}
