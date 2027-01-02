import { extractReferencedMacroNames, isRecord as isRecordObject, sameChatAttachments } from '@loom-studio/shared'
import { branchTranscriptEntries, pendingInterjections, withInterjectionLock } from '../agents/interjections.js'
import { validateMessageAttachments, mountMessageAttachments } from '../agents/message-attachments.js'
import { observationOrigin } from '../observability/origin.js'
import type { ObservationBuild } from '../observability/types.js'
import { createVariableRenderContext } from '../prompt/variables.js'
import { parseAgentApprovalPolicy } from '../agents/approval-policy.js'
import type { DocumentStore } from '@loom-studio/kernel/document-store'
import { countText } from '@loom-studio/shared/tokenizer'
import { estimateRequestTokens } from '@loom-studio/ai-gateway'
import { readLogFailure } from '@loom-studio/logging'
import {
  PromptResourceStoreError,
  type PromptResourceHeader,
  type PromptResourceMutation,
  type AgentSession,
  type NarrativeNode,
  type NarrativePage,
} from '../data/index.js'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import { readDocument, writeDocument } from '../foundation/document-store.js'
import { createAgentToolRegistry } from '../agents/tool-registry.js'
import { createAgentToolScope } from '../agents/agent-tool-scope.js'
import {
  compileAgentToolSet,
  createContentToolPromptRuntimeInputs,
  runNativeToolLoop,
  createNativeToolSpecs,
  type AgentRunProgress,
} from '../agents/tool-loop.js'
import { composeAgentTurnPrompt } from '../agents/agent-turn.js'
import { getSessionSummaryCoordinator, defaultSessionSummaryPolicy, planSessionSummary, summaryInstruction, type SummaryPlan } from '../agents/session-summary.js'
import { readSessionHistory } from '../agents/session-history.js'
import { projectTimelinePositions } from '../agents/timeline-position.js'
import { readAgentRunRecovery, readAgentRunState, readInterruptedAgentRuns, registerAgentExecutor } from '../agents/run-recovery.js'
import { readDiscussionRetry, restoreDiscussionRetryInTransaction } from '../agents/discussion-retry.js'
import { assertNonEmpty, assertProviderModelExists, resolveDefaultProviderModel } from '../agents/agent.js'
import { buildOpenAIChatPayload, type OpenAIChatPayload } from '../providers/provider-payload.js'
import { fromStoredResource, readMappedResource, toStoredResourceInput } from '../prompt/prompt-resource-mapper.js'
import { isPromptActivation, type ActivationFacts } from '../prompt/prompt-activation.js'
import { readTimelineRuntimeContext } from '../narrative/timeline-runtime-context.js'
import { createNarrativeSampler } from '../narrative/sampling.js'
import { readNarrativeContext } from '../narrative/context-provider.js'
import { readEffectiveTimelineMacroSelections } from '../prompt/timeline-preset-config.js'
import { isRecord, normalizeMacroSelections } from '@loom-studio/shared'
import { resolveEffectiveTextPipeline } from './transforms-runtime.js'
import { isExtensionResourceAvailable, readAvailableExtensionInstallations } from './extension-resource-access.js'
import { createEmptyPromptResourceContent, createPromptRuntimeMethods } from './prompt-runtime.js'
import { getApplicationStateSnapshot } from '../state/state.js'
import type {
  AgentPresetResult,
  AgentPresetSummary,
  CreateAgentPresetInput,
  UpdateAgentPresetInput,
  ListAgentPresetSummariesResult,
  AgentToolContent,
  AgentTranscriptPage,
  AppendAgentTranscriptEntriesInput,
  AppendAgentTranscriptEntriesResult,
  CardSourceContent,
  CreateAgentSessionInput,
  CreateAgentSessionResult,
  CompleteAgentSessionHandoffInput,
  CompleteAgentSessionHandoffResult,
  DeleteAgentSessionInput,
  DeleteAgentSessionResult,
  GetAgentSessionInput,
  GetAgentSessionResult,
  GetAgentTranscriptPageInput,
  InspectMacrosInput,
  InvokeAgentTurnInput,
  InvokeAgentTurnResult,
  ListAgentSessionsInput,
  ListAgentSessionsResult,
  ListAgentToolsResult,
  ListPresetToolMountsInput,
  ListPresetToolMountsResult,
  PreviewAgentTurnInput,
  PreviewAgentTurnResult,
  PromptResourceContent,
  ProviderMessage,
  ProviderProfileContent,
  ReplacePresetToolMountsInput,
  ReplacePresetToolMountsResult,
  RuntimeRequestContext,
  UpdateAgentSessionInput,
  UpdateAgentSessionResult,
  UpdateAgentToolInput,
  UpdateAgentToolResult,
} from '../types.js'
import {
  narrativeWriteContext,
  promptResourceWriteContext,
  requireAgents,
  requireDocumentParticipant,
  tombstoneExtensionStorageScope,
} from './context.js'
import { readAgentTurnVariables } from '../prompt/agent-turn-variables.js'
import { getAgentSessionExecutions, isAgentSessionExecuting } from '../agents/session-execution.js'
import { listAgentToolEntries, refreshAgentToolRegistry, toAgentToolContent, toAgentToolEntry } from '../agents/tool-catalog.js'
import { readTimelineExtensionParticipation } from '../extensions/timeline-participation.js'
import { hasPlayerProfile } from '../profiles/player-state.js'
import {
  assertNarrativeExecutionSource,
  beginNarrativeSwipeRun,
  captureNarrativeExecutionSource,
  finishNarrativeSwipeRun,
  projectSwipeSessionHistory,
  settleDiscardedNarrativeRuns,
  type SwipeExecution,
} from './swipe-runtime.js'
import { inspectApplicationMacros, inspectPreparedMacros, variableContextFromInspection } from './macros-runtime.js'

type AgentsRuntimeContext = Pick<ApplicationRuntimeContext,
  | 'extensionReadonlyFiles'
  | 'narrativeActivity'
  | 'workspaces'
  | 'agentCheckpoints'
  | 'agentTools'
  | 'agents'
  | 'createId'
  | 'dataEngine'
  | 'documents'
  | 'gateway'
  | 'observations'
  | 'logger'
  | 'runtimeLogger'
  | 'macroProviders'
  | 'promptProcessors'
  | 'stateContent'
  | 'narratives'
  | 'narrativeContext'
  | 'now'
  | 'promptResources'
  | 'providerAdapters'
  | 'mediaAssets'
  | 'states'
  | 'swipes'
  | 'onStateChanged'
>

