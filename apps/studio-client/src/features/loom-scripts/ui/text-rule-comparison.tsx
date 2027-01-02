import { lazy, Suspense, useState, type ReactNode } from 'react'
import { Tabs } from '@loom-studio/ui'
import { messageCodeBlockLabels } from '../../message-content/ui/message-code-block-labels.js'
import type { Translator } from '../../../shared/i18n/index.js'
import styles from './text-rule-preview.module.scss'

const LazyMessageContent = lazy(() =>
  import('../../message-content/ui/message-content.js').then(m => ({ default: m.MessageContent })),
)

/** Shared authoring surface; the caller owns the real projection and persistence boundary. */
export function TextRuleComparison(props: {
  input: string; output: string; onInputChange(value: string): void; streaming?: boolean
  position: number; onPositionChange(value: number): void; disabled?: boolean
  controls?: ReactNode; status?: ReactNode; t: Translator
}) {
  const [view, setView] = useState<'text' | 'render'>('text')
  return <div className={styles.comparison}>
    <section><header><h3>{props.t('scripts.comparison.original')}</h3><span>{props.t('scripts.comparison.editable')}</span></header>
      <textarea aria-label={props.t('scripts.comparison.originalAria')} value={props.input} disabled={props.disabled} onChange={event => props.onInputChange(event.target.value)} />
      <label className={styles.position}>{props.t('scripts.comparison.position', { position: props.position, length: props.input.length })}<input aria-label={props.t('scripts.comparison.positionAria')} type="range" min={0} max={props.input.length} value={props.position} disabled={props.disabled} onChange={event => props.onPositionChange(Number(event.target.value))} /></label>
    </section>
    <section><header><h3>{props.t('scripts.comparison.result')}</h3><Tabs activeId={view} onChange={setView} ariaLabel={props.t('scripts.comparison.viewAria')} items={[{ id: 'text', label: props.t('scripts.comparison.view.text') }, { id: 'render', label: props.t('scripts.comparison.view.render') }]} /></header>
      <div className={styles.output} data-regex-lab-output="">{view === 'text' ? <pre>{props.output}</pre> : <Suspense fallback={<pre>{props.output}</pre>}><LazyMessageContent role="assistant" value={props.output} streaming={props.streaming} codeBlockLabels={messageCodeBlockLabels(props.t)} /></Suspense>}</div>
      <div className={styles.status} role="status">{props.status}</div>
    </section>
    <div className={styles.playback}>{props.controls}</div>
  </div>
}
