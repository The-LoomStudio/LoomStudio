import { useEffect, useId, useState } from 'react'
import { Button, Toggle } from '@loom-studio/ui'
import { applyRendererUsage, type OutOfDepthBehavior, type RendererUsage, type RendererUsages } from '@loom-studio/shared/loom-scripts'
import styles from './script-management-panel.module.scss'

function isInlineSurface(surface: string): boolean {
  return surface === 'narrative.entry.inline' || surface === 'agent.message.inline'
}

export function RendererUsageFields({ mountId, renderers, saved, disabled, onSave, onDirtyChange }: {
  mountId: string
  renderers: Array<{ id: string; name: string; surface: string }>
  saved: RendererUsages
  disabled?: boolean
  onDirtyChange(mountId: string, dirty: boolean): void
  onSave(value: RendererUsages): Promise<void>
}) {
  const fieldId = useId()
  const [draft, setDraft] = useState(saved)
  const [error, setError] = useState<string>()
  const dirty = JSON.stringify(draft) !== JSON.stringify(saved)
  useEffect(() => { onDirtyChange(mountId, dirty); return () => onDirtyChange(mountId, false) }, [mountId, dirty, onDirtyChange])

  const configurable = renderers.filter(item => renderers.length > 1 || isInlineSurface(item.surface))
  if (!configurable.length) return null

  function change(id: string, key: keyof RendererUsage, value: RendererUsage[keyof RendererUsage]) {
    const next = { ...draft[id], [key]: value }
    if (value === undefined) delete next[key]
    const updated = { ...draft, [id]: next }
    if (!Object.keys(next).length) delete updated[id]
    setDraft(updated)
  }

  return <fieldset className={styles.settings} disabled={disabled}>
    <legend>渲染器配置</legend>
    <p className={styles.muted}>只影响此采用范围，保存后立即生效，不修改源码。</p>
    {configurable.map(renderer => {
      const usage = draft[renderer.id] ?? {}
      const inline = isInlineSurface(renderer.surface)
      const reset = (key: keyof RendererUsage) => <Button size="small" variant="ghost" disabled={!Object.hasOwn(usage, key)} onClick={() => change(renderer.id, key, undefined)}>恢复默认</Button>
      return <section className={styles.usageItem} key={renderer.id}>
        <div className={styles.settingHeading}>
          <div>
            <strong>{renderer.name}</strong>
            <small className={styles.muted}> · {renderer.surface}</small>
          </div>
          {renderers.length > 1 && <span className={styles.ruleOption}>
            <Toggle label={`启用 ${renderer.name}`} checked={usage.enabled ?? true} onChange={value => change(renderer.id, 'enabled', value ? undefined : false)} />
            <span>启用</span>
          </span>}
        </div>
        {inline && <>
          <div className={styles.ruleDepths}>
            {(['minDepth', 'maxDepth'] as const).map(key => <div className={styles.setting} key={key}>
              <div className={styles.settingHeading}>
                <label htmlFor={`${fieldId}-${renderer.id}-${key}`}>{key === 'minDepth' ? '最小深度' : '最大深度'}</label>{reset(key)}
              </div>
              <input id={`${fieldId}-${renderer.id}-${key}`} data-loom-ui-text-input="" type="number" min={0} step={1} placeholder={key === 'minDepth' ? '0' : '不限'}
                value={Object.hasOwn(usage, key) ? usage[key] ?? '' : ''}
                onChange={event => change(renderer.id, key, event.target.value === '' ? undefined : Number(event.target.value))} />
            </div>)}
          </div>
          <p className={styles.muted}>最新消息为 0，向前逐条递增；只在限定楼层内挂载消息内渲染组件。</p>
          <div className={styles.setting}>
            <div className={styles.settingHeading}>
              <label htmlFor={`${fieldId}-${renderer.id}-outOfDepth`}>超深旧楼层处理</label>{reset('outOfDepth')}
            </div>
            <select id={`${fieldId}-${renderer.id}-outOfDepth`} value={usage.outOfDepth ?? 'hide'}
              onChange={event => change(renderer.id, 'outOfDepth', event.target.value as OutOfDepthBehavior)}>
              <option value="hide">隐藏原匹配标签（默认）</option>
              <option value="keep">保留原文</option>
            </select>
          </div>
        </>}
      </section>
    })}
    {error && <p role="alert">{error}</p>}
    <div className={styles.actions}>
      <Button size="small" disabled={!dirty} onClick={async () => {
        try {
          for (const renderer of configurable) applyRendererUsage(draft[renderer.id])
          setError(undefined)
          await onSave(draft)
        } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
      }}>保存渲染器配置</Button>
      {dirty && <Button size="small" variant="ghost" onClick={() => { setDraft(saved); setError(undefined) }}>放弃修改</Button>}
    </div>
  </fieldset>
}
