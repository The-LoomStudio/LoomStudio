import type { DocumentTransaction } from '@loom-studio/kernel/document-store'
import type { NarrativeTimeline } from '../data/index.js'
import { extensionInstallationId } from '@loom-studio/extension-sdk'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import { listDocuments, readDocument, writeDocument } from '../foundation/document-store.js'
import { narrativeWriteContext, requireDocumentParticipant } from '../runtime/context.js'
import type {
  ExtensionInstallationContent,
  RuntimeRequestContext,
  TimelineExtensionParticipation,
  TimelineExtensionParticipationContent,
  UpdateTimelineExtensionParticipationInput,
} from '../types.js'
import { captureNarrativeExecutionSource, assertNarrativeExecutionSource, guardNarrativeWrite } from '../runtime/swipe-runtime.js'

type Context = Pick<ApplicationRuntimeContext, 'documents' | 'narratives' | 'createId' | 'dataEngine'>
type TimelineReader = {
  narratives?: { getTimeline(id: string): NarrativeTimeline | null | Promise<NarrativeTimeline | null> }
}

const activeTimelineWorkByDocuments = new WeakMap<object, Map<string, Set<AbortController>>>()

function activeWorkKey(timelineId: string, installationId: string): string {
  return `${timelineId}\0${installationId}`
}

function activeWorkRegistry(documents: object): Map<string, Set<AbortController>> {
  let registry = activeTimelineWorkByDocuments.get(documents)
  if (!registry) {
    registry = new Map()
    activeTimelineWorkByDocuments.set(documents, registry)
  }
  return registry
}

function abortTimelineExtensionWork(documents: object, timelineId: string, installationId: string): void {
  const registry = activeTimelineWorkByDocuments.get(documents)
  const key = activeWorkKey(timelineId, installationId)
  const controllers = registry?.get(key)
  if (!controllers) return
  for (const controller of [...controllers]) {
    controller.abort(new Error('Extension is no longer active in this Timeline'))
  }
}

export function hasActiveTimelineExtensionWork(documents?: object): boolean {
  if (!documents) return false
  const registry = activeTimelineWorkByDocuments.get(documents)
  if (!registry) return false
  for (const controllers of registry.values()) {
    if (controllers.size > 0) return true
  }
  return false
}

export function timelineExtensionParticipationId(timelineId: string): string {
  return `timeline-extension-participation:${timelineId}`
}

export async function readTimelineExtensionParticipation(
  documents: DocumentTransaction,
  timelineId: string,
): Promise<TimelineExtensionParticipation> {
  const document = await documents.get(timelineExtensionParticipationId(timelineId))
  if (!document) return { timelineId, version: 0, entries: [] }
  if (document.type !== applicationDocumentTypes.timelineExtensionParticipation) {
    throw new Error('Unexpected Timeline extension participation document type')
  }
  return { ...structuredClone(document.content) as TimelineExtensionParticipationContent, version: document.version }
}

export async function requireTimelineExtensionInstallation(
  ctx: TimelineReader,
  documents: DocumentTransaction,
  timelineId: string,
  installationId: string,
) {
  const timeline = await ctx.narratives?.getTimeline(timelineId)
  if (!timeline || timeline.deletedAt) throw new Error(`Narrative Timeline not found: ${timelineId}`)
  const installation = await readDocument<ExtensionInstallationContent>(
    documents, installationId, applicationDocumentTypes.extensionInstallation,
  )
  const { packageId, target } = installation.content
  if (installation.id !== extensionInstallationId(packageId, target)) {
    throw new Error('Extension installation identity does not match its content')
  }
  if (target.kind === 'card' && target.cardId !== timeline.createdFrom?.cardId) {
    throw new Error('Extension installation is outside this Timeline Card')
  }
  return installation
}

