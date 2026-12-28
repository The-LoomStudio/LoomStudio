import { useEffect, useState } from 'react'
import { ChevronRight } from 'lucide-react'
import { Button, Dialog } from '@loom-studio/ui'
import type { JsonObject } from '@loom-studio/shared'
import type { ModelGenerationConfig, ModelProfile } from '../../entities/index.js'
import { HelpPopover } from '../../shared/ui/help-popover/index.js'
import styles from './model-config-dialog.module.scss'

type ModelConfigDialogProps = {
  open: boolean
  profile?: ModelProfile
  busy?: boolean
  onClose(): void
  onSave(modelProfileId: string, config: ModelGenerationConfig): Promise<void>
}

type DraftState = {
  temperature: string
  topP: string
  maxOutputTokens: string
  thinkingEffort: '' | 'off' | 'minimal' | 'low' | 'medium' | 'high' | 'max'
  thinkingBudget: string
  cacheStrategy: '' | 'off' | 'auto' | 'manual'
  contextWindow: string
  customBody: string
  customHeaders: string
}

function toDraft(config?: ModelGenerationConfig): DraftState {
  return {
    temperature: config?.temperature !== undefined ? String(config.temperature) : '',
    topP: config?.topP !== undefined ? String(config.topP) : '',
    maxOutputTokens: config?.maxOutputTokens !== undefined ? String(config.maxOutputTokens) : '',
    thinkingEffort: config?.thinkingEffort ?? '',
    thinkingBudget: config?.thinkingBudget !== undefined ? String(config.thinkingBudget) : '',
    cacheStrategy: config?.cacheStrategy ?? '',
    contextWindow: config?.contextWindow !== undefined ? String(config.contextWindow) : '',
    customBody: config?.customBody ? JSON.stringify(config.customBody, null, 2) : '',
    customHeaders: config?.customHeaders ? JSON.stringify(config.customHeaders, null, 2) : '',
  }
}

function parseOptionalNumber(raw: string, label: string, opts?: { min?: number; max?: number; integer?: boolean }): number | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  const num = Number(trimmed)
  if (!Number.isFinite(num)) throw new Error(`${label} 必须是有效数字`)
  if (opts?.integer && !Number.isInteger(num)) throw new Error(`${label} 必须是整数`)
  if (opts?.min !== undefined && num < opts.min) throw new Error(`${label} 不能小于 ${opts.min}`)
  if (opts?.max !== undefined && num > opts.max) throw new Error(`${label} 不能大于 ${opts.max}`)
  return num
}

function parseOptionalJsonObject(raw: string, label: string): JsonObject | undefined {
  const trimmed = raw.trim()
  if (!trimmed) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(trimmed)
  } catch {
    throw new Error(`${label} 不是合法的 JSON`)
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`${label} 必须是 JSON 对象`)
  }
  return parsed as JsonObject
}

function parseOptionalHeaders(raw: string): Record<string, string> | undefined {
  const obj = parseOptionalJsonObject(raw, '自定义请求头 (customHeaders)')
  if (!obj) return undefined
  const headers: Record<string, string> = {}
  for (const [key, value] of Object.entries(obj)) {
    if (typeof value !== 'string') {
      throw new Error(`customHeaders["${key}"] 的值必须是字符串`)
    }
    headers[key] = value
  }
  return headers
}

