import type { ExtensionNarrativePostprocessProgress } from '@loom-studio/extension-sdk'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import type { RuntimeRequestContext } from '../types.js'
import { narrativeWriteContext } from './context.js'

type NarrativePostprocessRuntimeContext = Pick<ApplicationRuntimeContext,
  'narrativePostprocessors' | 'narratives'
>

const PROGRESS_TTL_MS = 15 * 60_000
const OPERATION_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/

type StoredNarrativePostprocessProgress = {
  operationId: string
  message: string
  current?: number
  total?: number
  updatedAt: number
}

export type NarrativePostprocessProgressView = {
  message: string
  current?: number
  total?: number
  updatedAt: string
}

export function createNarrativePostprocessRuntimeMethods(ctx: NarrativePostprocessRuntimeContext) {
  const requireNarratives = () => {
    if (!ctx.narratives) throw new Error('Narrative store is unavailable')
    return ctx.narratives
  }
  const progressByOperation = new Map<string, StoredNarrativePostprocessProgress>()

  function readOperationId(value: string | undefined): string | undefined {
    if (value === undefined) return undefined
    const operationId = value.trim()
    if (!OPERATION_ID_PATTERN.test(operationId)) throw new Error('Invalid narrative postprocess operation id')
    return operationId
  }

  function pruneProgress(now = Date.now()): void {
    for (const [operationId, progress] of progressByOperation) {
      if (now - progress.updatedAt > PROGRESS_TTL_MS) progressByOperation.delete(operationId)
    }
  }

  function recordProgress(operationId: string, progress: ExtensionNarrativePostprocessProgress): void {
    const now = Date.now()
    pruneProgress(now)
    progressByOperation.set(operationId, {
      operationId,
      message: progress.message,
      ...(progress.current === undefined ? {} : { current: progress.current }),
      ...(progress.total === undefined ? {} : { total: progress.total }),
      updatedAt: now,
    })
  }

  return {
    listNarrativePostprocessors: async (input: { timelineId: string; branchId: string }) => {
      const narratives = requireNarratives()
      const branch = await narratives.getBranch(input.branchId)
      if (!branch || branch.timelineId !== input.timelineId) throw new Error('Narrative branch not found')
      return {
        postprocessors: await ctx.narrativePostprocessors.list({
          scope: 'timeline', timelineId: input.timelineId, branchId: input.branchId,
        }),
      }
    },

    getNarrativePostprocessProgress: async (input: { operationId: string }): Promise<{
      progress: NarrativePostprocessProgressView | null
    }> => {
      const operationId = readOperationId(input.operationId)!
      const now = Date.now()
      pruneProgress(now)
      const progress = progressByOperation.get(operationId)
      return {
        progress: progress ? {
          message: progress.message,
          ...(progress.current === undefined ? {} : { current: progress.current }),
          ...(progress.total === undefined ? {} : { total: progress.total }),
          updatedAt: new Date(progress.updatedAt).toISOString(),
        } : null,
      }
    },

    applyNarrativePostprocessor: async (input: {
      timelineId: string
      branchId: string
      nodeId: string
      expectedHeadNodeId: string
      expectedRaw: string
      postprocessorKey: string
      operationId?: string
    }, requestContext?: RuntimeRequestContext) => {
      const operationId = readOperationId(input.operationId)
      try {
        const narratives = requireNarratives()
        const branch = await narratives.getBranch(input.branchId)
        if (!branch || branch.timelineId !== input.timelineId) throw new Error('Narrative branch not found')
        if (branch.headNodeId !== input.expectedHeadNodeId) throw new Error('Narrative branch changed before postprocessing')
        const node = await narratives.getNode(input.nodeId)
        if (!node || node.timelineId !== input.timelineId) throw new Error('Narrative node not found')
        if (node.kind !== 'narrative') throw new Error('Only assistant narrative nodes can be postprocessed')
        if (node.body.raw !== input.expectedRaw) throw new Error('Narrative node changed before postprocessing')
        const signal = requestContext?.abortSignal ?? new AbortController().signal
        const result = await ctx.narrativePostprocessors.processManual({
          key: input.postprocessorKey,
          text: node.body.raw,
          target: { scope: 'timeline', timelineId: input.timelineId, branchId: input.branchId },
          nodeId: input.nodeId,
          signal,
          ...(operationId ? { onProgress: (progress: ExtensionNarrativePostprocessProgress) => recordProgress(operationId, progress) } : {}),
        })
        if (result.text === node.body.raw) throw new Error('Narrative postprocessor did not change the text')
        const written = await narratives.editBranchNode({
          ...narrativeWriteContext(requestContext, 'application.applyNarrativePostprocessor'),
          timelineId: input.timelineId,
          branchId: input.branchId,
          nodeId: input.nodeId,
          expectedHeadNodeId: input.expectedHeadNodeId,
          expectedBody: { format: 'loom-markdown.v1', raw: input.expectedRaw },
          body: { format: 'loom-markdown.v1', raw: result.text },
        })
        return {
          timeline: written.timeline,
          branch: written.branch,
          replacements: written.replacements,
          diagnostics: result.diagnostics ?? [],
          mutation: { changesetId: written.commit.changesetId },
        }
      } finally {
        if (operationId) progressByOperation.delete(operationId)
      }
    },
  }
}
