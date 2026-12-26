import { attachmentMessage } from './message-attachments.js'
import type { AgentStore, AgentTranscriptEntry, AgentTranscriptEntryData } from '../data/index.js'
import type { ChatMessage, ProviderReplayState } from '@loom-studio/shared'
import { renderLoomContentToolResult } from './content-transport.js'
import { renderToolResult } from './tool-result-text.js'

type Invocation = Extract<AgentTranscriptEntryData, { kind: 'tool-invocation' }>
type Result = Extract<AgentTranscriptEntryData, { kind: 'tool-result' }>

export type SessionHistoryBlock = {
  entry: AgentTranscriptEntry
  messages: ChatMessage[]
  toolEvidence?: Array<{ callId: string; name: string; input: unknown; status: string }>
}

export function projectSessionHistory(
  entries: AgentTranscriptEntry[],
  textById: Map<string, string>,
): SessionHistoryBlock[] {
  const results = new Map(entries.flatMap(entry =>
    entry.entry.kind === 'tool-result' ? [[entry.entry.invocationId, entry.entry] as const] : []))
  const consumed = new Set<string>()
  const nativeIds = new Set<string>()
  const blocks: SessionHistoryBlock[] = []
  let pendingProviderReasoning: string[] = []
  let pendingProviderReplay: ProviderReplayState | undefined
  const add = (entry: AgentTranscriptEntry, messages: ChatMessage[], toolEvidence?: SessionHistoryBlock['toolEvidence']) => {
    if (messages.length) blocks.push({ entry, messages, ...(toolEvidence?.length ? { toolEvidence } : {}) })
  }
  // Provider-native reasoning is not replayed as assistant text, but some
  // thinking models require it alongside the matching tool calls or reply.
  const attachProviderReasoning = (messages: ChatMessage[], stepReplay?: ProviderReplayState): ChatMessage[] => {
    const replay = stepReplay ?? pendingProviderReplay
    if (pendingProviderReasoning.length === 0 && !replay) return messages
    const index = messages.findIndex(message => message.role === 'assistant')
    if (index < 0) return messages
    const assistant = messages[index]!
    if (assistant.role !== 'assistant') return messages
    const reasoning = [assistant.reasoning_content, ...pendingProviderReasoning]
      .filter((value): value is string => Boolean(value))
      .join('\n')
    messages[index] = {
      ...assistant,
      ...(reasoning ? { reasoning_content: reasoning } : {}),
      ...(replay ? { providerReplay: replay } : {}),
    }
    pendingProviderReasoning = []
    pendingProviderReplay = undefined
    return messages
  }
  for (let index = 0; index < entries.length; index++) {
    const record = entries[index]!
    const data = record.entry
    if (data.kind === 'message') {
      const text = textById.get(record.id)
      if (text === undefined) throw new Error(`Session message has no projected text: ${record.id}`)
      if (text.trim() || data.attachments?.length) {
        const messages: ChatMessage[] = data.role === 'user'
          ? [attachmentMessage(text, data.attachments)]
          : [{ role: data.role, content: text }]
        if (data.role === 'assistant') attachProviderReasoning(messages, data.providerReplay)
        else {
          pendingProviderReasoning = []
          pendingProviderReplay = undefined
        }
        add(record, messages)
      }
    } else if (data.kind === 'reasoning') {
      if (data.source === 'provider-native') {
        if (data.content.trim()) pendingProviderReasoning.push(data.content)
        if (data.providerReplay) pendingProviderReplay = data.providerReplay
      }
      if (data.replay === 'assistant-content' && data.content.trim()) {
        const dialect = data.dialect && (/^[A-Za-z][A-Za-z0-9_.-]*$/.test(data.dialect) ? data.dialect : 'reasoning')
        add(record, [{ role: 'assistant', content: dialect ? `<${dialect}>${data.content}</${dialect}>` : data.content }])
      }
    } else if (data.kind === 'tool-invocation') {
      const group: Array<{ record: AgentTranscriptEntry; call: Invocation; result?: Result }> = []
      do {
        const item = entries[index]!
        const call = item.entry as Invocation
        group.push({ record: item, call, result: results.get(call.invocationId) })
        consumed.add(call.invocationId)
        index++
      } while (index < entries.length && entries[index]!.entry.kind === 'tool-invocation'
        && entries[index]!.runId === record.runId)
      index--
      const messages: ChatMessage[] = []
      const toolEvidence: NonNullable<SessionHistoryBlock['toolEvidence']> = []
      const native = group.filter(item =>
        item.call.transport === 'native-function' && item.call.providerItemId && item.result)
      if (native.length) {
        const calls = native.map(({ call, record }) => {
          // Provider IDs may be reused in later runs; keep each replayed pair unambiguous.
          const id = nativeIds.has(call.providerItemId!) ? record.id : call.providerItemId!
          nativeIds.add(id)
          return {
            id, type: 'function' as const,
            function: { name: call.exposedName, arguments: JSON.stringify(replayToolArguments(call)) },
          }
        })
        native.forEach(({ call, result }, position) => toolEvidence.push({ callId: calls[position]!.id, name: call.exposedName, input: call.arguments ?? {}, status: result!.status }))
        messages.push({ role: 'assistant', tool_calls: calls })
        native.forEach(({ result }, position) => messages.push({
          role: 'tool', tool_call_id: calls[position]!.id, content: renderToolResult(result!),
        }))
      }
      const content = group.filter(item => item.call.transport === 'content' && item.result)
      if (content.length) {
        messages.push({
          role: 'assistant',
          content: content.map(({ call }) =>
            `<loom_tool name="${escapeAttribute(call.exposedName)}"><metadata>${JSON.stringify(replayToolArguments(call))}</metadata><content>${call.rawInput ?? ''}</content></loom_tool>`,
          ).join('\n'),
        })
        content.forEach(({ call, result }) => messages.push({
          role: 'user',
          content: renderLoomContentToolResult({
            invocationId: call.invocationId, name: call.exposedName,
            status: result!.status === 'completed' ? 'completed' : 'failed',
            content: renderToolResult(result!),
          }),
        }))
      }
      for (const item of group) {
        const { call, result } = item
        if (native.includes(item) || content.includes(item)) continue
        messages.push({
          role: 'assistant',
          content: `[Recorded tool invocation: ${call.exposedName}; ${result ? `status: ${result.status}` : 'result not recorded; execution outcome unknown; do not assume it is safe to repeat'}]\n`
            + `${JSON.stringify(call.arguments ?? {})}\n${call.rawInput ?? ''}`
            + (result ? `\n${renderToolResult(result)}` : ''),
        })
      }
      const groupReplay = group.find(item => item.call.providerReplay)?.call.providerReplay
      const stepReplay = groupReplay && native.length
        ? remapReplayToolCallIds(groupReplay, native.map(({ call }, position) => [call.providerItemId!, messages[0]?.role === 'assistant' ? messages[0].tool_calls?.[position]?.id : undefined] as const))
        : groupReplay
      add(record, attachProviderReasoning(messages, stepReplay), toolEvidence)
    } else if (data.kind === 'tool-result' && !consumed.has(data.invocationId)) {
      add(record, [{
        role: 'assistant',
        content: `[Recorded tool result: ${data.toolId}; status: ${data.status}; invocation not in supplied history]\n${renderToolResult(data)}`,
      }])
    } else if (data.kind === 'timeline-notice' && data.message.trim()) {
      add(record, [{
        role: 'system',
        content: `[Timeline notice] ${data.message}`,
      }])
    }
  }
  return blocks
}

