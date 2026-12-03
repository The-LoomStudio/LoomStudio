import { Button, Toggle } from '@loom-studio/ui'
import type { LoomScriptSettingDefinition, LoomScriptSettings } from '@loom-studio/shared/loom-scripts'
import { useId } from 'react'
import type { Translator } from '../../../shared/i18n/index.js'
import styles from './script-management-panel.module.scss'

export function ScriptSettingsFields(props: {
  definitions: readonly LoomScriptSettingDefinition[]
  values: LoomScriptSettings
  inherited?: LoomScriptSettings
  dirty: boolean
  disabled?: boolean
  immediate?: boolean
  pendingApply?: boolean
  onChange(values: LoomScriptSettings): void
  onSave(): void
  onDiscard(): void
  t: Translator
}) {
  const id = useId()
  if (!props.definitions.length && !Object.keys(props.values).length && !props.dirty) return null
  return <fieldset className={styles.settings} disabled={props.disabled}>
    <legend>{props.t('scripts.settings.title')}</legend>
    <p className={styles.muted}>{props.t('scripts.settings.note')}{props.t(props.immediate ? 'scripts.settings.noteImmediate' : 'scripts.settings.noteRefresh')}</p>
    {props.definitions.map(definition => {
      const overridden = Object.hasOwn(props.values, definition.key)
      const value = props.values[definition.key] ?? props.inherited?.[definition.key] ?? definition.default
      const inputId = `${id}-${definition.key}`
      const change = (next: string | number | boolean) => props.onChange({ ...props.values, [definition.key]: next })
      return <div className={styles.setting} key={definition.key}>
        <div className={styles.settingHeading}>{definition.type === 'boolean' ? <span>{definition.label}</span> : <label htmlFor={inputId}>{definition.label}</label>}
          <Button size="small" variant="ghost" disabled={props.disabled || !overridden} onClick={() => { const next = { ...props.values }; delete next[definition.key]; props.onChange(next) }}>{props.t('scripts.settings.restore')}</Button>
        </div>
        {definition.type === 'boolean'
          ? <Toggle label={definition.label} checked={Boolean(value)} disabled={props.disabled} onChange={change} />
          : definition.type === 'select'
            ? <select id={inputId} value={String(value)} aria-describedby={definition.description ? `${inputId}-help` : undefined} onChange={event => change(event.target.value)}>
              {definition.options?.map(option => <option key={option.value} value={option.value}>{option.label}</option>)}
            </select>
            : <input id={inputId} type={definition.type === 'number' ? 'number' : 'text'} value={String(value)} min={definition.min} max={definition.max} step={definition.type === 'number' ? 'any' : undefined}
              aria-describedby={definition.description ? `${inputId}-help` : undefined}
              onChange={event => change(definition.type === 'number' && event.target.value !== '' ? Number(event.target.value) : event.target.value)} />}
        {definition.description && <p id={`${inputId}-help`} className={styles.muted}>{definition.description}</p>}
        {!overridden && <small className={styles.muted}>{props.t(props.inherited?.[definition.key] !== undefined ? 'scripts.settings.inherited' : 'scripts.settings.authorDefault')}</small>}
      </div>
    })}
    <div className={styles.actions}>
      <Button size="small" disabled={props.disabled || !props.dirty} onClick={props.onSave}>{props.t('scripts.settings.save')}</Button>
      {Object.keys(props.values).length > 0 && <Button size="small" variant="ghost" disabled={props.disabled} onClick={() => props.onChange({})}>{props.t('scripts.settings.resetAll')}</Button>}
      {props.dirty && <Button size="small" variant="ghost" disabled={props.disabled} onClick={props.onDiscard}>{props.t('scripts.settings.discard')}</Button>}
      {props.pendingApply && <span className={styles.muted}>{props.t('scripts.settings.pendingApply')}</span>}
    </div>
  </fieldset>
}