export function createAgentsRuntimeMethods(ctx: AgentsRuntimeContext) {
  const summaries = getSessionSummaryCoordinator(ctx)
  const manualSummaryExecutions = new Map<string, Promise<void>>()
  return {
    reviseAgentInput: async (input: Parameters<import('../types.js').ApplicationRuntime['reviseAgentInput']>[0], request?: RuntimeRequestContext) => {
      const agents = requireAgents(ctx)
      const attachments = await validateMessageAttachments(ctx.mediaAssets, input.attachments)
      const deleting = !input.content.trim() && !attachments.length
      if ((await agents.getEntry(input.entryId))?.entry.kind === 'message') await summaries.wait(input.agentSessionId)
      return withInterjectionLock(agents, input.agentSessionId, async () => {
        const session = await agents.getSession(input.agentSessionId)
        if (!session) throw new Error('Session not found')
        const all = await agents.listEntries(session.id)
        const active = branchTranscriptEntries(all, session.headEntryId)
        const pending = pendingInterjections(all)
        const target = all.find(item => item.id === input.entryId)
        const latest = pending.at(-1) ?? active.findLast(item => item.entry.kind === 'message' && item.entry.role === 'user')
        const lastState = all.findLast(item => item.entry.kind === 'run-state')
        const justAbandoned = session.kind === 'timeline' && !pending.length && lastState?.entry.kind === 'run-state' && lastState.entry.state === 'discarded'
          && all.findLast(item => item.entry.kind === 'message' && item.entry.role === 'user')?.id === target?.id
        if (!target || latest?.id !== target.id && !justAbandoned || (target.entry.kind !== 'message' && target.entry.kind !== 'user-interjection')) throw new Error('只能编辑最新一条用户输入，请刷新后重试')
        const original = target.entry
        if (original.content !== input.expectedContent || !sameChatAttachments(original.attachments, input.expectedAttachments)) throw new Error('输入已被修改，请重新打开编辑')
        if (original.content === input.content && sameChatAttachments(original.attachments, attachments)) throw new Error('输入没有变化')
        if (original.kind === 'message' && (original.role !== 'user' || original.purpose === 'narrative')) throw new Error('请使用正文输入的编辑入口')
        const isPending = original.kind === 'user-interjection' && pending.some(item => item.id === target.id)
        if (original.kind === 'user-interjection' && !isPending) throw new Error('这条输入已经接入，请刷新后重试')
        const suspendedRuns: string[] = []
        if (!isPending) {
          const states = new Map<string, string>()
          for (const item of all) if (item.runId && item.entry.kind === 'run-state') {
            states.set(item.runId, item.entry.state)
            if (item.entry.sourceRunId) states.set(item.entry.sourceRunId, 'transferred')
          }
          if ([...states.values()].some(state => ['created', 'running'].includes(state))) throw new Error('请等待执行结束或暂停后再提交编辑')
          for (const [id, state] of states) if (state === 'suspended') suspendedRuns.push(id)
        }
        const retry = !isPending && session.kind === 'timeline'
          ? await readDiscussionRetry(ctx, { agentSessionId: session.id, input: input.content.trim() ? input.content : '删除输入', attachments, retry: { entryId: target.id } }, request, true) : undefined
        const result = await ctx.dataEngine.transact(narrativeWriteContext(request, 'application.reviseAgentInput'), async tx => {
          const store = agents.transaction(tx)
          const current = store.getSession(session.id)
          if (!current || current.entryCount !== session.entryCount || current.headEntryId !== session.headEntryId) throw new Error('会话已变化，请重新提交编辑')
          if (isPending) {
            return store.reviseInterjection({ entryId: target.id, expected: original,
              replacement: { ...original, content: deleting ? original.content : input.content, attachments: deleting ? original.attachments : attachments, withdrawn: deleting } })
          }
          if (retry) restoreDiscussionRetryInTransaction(ctx, retry, tx)
          else store.rewindStandalone({ agentSessionId: session.id, expectedHeadEntryId: session.headEntryId, headEntryId: target.parentEntryId })
          const receipt = original.kind === 'message' && original.interjectionRequestId
            ? all.find(item => item.entry.kind === 'user-interjection' && item.entry.requestId === original.interjectionRequestId) : undefined
          if (receipt?.entry.kind === 'user-interjection') store.reviseInterjection({ entryId: receipt.id, expected: receipt.entry, replacement: { ...receipt.entry, withdrawn: true } })
          if (retry) {
            const swipes = ctx.swipes.transaction(tx)
            const group = swipes.getLatest(retry.branch.id)
            if (group && !group.closed) swipes.save({ ...group, closed: true, generation: group.generation + 1,
              activeRunId: undefined, activeCandidateId: undefined,
              candidates: group.candidates.map(candidate => candidate.id === group.activeCandidateId ? { ...candidate, status: 'discarded' as const } : candidate),
            }, { expectedRevision: group.revision })
          }
          if (suspendedRuns.length) store.appendEntries({ agentSessionId: session.id, expectedEntryCount: session.entryCount,
            entries: suspendedRuns.map(runId => ({ runId, entry: { kind: 'run-state' as const, state: 'discarded' as const } })) })
          if (deleting) return target
          return store.appendEntries({ agentSessionId: session.id, expectedEntryCount: session.entryCount + suspendedRuns.length, entries: [{ entry: {
            ...(receipt?.entry.kind === 'user-interjection' ? receipt.entry : {}),
            kind: 'user-interjection', requestId: ctx.createId('edit'), content: input.content, attachments, mode: 'discussion', withdrawn: false,
            ...(retry ? { narrativeTarget: { timelineId: session.id, branchId: retry.branch.id } } : {}),
          } }] }).entries[0]!
        })
        return { entry: result.value, rerun: !isPending && !deleting }
      })
    },
    submitAgentInterjection: async (input: import('../types.js').SubmitAgentInterjectionInput, request?: RuntimeRequestContext) => {
      if (!/^[a-zA-Z0-9-]{1,128}$/.test(input.requestId)) throw new Error('Invalid interjection request ID')
      const attachments = await validateMessageAttachments(ctx.mediaAssets, input.attachments)
      if (!input.input.trim() && !attachments.length) throw new Error('User input cannot be empty')
      const agents = requireAgents(ctx)
      return withInterjectionLock(agents, input.agentSessionId, async () => {
        const session = await agents.getSession(input.agentSessionId)
        if (!session) throw new Error('Agent Session not found')
        if (session.timelineId && !input.narrativeTarget) {
          const timeline = await ctx.narratives!.getTimeline(session.timelineId)
          if (!timeline) throw new Error('Timeline no longer exists')
          input = { ...input, narrativeTarget: { timelineId: timeline.id, branchId: timeline.activeBranchId } }
        }
        if (input.mode === 'narrative' && (!input.narrativeTarget || session.kind !== 'timeline')) throw new Error('Narrative input requires a Timeline Session and branch')
        if (input.narrativeTarget) {
          const branch = await ctx.narratives?.getBranch(input.narrativeTarget.branchId)
          if (!branch || branch.timelineId !== session.timelineId || input.narrativeTarget.timelineId !== session.timelineId) throw new Error('Interjection target does not belong to the Session')
        }
        const entry = { kind: 'user-interjection' as const, requestId: input.requestId, content: input.input, mode: input.mode,
          ...(input.narrativeTarget ? { narrativeTarget: input.narrativeTarget } : {}), ...(attachments.length ? { attachments } : {}),
          ...(input.macroSelections ? { macroSelections: input.macroSelections } : {}), ...(input.activationFacts ? { activationFacts: input.activationFacts } : {}) }
        const history = await agents.listEntries(session.id)
        const existing = history.find(item => item.entry.kind === 'user-interjection' && item.entry.requestId === input.requestId)
        if (existing) {
          if (JSON.stringify(existing.entry) !== JSON.stringify(entry)) throw new Error('Interjection request ID was reused with different input')
          return { entry: existing, pending: pendingInterjections(history).some(item => item.id === existing.id) }
        }
        const result = await agents.appendEntries({ ...narrativeWriteContext(request, 'application.submitAgentInterjection'),
          agentSessionId: session.id, expectedEntryCount: session.entryCount, entries: [{ entry }] })
        return { entry: result.entries[0]!, pending: true }
      })
    },
    getAgentSessionMemory: async (input: { agentSessionId: string; branchId?: string }) => {
      const session = await requireAgents(ctx).getSession(input.agentSessionId)
      if (!session) throw new Error('Agent Session not found')
      if (input.branchId && !session.timelineId) throw new Error('A standalone Session has no Narrative branch')
      const page = session.timelineId && ctx.narratives
        ? await ctx.narratives.getPage({ timelineId: session.timelineId, branchId: input.branchId, limit: 1 }) : undefined
      const history = await readActiveSessionHistory(ctx, session, page)
      const summary = history.entries.find(entry => entry.entry.kind === 'work-summary') ?? null
      const boundary = summary?.entry.kind === 'work-summary' ? summary.entry.boundary : undefined
      const retiredThroughSequence = boundary?.retiredThroughSequence ?? 0
      const sourceThroughSequence = boundary?.sourceThroughSequence ?? 0
      const messages = await requireAgents(ctx).countSummaryMessages(session.id, retiredThroughSequence, sourceThroughSequence)
      return { session, policy: session.summaryPolicy ?? defaultSessionSummaryPolicy,
        status: summaries.status(session.id), summary,
        coverage: { retiredThroughSequence, sourceThroughSequence, messages } }
    },
    updateAgentSessionSummary: async (input: { agentSessionId: string; branchId?: string; expectedSummaryId: string; expectedEntryCount: number; content: string }, request?: RuntimeRequestContext) => {
      const agents = requireAgents(ctx)
      const executing = getAgentSessionExecutions(agents)
      if (executing.has(input.agentSessionId) || ['preparing', 'ready'].includes(summaries.status(input.agentSessionId).state))
        throw new Error('会话正在工作或总结，请完成或终止后再保存摘要。')
      executing.add(input.agentSessionId)
      try {
        const session = await agents.getSession(input.agentSessionId)
        if (!session) throw new Error('Agent Session not found')
        if (input.branchId && !session.timelineId) throw new Error('A standalone Session has no Narrative branch')
        if (!input.content.trim() || countText(input.content).estimatedTokens > (session.summaryPolicy ?? defaultSessionSummaryPolicy).maxTokens)
          throw new Error('摘要不能为空，且不能超过当前摘要 Token 上限。')
        const page = session.timelineId && ctx.narratives
          ? await ctx.narratives.getPage({ timelineId: session.timelineId, branchId: input.branchId, limit: 1 }) : undefined
        const history = await readActiveSessionHistory(ctx, session, page)
        const previous = history.entries.find(item => item.entry.kind === 'work-summary')
        if (!previous || previous.id !== input.expectedSummaryId || session.entryCount !== input.expectedEntryCount)
          throw new Error('会话或摘要已变化。草稿已保留，请复制修改并刷新后合并。')
        if (previous.entry.kind !== 'work-summary') throw new Error('Session summary unavailable')
        if (previous.entry.content === input.content) return
        const boundary = previous.entry.boundary
        request?.abortSignal?.throwIfAborted()
        await ctx.dataEngine.transact(narrativeWriteContext(request, 'application.updateAgentSessionSummary'), async tx => {
          if (page) {
            const branch = ctx.narratives!.transaction(tx).getBranch(page.branch.id)
            if (!branch || branch.headNodeId !== page.branch.headNodeId || branch.stateHeadRevisionId !== page.branch.stateHeadRevisionId || branch.workspaceHeadRevisionId !== page.branch.workspaceHeadRevisionId)
              throw new Error('剧情上下文已变化，请刷新后再保存摘要。')
          }
          agents.transaction(tx).appendEntries({ agentSessionId: session.id, expectedEntryCount: input.expectedEntryCount,
            entries: [{ entry: { kind: 'work-summary', content: input.content, boundary } }] })
        })
      } finally { executing.delete(input.agentSessionId) }
    },
    cancelAgentSessionSummary: (input: { agentSessionId: string }) => summaries.cancel(input.agentSessionId),
    listAgentSessionSummaryTasks: (input: { agentSessionId: string }) => requireAgents(ctx).listSummaryTasks(input.agentSessionId),
    getAgentSessionSummaryStatus: (input: { agentSessionId: string }) => summaries.status(input.agentSessionId),
    summarizeAgentSession: async (input: { agentSessionId: string; branchId?: string }, request?: RuntimeRequestContext) => {
      const agents = requireAgents(ctx)
      const executing = getAgentSessionExecutions(agents)
      if (executing.has(input.agentSessionId) || summaries.status(input.agentSessionId).state === 'preparing')
        throw new Error('Agent Session already has active work')
      executing.add(input.agentSessionId)
      const settled = Promise.withResolvers<void>()
      manualSummaryExecutions.set(input.agentSessionId, settled.promise)
      try {
        const session = await agents.getSession(input.agentSessionId)
        if (!session) throw new Error('Agent Session not found')
        if (input.branchId && !session.timelineId) throw new Error('A standalone Session has no Narrative branch')
        const target = session.timelineId ? { timelineId: session.timelineId, branchId: input.branchId } : undefined
        const page = target && ctx.narratives ? await ctx.narratives.getPage({ ...target, limit: 1 }) : undefined
        const history = await readActiveSessionHistory(ctx, session, page)
        const plan = await planSessionSummary(ctx, { session, entries: history.entries,
          branchId: page?.branch.id, force: true })
        if (!plan) return summaries.status(session.id)
        const snapshot = await prepareAgentTurn(ctx, { agentSessionId: session.id, input: summaryInstruction(plan), narrativeTarget: target },
          'runtime', request, undefined, plan.boundary.narrative)
        await summaries.start(plan, { messages: snapshot.agentStepMessages, model: snapshot.model!, entries: snapshot.agentPage.entries, entryCount: snapshot.session.entryCount }, request)
        return await summaries.adopt(session.id, request)
      } finally { executing.delete(input.agentSessionId); manualSummaryExecutions.delete(input.agentSessionId); settled.resolve() }
    },
    findAgentRunCheckpoint: (input: { agentSessionId: string; runId: string }) => requireAgents(ctx).findRunCheckpoint(input),
    inspectAgentRunState: async (input: { agentSessionId: string; runId: string }) => readAgentRunState(requireAgents(ctx), {
      ...input, adoptedBranchId: await activeTimelineBranch(ctx, input.agentSessionId),
    }),
    prepareAgentRunRecovery: async (input: { agentSessionId: string; runId?: string }) => {
      const recovery = await readAgentRunRecovery(requireAgents(ctx), input)
      const branchId = await activeTimelineBranch(ctx, input.agentSessionId)
      return branchId && recovery?.continuation.recovery.narrativeSource?.branchId !== branchId ? undefined : recovery
    },
    createAgentPreset: async (input: CreateAgentPresetInput, requestContext?: RuntimeRequestContext): Promise<AgentPresetResult> => {
      assertNonEmpty(input.name, 'name')
      if (input.model !== undefined) await assertProviderModelExists(ctx.documents, input.model)
      const content = createEmptyPromptResourceContent(ctx.createId, input.name, 'preset', ctx.now())
      content.model = input.model
      content.delivery = input.delivery ?? 'stream'
      content.historyPolicy = input.historyPolicy ?? 'persistent'
      content.approvalPolicy = parseAgentApprovalPolicy(input.approvalPolicy)
      const result = await ctx.dataEngine.transact({
        ...promptResourceWriteContext(requestContext),
        reason: 'application.createAgentPreset',
      }, async dataTx => {
        const resources = ctx.promptResources.transaction(dataTx)
        const resource = resources.createResource(toStoredResourceInput({ content }))
        for (const [orderIndex, definition] of ctx.agentTools.list().filter(tool => tool.id.startsWith('official/')).entries()) {
          resources.addPresetToolMount({
            presetResourceId: resource.id,
            toolId: definition.id,
            orderIndex,
            defaultEnabled: definition.id === 'official/declare_narrative',
            ...(definition.prompt?.activation ? { activation: structuredClone(definition.prompt.activation) } : {}),
            ...(definition.prompt?.provider ? { provider: { ...definition.prompt.provider } } : {}),
            ...(definition.input.kind !== 'structured' && definition.prompt?.content ? { content: { ...definition.prompt.content } } : {}),
          })
        }
        return fromStoredResource(resource)
      })
      return { agentPreset: result.value, mutation: { changesetId: result.commit.changesetId } }
    },

    getAgentPreset: async (input: { agentPresetId: string }) => ({
      agentPreset: await readPresetResource(ctx.promptResources, input.agentPresetId),
    }),

    listAgentPresets: async (input?: { limit?: number; cursor?: string }) => {
      const page = await ctx.promptResources.listResources({ ...input, resourceKind: 'preset' })
      return { agentPresets: page.resources.map(fromStoredResource), nextCursor: page.nextCursor }
    },

    listAgentPresetSummaries: async (input?: { limit?: number; cursor?: string }): Promise<ListAgentPresetSummariesResult> => {
      const page = await ctx.promptResources.listResourceHeaders({ ...input, resourceKind: 'preset' })
      if (page.resources.length === 0) {
        return { agentPresets: [], nextCursor: page.nextCursor }
      }
      const metadataById = await ctx.dataEngine.read(database => {
        const placeholders = page.resources.map(() => '?').join(', ')
        const rows = database.prepare(
          `SELECT id, metadata_json FROM prompt_resources WHERE id IN (${placeholders})`,
        ).all(...page.resources.map(header => header.id)) as Array<{ id: string; metadata_json: string }>
        return new Map(rows.map(row => [row.id, parsePresetHeaderMetadata(row.metadata_json)]))
      })
      return {
        agentPresets: page.resources.map(header => toAgentPresetSummary(header, metadataById.get(header.id) ?? {})),
        nextCursor: page.nextCursor,
      }
    },

    updateAgentPreset: async (input: UpdateAgentPresetInput, requestContext?: RuntimeRequestContext): Promise<AgentPresetResult> => {
      if (input.name !== undefined) assertNonEmpty(input.name, 'name')
      if (input.model !== undefined && input.model !== null) await assertProviderModelExists(ctx.documents, input.model)
      const current = await ctx.promptResources.getResource(input.agentPresetId)
      if (!current || current.resourceKind !== 'preset') throw new Error(`Agent Preset not found: ${input.agentPresetId}`)
      const metadata = { ...current.metadata }
      if (input.model === null) delete metadata.model
      else if (input.model !== undefined) metadata.model = input.model
      if (input.delivery !== undefined) metadata.delivery = input.delivery
      if (input.historyPolicy !== undefined) metadata.historyPolicy = input.historyPolicy
      if (input.approvalPolicy !== undefined) metadata.approvalPolicy = parseAgentApprovalPolicy(input.approvalPolicy)!
      if (input.useCardLore !== undefined) metadata.useCardLore = input.useCardLore
      if (input.useCardText !== undefined) metadata.useCardText = input.useCardText
      if (input.useGlobalLore !== undefined) metadata.useGlobalLore = input.useGlobalLore
      if (input.useGlobalText !== undefined) metadata.useGlobalText = input.useGlobalText
      if (input.textUses !== undefined) {
        if (!Array.isArray(input.textUses) || input.textUses.some(use =>
          typeof use.id !== 'string' || !use.id.trim()
          || !['rule', 'extractor'].includes(use.kind) || typeof use.enabled !== 'boolean'
          || 'reference' in use
          || (use.orderIndex !== undefined && (!Number.isSafeInteger(use.orderIndex) || use.orderIndex < 0)))
          || new Set(input.textUses.map(use => `${use.kind}:${use.id}`)).size !== input.textUses.length) {
          throw new Error('Invalid Preset text use configuration')
        }
        const previous = Array.isArray(metadata.textUses)
          ? metadata.textUses as NonNullable<PromptResourceContent['textUses']>
          : []
        metadata.textUses = input.textUses.map(use => {
          const reference = previous.find(item => item.kind === use.kind && item.id === use.id)?.reference
          return { id: use.id, kind: use.kind, enabled: use.enabled,
            ...(use.orderIndex !== undefined ? { orderIndex: use.orderIndex } : {}),
            ...(reference === undefined ? {} : { reference: structuredClone(reference) }),
          }
        })
      }
      const mutations: PromptResourceMutation[] = [{
        kind: 'resource.update',
        patch: { metadata, ...(input.name !== undefined ? { label: input.name.trim() } : {}) },
      }]
      if (input.name !== undefined) mutations.push({
        kind: 'node.update', nodeId: current.rootNode.id, patch: { label: input.name.trim() },
      })
      const result = await ctx.promptResources.mutateResource({
        ...promptResourceWriteContext(requestContext),
        reason: 'application.updateAgentPreset',
        resourceId: current.id,
        mutations,
      })
      return { agentPreset: fromStoredResource(result.resource), mutation: { changesetId: result.commit.changesetId } }
    },

    deleteAgentPreset: async (input: { agentPresetId: string }, requestContext?: RuntimeRequestContext) => {
      await readPresetResource(ctx.promptResources, input.agentPresetId)
      return createPromptRuntimeMethods(ctx).deletePromptResource({ resourceId: input.agentPresetId }, requestContext)
    },

    createAgentSession: async (input: CreateAgentSessionInput, requestContext?: RuntimeRequestContext): Promise<CreateAgentSessionResult> => {
      await readPresetResource(ctx.promptResources, input.agentPresetId)
      const result = await requireAgents(ctx).createSession({
        ...narrativeWriteContext(requestContext, 'application.createAgentSession'),
        agentPresetId: input.agentPresetId,
        timelineId: input.timelineId,
        title: input.title,
      })
      return { session: result.session, mutation: { changesetId: result.commit.changesetId } }
    },

    listAgentSessions: async (input?: ListAgentSessionsInput): Promise<ListAgentSessionsResult> => {
      const page = await requireAgents(ctx).listSessions(input)
      return { sessions: page.sessions, nextCursor: page.nextCursor }
    },

    listAgentRunStates: () => requireAgents(ctx).listRunStates(),

    getAgentSession: async (input: GetAgentSessionInput): Promise<GetAgentSessionResult> => {
      const session = await requireAgents(ctx).getSession(input.agentSessionId)
      if (!session) throw new Error(`Agent session not found: ${input.agentSessionId}`)
      return { session }
    },

    getAgentTranscriptPage: async (input: GetAgentTranscriptPageInput): Promise<AgentTranscriptPage> => {
      const page = await requireAgents(ctx).getEntryPage(input)
      if (page.session.kind === 'timeline') {
        const history = branchTranscriptEntries(await requireAgents(ctx).listEntries(input.agentSessionId), page.session.headEntryId)
        const positions = new Map(projectTimelinePositions(history, await ctx.narratives!.listNodes(page.session.id)).map(entry => [entry.id, entry.timelinePosition]))
        return { ...page, entries: page.entries.map(entry => ({ ...entry, timelinePosition: positions.get(entry.id) })) }
      }
      return input.selectedCandidates
        ? { ...page, entries: await projectSwipeSessionHistory(ctx, input.agentSessionId, page.entries, true) }
        : page
    },

    appendAgentTranscriptEntries: async (input: AppendAgentTranscriptEntriesInput, requestContext?: RuntimeRequestContext): Promise<AppendAgentTranscriptEntriesResult> => {
      const result = await requireAgents(ctx).appendEntries({
        ...narrativeWriteContext(requestContext, 'application.appendAgentTranscriptEntries'),
        ...input,
      })
      await settleDiscardedNarrativeRuns(ctx, input.agentSessionId, result.entries.flatMap(item =>
        item.runId && item.entry.kind === 'run-state' && item.entry.state === 'discarded' ? [item.runId] : []), requestContext)
      return {
        session: result.session,
        entries: result.entries,
        mutation: { changesetId: result.commit.changesetId },
      }
    },

    completeAgentSessionHandoff: async (input: CompleteAgentSessionHandoffInput, requestContext?: RuntimeRequestContext): Promise<CompleteAgentSessionHandoffResult> => {
      const agents = requireAgents(ctx)
      const session = await agents.getSession(input.agentSessionId)
      if (!session) throw new Error(`Agent session not found: ${input.agentSessionId}`)
      if (countText(input.summary).estimatedTokens > (session.summaryPolicy ?? defaultSessionSummaryPolicy).maxTokens)
        throw new Error('Session summary exceeds its Token limit')
      if (input.branchId && !session.timelineId) throw new Error('A standalone Session has no Narrative branch')
      if (session.timelineId && !ctx.narratives) throw new Error('Narrative Store is not configured')
      const page = session.timelineId
        ? await ctx.narratives!.getPage({ timelineId: session.timelineId, branchId: input.branchId, limit: 1 })
        : undefined
      const sourceThrough = session.headEntryId ? (await agents.getEntry(session.headEntryId))!.sequence : 0
      const boundary = input.boundary ?? {
        sourceThroughSequence: sourceThrough,
        retiredThroughSequence: sourceThrough,
        ...(page ? { narrative: {
          timelineId: page.timeline.id, branchId: page.branch.id, nodeId: page.branch.headNodeId ?? null,
          stateRevisionId: page.branch.stateHeadRevisionId, workspaceRevisionId: page.branch.workspaceHeadRevisionId,
        } } : {}),
      }
      if (boundary.narrative) {
        if (!page || boundary.narrative.timelineId !== page.timeline.id || boundary.narrative.branchId !== page.branch.id)
          throw new Error('Session summary source does not match the target branch')
        if (boundary.narrative.nodeId !== null) await ctx.narratives!.getPage({
          timelineId: page.timeline.id, branchId: page.branch.id, cursor: boundary.narrative.nodeId, limit: 1,
        })
        else if (page.branch.headNodeId) throw new Error('Empty summary source no longer matches the branch')
      } else if (page) {
        throw new Error('A Timeline Session summary requires its Narrative source')
      }
      requestContext?.abortSignal?.throwIfAborted()
      const committed = await ctx.dataEngine.transact(
        narrativeWriteContext(requestContext, 'application.completeAgentSessionHandoff'), async tx => {
          if (page) {
            const branch = ctx.narratives!.transaction(tx).getBranch(page.branch.id)
            if (!branch || branch.headNodeId !== page.branch.headNodeId)
              throw new Error('Session summary Narrative source changed before adoption')
          }
          return agents.transaction(tx).appendEntries({
            agentSessionId: session.id,
            expectedEntryCount: input.expectedEntryCount,
            entries: [{ entry: { kind: 'work-summary', content: input.summary, boundary } }],
          })
        },
      )
      const result = { ...committed.value, commit: committed.commit }
      ctx.runtimeLogger?.child('memory').info('Session memory handoff committed', {
        event: 'memory.handoff.committed',
        correlationId: requestContext?.correlationId,
        callId: requestContext?.callId,
        parentCallId: requestContext?.parentCallId,
        data: {
          segmentBoundary: true,
          sessionId: session.id,
          summaryEntryId: result.entries[0]!.id,
          sourceThroughSequence: boundary.sourceThroughSequence,
          retiredThroughSequence: boundary.retiredThroughSequence,
          ...(boundary.narrative ? {
            timelineId: boundary.narrative.timelineId,
            branchId: boundary.narrative.branchId,
            nodeId: boundary.narrative.nodeId,
          } : {}),
        },
      })
      let memoryNotification: CompleteAgentSessionHandoffResult['memoryNotification'] = { status: 'not-configured' }
      if (page) {
        try {
          const status = await ctx.narrativeContext.notifySessionHandoff({
            timelineId: page.timeline.id, branchId: page.branch.id,
            cardId: page.timeline.createdFrom?.cardId,
            agentSessionId: session.id, summaryEntryId: result.entries[0]!.id,
            rawHeadNodeId: page.branch.headNodeId ?? null,
          })
          memoryNotification = { status }
        } catch (error) {
          // The summary is committed. Report the separate source failure without pretending rollback.
          memoryNotification = { status: 'failed', error: error instanceof Error ? error.message : String(error) }
        }
      }
      return {
        session: result.session, entries: result.entries,
        mutation: { changesetId: result.commit.changesetId },
        memoryNotification,
      }
    },

    deleteAgentSession: async (input: DeleteAgentSessionInput, requestContext?: RuntimeRequestContext): Promise<DeleteAgentSessionResult> => {
      const agents = requireAgents(ctx)
      const deleting = await agents.getSession(input.agentSessionId)
      if (deleting?.kind === 'timeline') throw new Error('Delete a Timeline Session through its story')
      const documentParticipant = requireDocumentParticipant(ctx)
      const result = await ctx.dataEngine.transact(
        narrativeWriteContext(requestContext, 'application.deleteAgentSession'),
        async dataTx => documentParticipant.participateTransaction(dataTx, async documents => {
          const session = agents.transaction(dataTx).deleteSession(input)
          await tombstoneExtensionStorageScope(documents, {
            kind: 'agent-session',
            agentSessionId: input.agentSessionId,
          })
          return session
        }, { allowEmpty: true }),
      )
      summaries.forget(input.agentSessionId)
      return { deleted: true as const, mutation: { changesetId: result.commit.changesetId } }
    },

    updateAgentSession: async (input: UpdateAgentSessionInput, requestContext?: RuntimeRequestContext): Promise<UpdateAgentSessionResult> => {
      if ((input.agentPresetId !== undefined || input.narrativeMode !== undefined) && isAgentSessionExecuting(requireAgents(ctx), input.agentSessionId))
        throw new Error('Wait for the active Agent turn before changing its configuration')
      if (input.agentPresetId !== undefined) await readPresetResource(ctx.promptResources, input.agentPresetId)
      const result = await requireAgents(ctx).updateSession({
        ...narrativeWriteContext(requestContext, 'application.updateAgentSession'),
        ...input,
      })
      if (input.summaryPolicy?.enabled === false) await summaries.cancel(input.agentSessionId)
      return { session: result.session, mutation: { changesetId: result.commit.changesetId } }
    },

    previewAgentTurn: async (input: PreviewAgentTurnInput, requestContext?: RuntimeRequestContext): Promise<PreviewAgentTurnResult> => {
      const prepared = await prepareAgentTurn(ctx, input, 'preview', requestContext)
      return {
        buildId: prepared.buildId,
        runId: prepared.runId,
        tokenEstimate: estimateRequestTokens({
          messages: prepared.agentStepMessages,
          tools: createNativeToolSpecs(prepared.compiledToolSet),
        }, { multiplier: prepared.tokenMultiplier }),
        messages: prepared.agentStepMessages,
        projection: prepared.prompt.projection,
        promptBuildTrace: prepared.prompt.promptBuildTrace,
        toolExposures: prepared.compiledToolSet.tools.map(
          (tool) => tool.exposure,
        ),
        toolPromptBuildTrace: prepared.compiledToolSet.trace,
        providerPayloadPreview: await buildProviderPayloadPreview({
          documents: ctx.documents,
          messages: prepared.agentStepMessages,
          model: prepared.model,
        }),
        macroInspection: prepared.macroInspection,
        ...(input.includeDebugTrace ? { debugObservation: prepared.debugObservation } : {}),
        effectivePreset: {
          id: prepared.preset.id,
          label: prepared.preset.rootNode.label,
          ...(prepared.model ? { model: prepared.model } : {}),
        },
      }
    },

    invokeAgentTurn: async (input: InvokeAgentTurnInput, requestContext?: RuntimeRequestContext): Promise<InvokeAgentTurnResult> => {
      const ownerController = new AbortController()
      requestContext = {
        ...requestContext,
        abortSignal: requestContext?.abortSignal
          ? AbortSignal.any([requestContext.abortSignal, ownerController.signal])
          : ownerController.signal,
      }
      let boundTimelineId = input.narrativeTarget?.timelineId
      const ownerSubscription = ctx.dataEngine.subscribeCommits(commit => {
        if (commit.operations.some(operation =>
          (operation.store === 'agent'
            && operation.entityType === 'agent.session' && operation.kind === 'delete'
            && operation.entityId === input.agentSessionId)
          || (operation.store === 'narrative'
            && operation.entityType === 'narrative.timeline' && operation.kind === 'delete'
            && (operation.entityId === input.agentSessionId
              || (boundTimelineId !== undefined && operation.entityId === boundTimelineId)))
        )) {
          ownerController.abort(Object.assign(new Error('Agent Session deleted'), { name: 'AbortError', code: 'agent.session_deleted' }))
        }
      })
      try {
        input = structuredClone(input)
        await manualSummaryExecutions.get(input.agentSessionId)
        requestContext?.abortSignal?.throwIfAborted()
        input.attachments = await validateMessageAttachments(ctx.mediaAssets, input.attachments)
        const agents = requireAgents(ctx)
        if (!boundTimelineId) {
          boundTimelineId = (await agents.getSession(input.agentSessionId))?.timelineId
        }
        const executing = getAgentSessionExecutions(agents)
        if (executing.has(input.agentSessionId))
          throw Object.assign(new Error('Agent Session already has an executing Run'), { code: 'agent.session_busy' })
        executing.add(input.agentSessionId)
        const runId = requestContext?.agentRun?.runId ?? ctx.createId('run')
        const releaseExecutor = registerAgentExecutor(runId)
        const startedAt = performance.now()
        ctx.observations.capture(() => ctx.observations.write({
          id: runId, kind: 'run', title: 'Agent Run', status: 'running',
          agentSessionId: input.agentSessionId, timelineId: input.narrativeTarget?.timelineId,
          origin: observationOrigin(requestContext),
        }))
        const progress: AgentRunProgress = { stage: 'preparation', providerStep: 0, toolCount: 0, suspended: false }
        let swipeExecution: SwipeExecution | undefined
        const logContext = {
          correlationId: requestContext?.correlationId,
          callId: requestContext?.callId,
          parentCallId: requestContext?.parentCallId,
        }
        const references = { runId, sessionId: input.agentSessionId }
        const runLogger = ctx.runtimeLogger?.child('run')
        runLogger?.info('Agent turn started', {
          event: 'run.started', ...logContext,
          data: { ...references, outcome: 'running', detail: 'Agent Session transcript' },
        })
        try {
          const stale = requestContext?.agentRun?.continuation ? { interrupted: [], entryCount: 0 }
            : await readInterruptedAgentRuns(agents, input.agentSessionId, runId)
          if (stale.interrupted.length) {
            await ctx.dataEngine.transact(narrativeWriteContext(requestContext, 'application.reconcileAgentRuns'), async tx => {
              agents.transaction(tx).appendEntries({ agentSessionId: input.agentSessionId, expectedEntryCount: stale.entryCount,
                entries: stale.interrupted.map(id => ({ runId: id, entry: { kind: 'run-state' as const, state: 'aborted' as const,
                  reason: 'Execution interrupted: the original executor has stopped; superseded by a new request' } })) })
            })
            runLogger?.warn('Recovered interrupted Agent execution markers', {
              event: 'run.reconciled', ...logContext,
              data: { ...references, interruptedRunIds: stale.interrupted },
            })
          }
          await summaries.wait(input.agentSessionId)
          requestContext?.abortSignal?.throwIfAborted()
          const discussionRetry = await readDiscussionRetry(ctx, input, requestContext)
          if (input.contextMode !== 'isolated' && !input.retry && !input.narrativeTarget?.swipe && !requestContext?.agentRun?.continuation) {
            await summaries.adopt(input.agentSessionId, requestContext)
          }
          if (input.contextMode !== 'isolated' && !input.retry && !input.narrativeTarget?.swipe && !requestContext?.agentRun?.continuation
            && summaries.status(input.agentSessionId).state !== 'preparing') {
            const sourceSession = await agents.getSession(input.agentSessionId)
            if (!sourceSession) throw new Error('Agent Session not found')
            if (sourceSession.entryCount && (sourceSession.summaryPolicy?.enabled ?? true)) {
              if (sourceSession.timelineId && input.narrativeTarget && input.narrativeTarget.timelineId !== sourceSession.timelineId)
                throw new Error('Narrative target does not match the Agent Session timeline binding')
              const target = input.narrativeTarget ?? (sourceSession.timelineId ? { timelineId: sourceSession.timelineId } : undefined)
              const page = target && ctx.narratives ? await ctx.narratives.getPage({ ...target, limit: 1 }) : undefined
              const inputNode = input.narrativeTarget?.inputNodeId ? page?.nodes.find(node => node.id === input.narrativeTarget!.inputNodeId) : undefined
              if (input.narrativeTarget?.inputNodeId && (!inputNode || page?.branch.headNodeId !== inputNode.id))
                throw new Error('The writing input must be the latest Narrative node')
              if (!inputNode && !input.input.trim() && !input.attachments?.length) throw new Error('Agent turn input cannot be empty')
              const sourcePreset = await readPresetResource(ctx.promptResources, requireSessionPreset(sourceSession))
              const plan = (sourcePreset.historyPolicy ?? 'persistent') === 'persistent'
                ? await planSessionSummary(ctx, {
                  session: sourceSession, entries: (await readActiveSessionHistory(ctx, sourceSession, page)).entries,
                  branchId: page?.branch.id, sourceNodeId: inputNode ? inputNode.parentNodeId ?? null : undefined,
                  allowFloorTrigger: Boolean(inputNode),
                }) : undefined
              if (plan) {
                const snapshot = await prepareAgentTurn(ctx, {
                  agentSessionId: input.agentSessionId, input: summaryInstruction(plan),
                  ...(page ? { narrativeTarget: { timelineId: page.timeline.id, branchId: page.branch.id } } : {}),
                  macroSelections: input.macroSelections,
                }, 'runtime', requestContext, undefined, plan.boundary.narrative)
                const preparation = summaries.start(plan, { model: snapshot.model!, messages: snapshot.agentStepMessages,
                  entries: snapshot.agentPage.entries, entryCount: snapshot.session.entryCount }, requestContext)
                if (plan.policy.asynchronous && inputNode) void preparation
                else {
                  await preparation
                  const result = await summaries.adopt(input.agentSessionId, requestContext)
                  if (result.state !== 'adopted') throw new Error(result.error ?? 'Session summary failed')
                }
              }
            }
          }
          if (input.contextMode === 'isolated' && input.narrativeTarget) throw new Error('Isolated Agent turns cannot target Narrative')
          swipeExecution = await beginNarrativeSwipeRun(ctx, input, runId, requestContext, discussionRetry)
          const prepared = await prepareAgentTurn(ctx, input, 'runtime', requestContext, runId)
          const model = prepared.model!
          const {
            narrativePage,
            prompt,
            agentStepMessages,
            compiledToolSet,
            session,
            preset,
          } = prepared
          ctx.observations.capture(() => ctx.observations.patch(runId, {
            agentPresetId: preset.id, title: preset.rootNode.label || 'Agent Run', timelineId: narrativePage?.timeline.id ?? session.timelineId,
            branchId: narrativePage?.branch.id, buildId: prompt.promptBuildTrace.buildId,
            modelId: model.modelId,
          }))
          const savedInput = session.kind === 'timeline' && input.narrativeTarget?.inputNodeId
            ? await ctx.narratives!.getNode(input.narrativeTarget.inputNodeId) : undefined
          const savedUser = savedInput?.entryId ? await agents.getEntry(savedInput.entryId) : undefined
          const loop = await runNativeToolLoop({
            ctx,
            agents,
            session,
            runId,
            progress,
            ...(swipeExecution ? { transcriptIdentity: { roundId: swipeExecution.groupId, candidateId: swipeExecution.candidateId } } : {}),
            model,
            tokenMultiplier: prepared.tokenMultiplier,
            buildId: prompt.promptBuildTrace.buildId,
            initialMessages: requestContext?.agentRun?.continuation?.messages ?? agentStepMessages,
            recoveryRequest: {
              ...input,
              retry: undefined,
              ...(narrativePage ? { narrativeTarget: {
                ...input.narrativeTarget, timelineId: narrativePage.timeline.id, branchId: narrativePage.branch.id,
              } } : {}),
            },
            userInput: prepared.userInput,
            attachments: prepared.attachments,
            beforeInterjections: async () => { await summaries.wait(session.id) },
            initialInterjection: input.interjectionRequestId ? (await agents.listEntries(session.id)).find(item => item.entry.kind === 'user-interjection' && item.entry.requestId === input.interjectionRequestId) : undefined,
            ...(discussionRetry?.user.roundId ? { retryRoundId: discussionRetry.user.roundId } : {}),
            materialBaseline: discussionRetry?.baseline ?? requestContext?.agentRun?.continuation?.recovery?.materialBaseline
              ?? (session.kind === 'timeline' && narrativePage && !input.narrativeTarget?.inputNodeId ? {
                timelineId: narrativePage.timeline.id, branchId: narrativePage.branch.id,
                headNodeId: narrativePage.branch.headNodeId ?? null, headEntryId: narrativePage.branch.headEntryId ?? null,
                stateRevisionId: narrativePage.branch.stateHeadRevisionId, workspaceRevisionId: narrativePage.branch.workspaceHeadRevisionId,
              } : undefined),
            compiledToolSet,
            toolExecutionScope: prompt.toolExecutionScope,
            processedPrompt: prompt.processingSnapshot,
            branchId: narrativePage?.branch.id ?? 'agent-only',
            purpose: input.narrativeTarget?.inputNodeId ? 'narrative' : 'agent',
            classificationRules: prepared.classificationRules,
            ...(session.kind === 'timeline' && narrativePage ? { narrativeOutput: {
              mode: compiledToolSet.tools.some(tool => tool.definition.id === 'official/declare_narrative') ? 'declared' : 'automatic',
              adopt: (tx, entry, content) => {
                const narratives = ctx.narratives!.transaction(tx)
                const branch = narratives.getBranch(narrativePage.branch.id)
                if (!branch) throw new Error('Narrative branch no longer exists')
                const adopted = narratives.appendNode({
                  timelineId: narrativePage.timeline.id, branchId: branch.id,
                  expectedHeadNodeId: branch.headNodeId ?? null, stateRevisionId: branch.stateHeadRevisionId,
                  body: { format: 'loom-markdown.v1', raw: content },
                  source: { agentSessionId: session.id, agentMessageId: entry.id, runId },
                })
                const source = prompt.toolExecutionScope.narrativeSource
                if (source) source.cursorNodeId = adopted.node.id
              },
            } } : {}),
            ...(requestContext ? { requestContext } : {}),
            delivery: preset.delivery ?? 'stream',
            ...(requestContext?.agentRun?.continuation?.userEntry
              ? { resumeUserEntry: requestContext.agentRun.continuation.userEntry }
              : savedUser ? { resumeUserEntry: savedUser } : {}),
            ...(requestContext?.agentRun?.continuation?.partialEntryId
              ? { resumeAssistantEntryId: requestContext.agentRun.continuation.partialEntryId }
              : {}),
          })
          ownerController.signal.throwIfAborted()
          const outcome = progress.suspended ? 'suspended' : requestContext?.abortSignal?.aborted
            ? 'cancelled'
            : 'completed'
          const execution = swipeExecution
          swipeExecution = undefined
          await finishNarrativeSwipeRun(ctx, execution, outcome === 'cancelled' ? 'failed' : outcome, requestContext)
          if (outcome === 'completed') {
            if (input.contextMode !== 'isolated') await summaries.adopt(input.agentSessionId, requestContext)
            if (input.narrativeTarget && narrativePage) {
              const branch = await ctx.narratives!.getBranch(narrativePage.branch.id)
              if (!branch) throw new Error(`Narrative branch not found: ${narrativePage.branch.id}`)
              ctx.narrativeActivity.emit({ kind: 'run-completed', timelineId: narrativePage.timeline.id,
                branchId: branch.id, nodeId: branch.headNodeId ?? null, agentSessionId: input.agentSessionId })
            }
          }
          runLogger?.info(`Agent turn ${outcome}`, {
            event: `run.${outcome}`, ...logContext,
            data: {
              ...references, outcome, durationMs: readDurationMs(startedAt),
              providerStep: progress.providerStep, toolCount: progress.toolCount,
              detail: `${progress.providerStep} steps · ${progress.toolCount} tools`,
            },
          })

          ctx.observations.capture(() => ctx.observations.patch(runId, {
            status: outcome === 'cancelled' ? 'aborted' : outcome, durationMs: readDurationMs(startedAt),
          }))
          const agentSession = (await agents.getSession(input.agentSessionId)) ?? loop.session
          ownerController.signal.throwIfAborted()
          return {
            runId,
            buildId: prepared.buildId,
            agentSession,
            summaryStatus: summaries.status(input.agentSessionId),
            entries: { user: loop.userEntry, assistant: loop.assistantEntry },
            provider: {
              provider: loop.providerResult.provider,
              model: loop.providerResult.model,
              ...(loop.providerResult.finishReason ? { finishReason: loop.providerResult.finishReason } : {}),
              ...(loop.providerResult.usage ? { usage: loop.providerResult.usage } : {}),
              ...(loop.providerResult.usageSnapshot ? { usageSnapshot: loop.providerResult.usageSnapshot } : {}),
              ...(loop.providerResult.providerCallId ? { providerCallId: loop.providerResult.providerCallId } : {}),
            },
            toolExposures: compiledToolSet.tools.map((tool) => tool.exposure),
            mutation: { changesetId: loop.changesetId, scope: 'agent-session-transcript' as const },
          }
        } catch (error) {
          const failure = readLogFailure(error)
          const aborted = requestContext?.abortSignal?.aborted || (error instanceof Error && error.name === 'AbortError')
          const outcome = progress.suspended ? 'suspended' : aborted ? 'cancelled' : 'failed'
          ctx.observations.capture(() => ctx.observations.patch(runId, {
            status: outcome === 'cancelled' ? 'aborted' : outcome, durationMs: readDurationMs(startedAt),
            diagnostic: failure.failureReason,
          }))
          if (swipeExecution) {
            const execution = swipeExecution
            swipeExecution = undefined
            const swipeOutcome = requestContext?.agentRun?.continuation && !progress.transcriptStarted
              ? 'preparation-failed' : outcome === 'cancelled' ? 'failed' : outcome
            await finishNarrativeSwipeRun(ctx, execution, swipeOutcome, requestContext)
          }
          runLogger?.[outcome === 'failed' ? 'error' : !aborted && outcome === 'suspended' ? 'warn' : 'info'](`Agent turn ${outcome} · ${progress.stage}`, {
            event: `run.${outcome}`, ...logContext,
            data: {
              ...references, ...failure, ...progress, outcome, durationMs: readDurationMs(startedAt),
              detail: `${failure.failureReason} · ${progress.providerStep} steps · ${progress.toolCount} tools`,
            },
          })
          throw error
        } finally {
          releaseExecutor()
          executing.delete(input.agentSessionId)
        }
      } catch (error) {
        if (ownerController.signal.aborted) throw ownerController.signal.reason
        throw error
      } finally {
        ownerSubscription.dispose()
      }
    },

    inspectMacros: (input: InspectMacrosInput) => inspectApplicationMacros(ctx, input),

    getAgentToolSummary: async (input: { toolId: string }): Promise<{ tool: { id: string } | null }> => {
      const tool = (await listAgentToolEntries(ctx)).find(tool => tool.id === input.toolId)
      return { tool: tool ? { id: tool.id } : null }
    },

    listAgentTools: async (): Promise<ListAgentToolsResult> => ({ tools: await listAgentToolEntries(ctx) }),

    updateAgentTool: async (input: UpdateAgentToolInput, requestContext?: RuntimeRequestContext): Promise<UpdateAgentToolResult> => {
      const existing = await readDocument<AgentToolContent>(
        ctx.documents,
        input.toolId,
        applicationDocumentTypes.agentTool,
      )
      if (input.definition.id !== input.toolId)
        throw new Error('Agent tool definition id cannot change')
      createAgentToolRegistry([input.definition])
      const updated = await writeDocument<AgentToolContent>(ctx.documents, {
        ...promptResourceWriteContext(requestContext),
        reason: 'application.updateAgentTool',
        id: existing.id,
        type: applicationDocumentTypes.agentTool,
        content: {
          ...toAgentToolContent(input.definition, existing.content.createdAt, ctx.now(), existing.content.origin),
          updatedAt: ctx.now(),
        },
      })
      await refreshAgentToolRegistry(ctx)
      return {
        tool: toAgentToolEntry(updated),
      }
    },

    listPresetToolMounts: async (input?: ListPresetToolMountsInput): Promise<ListPresetToolMountsResult> => ({
      mounts: await ctx.promptResources.listPresetToolMounts({
        presetResourceId: input?.presetId,
        toolId: input?.toolId,
      }),
    }),

    replacePresetToolMounts: async (input: ReplacePresetToolMountsInput, requestContext?: RuntimeRequestContext): Promise<ReplacePresetToolMountsResult> => {
      await readPresetResource(ctx.promptResources, input.presetId)
      const seen = new Set<string>()
      for (const mount of input.mounts) {
        if (seen.has(mount.toolId)) throw new Error(`Preset Tool mount is duplicated: ${mount.toolId}`)
        seen.add(mount.toolId)
        const resolved = ctx.agentTools.resolve([mount.toolId])
        const definition = resolved.tools[0]
        if (!definition) throw new Error(resolved.diagnostics[0]?.message ?? `Agent tool is not registered: ${mount.toolId}`)
        if (mount.activation !== undefined && !isPromptActivation(mount.activation)) {
          throw new Error(`Preset Tool mount activation is invalid: ${mount.toolId}`)
        }
        if (definition.input.kind === 'structured' && mount.content !== undefined) {
          throw new Error(`Structured Tool cannot use Content placement: ${mount.toolId}`)
        }
      }
      const result = await ctx.promptResources.replacePresetToolMounts({
        ...promptResourceWriteContext(requestContext),
        reason: 'application.replacePresetToolMounts',
        presetResourceId: input.presetId,
        expectedMountIds: input.expectedMountIds,
        mounts: input.mounts.map(mount => ({
          toolId: mount.toolId,
          orderIndex: mount.orderIndex,
          defaultEnabled: mount.defaultEnabled,
          ...(mount.activation ? { activation: structuredClone(mount.activation) } : {}),
          ...(mount.provider ? { provider: { ...mount.provider } } : {}),
          ...(mount.content ? { content: { ...mount.content } } : {}),
        })),
      })
      return { mounts: result.mounts, mutation: { changesetId: result.commit.changesetId } }
    },
  }
}

