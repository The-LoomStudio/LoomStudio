import type { ClientRendererHost } from '../../../shared/extension-renderer-runtime/client-renderer-host.js'
import { RendererNodeMountHost } from '../../extension-renderers/ui/renderer-node-mount-host.js'
import { displayText, type DisplayProjection } from '../../message-content/model/use-display-projection.js'
import { ConversationMessageAction, ConversationMessageChrome } from '../../../shared/ui/conversation-message-chrome/conversation-message-chrome.js'
import { useCopyFeedback } from '../../../shared/hooks/use-copy-feedback.js'
import { AgentToolActionItem, ToolCollapse } from '../../sessions/ui/agent-tool-blocks.js'
import { executionActivity, type NarrativeSessionStep, type NarrativeSessionExecution } from '../model/narrative-execution-view.js'
import { Fragment, lazy, Suspense, useEffect, useId, useRef, useState, type ReactNode } from 'react'

const LazyMessageContent = lazy(() =>
  import('../../message-content/ui/message-content.js').then(m => ({ default: m.MessageContent })),
)
import { Check, Copy, ChevronRight, LoaderCircle, MessageCircle, Pause, Terminal } from 'lucide-react'
import { StreamingViewport } from '../../../shared/ui/streaming-viewport/streaming-viewport.js'
import { ConversationMarkdown } from '../../../shared/ui/conversation-markdown/conversation-markdown.js'

import { t as translate } from '../../../shared/i18n/index.js'
import base from './narrative-text.module.scss'
import styles from './narrative-execution-flow.module.scss'

function WorkDetail({ step, live, paused, onInspect, onReveal }: { step: NarrativeSessionStep; live: boolean; paused: boolean; onInspect?(): void; onReveal(): void }) {
  const [choice, setChoice] = useState<boolean>()
  const open = choice ?? false
  const active = step.state === 'running'
  return <div className={styles.workDetail} data-work-step={step.id} data-work-live={live} data-open={open}>
    <button type="button" aria-expanded={open} aria-label={step.kind === 'thinking' ? translate('narrative.work.reasoningAria', { title: step.title }) : step.title} onClick={event => {
      event.preventDefault()
      setChoice(!open)
      if (!open) { onInspect?.(); onReveal() }
    }}>{active ? paused ? <Pause /> : <LoaderCircle className={styles.spin} /> : step.kind === 'thinking' ? null : <Terminal />}<span>{step.title}</span><ChevronRight /></button>
    <ToolCollapse open={open}>
    <StreamingViewport showLatest={false} label={translate(step.kind === 'thinking' ? 'narrative.work.reasoningContent' : 'narrative.work.toolContent')} active={open} streaming={active && !paused} onInspect={onInspect}>
      {step.kind === 'thinking' ? <p className={styles.reasoning}>{step.content}</p> : <pre>{step.content}</pre>}
    </StreamingViewport>
    </ToolCollapse>
  </div>
}