export function createTimelineExtensionParticipationMethods(ctx: Context) {
  return {
    subscribeTimelineExtensionTargets: (input: { installationId: string }, listener: () => void) =>
      ctx.dataEngine.subscribeCommits(commit => {
        if (commit.operations.some(operation => operation.entityId === input.installationId
          || operation.entityType === applicationDocumentTypes.timelineExtensionParticipation
          || operation.entityType === 'narrative.timeline')) listener()
      }),

    isTimelineExtensionActive: (input: { timelineId: string; installationId: string }) =>
      isTimelineExtensionActive(ctx, input.timelineId, input.installationId),

    listTimelineExtensionTargets: async (input: { installationId: string }) => {
      const configs = await listDocuments<TimelineExtensionParticipationContent>(
        ctx.documents, applicationDocumentTypes.timelineExtensionParticipation,
      )
      const targets: Array<{ scope: 'timeline'; timelineId: string; branchId: string }> = []
      for (const config of configs) {
        if (!config.content.entries.some(entry => entry.installationId === input.installationId && entry.enabled)) continue
        if (!await isTimelineExtensionActive(ctx, config.content.timelineId, input.installationId)) continue
        const timeline = await ctx.narratives?.getTimeline(config.content.timelineId)
        if (timeline && !timeline.deletedAt) targets.push({
          scope: 'timeline', timelineId: timeline.id, branchId: timeline.activeBranchId,
        })
      }
      return targets
    },

    getTimelineExtensionParticipation: async (input: { timelineId: string }) => {
      const timeline = await ctx.narratives?.getTimeline(input.timelineId)
      if (!timeline || timeline.deletedAt) throw new Error(`Narrative Timeline not found: ${input.timelineId}`)
      return readTimelineExtensionParticipation(ctx.documents, input.timelineId)
    },

    updateTimelineExtensionParticipation: async (
      input: UpdateTimelineExtensionParticipationInput,
      requestContext?: RuntimeRequestContext,
    ) => {
      if (typeof input.enabled !== 'boolean') throw new Error('Extension participation enabled must be a boolean')
      const timeline = await ctx.narratives?.getTimeline(input.timelineId)
      if (!timeline || timeline.deletedAt) throw new Error(`Narrative Timeline not found: ${input.timelineId}`)
      const result = await ctx.dataEngine.transact(
        narrativeWriteContext(requestContext, 'application.updateTimelineExtensionParticipation'),
        dataTx => requireDocumentParticipant(ctx).participateTransaction(dataTx, async documents => {
          const narratives = ctx.narratives!.transaction(dataTx)
          const currentTimeline = narratives.getTimeline(input.timelineId)
          if (!currentTimeline || currentTimeline.deletedAt) throw new Error(`Narrative Timeline not found: ${input.timelineId}`)
          const current = await readTimelineExtensionParticipation(documents, input.timelineId)
          if (current.version !== input.expectedVersion) throw new Error('Timeline extension participation version conflict')
          const entry = current.entries.find(candidate => candidate.installationId === input.installationId)
          if (!entry) throw new Error('Extension has not been adopted by this Timeline')
          if (input.enabled) {
            const installation = await requireTimelineExtensionInstallation({ narratives }, documents, input.timelineId, input.installationId)
            entry.installationVersion = installation.version
            entry.packageVersion = installation.content.packageVersion
            if (installation.content.source) entry.source = structuredClone(installation.content.source)
          }
          if (entry.enabled === input.enabled) throw new Error('Extension participation is already in the requested state')
          entry.enabled = input.enabled
          entry.generation = ctx.createId('extension-participation')
          const written = await writeDocument<TimelineExtensionParticipationContent>(documents, {
            id: timelineExtensionParticipationId(input.timelineId),
            type: applicationDocumentTypes.timelineExtensionParticipation,
            content: { timelineId: input.timelineId, entries: current.entries },
            expectedVersion: current.version,
          })
          return { ...written.content, version: written.version }
        }),
      )
      if (!input.enabled) {
        abortTimelineExtensionWork(ctx.documents, input.timelineId, input.installationId)
      }
      return { participation: result.value.value, mutation: { changesetId: result.commit.changesetId } }
    },
  }
}

export async function isTimelineExtensionActive(
  ctx: Pick<Context, 'documents' | 'narratives'>,
  timelineId: string,
  installationId: string,
): Promise<boolean> {
  const config = await readTimelineExtensionParticipation(ctx.documents, timelineId)
  const entry = config.entries.find(candidate => candidate.installationId === installationId)
  if (!entry?.enabled) return false
  const timeline = await ctx.narratives?.getTimeline(timelineId)
  if (!timeline || timeline.deletedAt) return false
  const installation = await ctx.documents.get(installationId)
  if (!installation || installation.type !== applicationDocumentTypes.extensionInstallation) return false
  const content = installation.content as ExtensionInstallationContent
  return content.packageId === entry.packageId
    && extensionInstallationId(content.packageId, content.target) === installationId
    && (content.target.kind === 'global' || content.target.cardId === timeline.createdFrom?.cardId)
}

