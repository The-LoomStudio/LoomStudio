import { t as translate } from '../../../shared/i18n/index.js'
import { buildRenderItems } from '../../sessions/model/transcript-render-items.js'
import type { AgentTranscriptEntry, NarrativeNode } from '../../../entities/index.js'
import type { ActiveAgentRun } from './agent-run-observer.js'
import type { NarrativeSessionExecution } from './narrative-execution-view.js'

export type TimelineSessionCommunication = {
  id: string
  anchorNodeId?: string
  execution: NarrativeSessionExecution
  discussions: NarrativeSessionExecution[]
}

export type TimelineSessionRound = {
  id: string
  number: number
  candidateId?: string
  inputNode?: NarrativeNode
  nodes: NarrativeNode[]
  execution: NarrativeSessionExecution
  discussions: NarrativeSessionExecution[]
  communications: TimelineSessionCommunication[]
}

/** Reading order comes from adopted prose; work keeps its canonical position inside each round. */
export function projectTimelineRounds(entries: AgentTranscriptEntry[], nodes: NarrativeNode[], preset: string, activeRun?: ActiveAgentRun): TimelineSessionRound[] {
  const toolItems = new Map(buildRenderItems(entries, activeRun).flatMap(item => item.kind === 'tool-group' ? item.tools.map(tool => [tool.id, tool] as const) : []))
  const byEntry = new Map(entries.map(entry => [entry.id, entry]))
  const byNodeEntry = new Map(nodes.flatMap(node => node.entryId ? [[node.entryId, node] as const] : []))
  const continued = new Set(entries.flatMap(item => item.entry.kind === 'message' && item.entry.continuesEntryId !== undefined ? [item.entry.continuesEntryId] : []))
  const results = new Map(entries.flatMap(item => item.entry.kind === 'tool-result' ? [[item.entry.invocationId, item.entry] as const] : []))
  const originalEntry = (node: NarrativeNode) => (node.source?.agentMessageId ? byEntry.get(node.source.agentMessageId) : undefined)
    ?? (node.entryId ? byEntry.get(node.entryId) : undefined)
  const makeExecution = (id: string): NarrativeSessionExecution => ({ id, preset, state: 'completed', steps: [] })
  const rounds: TimelineSessionRound[] = []
  const nodeRounds = new Map<string, TimelineSessionRound>()
  let current: TimelineSessionRound | undefined
  let displayNumber = 0
  for (const node of nodes) {
    const record = originalEntry(node)
    const key = record?.roundId
    if (!current || node.kind === 'user-input') {
      if (node.kind === 'user-input') displayNumber++
      const id = key ?? node.id
      current = { id, number: displayNumber, nodes: [],
        execution: makeExecution(`${id}:writing`), discussions: [], communications: [] }
      rounds.push(current)
    }
    current.nodes.push(node)
    if (node.kind === 'user-input') current.inputNode = node
    nodeRounds.set(node.id, current)
  }
  const originNodes = new Map<string, NarrativeNode>()
  for (const node of nodes) {
    const original = originalEntry(node)
    if (original) originNodes.set(original.id, node)
  }
  const rendered = new Set<string>()
  const executionsByExchange = new Map<string, NarrativeSessionExecution>()
  const timingOwners = new Map<string, Set<NarrativeSessionExecution>>()
  const settledInputs = new Set(entries.flatMap(item => item.entry.kind === 'interjection-applied' || item.entry.kind === 'interjection-discarded' ? [item.entry.requestId] : []))
  const latestPendingId = entries.findLast(item => item.entry.kind === 'user-interjection' && !item.entry.withdrawn && !settledInputs.has(item.entry.requestId))?.id
  const latestUserEntryId = latestPendingId ?? entries.findLast(item => item.entry.kind === 'message' && item.entry.role === 'user')?.id
  const latestNodes = new Map<TimelineSessionRound, string>()
  // Each communication segment belongs to the prose visible when its entries occurred.
  const discussionAnchors = new Map<NarrativeSessionExecution, string | undefined>()
  const replyAnchors = new Map<string, string | undefined>()
  const workAnchors = new Map<string, string>()
  current = undefined
  const preparation = (): TimelineSessionRound => {
    let round = rounds.find(item => item.id === 'preparation')
    if (!round) {
      round = { id: 'preparation', number: 0, nodes: [], execution: makeExecution('preparation:writing'), discussions: [], communications: [] }
      rounds.unshift(round)
    }
    return round
  }
  for (const item of entries) {
    if (continued.has(item.id)) continue
    const data = item.entry
    const node = originNodes.get(item.id) ?? byNodeEntry.get(item.id)
    if (node) {
      if (rendered.has(node.id)) continue
      const owner = nodeRounds.get(node.id)!
      // Historical edits update prose in place without moving the execution cursor backwards.
      if (current && rounds.indexOf(owner) < rounds.indexOf(current)) {
        if (node.kind === 'narrative') owner.execution.steps.push({ id: node.id, presentationKey: item.presentationId ?? item.id, kind: 'narrative', title: translate('narrative.timeline.body'), content: node.body.raw, state: 'completed' })
        rendered.add(node.id)
        continue
      }
      current = owner
      latestNodes.set(current, node.id)
      if (item.candidateId) current.candidateId = item.candidateId
      if (node.kind === 'narrative') {
        current.execution.steps.push({ id: node.id, presentationKey: item.presentationId ?? item.id, kind: 'narrative', title: translate('narrative.timeline.body'), content: node.body.raw, state: 'completed' })
      }
      rendered.add(node.id)
      continue
    }
    const position = item.timelinePosition
    if (!position) continue
    current = position.anchorNodeId ? nodeRounds.get(position.anchorNodeId) : preparation()
    // An anchor outside the loaded narrative page is not the current page's work.
    if (!current) continue
    if (position.anchorNodeId) latestNodes.set(current, position.anchorNodeId)
    else latestNodes.delete(current)
    if (data.kind === 'message' && data.purpose === 'narrative' && data.state !== 'partial') continue
    if (item.candidateId) current.candidateId = item.candidateId
    const runKey = item.runId ?? current.execution.id
    let execution = position?.exchangeId ? executionsByExchange.get(position.exchangeId) : current.execution
    if (data.kind === 'user-interjection') {
      if (data.withdrawn) continue;
      if (!entries.some(entry => entry.entry.kind === 'interjection-applied' && entry.entry.requestId === data.requestId)) {
        const pending = { ...makeExecution(item.id), inputEntryId: item.id, retryable: item.id === latestUserEntryId, input: data.content, inputAttachments: data.attachments, interjectionStatus: entries.some(entry => entry.entry.kind === 'interjection-discarded' && entry.entry.requestId === data.requestId) ? 'discarded' as const : 'pending' as const }
        current.discussions.push(pending)
        discussionAnchors.set(pending, latestNodes.get(current))
      }
      continue
    }
    if (data.kind === 'message' && data.role === 'user') {
      execution = { ...makeExecution(data.interjectionRequestId ? entries.find(entry => entry.entry.kind === 'user-interjection' && entry.entry.requestId === data.interjectionRequestId)?.id ?? runKey : runKey), input: data.content, inputAttachments: data.attachments, inputEntryId: item.id, retryable: item.id === latestUserEntryId }
      current.discussions.push(execution)
      discussionAnchors.set(execution, latestNodes.get(current))
      executionsByExchange.set(item.id, execution)
    }
    if (!execution) {
      // A paged transcript may omit the input; its authoritative exchange must
      // still not be merged into the preceding run's main execution.
      if (position?.exchangeId) {
        execution = makeExecution(position.exchangeId)
        current.discussions.push(execution)
        discussionAnchors.set(execution, latestNodes.get(current))
        executionsByExchange.set(position.exchangeId, execution)
      } else execution = current.execution
    }
    if (execution !== current.execution && discussionAnchors.get(execution) !== latestNodes.get(current)
      && (data.kind === 'reasoning' || data.kind === 'tool-invocation' || data.kind === 'tool-input'
        || data.kind === 'message' && data.role === 'assistant')) {
      execution.state = 'completed'
      execution = makeExecution(`${runKey}:after:${latestNodes.get(current)}`)
      current.discussions.push(execution)
      discussionAnchors.set(execution, latestNodes.get(current))
      if (position?.exchangeId) executionsByExchange.set(position.exchangeId, execution)
    }
    const anchor = latestNodes.get(current)
    if (execution === current.execution && anchor && current.nodes.some(node => node.id === anchor && node.kind === 'narrative')) {
      workAnchors.set(item.presentationId ?? item.id, anchor)
    }
    execution.order ??= item.streamAfterSequence ?? item.sequence
    if (item.runId) {
      execution.runId = item.runId
      const owners = timingOwners.get(item.runId) ?? new Set<NarrativeSessionExecution>()
      owners.add(execution)
      timingOwners.set(item.runId, owners)
    }
    if (data.kind === 'run-state') {
      const checkpoint = data.recovery
      if (data.state === 'failed') (execution.failures ??= []).push({ id: item.id, message: data.reason ?? translate('narrative.timeline.incompleteOutput') })
      execution.resumable = (data.state === 'suspended' || data.state === 'failed') && !!checkpoint
      execution.state = data.state === 'running' || data.state === 'created' ? 'running'
        : execution.resumable ? 'paused' : data.state === 'failed' ? 'failed'
        : data.state === 'aborted' || data.state === 'discarded' ? 'cancelled' : 'completed'
      if (data.reason !== undefined && data.reason !== 'user-pause') execution.error = data.reason
    }
    if (activeRun && activeRun.runId === item.runId) {
      execution.state = activeRun.status === 'running' ? 'running' : activeRun.status === 'suspended' ? 'paused' : activeRun.status
      execution.resumable = activeRun.status === 'suspended'
      execution.error = activeRun.error ?? execution.error
    }
    if (data.kind === 'reasoning' && data.visibility !== 'hidden' && data.content) execution.steps.push({
      id: item.presentationId ?? item.id, kind: 'thinking', title: translate('narrative.timeline.reasoning'), content: data.content,
      state: item.id.startsWith('streaming-') && data.state !== 'completed' && activeRun?.runId === item.runId && activeRun?.status === 'running' ? 'running' : 'completed',
    })
    if (data.kind === 'tool-invocation' || data.kind === 'tool-input') {
      const result = data.kind === 'tool-invocation' ? results.get(data.invocationId) : undefined
      const live = activeRun && activeRun.runId === item.runId && activeRun.status === 'running'
      execution.steps.push({ id: item.presentationId ?? item.id, kind: 'tool', tool: toolItems.get(item.presentationId ?? item.id) ?? toolItems.get(item.id), title: data.exposedName ?? (data.kind === 'tool-invocation' ? data.toolId : translate('narrative.timeline.tool')),
        content: [data.rawInput ?? (data.kind === 'tool-invocation' ? JSON.stringify(data.arguments, null, 2) : undefined), result ? [result.status === 'completed' ? translate('narrative.timeline.completed') : result.status === 'aborted' ? translate('narrative.timeline.interrupted') : translate('narrative.timeline.executionFailed'), result.error?.message ?? JSON.stringify(result.content, null, 2)].join('\n') : undefined].filter(Boolean).join('\n\n'),
        state: live && (data.kind === 'tool-input' || !result) ? 'running' : 'completed' })
    }
    if (data.kind === 'message' && data.role === 'assistant' && data.content) {
      const streaming = item.id.startsWith('streaming-') || data.state === 'partial'
      const narrative = data.purpose === 'narrative'
      const output = narrative ? current.execution : execution
      if (narrative && activeRun && activeRun.runId === item.runId) output.state = activeRun.status === 'running' ? 'running' : activeRun.status === 'suspended' ? 'paused' : 'completed'
      output.steps.push({ id: item.id, presentationKey: item.presentationId ?? item.id, kind: narrative ? 'narrative' : 'reply', role: 'assistant', title: narrative ? translate('narrative.timeline.body') : translate('narrative.timeline.agentReply'),
        content: data.content, state: streaming && activeRun?.runId === item.runId && (activeRun?.status === 'running' || activeRun?.status === 'suspended') ? 'running' : 'completed' })
      if (!narrative) replyAnchors.set(item.id, latestNodes.get(current))
    }
  }
  for (const round of rounds) {
    for (const node of round.nodes) if (node.kind === 'narrative' && !rendered.has(node.id)) {
      const origin = originalEntry(node)
      round.execution.steps.push({ id: node.id, presentationKey: origin?.presentationId ?? origin?.id ?? node.id, kind: 'narrative', title: translate('narrative.timeline.body'), content: node.body.raw, state: 'completed' })
    }
  }
  // Sum separate attempts so time spent paused between resumes is not counted as work.
  const timings = new Map<string, { start: number; end: number }>()
  for (const entry of entries) {
    if (!entry.runId) continue
    if (entry.entry.kind === 'run-state' && entry.entry.reason?.startsWith('Execution transferred to ')) continue
    const time = Date.parse(entry.createdAt)
    if (!Number.isFinite(time)) continue
    const timing = timings.get(entry.runId)
    if (timing) { timing.start = Math.min(timing.start, time); timing.end = Math.max(timing.end, time) }
    else timings.set(entry.runId, { start: time, end: time })
  }
  for (const [runId, owners] of timingOwners) {
    const timing = timings.get(runId)
    if (!timing) continue
    for (const execution of owners) {
      if (activeRun?.runId === runId && activeRun.status === 'running') execution.runningSince = timing.start
      else execution.durationMs = (execution.durationMs ?? 0) + Math.max(0, timing.end - timing.start)
    }
  }
  for (const round of rounds) {
    const groups = new Map<string | undefined, TimelineSessionCommunication>()
    const groupAt = (anchorNodeId: string | undefined) => {
      let group = groups.get(anchorNodeId)
      if (!group) {
        group = { id: anchorNodeId ?? round.id, anchorNodeId,
          execution: { ...round.execution, steps: [] }, discussions: [] }
        groups.set(anchorNodeId, group)
      }
      return group
    }
    for (const node of round.nodes) groupAt(node.id)
    const hasNarrative = round.execution.steps.some(step => step.kind === 'narrative')
    const reply = round.execution.steps.find(step => step.kind === 'reply')
    const roundWorking = round.execution.state === 'running' || round.execution.state === 'paused'
    if (!hasNarrative && (reply || !roundWorking)) {
      // A reply-only or settled non-narrative run owns its work trace; clear round.execution so it never duplicates status.
      groupAt(reply ? replyAnchors.get(reply.id) : round.inputNode?.id).execution.steps.push(...round.execution.steps)
      round.execution = { ...round.execution, steps: [], state: 'completed', runningSince: undefined }
    } else if (!hasNarrative && roundWorking) {
      // Keep live work in round.execution (dynamic elapsed timer) until a reply-only outcome occurs,
      // and clear running state on empty communication placeholders to prevent duplicate activity rows.
      for (const group of groups.values()) {
        if (!group.execution.steps.length) {
          group.execution = { ...group.execution, state: 'completed', runningSince: undefined }
        }
      }
    } else {
      for (const step of round.execution.steps) {
        if (step.kind === 'reply') groupAt(replyAnchors.get(step.id)).execution.steps.push(step)
        else if (step.kind !== 'narrative' && workAnchors.has(step.id)) groupAt(workAnchors.get(step.id)).execution.steps.push(step)
      }
      round.execution = { ...round.execution, steps: round.execution.steps.filter(step =>
        step.kind === 'narrative' || step.kind !== 'reply' && !workAnchors.has(step.id)) }
    }
    for (const discussion of round.discussions) groupAt(discussionAnchors.get(discussion)).discussions.push(discussion)
    if (!round.nodes.length && !groups.size) groupAt(undefined)
    round.communications = [...groups.values()]
  }
  return rounds
}
