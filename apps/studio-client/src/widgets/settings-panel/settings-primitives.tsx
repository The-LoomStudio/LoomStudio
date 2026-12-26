import type { ReactNode } from 'react'
import { ChevronRight } from 'lucide-react'
import { HelpPopover } from '../../shared/ui/help-popover/index.js'
import styles from './settings-primitives.module.scss'

export { styles as settingsPrimitiveStyles }

export function SettingsPage(props: {
  children: ReactNode
  className?: string
}) {
  return (
    <div className={props.className ? `${styles.page} ${props.className}` : styles.page}>
      {props.children}
    </div>
  )
}

export function SettingsGroup(props: {
  title?: ReactNode
  action?: ReactNode
  footer?: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <section className={props.className ? `${styles.group} ${props.className}` : styles.group}>
      {(props.title || props.action) ? (
        <div className={styles.groupHeader}>
          {props.title ? <h4 className={styles.groupTitle}>{props.title}</h4> : <span />}
          {props.action ? <div className={styles.groupAction}>{props.action}</div> : null}
        </div>
      ) : null}
      <div className={styles.card}>
        {props.children}
      </div>
      {props.footer ? <p className={styles.groupFooter}>{props.footer}</p> : null}
    </section>
  )
}

export function SettingsRow(props: {
  settingId?: string
  title?: ReactNode
  description?: ReactNode
  help?: { label: string; content: ReactNode }
  control?: ReactNode
  children?: ReactNode
  layout?: 'inline' | 'stacked'
  interactive?: boolean
  htmlFor?: string
  className?: string
}) {
  const stacked = props.layout === 'stacked'
  const classes = [
    styles.row,
    stacked ? styles.rowStacked : '',
    props.interactive === false ? styles.rowStatic : '',
    props.className ?? '',
  ].filter(Boolean).join(' ')

  return (
    <div className={classes} data-setting-id={props.settingId}>
      {(props.title || props.description) ? (
        <div className={styles.rowInfo}>
          {props.title ? (
            <div className={styles.rowTitleLine}>
              {props.htmlFor ? (
                <label className={styles.rowTitleLabel} htmlFor={props.htmlFor}>
                  {props.title}
                </label>
              ) : (
                <span>{props.title}</span>
              )}
              {props.help ? (
                <HelpPopover label={props.help.label}>
                  {props.help.content}
                </HelpPopover>
              ) : null}
            </div>
          ) : null}
          {props.description ? <p className={styles.rowDescription}>{props.description}</p> : null}
        </div>
      ) : null}
      {props.control ? <div className={styles.rowControl}>{props.control}</div> : null}
      {props.children}
    </div>
  )
}

export function SettingsCollapsibleGroup(props: {
  summary: ReactNode
  children: ReactNode
  defaultOpen?: boolean
  forceOpen?: boolean
}) {
  return (
    <details className={styles.collapsible} open={props.forceOpen ? true : props.defaultOpen}>
      <summary>
        <ChevronRight aria-hidden="true" size={14} />
        <span>{props.summary}</span>
      </summary>
      <div className={styles.collapsibleBody}>
        {props.children}
      </div>
    </details>
  )
}