async function readPresetResource(
  promptResources: ApplicationRuntimeContext['promptResources'],
  presetId: string,
): Promise<PromptResourceContent & { id: string; version: number }> {
  const preset = await readMappedResource(promptResources, presetId)
  if (preset.resourceKind !== 'preset') throw new Error(`Prompt Resource is not a Preset: ${presetId}`)
  return preset
}

async function collectBranchNodes(
  narratives: NonNullable<AgentsRuntimeContext['narratives']>,
  timelineId: string,
  branchId: string,
  options?: { startCursor?: string; stopBeforeNodeId?: string | null },
): Promise<{ nodes: NarrativeNode[]; stoppedAtBoundary: boolean }> {
  const reverseNodes: NarrativeNode[] = []
  let cursor = options?.startCursor
  const stopId = options?.stopBeforeNodeId
  do {
    const page = await narratives.getPage({ timelineId, branchId, cursor, limit: 100 })
    // getPage returns nodes in ascending order (oldest -> newest) for this page.
    for (let i = page.nodes.length - 1; i >= 0; i -= 1) {
      const node = page.nodes[i]!
      if (stopId && node.id === stopId) {
        return { nodes: reverseNodes.reverse(), stoppedAtBoundary: true }
      }
      reverseNodes.push(node)
    }
    cursor = page.nextCursor
  } while (cursor)
  return { nodes: reverseNodes.reverse(), stoppedAtBoundary: false }
}