/** Execution details stay collapsed until the reader explicitly opens them. */
export function NarrativeExecutionFlow({ rendererHost, agentSessionId, displayProjection, execution, connecting, reading, hideReplies = false, renderNarrative, onInspect, followWork = true, actions }: { rendererHost?: ClientRendererHost; agentSessionId?: string; displayProjection?: DisplayProjection; execution: NarrativeSessionExecution; connecting?: boolean; reading: boolean; actions?: ReactNode; hideReplies?: boolean; renderNarrative?(step: NarrativeSessionStep): ReactNode; onInspect?(): void; followWork?: boolean }) {
  const codeLabels = { copy: translate('narrative.execution.code.copy'), copied: translate('narrative.execution.code.copied'), copyFailed: translate('narrative.execution.code.copyFailed'), enableWrap: translate('narrative.execution.code.enableWrap'), disableWrap: translate('narrative.execution.code.disableWrap') }
  const [expanded, setExpanded] = useState(false)
  const [now, setNow] = useState(Date.now)
  useEffect(() => {
    if (execution.runningSince === undefined) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 1000)
    return () => window.clearInterval(timer)
  }, [execution.runningSince])
  const elapsed = (execution.durationMs ?? 0) + (execution.runningSince === undefined ? 0 : Math.max(0, now - execution.runningSince))
  const seconds = Math.floor(elapsed / 1000)
  const duration = seconds < 60 ? translate('narrative.work.durationSeconds', { seconds }) : translate('narrative.work.durationMinutes', { minutes: Math.floor(seconds / 60), seconds: String(seconds % 60).padStart(2, '0') })
  const copy = useCopyFeedback()
  const id = useId()
  const working = execution.state === 'running' || execution.state === 'paused'
  const activity = connecting ? translate('narrative.work.connecting') : working ? executionActivity(execution) : undefined
  const paused = execution.state === 'paused'
  const hasWork = execution.steps.some(step => step.kind === 'tool' || step.kind === 'thinking')
  const actionReplyIndex = execution.steps.findLastIndex(step => step.kind === 'reply' && step.role !== 'user' && !hideReplies && (!reading || step.presentation === 'question'))
  const toggle = () => { if (!expanded) onInspect?.(); setExpanded(value => !value) }
  return <div className={styles.flow} data-execution-state={execution.state} data-inset-work={!!renderNarrative}>
    {!reading && (hasWork || activity) && <button type="button" className={styles.overview} aria-label={translate('narrative.work.viewProcess')} aria-controls={id} aria-expanded={expanded} onClick={toggle}>
      <span>{translate('narrative.work.worked', { duration })}</span>
      {activity && <span role="status">{activity}</span>}
      <ChevronRight className={expanded ? styles.rotated : ''} />
    </button>}
    <div id={id} className={styles.sequence}>
      {execution.steps.map((step, index) => {
        const live = working && step.state === 'running'
        if (step.kind === 'tool' && step.tool) return !reading
          ? <ToolCollapse key={step.id} open={expanded} className={styles.toolDetail}><div><AgentToolActionItem {...step.tool} followWork={followWork} defaultOpen={false} onInspect={onInspect} /></div></ToolCollapse> : null
        if (step.kind === 'tool' || step.kind === 'thinking') return !reading ? <ToolCollapse key={step.id} open={expanded} className={styles.workCollapse}><WorkDetail step={step} live={live} paused={paused} onInspect={onInspect} onReveal={() => setExpanded(true)} /></ToolCollapse> : null
        const stepKey = step.presentationKey ?? step.id
        if (step.kind === 'narrative' && renderNarrative) {
          const content = renderNarrative(step)
          if (content !== undefined) return <Fragment key={stepKey}>{content}</Fragment>
        }
        if (step.kind === 'narrative') return <article key={stepKey} className={base.narrative} aria-label={translate('narrative.work.narrativeBody')} aria-busy={step.state === 'running'}>
          <ConversationMarkdown role="assistant" value={step.content} codeBlockLabels={codeLabels} />
        </article>
        if (hideReplies) return null
        const question = step.presentation === 'question'
        if (reading && !question) return null
        return <ExecutionReplyStep key={stepKey} step={step} question={question} displayProjection={displayProjection} rendererHost={rendererHost} agentSessionId={agentSessionId} codeLabels={codeLabels} copy={copy} actions={index === actionReplyIndex ? actions : null} />
      })}
    </div>
    {actionReplyIndex === -1 && actions && <ConversationMessageChrome actions={actions} />}
  </div>
}

function ExecutionReplyStep({ step, question, displayProjection, rendererHost, agentSessionId, codeLabels, copy, actions }: {
  step: NarrativeSessionStep
  question: boolean
  displayProjection?: DisplayProjection
  rendererHost?: ClientRendererHost
  agentSessionId?: string
  codeLabels: { copy: string; copied: string; copyFailed: string; enableWrap: string; disableWrap: string }
  copy: ReturnType<typeof useCopyFeedback>
  actions: ReactNode
}) {
  const lastDisplay = useRef<{ raw: string; text: string } | undefined>(undefined)
  const projected = displayText(displayProjection, step.id, step.content, step.state === 'running')
  if (projected !== undefined) lastDisplay.current = { raw: step.content, text: projected }
  const text = projected ?? (lastDisplay.current?.raw === step.content ? lastDisplay.current.text : step.content)
  const body = <Suspense fallback={<ConversationMarkdown className={styles.replyContent} role={step.role ?? 'assistant'} value={text} codeBlockLabels={codeLabels} />}>
    <LazyMessageContent className={styles.replyContent} role={step.role ?? 'assistant'}
      value={text} streaming={step.state === 'running'} codeBlockLabels={codeLabels} />
  </Suspense>
  return <section className={styles.reply} aria-label={translate(step.role === 'user' ? 'narrative.work.guidance' : question ? 'narrative.work.agentAsk' : 'narrative.work.agentReply')} data-message-role={step.role ?? 'assistant'}>
    {(question || step.role === 'user') && <div className={styles.replyHeading}><MessageCircle /><span>{translate(step.role === 'user' ? 'narrative.work.guidance' : 'narrative.work.discussion')}</span></div>}
    {rendererHost && agentSessionId ? <RendererNodeMountHost host={rendererHost}
      surface="agent-message" agentSessionId={agentSessionId} messageId={step.id}
      rawText={step.content} displayText={text}>{body}</RendererNodeMountHost> : body}
    <ConversationMessageChrome actions={<><ConversationMessageAction
      label={copy.feedback?.id === step.id ? translate(copy.feedback.status === 'copied' ? 'narrative.execution.code.copied' : 'narrative.work.copyFailedRetry') : translate('narrative.work.copyReply')}
      onClick={() => { void copy.copy(step.content, step.id) }}>
      {copy.feedback?.id === step.id && copy.feedback.status === 'copied' ? <Check /> : <Copy />}
    </ConversationMessageAction>{actions}</>} />
  </section>
}
