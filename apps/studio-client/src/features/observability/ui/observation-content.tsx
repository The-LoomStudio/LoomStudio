import { useState } from 'react'
import type { Translator } from '../../../shared/i18n/index.js'
import { MarkdownCodeBlock } from '../../../shared/ui/markdown-content/markdown-code-block.js'
import styles from './observability-workbench.module.scss'
import markdownStyles from '../../../shared/ui/markdown-content/markdown-content.module.scss'
import { ObservationDialogButton } from './observation-dialog.js'

export function evidenceObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : undefined
}

function parseArguments(value: unknown): unknown {
  if (typeof value !== 'string') return value
  try { return JSON.parse(value) } catch { return value }
}

function unwrapToolEnvelope(value: unknown): unknown {
  let current = value
  for (let depth = 0; depth < 3; depth += 1) {
    const obj = evidenceObject(current)
    if (!obj || obj.error !== undefined) break
    const keys = Object.keys(obj)
    if (obj.type === 'json' && 'value' in obj && keys.length <= 2) {
      current = parseArguments(obj.value)
      continue
    }
    if (obj.type === 'text' && typeof obj.value === 'string' && keys.length <= 2) {
      current = parseArguments(obj.value)
      continue
    }
    break
  }
  return current
}

function isCompactScalar(value: unknown): boolean {
  if (value === null || typeof value === 'boolean' || typeof value === 'number') return true
  if (typeof value === 'string') return !value.includes('\n') && value.length <= 120
  return false
}

function isFlatScalarObject(value: unknown): value is Record<string, unknown> {
  const obj = evidenceObject(value)
  if (!obj) return false
  const entries = Object.entries(obj)
  return entries.length > 0 && entries.length <= 8 && entries.every(([, item]) => isCompactScalar(item))
}

function formatCompactScalar(value: unknown): string {
  if (value === null) return 'null'
  if (typeof value === 'string') return value
  return String(value)
}

function StructuredJsonBlock({ value, t }: { value: unknown; t: Translator }) {
  const [expanded, setExpanded] = useState(false)
  const formatted = JSON.stringify(value, null, 2) ?? String(value)
  const lineCount = formatted.split('\n').length
  const isLong = lineCount > 14 || formatted.length > 900
  return (
    <div className={styles.structuredJsonWrap}>
      <div className={`${markdownStyles.content} ${styles.codeReader} ${isLong && !expanded ? styles.structuredJsonClamped : ''}`}>
        <MarkdownCodeBlock
          code={formatted}
          language="json"
          labels={{
            copy: t('observation.copy'),
            copied: t('observation.copied'),
            copyFailed: t('observation.copyFailed'),
            enableWrap: t('markdown.code.enableWrap'),
            disableWrap: t('markdown.code.disableWrap'),
          }}
        />
      </div>
      {isLong ? (
        <button
          type="button"
          className={styles.textButton}
          aria-expanded={expanded}
          onClick={() => setExpanded(prev => !prev)}
        >
          {expanded ? t('observation.collapseText') : `${t('observation.expandText')}（${lineCount} 行）`}
        </button>
      ) : null}
    </div>
  )
}

export function ToolArguments({ value, t }: { value: unknown; t: Translator }) {
  const parsed = unwrapToolEnvelope(parseArguments(value))
  const fields = evidenceObject(parsed)
  if (typeof fields?.rawInput === 'string') return <EvidenceValue value={fields.rawInput} field={fields.toolId === 'official/codeact' ? 'code' : undefined} t={t} />
  const args = fields && 'arguments' in fields ? unwrapToolEnvelope(parseArguments(fields.arguments)) : parsed
  return <EvidenceValue value={args} t={t} />
}

