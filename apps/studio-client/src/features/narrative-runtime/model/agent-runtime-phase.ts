import type { ActiveAgentRun } from './use-narrative-runtime.js'
import type { AgentTranscriptEntry } from '../../../entities/index.js'
import { t as defaultT, type Translator } from '../../../shared/i18n/index.js'

export type AgentRuntimePhase =
  | { kind: 'approval'; text: string }
  | { kind: 'running'; action: 'reasoning' | 'reading' | 'writing' | 'searching' | 'tool' | 'generating' | 'general'; text: string }
  | { kind: 'idle' }

export function resolveAgentRuntimePhase(
  activeRun?: ActiveAgentRun,
  messages?: AgentTranscriptEntry[],
  t: Translator = defaultT,
): AgentRuntimePhase {
  if (activeRun?.approval) {
    return {
      kind: 'approval',
      text: t('narrative.phase.approval'),
    }
  }

  if (activeRun?.status === 'running') {
    const activeEntry = messages ? findLastActiveTranscriptEntry(messages) : undefined
    if (activeEntry) {
      if (activeEntry.kind === 'reasoning') {
        return { kind: 'running', action: 'reasoning', text: t('narrative.phase.reasoning') }
      }
      if (activeEntry.kind === 'tool-invocation') {
        const toolId = String(activeEntry.toolId || '').toLowerCase()
        const exposedName = String(activeEntry.exposedName || activeEntry.toolId || '')
        if (toolId.includes('search') || exposedName.includes('\u641c\u7d22') || exposedName.includes('\u68c0\u7d22')) {
          return { kind: 'running', action: 'searching', text: t('narrative.phase.searching') }
        }
        if (toolId.includes('read') || toolId.includes('worldbook') || exposedName.includes('\u8bfb\u53d6') || exposedName.includes('\u4e16\u754c\u4e66')) {
          return { kind: 'running', action: 'reading', text: t('narrative.phase.reading') }
        }
        if (toolId.includes('patch') || toolId.includes('write') || toolId.includes('edit') || exposedName.includes('\u4fee\u6539') || exposedName.includes('\u7f16\u8f91') || toolId.includes('code')) {
          return { kind: 'running', action: 'writing', text: t('narrative.phase.writing') }
        }
        if (toolId.includes('web') || toolId.includes('http') || exposedName.includes('\u7f51\u9875')) {
          return { kind: 'running', action: 'reading', text: t('narrative.phase.readingWeb') }
        }
        return { kind: 'running', action: 'tool', text: exposedName ? `${exposedName}...` : t('narrative.phase.callingTool') }
      }
      if (activeEntry.kind === 'message' && activeEntry.state === 'partial') {
        return { kind: 'running', action: 'generating', text: t('narrative.phase.generating') }
      }
    }
    return { kind: 'running', action: 'general', text: t('narrative.phase.running') }
  }

  return { kind: 'idle' }
}

function findLastActiveTranscriptEntry(messages: AgentTranscriptEntry[]) {
  const toolResults = new Set<string>()
  for (let i = messages.length - 1; i >= 0; i--) {
    const entry = messages[i]?.entry
    if (!entry) continue
    if (entry.kind === 'tool-result' && entry.invocationId) {
      toolResults.add(String(entry.invocationId))
    }
  }

  for (let i = messages.length - 1; i >= 0; i--) {
    const entry = messages[i]?.entry
    if (!entry) continue
    if (
      entry.kind === 'provider-observation' ||
      entry.kind === 'request-measurement' ||
      entry.kind === 'run-state'
    ) {
      continue
    }
    if (entry.kind === 'tool-invocation') {
      const invId = String(entry.invocationId ?? '')
      if (!invId || !toolResults.has(invId)) {
        return entry
      }
      continue
    }
    if (entry.kind === 'reasoning') {
      return entry
    }
    if (entry.kind === 'message') {
      return entry
    }
  }
  return undefined
}