async function readActiveSessionHistory(ctx: AgentsRuntimeContext, session: AgentSession, narrativePage?: NarrativePage) {
  const narratives = ctx.narratives
  // Resolve source validity before retiring any Transcript entries. A rejected
  // summary must not hide history needed to select an older version.
  let sourcePath: Set<string> | undefined
  let branchNodesCache: NarrativeNode[] | undefined
  const loadBranchNodes = async () => {
    if (!branchNodesCache) {
      branchNodesCache = (await collectBranchNodes(narratives!, narrativePage!.timeline.id, narrativePage!.branch.id)).nodes
    }
    return branchNodesCache
  }
  const agentPage = await readSessionHistory(requireAgents(ctx), session.id, async entry => {
    if (entry.entry.kind !== 'work-summary') return false
    const source = entry.entry.boundary.narrative
    const workspaceDependency = entry.entry.boundary.adoptedWorkspaceRevisionId
    if (workspaceDependency) {
      let revisionId = narrativePage?.branch.workspaceHeadRevisionId
      while (revisionId && revisionId !== workspaceDependency)
        revisionId = (await ctx.workspaces.get(revisionId))?.parentRevisionId
      if (!revisionId) return false
    }
    if (!source) return !session.timelineId
    if (!narrativePage || !narratives || source.timelineId !== narrativePage.timeline.id
      || (session.kind !== 'timeline' && source.branchId !== narrativePage.branch.id)) return false
    if (source.nodeId === null) {
      const origin = narrativePage.branch.headNodeId ? (await loadBranchNodes())[0] ?? null : null
      return (!source.stateRevisionId || source.stateRevisionId === (origin?.stateRevisionId ?? narrativePage.branch.stateHeadRevisionId))
        && (!source.workspaceRevisionId || source.workspaceRevisionId === (origin?.workspaceRevisionId ?? narrativePage.branch.workspaceHeadRevisionId))
    }
    if (!sourcePath) {
      sourcePath = new Set((await loadBranchNodes()).map(node => node.id))
    }
    if (!sourcePath.has(source.nodeId)) return false
    if (source.stateRevisionId || source.workspaceRevisionId) {
      const point = await narratives.getRecoveryPoint(narrativePage.branch.id, source.nodeId)
      if (source.stateRevisionId && source.stateRevisionId !== point.stateRevisionId) return false
      if (source.workspaceRevisionId) {
        // Later writes at the same Narrative node advance its recovery point.
        // Keep summaries whose Workspace source remains on that history chain.
        let revisionId: string | undefined = point.workspaceRevisionId
        while (revisionId && revisionId !== source.workspaceRevisionId)
          revisionId = (await ctx.workspaces.get(revisionId))?.parentRevisionId
        if (!revisionId) return false
      }
    }
    return true
  })
  if (ctx.narratives && session.kind !== 'timeline') {
    agentPage.entries = await projectSwipeSessionHistory(ctx, session.id, agentPage.entries)
  }
  if (narrativePage && narratives && session.kind !== 'timeline') {
    if (!sourcePath) {
      sourcePath = new Set((await loadBranchNodes()).map(node => node.id))
    }
    const excluded = new Set<string>()
    for (const group of await ctx.swipes.listForSession(session.id)) {
      for (const candidate of group.candidates) {
        if (candidate.headNodeId && !sourcePath.has(candidate.headNodeId))
          candidate.runIds.forEach(id => excluded.add(id))
      }
    }
    for (const entry of agentPage.entries) {
      if (!entry.runId || entry.entry.kind !== 'run-state') continue
      const source = entry.entry.recovery?.narrativeSource
      if (!isRecord(source)) continue
      const adoptedSource = source.cursorNodeId ?? source.nodeId
      if (typeof adoptedSource === 'string' && !sourcePath.has(adoptedSource)) excluded.add(entry.runId)
    }
    agentPage.entries = agentPage.entries.filter(entry => !entry.runId || !excluded.has(entry.runId))
  }
  return agentPage
}

