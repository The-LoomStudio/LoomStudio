import { useEffect, useId, useState } from 'react'
import { Button, Toggle } from '@loom-studio/ui'
import { applyTextRuleUsage, type ScriptTextTransformRule, type TextRuleUsage, type TextRuleUsages } from '@loom-studio/shared/loom-scripts'
import type { Translator } from '../../../shared/i18n/index.js'
import styles from './script-management-panel.module.scss'

export function RuleUsageFields({ mountId, rules, saved, disabled, onSave, onDirtyChange, t }: {
  mountId: string
  rules: Array<{ id: string; rule: ScriptTextTransformRule }>
  saved: TextRuleUsages
  disabled?: boolean
  onDirtyChange(mountId: string, dirty: boolean): void
  onSave(value: TextRuleUsages): Promise<void>
  t: Translator
}) {
  const fieldId = useId()
  const [draft, setDraft] = useState(saved)
  const [error, setError] = useState<string>()
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  useEffect(() => { onDirtyChange(mountId, dirty); return () => onDirtyChange(mountId, false) }, [mountId, dirty, onDirtyChange])
  function change(id: string, key: keyof TextRuleUsage, value: TextRuleUsage[keyof TextRuleUsage]) {
    const next = { ...draft[id], [key]: value }
    if (value === undefined) delete next[key]
    setDraft({ ...draft, [id]: next })
  }
  return <fieldset className={styles.settings} disabled={disabled}>
    <legend>{t('scripts.ruleUsage.title')}</legend>
    <p className={styles.muted}>{t('scripts.ruleUsage.note')}</p>
    {rules.map(({ id, rule }) => {
      const usage = draft[id] ?? {}
      const reset = (key: keyof TextRuleUsage) => <Button size="small" variant="ghost" disabled={!Object.hasOwn(usage, key)} onClick={() => change(id, key, undefined)}>{t('scripts.ruleUsage.restoreDefault')}</Button>
      return <section key={id}>
        {rules.length > 1 && <h4>{rule.name}</h4>}
        <div className={styles.ruleDepths}>
          {(['minDepth', 'maxDepth'] as const).map(key => <div className={styles.setting} key={key}>
            <div className={styles.settingHeading}>
              <label htmlFor={`${fieldId}-${id}-${key}`}>{t(key === 'minDepth' ? 'scripts.ruleUsage.minDepth' : 'scripts.ruleUsage.maxDepth')}</label>{reset(key)}
            </div>
            <input id={`${fieldId}-${id}-${key}`} data-loom-ui-text-input="" type="number" min={0} step={1} placeholder={key === 'minDepth' ? '0' : t('scripts.ruleUsage.unlimited')}
              value={Object.hasOwn(usage, key) ? usage[key] ?? '' : rule.range?.[key] ?? ''}
              onChange={event => change(id, key, event.target.value === '' ? null : Number(event.target.value))} />
          </div>)}
        </div>
        <p className={styles.muted}>{t('scripts.ruleUsage.depthHint')}</p>
        {(['targets', 'phases'] as const).map(key => <div className={styles.setting} key={key}>
          <div className={styles.settingHeading}><span>{t(key === 'targets' ? 'scripts.ruleUsage.targets' : 'scripts.ruleUsage.phases')}</span>{reset(key)}</div>
          <div className={styles.ruleOptions}>
            {(key === 'targets' ? ['narrative', 'agent-session'] as const : ['classify', 'display', 'prompt'] as const).map(value => {
              const label = t(({ narrative: 'scripts.ruleUsage.target.narrative', 'agent-session': 'scripts.ruleUsage.target.agentSession', classify: 'scripts.ruleUsage.phase.classify', display: 'scripts.ruleUsage.phase.display', prompt: 'scripts.ruleUsage.phase.prompt' } as const)[value])
              return <span className={styles.ruleOption} key={value}><Toggle label={label}
                checked={(usage[key] ?? rule[key] as string[]).includes(value as never)}
                onChange={enabled => {
                  const current: string[] = usage[key] ?? rule[key]
                  change(id, key, (enabled ? [...current, value] : current.filter(item => item !== value)) as TextRuleUsage[typeof key])
                }} /><span>{label}</span></span>
            })}
          </div>
        </div>)}
        <div className={styles.setting}><div className={styles.settingHeading}>
          <span className={styles.ruleOption}><Toggle label={t('scripts.ruleUsage.streaming')} checked={usage.streaming ?? rule.streaming ?? false} onChange={value => change(id, 'streaming', value)} /><span>{t('scripts.ruleUsage.streaming')}</span></span>{reset('streaming')}
        </div></div>
      </section>
    })}
    {error && <p role="alert">{error}</p>}
    <Button size="small" disabled={!dirty} onClick={async () => {
      try {
        for (const { id, rule } of rules) {
          const usage = draft[id]
          if (usage?.targets?.length === 0 || usage?.phases?.length === 0) throw new Error(t('scripts.ruleUsage.needSelection'))
          applyTextRuleUsage(rule, usage)
        }
        setError(undefined)
        await onSave(draft)
      } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    }}>{t('scripts.ruleUsage.save')}</Button>
    {dirty && <Button size="small" variant="ghost" onClick={() => { setDraft(saved); setError(undefined) }}>{t('scripts.ruleUsage.discard')}</Button>}
  </fieldset>
}
