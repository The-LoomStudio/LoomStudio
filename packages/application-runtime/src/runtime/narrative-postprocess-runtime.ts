import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import type { RuntimeRequestContext } from '../types.js'
import { narrativeWriteContext } from './context.js'

type NarrativePostprocessRuntimeContext = Pick<ApplicationRuntimeContext,
  'narrativePostprocessors' | 'narratives'
>

export function createNarrativePostprocessRuntimeMethods(ctx: NarrativePostprocessRuntimeContext) {
  const requireNarratives = () => {
    if (!ctx.narratives) throw new Error('Narrative store is unavailable')
    return ctx.narratives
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

    applyNarrativePostprocessor: async (input: {
      timelineId: string
      branchId: string
      nodeId: string
      expectedHeadNodeId: string
      expectedRaw: string
      postprocessorKey: string
    }, requestContext?: RuntimeRequestContext) => {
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
    },
  }
}