async function prepareAgentTurn(
  ctx: AgentsRuntimeContext,
  input: {
    agentSessionId: string
    input: string
    attachments?: import('@loom-studio/shared').ChatAttachment[]
    interjectionRequestId?: string
    resume?: boolean
    activationFacts?: ActivationFacts
    contextMode?: InvokeAgentTurnInput['contextMode']
    narrativeTarget?: InvokeAgentTurnInput['narrativeTarget']
    macroSelections?: import('@loom-studio/shared').MacroSelectionMap
    promptAddition?: InvokeAgentTurnInput['promptAddition']
    allowEmptyInput?: boolean
    presetIdOverride?: string
    statePatch?: Record<string, import('@loom-studio/shared').JsonValue>
    includeDebugTrace?: boolean
    persistObservation?: boolean
  },
  mode: 'preview' | 'runtime',
  requestContext?: RuntimeRequestContext,
  invocationRunId?: string,
  summarySource?: SummaryPlan['boundary']['narrative'],
) {
  const buildId = ctx.createId('build')
  const runId = invocationRunId ?? requestContext?.agentRun?.runId ?? ctx.createId('run')
  const observation: ObservationBuild = {}
  const startedAt = performance.now()
  const shouldPersistObservation = !(mode === 'preview' && input.persistObservation === false)
  if (shouldPersistObservation) {
    ctx.observations.capture(() => ctx.observations.write({
      id: buildId, kind: 'build', ...(invocationRunId ? { parentId: invocationRunId } : {}),
      title: mode === 'preview' ? 'Prompt Preview' : 'Prompt Build', status: 'running',
      agentSessionId: input.agentSessionId, timelineId: input.narrativeTarget?.timelineId,
      origin: observationOrigin(requestContext),
    }))
  }
  try {
    const prepared = await prepareAgentTurnContent(ctx, input, mode, requestContext, runId, summarySource, buildId, observation)
    ctx.observations.capture(() => {
      for (const variable of observation.variables ?? []) {
        const selected = prepared.macroInspection.entries.find(entry => entry.name.toLowerCase() === variable.name.toLowerCase())
        if (selected?.selectedSourceId) variable.source = [variable.source, selected.selectedSourceId, selected.selectedOptionId].filter(Boolean).join(' · ')
      }
    })
    const { observation: _projectionObservation, ...persistedProjection } = prepared.prompt.projection
    const { observation: _traceObservation, ...persistedPromptBuildTrace } = prepared.prompt.promptBuildTrace
    const fullBuild: ObservationBuild = {
      ...observation,
      messages: prepared.agentStepMessages,
      projection: persistedProjection,
      promptBuildTrace: persistedPromptBuildTrace,
      toolPromptBuildTrace: prepared.compiledToolSet.trace,
      macroInspection: prepared.macroInspection,
    }
    if (shouldPersistObservation) {
      ctx.observations.capture(() => ctx.observations.patch(buildId, {
        availability: observation.diagnostics?.some(item => item && typeof item === 'object' && 'code' in item && String(item.code).startsWith('observation.')) ? 'partial' : 'recorded',
        agentPresetId: prepared.preset.id, title: prepared.preset.rootNode.label || 'Prompt Build', status: 'completed',
        timelineId: prepared.narrativePage?.timeline.id ?? prepared.session.timelineId,
        branchId: prepared.narrativePage?.branch.id, durationMs: readDurationMs(startedAt),
        build: fullBuild,
      }))
    }
    return {
      ...prepared,
      ...(mode === 'preview' && input.includeDebugTrace ? { debugObservation: fullBuild } : {}),
    }
  } catch (error) {
    if (shouldPersistObservation) {
      ctx.observations.capture(() => ctx.observations.patch(buildId, {
        status: requestContext?.abortSignal?.aborted ? 'aborted' : 'failed',
        durationMs: readDurationMs(startedAt), availability: 'partial',
        diagnostic: error instanceof Error ? error.message : String(error), build: observation,
      }))
    }
    throw error
  }
}