export function ModelConfigDialog(props: ModelConfigDialogProps) {
  const [draft, setDraft] = useState<DraftState>(() => toDraft(props.profile?.modelConfig))
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const [saving, setSaving] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (props.open) {
      const nextDraft = toDraft(props.profile?.modelConfig)
      setDraft(nextDraft)
      setAdvancedOpen(Boolean(nextDraft.customBody || nextDraft.customHeaders))
      setError(undefined)
    }
  }, [props.open, props.profile?.id, props.profile?.version])

  const hasAdvancedConfig = Boolean(draft.customBody.trim() || draft.customHeaders.trim())

  async function handleSave() {
    if (!props.profile || saving) return
    setError(undefined)
    try {
      const next: ModelGenerationConfig = {}
      const temperature = parseOptionalNumber(draft.temperature, 'Temperature', { min: 0, max: 2 })
      if (temperature !== undefined) next.temperature = temperature
      const topP = parseOptionalNumber(draft.topP, 'Top-P', { min: 0, max: 1 })
      if (topP !== undefined) next.topP = topP
      const maxOutputTokens = parseOptionalNumber(draft.maxOutputTokens, '最大输出 Token', { min: 1, integer: true })
      if (maxOutputTokens !== undefined) next.maxOutputTokens = maxOutputTokens
      if (draft.thinkingEffort) next.thinkingEffort = draft.thinkingEffort
      const thinkingBudget = parseOptionalNumber(draft.thinkingBudget, '思考预算 Token', { min: 1, integer: true })
      if (thinkingBudget !== undefined) next.thinkingBudget = thinkingBudget
      if (draft.cacheStrategy) next.cacheStrategy = draft.cacheStrategy
      const contextWindow = parseOptionalNumber(draft.contextWindow, '上下文窗口', { min: 1, integer: true })
      if (contextWindow !== undefined) next.contextWindow = contextWindow
      const customBody = parseOptionalJsonObject(draft.customBody, '自定义请求体 (customBody)')
      if (customBody) next.customBody = customBody
      const customHeaders = parseOptionalHeaders(draft.customHeaders)
      if (customHeaders) next.customHeaders = customHeaders

      setSaving(true)
      await props.onSave(props.profile.id, next)
      props.onClose()
    } catch (caught) {
      const message = caught instanceof Error ? caught.message : String(caught)
      if (message.includes('customBody') || message.includes('customHeaders') || message.includes('JSON')) {
        setAdvancedOpen(true)
      }
      setError(message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <Dialog
      open={props.open && Boolean(props.profile)}
      className={styles.dialog}
      title={`模型根参数 · ${props.profile?.providerModelId ?? ''}`}
      description="仅归属当前模型配置，不写入预设；后台总结与连通测试会自动忽略思考参数与自定义请求体。"
      dismissible={!saving}
      closeLabel="关闭"
      onClose={props.onClose}
      actions={
        <>
          <Button
            disabled={saving || props.busy}
            onClick={() => {
              setDraft(toDraft(undefined))
              setError(undefined)
            }}
          >
            重置为空
          </Button>
          <Button disabled={saving} onClick={props.onClose}>取消</Button>
          <Button
            variant="default"
            disabled={saving || props.busy}
            onClick={() => { void handleSave() }}
          >
            保存参数
          </Button>
        </>
      }
    >
      <div className={styles.body}>
        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>采样与输出</h3>
          <div className={styles.grid3}>
            <div className={styles.field}>
              <div className={styles.labelRow}>
                <label htmlFor="mc-temperature">Temperature</label>
                <HelpPopover label="Temperature 说明" title="Temperature（0–2）">
                  控制输出随机度。留空则沿用提供商默认值；角色扮演通常在 0.7–1.2 之间。
                </HelpPopover>
              </div>
              <input
                id="mc-temperature"
                className={styles.input}
                inputMode="decimal"
                placeholder="0 – 2"
                value={draft.temperature}
                onChange={e => setDraft(c => ({ ...c, temperature: e.target.value }))}
              />
            </div>

            <div className={styles.field}>
              <div className={styles.labelRow}>
                <label htmlFor="mc-top-p">Top-P</label>
                <HelpPopover label="Top-P 说明" title="Top-P（0–1）">
                  核采样概率阈值，仅从累计概率达到该值的候选中采样。留空则使用默认策略。
                </HelpPopover>
              </div>
              <input
                id="mc-top-p"
                className={styles.input}
                inputMode="decimal"
                placeholder="0 – 1"
                value={draft.topP}
                onChange={e => setDraft(c => ({ ...c, topP: e.target.value }))}
              />
            </div>

            <div className={styles.field}>
              <div className={styles.labelRow}>
                <label htmlFor="mc-max-tokens">最大输出 Token</label>
              </div>
              <input
                id="mc-max-tokens"
                className={styles.input}
                inputMode="numeric"
                placeholder="留空用默认"
                value={draft.maxOutputTokens}
                onChange={e => setDraft(c => ({ ...c, maxOutputTokens: e.target.value }))}
              />
            </div>
          </div>
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>思考与推理</h3>
          <div className={styles.grid2}>
            <div className={styles.field}>
              <div className={styles.labelRow}>
                <label htmlFor="mc-thinking-effort">思考强度</label>
                <HelpPopover label="思考强度说明" title="思考强度（thinkingEffort）">
                  统一映射各协议的思考档位（如 OpenAI <code>reasoning.effort</code>、Gemini <code>thinkingLevel</code>、DeepSeek 思考开关）。留空则不覆盖模型默认行为。
                </HelpPopover>
              </div>
              <select
                id="mc-thinking-effort"
                className={styles.select}
                value={draft.thinkingEffort}
                onChange={e => setDraft(c => ({ ...c, thinkingEffort: e.target.value as DraftState['thinkingEffort'] }))}
              >
                <option value="">默认（不覆盖）</option>
                <option value="off">off（关闭）</option>
                <option value="minimal">minimal</option>
                <option value="low">low</option>
                <option value="medium">medium</option>
                <option value="high">high</option>
                <option value="max">max</option>
              </select>
            </div>

            <div className={styles.field}>
              <div className={styles.labelRow}>
                <label htmlFor="mc-thinking-budget">思考预算 Token</label>
                <HelpPopover label="思考预算说明" title="思考预算（thinkingBudget）">
                  指定模型内部思考可用的最大 Token 数，主要适用于 Anthropic Claude（<code>budget_tokens</code>）与 Google Gemini（<code>thinkingBudget</code>）。
                </HelpPopover>
              </div>
              <input
                id="mc-thinking-budget"
                className={styles.input}
                inputMode="numeric"
                placeholder="如 10000"
                value={draft.thinkingBudget}
                onChange={e => setDraft(c => ({ ...c, thinkingBudget: e.target.value }))}
              />
            </div>
          </div>
        </section>

        <section className={styles.section}>
          <h3 className={styles.sectionTitle}>缓存与上下文</h3>
          <div className={styles.grid2}>
            <div className={styles.field}>
              <div className={styles.labelRow}>
                <label htmlFor="mc-cache-strategy">缓存策略</label>
                <HelpPopover label="缓存策略说明" title="缓存策略（cacheStrategy）">
                  <code>auto</code> 由网关按提供商自动放置缓存断点；<code>manual</code> 仅在预设显式添加了「显式缓存断点」组件的位置生效；<code>off</code> 关闭缓存标记。
                </HelpPopover>
              </div>
              <select
                id="mc-cache-strategy"
                className={styles.select}
                value={draft.cacheStrategy}
                onChange={e => setDraft(c => ({ ...c, cacheStrategy: e.target.value as DraftState['cacheStrategy'] }))}
              >
                <option value="">默认（auto）</option>
                <option value="auto">auto（自动）</option>
                <option value="manual">manual（手动断点）</option>
                <option value="off">off（关闭）</option>
              </select>
            </div>

            <div className={styles.field}>
              <div className={styles.labelRow}>
                <label htmlFor="mc-context-window">上下文窗口</label>
                <HelpPopover label="上下文窗口说明" title="上下文窗口（contextWindow）">
                  填写该模型的最大上下文 Token 上限，用于会话中计算上下文占用率与剩余空间统计。
                </HelpPopover>
              </div>
              <input
                id="mc-context-window"
                className={styles.input}
                inputMode="numeric"
                placeholder="如 128000"
                value={draft.contextWindow}
                onChange={e => setDraft(c => ({ ...c, contextWindow: e.target.value }))}
              />
            </div>
          </div>
        </section>

        <details
          className={styles.advanced}
          open={advancedOpen}
          onToggle={e => setAdvancedOpen((e.currentTarget as HTMLDetailsElement).open)}
        >
          <summary>
            <ChevronRight size={14} aria-hidden="true" />
            <span>高级透传（JSON）</span>
            {hasAdvancedConfig ? <span className={styles.advancedBadge}>已配置</span> : null}
          </summary>
          <div className={styles.advancedBody}>
            <div className={styles.field}>
              <div className={styles.labelRow}>
                <label htmlFor="mc-custom-body">自定义请求体</label>
                <HelpPopover label="自定义请求体说明" title="自定义请求体（customBody）">
                  浅合并到发往提供商的 JSON 请求体，用于临时适配新模型参数（如 <code>{`{"thinking":{"type":"enabled"}}`}</code>）。<code>model</code>、<code>messages</code>、<code>stream</code> 等核心键会自动保护剔除。
                </HelpPopover>
              </div>
              <textarea
                id="mc-custom-body"
                className={styles.textarea}
                rows={4}
                spellCheck={false}
                placeholder={'{\n  "thinking": { "type": "enabled" }\n}'}
                value={draft.customBody}
                onChange={e => setDraft(c => ({ ...c, customBody: e.target.value }))}
              />
            </div>

            <div className={styles.field}>
              <div className={styles.labelRow}>
                <label htmlFor="mc-custom-headers">自定义请求头</label>
                <HelpPopover label="自定义请求头说明" title="自定义请求头（customHeaders）">
                  附加到请求中的自定义 HTTP Header（键值均须为字符串），如 OpenRouter 的 <code>HTTP-Referer</code> 或实验性 Beta 开关；鉴权头受保护不可覆盖。
                </HelpPopover>
              </div>
              <textarea
                id="mc-custom-headers"
                className={styles.textarea}
                rows={3}
                spellCheck={false}
                placeholder={'{\n  "HTTP-Referer": "https://loomstudio.app"\n}'}
                value={draft.customHeaders}
                onChange={e => setDraft(c => ({ ...c, customHeaders: e.target.value }))}
              />
            </div>
          </div>
        </details>

        {error ? <p role="alert" className={styles.error}>{error}</p> : null}
      </div>
    </Dialog>
  )
}