export async function readSessionHistory(
  store: AgentStore, agentSessionId: string,
  acceptsSummary: (entry: AgentTranscriptEntry) => boolean | Promise<boolean> = () => true,
) {
  const page = await store.getEntryPage({ agentSessionId, limit: 100 })
  const pages = [page.entries]
  let cursor = page.nextCursor
  let summary: AgentTranscriptEntry | undefined
  const chooseSummary = async (entries: AgentTranscriptEntry[]) => {
    for (const entry of [...entries].reverse()) {
      if (entry.entry.kind === 'work-summary' && await acceptsSummary(entry)) return entry
    }
  }
  summary = await chooseSummary(page.entries)
  // Page size is not retention. Only a committed handoff can retire a work segment.
  while (cursor && (!summary || pages.at(-1)![0]!.sequence > summaryRetiredThrough(summary))) {
    const older = await store.getEntryPage({ agentSessionId, cursor, limit: 100 })
    pages.push(older.entries)
    summary ??= await chooseSummary(older.entries)
    cursor = older.nextCursor
  }
  const entries = pages.reverse().flat()
  if (summary) {
    return { ...page, entries: [summary, ...entries.filter(entry =>
      entry.entry.kind !== 'work-summary' && entry.sequence > summaryRetiredThrough(summary!))], nextCursor: cursor }
  }
  return { ...page, entries: entries.filter(entry => entry.entry.kind !== 'work-summary'), nextCursor: cursor }
}

export function summaryRetiredThrough(summary: AgentTranscriptEntry): number {
  return summary.entry.kind === 'work-summary'
    ? summary.entry.boundary.retiredThroughSequence : 0
}

function remapReplayToolCallIds(
  replay: ProviderReplayState,
  pairs: Array<readonly [string, string | undefined]>,
): ProviderReplayState {
  const renamed = new Map(pairs.filter((pair): pair is [string, string] => Boolean(pair[1]) && pair[0] !== pair[1]))
  if (renamed.size === 0 || !Array.isArray(replay.content)) return replay
  return {
    ...replay,
    content: replay.content.map(part => {
      if (!part || typeof part !== 'object' || Array.isArray(part) || part.type !== 'tool-call' || typeof part.toolCallId !== 'string') {
        return part
      }
      const nextId = renamed.get(part.toolCallId)
      return nextId ? { ...part, toolCallId: nextId } : part
    }),
  }
}

function replayToolArguments(call: Invocation): Record<string, import('@loom-studio/shared').JsonValue> {
  const base = call.arguments ?? {}
  if (call.intent && !('intent' in base)) {
    return { intent: call.intent, ...base }
  }
  return base
}

function escapeAttribute(value: string): string {
  return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
}