async function prepareAgentTurnContent(
  ctx: AgentsRuntimeContext,
  input: {
    agentSessionId: string
    input: string
    attachments?: import('@loom-studio/shared').ChatAttachment[]
    interjectionRequestId?: string
    resume?: boolean
    activationFacts?: ActivationFacts
    contextMode?: InvokeAgentTurnInput['contextMode']
    narrativeTarget?: InvokeAgentTurnInput['narrativeTarget']
    macroSelections?: import('@loom-studio/shared').MacroSelectionMap
    promptAddition?: InvokeAgentTurnInput['promptAddition']
    allowEmptyInput?: boolean
    presetIdOverride?: string
    statePatch?: Record<string, import('@loom-studio/shared').JsonValue>
    includeDebugTrace?: boolean
    persistObservation?: boolean
  },
  mode: 'preview' | 'runtime',
  requestContext: RuntimeRequestContext | undefined,
  runId: string,
  summarySource: SummaryPlan['boundary']['narrative'] | undefined,
  buildId: string,
  observation: ObservationBuild,
) {
  if (!ctx.agents) throw new Error('Agent Store is not configured')
  const session = await ctx.agents.getSession(input.agentSessionId)
  if (!session) throw new Error(`Agent session not found: ${input.agentSessionId}`)
  const isolated = input.contextMode === 'isolated'
  if (isolated && input.narrativeTarget) throw new Error('Isolated Agent turns cannot target Narrative')
  const boundTimeline = isolated && session.timelineId ? await ctx.narratives?.getTimeline(session.timelineId) : undefined
  if (isolated && session.timelineId && (!boundTimeline || boundTimeline.deletedAt)) throw new Error('Agent Session Timeline is unavailable')
  // A bound session supplies its default Narrative target; explicit cross-timeline
  // targets are rejected here so PromptBuild and Tool execution cannot diverge.
  if (session.timelineId && input.narrativeTarget && session.timelineId !== input.narrativeTarget.timelineId) {
    throw new Error('Narrative target does not match the Agent Session timeline binding')
  }
  const narrativeTarget: { timelineId: string; branchId?: string } | undefined = isolated ? undefined : input.narrativeTarget
    ?? (session.timelineId ? { timelineId: session.timelineId } : undefined)
  const narratives = narrativeTarget ? ctx.narratives : undefined
  if (narrativeTarget && !narratives) throw new Error('Narrative Store is not configured')
  const narrativePage = narrativeTarget
    ? await narratives!.getPage({
        timelineId: narrativeTarget.timelineId,
        branchId: narrativeTarget.branchId,
        limit: 1,
      })
    : undefined
  if (session.kind === 'timeline' && narrativePage && narrativePage.branch.id !== narrativePage.timeline.activeBranchId)
    throw new Error('Select this branch before running its Timeline Session')
  const continuation = requestContext?.agentRun?.continuation
  const recoveredSource = continuation?.recovery?.narrativeSource
  const narrativeSource = recoveredSource ? structuredClone(recoveredSource) : narrativePage
    ? await captureNarrativeExecutionSource(ctx, {
        timelineId: narrativePage.timeline.id,
        branchId: narrativePage.branch.id,
        sourceNodeId: input.narrativeTarget?.sourceNodeId,
      })
    : undefined
  if (recoveredSource && (recoveredSource.timelineId !== narrativePage?.timeline.id || recoveredSource.branchId !== narrativePage?.branch.id)) {
    throw Object.assign(new Error('The recovered Narrative source does not match the Agent turn target'), {
      code: 'narrative.swipe_source_changed',
    })
  }
  if (recoveredSource) await assertNarrativeExecutionSource(ctx, narrativeSource!)
  if (!continuation && narrativeSource && narrativeSource.nodeId !== narrativePage!.branch.headNodeId) {
    throw Object.assign(new Error('Narrative head changed while preparing the Agent turn; retry with the current reply'), {
      code: 'narrative.swipe_source_changed',
    })
  }
  const inputNodeId = input.narrativeTarget?.inputNodeId
  const initialReceipt = input.interjectionRequestId ? (await requireAgents(ctx).listEntries(session.id))
    .find(entry => entry.entry.kind === 'user-interjection' && entry.entry.requestId === input.interjectionRequestId)?.entry : undefined
  const narrativeInput = Boolean(inputNodeId || initialReceipt?.kind === 'user-interjection' && initialReceipt.mode === 'narrative')
  const inputPage = inputNodeId !== undefined && narrativePage
    ? await narratives!.getPage({
        timelineId: narrativePage.timeline.id,
        branchId: narrativePage.branch.id,
        cursor: inputNodeId,
        limit: 1,
      })
    : undefined
  if (inputNodeId !== undefined && inputPage?.nodes[0]?.id !== inputNodeId) {
    throw new Error(`Narrative input node not found on branch: ${inputNodeId}`)
  }
  const userInput = inputPage ? inputPage.nodes[0]!.body.raw : input.input
  const savedInputEntry = inputPage?.nodes[0]?.entryId ? await requireAgents(ctx).getEntry(inputPage.nodes[0].entryId!) : undefined
  const attachments = await validateMessageAttachments(ctx.mediaAssets, inputPage?.nodes[0]?.attachments ?? (savedInputEntry?.entry.kind === 'message' ? savedInputEntry.entry.attachments : input.attachments))
  const allowEmpty = mode === 'preview' && Boolean(input.allowEmptyInput)
  if (!allowEmpty && userInput.trim().length === 0 && !attachments.length && !requestContext?.agentRun?.continuation) throw new Error('Agent turn input cannot be empty')
  const narrativeContext = narrativePage
    ? await ctx.narrativeContext.resolve({
      timelineId: narrativePage.timeline.id, branchId: narrativePage.branch.id,
      cardId: narrativePage.timeline.createdFrom?.cardId,
    })
    : undefined
  // ponytail: Unmigrated hosts still use recent-100 until the official memory provider is installed.
  const narrativeSample = session.kind !== 'timeline' && !narrativeContext && narrativePage?.branch.headNodeId && narratives
    ? await createNarrativeSampler(narratives).sample({
        timelineId: narrativePage.timeline.id,
        branchId: narrativePage.branch.id,
        selection: { kind: 'tail', count: 100, throughNodeId: narrativePage.branch.headNodeId },
      })
    : undefined
  if (narrativeSample && !narrativeSample.complete) {
    throw new Error('Default Narrative window exceeds the sample budget; an explicit smaller range is required')
  }
  let narrativeNodes = session.kind === 'timeline' ? [] : narrativeContext && narrativePage && narratives
    ? await readNarrativeContext(narratives, { timelineId: narrativePage.timeline.id, branchId: narrativePage.branch.id }, narrativeContext)
    : narrativeSample?.nodes ?? []
  const summaryThroughNodeId = summarySource?.nodeId
  if (summaryThroughNodeId !== undefined && narratives && narrativePage) {
    const allowed = summaryThroughNodeId === null
      ? new Set<string>()
      : new Set((await collectBranchNodes(narratives, narrativePage.timeline.id, narrativePage.branch.id, { startCursor: summaryThroughNodeId })).nodes.map(node => node.id))
    narrativeNodes = narrativeNodes.filter(node => allowed.has(node.id))
  }
  const agentPage = isolated ? await readSessionHistory(requireAgents(ctx), session.id)
    : await readActiveSessionHistory(ctx, session, narrativePage)
  const effectivePresetId = mode === 'preview' && input.presetIdOverride
    ? input.presetIdOverride
    : requireSessionPreset(session)
  const preset = await readPresetResource(ctx.promptResources, effectivePresetId)
  let promptEntries = (preset.historyPolicy ?? 'persistent') === 'persistent' ? agentPage.entries : []
  if (session.kind === 'timeline' && narrativePage && narratives) {
    // Plot and work summaries retire different sources. Recover every story message
    // after the plot coverage even when its work segment has already been retired.
    const covered = narrativeContext?.memory?.coveredThroughNodeId
    const collected = narrativePage.branch.headNodeId
      ? await collectBranchNodes(narratives, narrativePage.timeline.id, narrativePage.branch.id, { stopBeforeNodeId: covered })
      : { nodes: [] as NarrativeNode[], stoppedAtBoundary: false }
    if (covered && !collected.stoppedAtBoundary) throw new Error('Plot summary source is not on the adopted Timeline path')
    narrativeNodes = collected.nodes.filter(node => node.id !== inputNodeId)
    if (summaryThroughNodeId !== undefined) {
      const boundary = narrativeNodes.findIndex(node => node.id === summaryThroughNodeId)
      narrativeNodes = summaryThroughNodeId === null ? [] : narrativeNodes.slice(0, boundary + 1)
    }
    const promptEntryById = new Map(promptEntries.map(entry => [entry.id, entry]))
    const storyEntries = await Promise.all(narrativeNodes.map(async (node, index) => {
      if (node.entryId) {
        const entry = promptEntryById.get(node.entryId) ?? await requireAgents(ctx).getEntry(node.entryId)
        if (entry && entry.entry.kind === 'message') return entry
      }
      return {
        id: node.entryId ?? `narrative-node:${node.id}`,
        agentSessionId: session.id,
        sequence: index + 1,
        entry: {
          kind: 'message' as const,
          role: node.kind === 'user-input' ? 'user' as const : 'assistant' as const,
          content: node.body.raw,
          ...(node.attachments?.length ? { attachments: node.attachments } : {}),
          purpose: 'narrative' as const,
          narrativeId: node.id,
        },
        createdAt: node.createdAt,
      }
    }))
    const selected = new Set(storyEntries.map(entry => entry.id))
    promptEntries = [...new Map([...promptEntries.filter(entry => entry.id !== inputPage?.nodes[0]?.entryId
      && (entry.entry.kind !== 'message' || entry.entry.purpose !== 'narrative' || selected.has(entry.id))),
      ...storyEntries].map(entry => [entry.id, entry])).values()].sort((a, b) => a.sequence - b.sequence)
    const byId = new Map(promptEntries.map(entry => [entry.id, entry]))
    const fragments = new Set<string>()
    for (const entry of promptEntries) {
      if (entry.entry.kind !== 'message' || entry.entry.state === 'partial') continue
      let previous = entry.entry.continuesEntryId
      while (previous && !fragments.has(previous)) {
        fragments.add(previous)
        const fragment = byId.get(previous)?.entry
        previous = fragment?.kind === 'message' ? fragment.continuesEntryId : undefined
      }
    }
    promptEntries = promptEntries.filter(entry => !fragments.has(entry.id))
  } else {
    const retainedRuns = new Set(promptEntries.flatMap(entry => entry.runId ? [entry.runId] : []))
    const retainedInputs = new Set<string>()
    for (const entry of promptEntries) {
      if (entry.entry.kind !== 'run-state') continue
      const request = entry.entry.recovery?.request
      const target = isRecord(request) ? request.narrativeTarget : undefined
      if (isRecord(target) && typeof target.inputNodeId === 'string') retainedInputs.add(target.inputNodeId)
    }
    narrativeNodes = narrativeNodes.filter(node => node.id !== inputNodeId && !retainedInputs.has(node.id)
      && !(node.source?.runId && retainedRuns.has(node.source.runId)))
  }
  const availableInstallations = await readAvailableExtensionInstallations(
    ctx.documents, (boundTimeline ?? narrativePage?.timeline)?.createdFrom?.cardId, (boundTimeline ?? narrativePage?.timeline)?.id ?? null,
  )
  if (!isExtensionResourceAvailable(preset.origin, availableInstallations)) {
    throw new Error(`Agent Preset is not available in this context: ${preset.id}`)
  }
  // Resume keeps accepted messages and tool outcomes, but uses the current model binding.
  const model = preset.model ?? await resolveDefaultProviderModel(ctx.documents)
  if (!model && mode !== 'preview') throw new Error(`Agent Preset has no model binding: ${preset.id}`)
  if (model && requestContext?.agentRun?.continuation?.recovery) await assertProviderModelExists(ctx.documents, model)
  let toolMounts = await ctx.promptResources.listPresetToolMounts({ presetResourceId: preset.id })
  if (session.kind === 'timeline') {
    toolMounts = toolMounts.filter(mount => mount.toolId !== 'official/append_narrative')
  }
  const activeTimelineId = (boundTimeline ?? narrativePage?.timeline)?.id
  if (activeTimelineId && availableInstallations.size > 0) {
    const participation = await readTimelineExtensionParticipation(ctx.documents, activeTimelineId)
    const adoptedInstallationIds = new Set(
      participation.entries.filter(entry => entry.enabled !== false).map(entry => entry.installationId),
    )
    if (adoptedInstallationIds.size > 0) {
      const mountedToolIds = new Set(toolMounts.map(mount => mount.toolId))
      const registeredTools = await listAgentToolEntries(ctx)
      let nextOrderIndex = toolMounts.reduce((max, mount) => Math.max(max, mount.orderIndex), -1) + 1
      for (const tool of registeredTools) {
        if (mountedToolIds.has(tool.id)) continue
        if (tool.origin?.kind !== 'extension-package' || !tool.origin.installationId || !adoptedInstallationIds.has(tool.origin.installationId)) continue
        if (!isExtensionResourceAvailable(tool.origin, availableInstallations)) continue
        toolMounts = [
          ...toolMounts,
          {
            id: `adopted-tool:${tool.id}`,
            presetResourceId: preset.id,
            toolId: tool.id,
            orderIndex: nextOrderIndex++,
            defaultEnabled: true,
            ...(tool.prompt?.activation ? { activation: structuredClone(tool.prompt.activation) } : {}),
            ...(tool.prompt?.provider ? { provider: { ...tool.prompt.provider } } : {}),
            ...(tool.input.kind !== 'structured' && tool.prompt?.content ? { content: { ...tool.prompt.content } } : {}),
            origin: {},
            createdAt: tool.createdAt,
          },
        ]
        mountedToolIds.add(tool.id)
      }
    }
  }
  const startedAt = performance.now()
  const references = {
    buildId,
    mode,
    agentSessionId: session.id,
    runId,
    ...(narrativePage ? {
      timelineId: narrativePage.timeline.id,
      branchId: narrativePage.branch.id,
    } : {}),
  }
  const logContext = {
    ...(requestContext?.correlationId ? { correlationId: requestContext.correlationId } : {}),
    ...(requestContext?.callId ? { callId: requestContext.callId } : {}),
    ...(requestContext?.parentCallId ? { parentCallId: requestContext.parentCallId } : {}),
  }
  let prompt: Awaited<ReturnType<typeof composeAgentTurnPrompt>>
  let compiledToolSet
  let timelineState = narrativePage
    ? await getApplicationStateSnapshot(ctx, {
        scope: 'timeline',
        timelineId: narrativePage.timeline.id,
        branchId: narrativePage.branch.id,
      })
    : undefined
  if (timelineState && summarySource?.stateRevisionId) {
    const revision = await ctx.states.getRevision(summarySource.stateRevisionId)
    if (!revision || revision.scopeId !== timelineState.scopeId) throw new Error('Summary State source is unavailable')
    timelineState = { ...timelineState, revisionId: revision.id, value: structuredClone(revision.snapshot), createdAt: revision.createdAt }
  }
  const hasStatePatch = mode === 'preview' && Boolean(input.statePatch && Object.keys(input.statePatch).length > 0)
  if (hasStatePatch && input.statePatch && timelineState) {
    timelineState = { ...timelineState, value: applyDotPathPatch(timelineState.value, input.statePatch) }
  }
  const effectiveActivationFacts: ActivationFacts | undefined = hasStatePatch && input.statePatch
    ? applyDotPathPatch(structuredClone(input.activationFacts ?? {}), input.statePatch)
    : input.activationFacts
  const timelineRuntimeContext = narrativePage
    ? await readTimelineRuntimeContext(ctx, narrativePage.timeline.id)
    : undefined
  const cardId = (narrativePage?.timeline ?? boundTimeline)?.createdFrom?.cardId
  const cardDocument = cardId ? await ctx.documents.get(cardId) : null
  if (cardDocument && cardDocument.type !== applicationDocumentTypes.cardSource) throw new Error(`Unexpected Card document type: ${cardId}`)
  const card = cardDocument?.content as CardSourceContent | undefined
  const variables = isolated ? createVariableRenderContext() : await readAgentTurnVariables(
    ctx,
    timelineState?.value,
    card?.name ?? timelineRuntimeContext?.cardName,
    hasPlayerProfile(timelineRuntimeContext),
  )
  const macroSelections = input.macroSelections !== undefined
    ? normalizeMacroSelections(input.macroSelections)
    : narrativePage ? await readEffectiveTimelineMacroSelections(ctx.documents, narrativePage.timeline.id, preset.id) : undefined
  const referencedNames = ctx.macroProviders.hasProviders()
    ? await collectReferencedTurnMacros(ctx, {
        preset,
        card,
        toolMounts,
        promptAddition: input.promptAddition,
        availableInstallations,
      })
    : undefined
  const macroInspection = await inspectPreparedMacros({
    ...(narrativePage ? { timelineTarget: { timelineId: narrativePage.timeline.id, branchId: narrativePage.branch.id } } : {}),
    ctx,
    variables,
    cardId,
    cardLabel: card?.name,
    presetId: preset.id,
    presetLabel: preset.rootNode.label,
    timeline: timelineState?.value,
    cardMacros: card?.macros,
    presetMacros: preset.macros,
    cardMacroOptions: card?.macroOptions,
    presetMacroOptions: preset.macroOptions,
    cardMacroDefaultLabels: card?.macroDefaultLabels,
    presetMacroDefaultLabels: preset.macroDefaultLabels,
    macroSelections,
    ...(referencedNames ? { referencedNames } : {}),
  })
  if (mode === 'runtime') {
    const unavailable = macroInspection.entries.find(entry =>
      macroSelections && Object.hasOwn(macroSelections, entry.name.toLowerCase()) && entry.status === 'error')
    if (unavailable) throw new Error(`Selected macro is unavailable: ${unavailable.name}`)
  }
  const inspectedVariables = variableContextFromInspection(macroInspection)
  if (mode === 'preview' && input.includeDebugTrace) {
    inspectedVariables.collectSpans = true
  }
  ctx.logger?.info(`${mode} prompt build started`, {
    event: 'prompt.build.started',
    data: { ...references, outcome: 'running' },
    ...logContext,
  })
  try {
    const sessionTextPipeline = await resolveEffectiveTextPipeline(
      ctx,
      { kind: 'agent-session', sessionId: session.id },
      'prompt',
    )
    const narrativeTextPipeline = narrativePage
      ? await resolveEffectiveTextPipeline(
          ctx,
          { kind: 'narrative', timelineId: narrativePage.timeline.id, branchId: narrativePage.branch.id },
          'prompt',
          session.id,
        )
      : undefined
    compiledToolSet = await compileAgentToolSet({
      cardId,
      availableExtensionInstallations: availableInstallations,
      ctx,
      model,
      toolMounts,
      variables: inspectedVariables,
      currentInput: userInput,
      activationFacts: effectiveActivationFacts,
      allowMissingHandlers: mode === 'preview',
    })
    const runtimeInputs = createContentToolPromptRuntimeInputs(compiledToolSet, {
      codeActCapabilities: {
        hasNarrative: Boolean(narrativePage),
        hasWorkspace: Boolean(narrativePage),
        hasState: !isolated,
      },
    })
    if (session.kind === 'timeline' && !narrativeInput) {
      const id = 'runtime.timeline.output-contract'
      runtimeInputs.sourceNodes.push({ id, sourceId: session.id, parentId: null,
        displayName: 'Timeline output contract', orderIndex: 0, kind: 'virtual' })
      runtimeInputs.contributions.push({ id, sourceRef: { kind: 'runtime', sourceId: session.id, sourceNodeId: id },
        content: '当前为指导与讨论：普通 Assistant 回复是工作记录，不会自动成为剧情。需要修订正文时使用编辑能力。',
        capabilities: { targetAnchorId: '@tools.dynamic', localDepth: 0, roleHint: 'system' },
      })
    }
    const contextResourceIds = preset.useCardLore === false ? [] : card?.promptResourceIds ?? []
    const existingLoreIds = new Set<string>([
      ...contextResourceIds,
      ...(input.promptAddition?.loreResourceIds ?? []),
    ])
    const toolLoreResourceIds: string[] = []
    for (const tool of compiledToolSet.tools) {
      for (const ref of tool.definition.prompt?.loreRefs ?? []) {
        if (!ref.resourceId || existingLoreIds.has(ref.resourceId)) continue
        const loreResource = await ctx.promptResources.getResource(ref.resourceId)
        if (!loreResource || loreResource.tombstoned || loreResource.resourceKind !== 'lore') continue
        if (!isExtensionResourceAvailable(loreResource.metadata.origin, availableInstallations)) continue
        existingLoreIds.add(ref.resourceId)
        toolLoreResourceIds.push(ref.resourceId)
      }
    }
    const effectivePromptAddition = toolLoreResourceIds.length > 0
      ? {
          ...input.promptAddition,
          loreResourceIds: [...(input.promptAddition?.loreResourceIds ?? []), ...toolLoreResourceIds],
        }
      : input.promptAddition
    const workspace = narrativePage ? await ctx.workspaces.get(narrativePage.branch.workspaceHeadRevisionId) : undefined
    const sharedMemory = workspace?.entries.find(entry => !entry.parentId && entry.name === 'MEMORY.md')
    let targetCapabilities: import('../prompt/message-components.js').MessageComponentTargetCapabilities | undefined
    if (model) {
      try {
        const providerProfile = await readDocument<ProviderProfileContent>(
          ctx.documents,
          model.providerProfileId,
          applicationDocumentTypes.providerProfile,
        )
        const cap = ctx.providerAdapters.getCapability(providerProfile.content.providerExtensionId)
        targetCapabilities = {
          nativeFunctionTools: cap.nativeFunctionTools,
          plaintextReasoningPrefill: cap.plaintextReasoningPrefill ?? false,
          explicitCacheControl: cap.explicitCacheBreakpoints ?? false,
        }
      } catch {
        // Leave targetCapabilities undefined if provider profile is unavailable during preview.
      }
    }
    prompt = await composeAgentTurnPrompt({
      observation,
      ...(summaryThroughNodeId === undefined && sharedMemory?.kind === 'file' && 'text' in sharedMemory.content
        ? { workspaceMemory: sharedMemory.content.text } : {}),
      availableExtensionInstallations: availableInstallations,
      activationFacts: effectiveActivationFacts,
      variables: inspectedVariables,
      ...(targetCapabilities ? { targetCapabilities } : {}),
      ...(mode === 'preview' && input.includeDebugTrace ? { includeDebugTrace: true } : {}),
      agentMessages: promptEntries,
      promptResources: ctx.promptResources,
      contextResourceIds,
      narrative: narrativePage ? {
        nodes: narrativeNodes,
        unified: session.kind === 'timeline',
        timeline: narrativePage.timeline,
        branchId: narrativePage.branch.id,
        context: session.kind === 'timeline' && narrativeContext ? { ...narrativeContext, rawThroughNodeId: narrativePage.branch.headNodeId ?? null } : narrativeContext,
      } : undefined,
      preset,
      userInput,
      attachments,
      buildId,
      runId,
      agentSessionId: session.id,
      historyRules: {
        session: sessionTextPipeline.rules,
        narrative: narrativeTextPipeline?.rules ?? [],
      },
      externalRuntime: runtimeInputs,
      promptAddition: effectivePromptAddition,
      processing: {
        registry: ctx.promptProcessors,
        context: {
          mode,
          signal: requestContext?.abortSignal ?? new AbortController().signal,
          ...(cardId ? { cardId } : {}),
          ...(timelineState && narrativePage ? { timeline: {
            timelineId: narrativePage.timeline.id,
            branchId: narrativePage.branch.id,
            revisionId: timelineState.revisionId,
            value: timelineState.value,
          } } : {}),
        },
      },
      resumeMessages: requestContext?.agentRun?.continuation?.messages,
      resumeProcessingSnapshot: requestContext?.agentRun?.continuation?.recovery?.processedPrompt,
    })
    prompt.promptBuildTrace.diagnostics.push(...(compiledToolSet.trace.diagnostics ?? []))
    if (!model) {
      prompt.promptBuildTrace.diagnostics.push({
        severity: 'warning',
        code: 'preset.model_unbound',
        message: `当前预设未绑定模型（${preset.rootNode.label || preset.id}），已跳过厂商载荷预览。`,
      })
    }
    for (const diagnostic of [...sessionTextPipeline.diagnostics, ...(narrativeTextPipeline?.diagnostics ?? [])]) {
      prompt.promptBuildTrace.diagnostics.push({
        severity: 'warning',
        code: diagnostic.code,
        message: diagnostic.message,
      })
    }
    if (narrativePage && !narrativeContext) {
      prompt.promptBuildTrace.diagnostics.push({
        severity: 'warning',
        code: 'narrative.context_unconfigured',
        message: 'No memory context source is configured. The legacy latest-100 view is not a frozen Narrative baseline.',
      })
    }
    if (compiledToolSet.tools.some(tool => tool.definition.id === 'official/codeact' || tool.definition.id === 'official/codeact_json')
      && !prompt.projection.messages.some(message => message.fragmentIds.includes('runtime.codeact.instructions'))) {
      prompt.promptBuildTrace.diagnostics.push({
        severity: 'warning',
        code: 'codeact.instructions_unmounted',
        message: 'CodeAct is enabled, but its tutorial anchor is absent or disabled. Mount the instructions in the selected preset.',
      })
    }
    prompt.toolExecutionScope = await createAgentToolScope(ctx, {
      base: prompt.toolExecutionScope,
      presetId: preset.id,
      approvalPolicy: preset.approvalPolicy,
      sessionId: session.id,
      runId,
      ...(narrativePage ? { narrative: { page: narrativePage, rules: narrativeTextPipeline!.rules } } : {}),
      narrativeSource,
      requestContext,
    })
    const attachmentHistory = branchTranscriptEntries(await requireAgents(ctx).listEntries(session.id), session.kind === 'timeline' ? narrativePage?.branch.headEntryId : session.headEntryId)
    mountMessageAttachments(prompt.toolExecutionScope, ctx.mediaAssets,
      [...attachmentHistory.flatMap(entry => entry.entry.kind === 'message' ? entry.entry.attachments ?? [] : []),
        ...(requestContext?.agentRun?.continuation?.messages.flatMap(message => message.role === 'user' ? message.attachments ?? [] : []) ?? []), ...attachments],
      compiledToolSet.tools.some(tool => tool.definition.id === 'official/codeact' || tool.definition.id === 'official/codeact_json'))
    if (isolated) {
      delete prompt.toolExecutionScope.state
    }
    const durationMs = readDurationMs(startedAt)
    ctx.logger?.info(`${mode} prompt build completed · ${prompt.messages.length} messages`, {
      event: 'prompt.build.completed',
      data: { ...references, messageCount: prompt.messages.length, durationMs, outcome: 'completed' },
      ...logContext,
    })
  } catch (error) {
    const durationMs = readDurationMs(startedAt)
    const failure = readLogFailure(error)
    ctx.logger?.error(`${mode} prompt build failed · ${failure.failureReason}`, {
      event: 'prompt.build.failed',
      data: {
        ...references,
        durationMs,
        ...failure,
        outcome: 'failed',
      },
      ...logContext,
    })
    throw error
  }
  const prepared = {
    classificationRules: (await resolveEffectiveTextPipeline(ctx,
      { kind: 'agent-session', sessionId: session.id }, 'classify')).rules,
    userInput,
    attachments,
    preset,
    model,
    tokenMultiplier: model
      ? (await readDocument<ProviderProfileContent>(ctx.documents, model.providerProfileId,
          applicationDocumentTypes.providerProfile)).content.tokenMultipliers?.[model.modelId] ?? 1
      : 1,
    narrativePage,
    narratives,
    prompt,
    variables: inspectedVariables,
    macroInspection,
    compiledToolSet,
    agentStepMessages: prompt.messages,
    agentPage,
    buildId,
    runId,
    session,
  }
  if (narrativeSource) await assertNarrativeExecutionSource(ctx, narrativeSource)
  return prepared
}