export async function assertTimelineExtensionActive(
  ctx: TimelineReader,
  documents: DocumentTransaction,
  timelineId: string,
  installationId: string,
): Promise<void> {
  const current = await readTimelineExtensionParticipation(documents, timelineId)
  const entry = current.entries.find(candidate => candidate.installationId === installationId)
  if (!entry?.enabled) {
    throw new Error('Extension is not active in this Timeline')
  }
  const installation = await requireTimelineExtensionInstallation(ctx, documents, timelineId, installationId)
  if (installation.content.packageId !== entry.packageId) {
    throw new Error('Extension installation identity does not match Timeline participation')
  }
}

export async function beginTimelineExtensionWork(
  ctx: Pick<Context, 'documents' | 'narratives'>,
  input: { timelineId: string; installationId: string; signal?: AbortSignal },
) {
  input.signal?.throwIfAborted()
  await assertTimelineExtensionActive(ctx, ctx.documents, input.timelineId, input.installationId)
  const controller = new AbortController()
  const signal = input.signal ? AbortSignal.any([input.signal, controller.signal]) : controller.signal
  const registry = activeWorkRegistry(ctx.documents)
  const key = activeWorkKey(input.timelineId, input.installationId)
  let controllers = registry.get(key)
  if (!controllers) {
    controllers = new Set()
    registry.set(key, controllers)
  }
  controllers.add(controller)
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    controllers.delete(controller)
    if (controllers.size === 0) registry.delete(key)
    signal.removeEventListener('abort', dispose)
    controller.abort(new Error('Timeline extension work has finished'))
  }
  signal.addEventListener('abort', dispose, { once: true })
  return {
    timelineId: input.timelineId,
    installationId: input.installationId,
    signal,
    dispose,
    run: <T>(work: () => T): T => {
      if (signal.aborted) return Promise.reject(signal.reason) as unknown as T
      const value = work()
      if (value && typeof (value as unknown as PromiseLike<unknown>).then === 'function') {
        return new Promise((resolve, reject) => {
          const onAbort = () => reject(signal.reason)
          signal.addEventListener('abort', onAbort, { once: true })
          Promise.resolve(value).then(
            resolved => {
              signal.removeEventListener('abort', onAbort)
              if (signal.aborted) reject(signal.reason)
              else resolve(resolved)
            },
            error => {
              signal.removeEventListener('abort', onAbort)
              reject(error)
            },
          )
        }) as unknown as T
      }
      return value
    },
  }
}

export async function runTimelineExtensionWork<T>(
  ctx: Pick<ApplicationRuntimeContext, 'documents' | 'narratives' | 'dataEngine' | 'swipes'>,
  input: { timelineId: string; branchId?: string; installationId: string; signal?: AbortSignal },
  work: (execution: { signal: AbortSignal;
    narrativeSource: NonNullable<import('@loom-studio/extension-sdk').ExtensionTimelineExecution['narrativeSource']>;
    assertNarrativeSource(): Promise<void>; withNarrativeWrite<TValue>(work: () => TValue): TValue }) => Promise<T>,
): Promise<T> {
  const branchId = input.branchId ?? (await ctx.narratives?.getTimeline(input.timelineId))?.activeBranchId
  if (!branchId) throw new Error('Timeline work requires an existing Narrative Branch')
  const source = await captureNarrativeExecutionSource(ctx, { timelineId: input.timelineId, branchId })
  const narrativeSource = Object.freeze({
    timelineId: source.timelineId, branchId: source.branchId, nodeId: source.nodeId,
    groupId: source.groupId, candidateId: source.candidateId, generation: source.generation,
  })
  const scope = await beginTimelineExtensionWork(ctx, input)
  try {
    const result = await work({
      signal: scope.signal, narrativeSource,
      assertNarrativeSource: () => assertNarrativeExecutionSource(ctx, source),
      withNarrativeWrite: callback => guardNarrativeWrite(ctx, source, callback),
    })
    scope.signal.throwIfAborted()
    return result
  } finally {
    scope.dispose()
  }
}
