import { t as translate } from '../../../shared/i18n/index.js'
import type { StepToolItem } from '../../sessions/model/transcript-render-items.js'
export type NarrativeSessionStep = {
  id: string
  presentationKey?: string
  kind: 'thinking' | 'tool' | 'narrative' | 'reply'
  tool?: StepToolItem
  title: string
  content: string
  state: 'running' | 'completed'
  role?: 'user' | 'assistant'
  presentation?: 'question'
}
export type NarrativeSessionExecution = {
  order?: number
  id: string
  preset: string
  durationMs?: number
  runningSince?: number
  inputAttachments?: import('@loom-studio/shared').ChatAttachment[]
  interjectionStatus?: 'pending' | 'applied' | 'discarded'
  input?: string
  inputEntryId?: string
  runId?: string
  error?: string
  failures?: Array<{ id: string; message: string }>
  resumable?: boolean
  retryable?: boolean
  state: 'running' | 'paused' | 'completed' | 'failed' | 'cancelled'
  steps: NarrativeSessionStep[]
}

export function executionActivity(execution: NarrativeSessionExecution): string | undefined {
  if (execution.state === 'paused') return translate('narrative.executionView.paused')
  if (execution.state !== 'running') return undefined
  const step = execution.steps.at(-1)
  if (step?.kind === 'tool' && step.state === 'running') return translate('narrative.executionView.calling', { name: step.title })
  if (step?.kind === 'thinking' && step.state === 'running') return translate('narrative.executionView.thinking')
  if (step?.kind === 'narrative' && step.state === 'running') return translate('narrative.executionView.writing')
  return translate('narrative.executionView.replying')
}

export function communicationSummary(
  communication: { execution: NarrativeSessionExecution; discussions: readonly NarrativeSessionExecution[] },
  t: typeof translate = translate,
): string | undefined {
  const allSteps = [
    ...communication.execution.steps,
    ...communication.discussions.flatMap(discussion => discussion.steps),
  ]
  const toolSteps = allSteps.filter(step => step.kind === 'tool')
  if (toolSteps.length > 0) {
    const primaryTool = toolSteps[toolSteps.length - 1]?.title?.trim()
    if (primaryTool) {
      return t('narrative.timeline.summaryToolAndSteps', { tool: primaryTool, count: toolSteps.length })
    }
    return t('narrative.timeline.summarySteps', { count: toolSteps.length })
  }
  if (communication.discussions.length > 0) {
    return t('narrative.timeline.summaryDiscussions', { count: communication.discussions.length })
  }
  if (allSteps.length > 0) {
    return t('narrative.timeline.summarySteps', { count: allSteps.length })
  }
  return undefined
}
