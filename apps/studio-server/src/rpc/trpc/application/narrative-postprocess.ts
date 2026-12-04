import type { JsonValue } from '@loom-studio/shared'
import { readOptionalString, readString } from '../../rpc-params.js'
import { jsonInput, procedure } from '../context.js'

export const narrativePostprocessProcedures = {
  'listNarrativePostprocessors': procedure.input(jsonInput((params: JsonValue | undefined) => ({
    timelineId: readString(params, 'timelineId'),
    branchId: readString(params, 'branchId'),
  }))).query(({ ctx, input }) => ctx.runtime.listNarrativePostprocessors(input)),

  'applyNarrativePostprocessor': procedure.input(jsonInput((params: JsonValue | undefined) => ({
    timelineId: readString(params, 'timelineId'),
    branchId: readString(params, 'branchId'),
    nodeId: readString(params, 'nodeId'),
    expectedHeadNodeId: readString(params, 'expectedHeadNodeId'),
    expectedRaw: readString(params, 'expectedRaw'),
    postprocessorKey: readString(params, 'postprocessorKey'),
    operationId: readOptionalString(params, 'operationId'),
  }))).mutation(({ ctx, input }) => ctx.runtime.applyNarrativePostprocessor(input, ctx.request)),

  'getNarrativePostprocessProgress': procedure.input(jsonInput((params: JsonValue | undefined) => ({
    operationId: readString(params, 'operationId'),
  }))).query(({ ctx, input }) => ctx.runtime.getNarrativePostprocessProgress(input)),
}