export function EvidenceValue({ value, t, field }: { value: unknown; t: Translator; field?: string }) {
  const unwrapped = unwrapToolEnvelope(value)
  if (typeof unwrapped === 'string') {
    if (field === 'code') return <div className={`${markdownStyles.content} ${styles.codeReader}`}><MarkdownCodeBlock code={unwrapped} language="javascript" labels={{ copy: t('observation.copy'), copied: t('observation.copied'), copyFailed: t('observation.copyFailed'), enableWrap: t('markdown.code.enableWrap'), disableWrap: t('markdown.code.disableWrap') }} /></div>
    return <ReadableText text={unwrapped} t={t} />
  }
  if (unwrapped === undefined) return <p className={styles.hint}>{t('observation.missing')}</p>
  if (unwrapped === null || typeof unwrapped !== 'object') return <span>{String(unwrapped)}</span>
  if (Array.isArray(unwrapped)) {
    if (!unwrapped.length) return <span className={styles.hint}>[]</span>
    return <StructuredJsonBlock value={unwrapped} t={t} />
  }
  const entries = Object.entries(unwrapped)
  if (!entries.length) return <span className={styles.hint}>{'{}'}</span>
  if (isFlatScalarObject(unwrapped)) {
    return (
      <dl className={styles.inlineKvList}>
        {entries.map(([key, item]) => (
          <div key={key} className={styles.inlineKvItem}>
            <dt>{key}</dt>
            <dd>{formatCompactScalar(item)}</dd>
          </div>
        ))}
      </dl>
    )
  }
  return <StructuredJsonBlock value={unwrapped} t={t} />
}

export function ReadableText({ text, t, defaultExpanded = false }: { text: string; t: Translator; defaultExpanded?: boolean }) {
  const [expanded, setExpanded] = useState(defaultExpanded)
  const long = text.length > 1400 || text.split('\n').length > 18
  return <div><div className={`${styles.readableText} ${long && !expanded ? styles.clamped : ''}`}>{text}</div>{long && <button type="button" className={styles.textButton} aria-expanded={expanded} onClick={() => setExpanded(!expanded)}>{t(expanded ? 'observation.collapseText' : 'observation.expandText')}</button>}</div>
}

export function ToolResult({ value, t }: { value: unknown; t: Translator }) {
  const unwrapped = unwrapToolEnvelope(parseArguments(value))
  const result = evidenceObject(unwrapped)
  if (!result) return <EvidenceValue value={unwrapped} t={t} />
  const blocks = Array.isArray(result.content) ? result.content : undefined
  return <div className={styles.toolResult}>
    {result.error !== undefined && <div className={styles.toolError}><EvidenceValue value={result.error} t={t} /></div>}
    {blocks ? blocks.map((block, index) => {
      const item = evidenceObject(block)
      if (item?.type === 'text' && typeof item.text === 'string') return <ResultContent key={index} value={unwrapToolEnvelope(parseArguments(item.text))} t={t} />
      return <EvidenceValue key={index} value={block} t={t} />
    }) : result.error === undefined ? <ResultContent value={unwrapped} t={t} /> : null}
  </div>
}

function ResultContent({ value, t }: { value: unknown; t: Translator }) {
  const unwrapped = unwrapToolEnvelope(value)
  const result = evidenceObject(unwrapped)
  if (!result || typeof result.text !== 'string') return <EvidenceValue value={unwrapped} t={t} />
  const { text, ...remaining } = result
  const nodes = Array.isArray(result.nodes) ? result.nodes : undefined
  // Only the recorded NarrativeSampleResult shape gives these fields a known identity role.
  const narrative = typeof result.timelineId === 'string' && typeof result.branchId === 'string' && nodes !== undefined && typeof result.complete === 'boolean'
  const identityFields = ['timelineId', 'branchId', 'readHeadNodeId', 'throughNodeId', 'afterNodeId']
  const identity = narrative ? Object.fromEntries(Object.entries(remaining).filter(([key]) => identityFields.includes(key))) : {}
  const fields = narrative ? Object.fromEntries(Object.entries(remaining).filter(([key]) => !identityFields.includes(key) && key !== 'nodes' && key !== 'complete')) : remaining
  return <div className={styles.toolResult}>
    <ReadableText text={text} t={t} />
    {!!Object.keys(fields).length && <EvidenceValue value={fields} t={t} />}
    {narrative && <div className={styles.resultDetails}>
      <small>{t(result.complete ? 'observation.readComplete' : 'observation.readPartial')}</small>
      <ObservationDialogButton title={t('observation.resultNodes', { count: nodes.length })} t={t}>{() => <ol className={styles.resultNodes}>{nodes.map((node, index) => <li key={index}><ResultContent value={node} t={t} /></li>)}</ol>}</ObservationDialogButton>
      <ObservationDialogButton title={t('observation.resultLocation')} t={t}>{() => <EvidenceValue value={identity} t={t} />}</ObservationDialogButton>
    </div>}
  </div>
}
