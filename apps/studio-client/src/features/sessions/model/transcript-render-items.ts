import type { AgentTranscriptEntry as AgentTranscriptEntryEntity } from '../../../entities/index.js'
import { t as translate } from '../../../shared/i18n/index.js'
type SessionActiveRun = { runId: string; status: string }
export type StepToolItem = {
  id: string
  iconType: 'file' | 'search' | 'web' | 'terminal' | 'edit'
  label: string
  intent?: string
  inputs: Array<{ label: string; content: string }>
  resultContent?: string
  errorContent?: string
  status?: 'success' | 'error' | 'running' | 'preparing' | 'interrupted'
}

export type RenderItem =
  | { kind: 'summary'; id: string; label: string; content: string }
  | { kind: 'timeline-notice'; id: string; message: string; event: 'branch-switched' | 'node-deleted' }

  | {
      kind: 'message'
      id: string
      message: AgentTranscriptEntryEntity
      role: 'user' | 'assistant'
      content: string
      index: number
      interjectionStatus?: 'pending' | 'applied' | 'discarded'
      showChrome?: boolean
      isStreaming?: boolean
    }
  | {
      kind: 'tool-group'
      id: string
      label: string
      tools: StepToolItem[]
    }
  | {
      kind: 'reasoning'
      id: string
      content: string
      isStreaming: boolean
    }