async function collectReferencedTurnMacros(
  ctx: Pick<AgentsRuntimeContext, 'promptResources' | 'agentTools'>,
  input: {
    preset: PromptResourceContent & { id: string }
    card?: CardSourceContent
    toolMounts: Array<{ toolId: string; defaultEnabled?: boolean }>
    promptAddition?: { content?: Array<{ content?: string }>; loreResourceIds?: string[] }
    availableInstallations: ReadonlyMap<string, string>
  },
): Promise<Set<string> | undefined> {
  const texts: string[] = []
  let hasDynamicProcessor = false
  const visitNode = (node: { enabled?: boolean; body?: string; capabilities?: unknown; children?: unknown[] }) => {
    if (node.enabled === false) return
    if (isRecordObject(node.capabilities) && typeof node.capabilities.processorId === 'string' && node.capabilities.processorId.length > 0) {
      hasDynamicProcessor = true
      return
    }
    if (typeof node.body === 'string' && node.body.length > 0) texts.push(node.body)
    if (Array.isArray(node.children)) {
      for (const child of node.children) {
        if (isRecordObject(child)) visitNode(child as typeof node)
      }
    }
  }
  visitNode(input.preset.rootNode)
  if (hasDynamicProcessor) return undefined

  if (input.card) {
    if (typeof input.card.description === 'string') texts.push(input.card.description)
    if (typeof input.card.opening?.content === 'string') texts.push(input.card.opening.content)
    for (const entry of input.card.lore?.entries ?? []) {
      if (typeof entry.content === 'string') texts.push(entry.content)
    }
  }
  for (const item of input.promptAddition?.content ?? []) {
    if (typeof item.content === 'string') texts.push(item.content)
  }

  const resourceIds = new Set<string>(input.promptAddition?.loreResourceIds ?? [])
  if (input.preset.useCardLore !== false) {
    for (const id of input.card?.promptResourceIds ?? []) resourceIds.add(id)
  }
  const presetLoreMounts = await ctx.promptResources.listLoreMounts({ source: { kind: 'preset', id: input.preset.id } })
  for (const mount of presetLoreMounts) {
    resourceIds.add(mount.resolvedLoreResourceId ?? mount.loreResourceId)
  }
  if (input.preset.useGlobalLore !== false) {
    const globalLoreMounts = await ctx.promptResources.listLoreMounts({ source: { kind: 'manual', id: 'global' } })
    for (const mount of globalLoreMounts) {
      resourceIds.add(mount.resolvedLoreResourceId ?? mount.loreResourceId)
    }
  }
  for (const mount of input.toolMounts) {
    if (mount.defaultEnabled === false) continue
    const definition = ctx.agentTools.list().find(tool => tool.id === mount.toolId)
    if (definition?.description) texts.push(definition.description)
    if (definition?.prompt?.guidance) texts.push(definition.prompt.guidance)
    if (definition?.prompt?.parameterDescriptions) {
      for (const desc of Object.values(definition.prompt.parameterDescriptions)) {
        if (typeof desc === 'string') texts.push(desc)
      }
    }
    for (const ref of definition?.prompt?.loreRefs ?? []) resourceIds.add(ref.resourceId)
  }

  for (const id of resourceIds) {
    const resource = await ctx.promptResources.getResource(id)
    if (!resource || resource.tombstoned || !isExtensionResourceAvailable(resource.metadata.origin, input.availableInstallations)) continue
    visitNode(resource.rootNode)
    if (hasDynamicProcessor) return undefined
  }
  return extractReferencedMacroNames(texts)
}

async function buildProviderPayloadPreview(input: {
  documents: DocumentStore
  messages: ProviderMessage[]
  model?: { providerProfileId: string; modelId: string }
}): Promise<OpenAIChatPayload | undefined> {
  if (!input.model) return undefined
  const providerProfile = await readDocument<ProviderProfileContent>(input.documents, input.model.providerProfileId, applicationDocumentTypes.providerProfile)
  const providerExtensionId = providerProfile.content.providerExtensionId
  if (providerExtensionId !== 'official.openai-compatible') return undefined
  return buildOpenAIChatPayload({
    messages: input.messages,
    modelId: input.model.modelId,
  })
}

function readDurationMs(startedAt: number): number {
  return Math.round((performance.now() - startedAt) * 100) / 100
}

function requireSessionPreset(session: AgentSession): string {
  if (!session.agentPresetId) throw new Error('Choose a Preset before starting this Timeline Session')
  return session.agentPresetId
}

async function activeTimelineBranch(ctx: AgentsRuntimeContext, sessionId: string): Promise<string | undefined> {
  const session = await requireAgents(ctx).getSession(sessionId)
  return session?.kind === 'timeline' ? (await ctx.narratives?.getTimeline(sessionId))?.activeBranchId : undefined
}

type PresetHeaderMetadata = {
  release?: NonNullable<PromptResourceContent['metadata']>['release']
  icon?: NonNullable<PromptResourceContent['metadata']>['icon']
  historyPolicy?: PromptResourceContent['historyPolicy']
  model?: PromptResourceContent['model']
  delivery?: PromptResourceContent['delivery']
  approvalPolicy?: PromptResourceContent['approvalPolicy']
  origin?: PromptResourceContent['origin']
  sourceArtifactRef?: PromptResourceContent['sourceArtifactRef']
  useCardLore?: boolean
  useCardText?: boolean
  useGlobalLore?: boolean
  useGlobalText?: boolean
  textUses?: PromptResourceContent['textUses']
}

function parsePresetHeaderMetadata(raw: string): PresetHeaderMetadata {
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new PromptResourceStoreError('prompt_resource.json_invalid', 'Invalid Prompt resource metadata JSON')
  }
  if (!isRecord(parsed)) {
    throw new PromptResourceStoreError('prompt_resource.json_invalid', 'Expected Prompt resource metadata JSON object')
  }
  return parsed as PresetHeaderMetadata
}

function applyDotPathPatch(
  base: import('@loom-studio/shared').JsonObject,
  patch: Record<string, import('@loom-studio/shared').JsonValue>,
): import('@loom-studio/shared').JsonObject {
  const next = structuredClone(base)
  for (const [rawPath, value] of Object.entries(patch)) {
    const normalizedPath = rawPath.startsWith('timeline.') ? rawPath.slice('timeline.'.length) : rawPath
    const segments = normalizedPath.split('.').map(part => part.trim()).filter(Boolean)
    if (segments.length === 0) continue
    if (segments.some(part => part === '__proto__' || part === 'constructor' || part === 'prototype')) continue
    let cursor: import('@loom-studio/shared').JsonObject = next
    for (let index = 0; index < segments.length - 1; index++) {
      const segment = segments[index]!
      const existing = cursor[segment]
      if (!existing || typeof existing !== 'object' || Array.isArray(existing)) {
        cursor[segment] = {}
      }
      cursor = cursor[segment] as import('@loom-studio/shared').JsonObject
    }
    cursor[segments[segments.length - 1]!] = structuredClone(value)
  }
  return next
}

function toAgentPresetSummary(header: PromptResourceHeader, metadata: PresetHeaderMetadata): AgentPresetSummary {
  return {
    id: header.id,
    version: header.version,
    resourceKind: header.resourceKind,
    rootNodeId: header.rootNodeId,
    label: header.label,
    ...((metadata.icon || metadata.release) ? {
      metadata: {
        ...(metadata.icon ? { icon: structuredClone(metadata.icon) } : {}),
        ...(metadata.release ? { release: structuredClone(metadata.release) } : {}),
      },
    } : {}),
    historyPolicy: metadata.historyPolicy ?? 'persistent',
    ...(metadata.model !== undefined ? { model: metadata.model } : {}),
    ...(metadata.delivery !== undefined ? { delivery: metadata.delivery } : {}),
    ...(metadata.approvalPolicy !== undefined ? { approvalPolicy: metadata.approvalPolicy } : {}),
    ...(metadata.useCardLore !== undefined ? { useCardLore: metadata.useCardLore } : {}),
    ...(metadata.useCardText !== undefined ? { useCardText: metadata.useCardText } : {}),
    ...(metadata.useGlobalLore !== undefined ? { useGlobalLore: metadata.useGlobalLore } : {}),
    ...(metadata.useGlobalText !== undefined ? { useGlobalText: metadata.useGlobalText } : {}),
    ...(metadata.textUses !== undefined ? { textUses: metadata.textUses } : {}),
    ...(metadata.origin ? { origin: metadata.origin } : {}),
    ...(metadata.sourceArtifactRef ? { sourceArtifactRef: metadata.sourceArtifactRef } : {}),
    createdAt: header.createdAt,
    updatedAt: header.updatedAt,
    ...(header.tombstoned ? { tombstoned: true } : {}),
  }
}