export function buildRenderItems(entries: AgentTranscriptEntryEntity[], activeRun?: SessionActiveRun): RenderItem[] {
  const runStates = new Map<string, string>()
  let latestRunId: string | undefined
  for (const message of entries) {
    if (message.runId && message.entry.kind === 'run-state') {
      runStates.set(message.runId, message.entry.state)
      latestRunId = message.runId
    }
  }
  if (activeRun) {
    runStates.set(activeRun.runId, activeRun.status)
    latestRunId = activeRun.runId
  }

  const toolResultsByInvocationId = new Map<string, Extract<AgentTranscriptEntryEntity['entry'], { kind: 'tool-result' }>>()
  for (const msg of entries) {
    if (msg.entry.kind === 'tool-result') {
      toolResultsByInvocationId.set(msg.entry.invocationId, msg.entry)
    }
  }

  const discarded = new Set(entries.flatMap(item => item.entry.kind === 'interjection-discarded' ? [item.entry.requestId] : []))
  const applied = new Set(entries.flatMap(item => item.entry.kind === 'interjection-applied' ? [item.entry.requestId] : []))
  const items: RenderItem[] = []
  let pendingTools: StepToolItem[] = []
  let messageIndex = 0

  const flushTools = () => {
    if (pendingTools.length === 0) return
    const toolCount = pendingTools.length
    const label = pendingTools.some(tool => tool.status === 'preparing')
      ? translate('narrative.transcript.preparingOperations', { count: toolCount })
      : pendingTools.some(tool => tool.status === 'running')
        ? translate('narrative.transcript.runningOperations', { count: toolCount })
        : pendingTools.some(tool => tool.status === 'interrupted')
          ? translate('narrative.transcript.operationsWithInterrupted', { count: toolCount })
          : translate('narrative.transcript.executedOperations', { count: toolCount })
    items.push({
      kind: 'tool-group',
      id: `tool-group-${pendingTools[0].id}`,
      label,
      tools: [...pendingTools],
    })
    pendingTools = []
  }

  for (const msg of entries) {
    const entry = msg.entry

    // 过滤底层遥测与内部运行状态流转事件（provider-observation, run-state），既不打断连续工具链，也不在时间线展示多余胶囊
    if (entry.kind === 'provider-observation' || entry.kind === 'request-measurement' || entry.kind === 'run-state') {
      continue
    }

    if (entry.kind === 'user-interjection') {
      if (entry.withdrawn) continue;
      if (entries.some(item => item.entry.kind === 'message' && item.entry.interjectionRequestId === entry.requestId)) continue
      flushTools()
      items.push({ kind: 'message', id: msg.id, message: msg, role: 'user', content: entry.content, index: messageIndex++, interjectionStatus: discarded.has(entry.requestId) ? 'discarded' : applied.has(entry.requestId) ? 'applied' : 'pending' })
    } else if (entry.kind === 'timeline-notice') {
      if (!entry.message.trim()) continue
      flushTools()
      items.push({ kind: 'timeline-notice', id: msg.id, message: entry.message, event: entry.event })
    } else if (entry.kind === 'work-summary') {
      flushTools()
      items.push({ kind: 'summary', id: msg.id, label: translate('narrative.transcript.handoffSummarySaved'), content: entry.content })
    } else if (entry.kind === 'tool-input') {
      const interrupted = entry.status === 'interrupted' || Boolean(msg.runId && runStates.has(msg.runId)
        && (runStates.get(msg.runId) !== 'running' || msg.runId !== latestRunId))
      pendingTools.push({
        id: msg.id, iconType: 'terminal',
        label: `${entry.exposedName ?? translate('narrative.transcript.toolCall')} · ${interrupted ? translate('narrative.transcript.argumentsInterrupted') : translate('narrative.transcript.preparingArguments')}`,
        inputs: [{ label: translate('narrative.transcript.argumentDraft'), content: entry.rawInput }],
        status: interrupted ? 'interrupted' : 'preparing',
      })
    } else if (entry.kind === 'tool-invocation') {
      const toolId = entry.toolId
      const exposedName = entry.exposedName || entry.toolId || translate('narrative.transcript.executeTool')
      const invocationId = entry.invocationId
      const pairedResult = toolResultsByInvocationId.get(invocationId)
      const intent = typeof entry.intent === 'string' && entry.intent.trim()
        ? entry.intent.trim()
        : typeof entry.arguments?.intent === 'string' && entry.arguments.intent.trim()
          ? entry.arguments.intent.trim()
          : undefined

      let iconType: StepToolItem['iconType'] = 'terminal'
      if (toolId.includes('search') || exposedName.includes('\u641c\u7d22') || exposedName.includes('\u68c0\u7d22')) {
        iconType = 'search'
      } else if (toolId.includes('read') || toolId.includes('worldbook') || exposedName.includes('\u8bfb\u53d6') || exposedName.includes('\u4e16\u754c\u4e66')) {
        iconType = 'file'
      } else if (toolId.includes('web') || toolId.includes('http') || exposedName.includes('\u7f51\u9875')) {
        iconType = 'web'
      } else if (toolId.includes('patch') || toolId.includes('write') || toolId.includes('edit') || exposedName.includes('\u4fee\u6539') || exposedName.includes('\u7f16\u8f91')) {
        iconType = 'edit'
      }

      const displayArguments = entry.arguments !== undefined && 'intent' in entry.arguments
        ? Object.fromEntries(Object.entries(entry.arguments).filter(([key]) => key !== 'intent'))
        : entry.arguments

      const inputs: StepToolItem['inputs'] = []
      if (displayArguments !== undefined) {
        if (toolId.includes('codeact') && typeof displayArguments.code === 'string') {
          const { code, ...parameters } = displayArguments
          inputs.push({ label: translate('narrative.transcript.code'), content: code })
          if (Object.keys(parameters).length) inputs.push({ label: translate('narrative.transcript.arguments'), content: JSON.stringify(parameters, null, 2) })
        } else if (Object.keys(displayArguments).length > 0 || entry.rawInput === undefined) {
          inputs.push({ label: translate('narrative.transcript.arguments'), content: JSON.stringify(displayArguments, null, 2) })
        }
      }
      if (entry.rawInput !== undefined) {
        inputs.push({
          label: toolId.includes('codeact') ? translate('narrative.transcript.code') : translate('narrative.transcript.input'),
          content: entry.rawInput,
        })
      }
      if (!inputs.length) inputs.push({ label: translate('narrative.transcript.invocation'), content: translate('narrative.transcript.noRecordedInvocation') })

      const resultContent = pairedResult?.content.map(part => part.type === 'text' && part.text ? part.text : JSON.stringify(part)).join('\n')
      const error = pairedResult?.error
      const errorContent = error ? [error.code, error.message].filter(Boolean).join(': ') : undefined

      const runState = msg.runId ? runStates.get(msg.runId) : undefined
      const interrupted = Boolean(runState && (runState !== 'running' && runState !== 'created' || msg.runId !== latestRunId))
      const incompleteInput = entry.status === 'suspended' && pairedResult?.syntheticReason === 'interrupt'
      pendingTools.push({
        id: msg.presentationId ?? msg.id,
        iconType,
        label: incompleteInput ? `${exposedName} · ${translate('narrative.transcript.argumentsInterrupted')}`
          : pairedResult && !exposedName.startsWith('\u5df2') ? translate('narrative.transcript.completedPrefix', { name: exposedName }) : exposedName,
        ...(intent ? { intent } : {}),
        inputs,
        resultContent,
        errorContent: errorContent || undefined,
        status: incompleteInput ? 'interrupted' : !pairedResult ? interrupted ? 'interrupted' : 'running' : pairedResult.status === 'completed' ? 'success' : 'error',
      })
    } else if (entry.kind === 'reasoning') {
      flushTools()
      items.push({
        kind: 'reasoning',
        id: msg.presentationId ?? msg.id,
        content: entry.content,
        isStreaming: msg.id.startsWith('streaming-reasoning-') && entry.state !== 'completed' && activeRun?.runId === msg.runId && activeRun?.status === 'running',
      })
    } else if (entry.kind === 'message') {
      const isAssistant = entry.role === 'assistant'
      const isStreamingFinal = entry.state === 'partial' && (!activeRun || activeRun.runId === msg.runId && activeRun.status === 'running')

      // 如果是 Assistant 消息，但内容纯空、非流式中且无产物卡片，说明是无输出中断，不建立空楼层
      if (isAssistant && !entry.content.trim() && !isStreamingFinal) {
        continue
      }

      flushTools()
      items.push({
        kind: 'message',
        id: msg.presentationId ?? msg.id,
        message: msg,
        role: isAssistant ? 'assistant' : 'user',
        content: entry.content,
        index: messageIndex++,
        interjectionStatus: entry.interjectionRequestId ? 'applied' : undefined,
        showChrome: !isStreamingFinal,
        isStreaming: isStreamingFinal,
      })
    } else if (entry.kind === 'tool-result') {
      // 聚合至 tool-invocation
    }
  }

  flushTools()
  return items
}

