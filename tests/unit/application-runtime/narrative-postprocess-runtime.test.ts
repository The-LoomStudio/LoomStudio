import { describe, expect, it } from 'vitest'
import { createNarrativePostprocessRegistry } from '../../../packages/application-runtime/src/extensions/narrative-postprocessors.js'
import { createNarrativePostprocessRuntimeMethods } from '../../../packages/application-runtime/src/runtime/narrative-postprocess-runtime.js'

describe('Narrative postprocess runtime progress', () => {
  it('stores progress only for the active manual operation and clears it after commit', async () => {
    const registry = createNarrativePostprocessRegistry()
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    registry.register({
      id: 'pkg/progress',
      label: '修改正文',
      process: async input => {
        input.reportProgress?.({ message: 'Processing step 1 of 2…', current: 1, total: 2 })
        await gate
        input.reportProgress?.({ message: 'Merging rewritten parts…', current: 2, total: 2 })
        return { text: 'rewritten' }
      },
    }, { packageId: 'pkg', target: { kind: 'global' } })
    const node = { id: 'node-1', timelineId: 'timeline-1', kind: 'narrative', body: { format: 'loom-markdown.v1', raw: 'original' } }
    const branch = { id: 'branch-1', timelineId: 'timeline-1', headNodeId: 'node-1' }
    const methods = createNarrativePostprocessRuntimeMethods({
      narrativePostprocessors: registry,
      narratives: {
        getBranch: async () => branch,
        getNode: async () => node,
        editBranchNode: async () => ({
          timeline: { id: 'timeline-1' },
          branch: { ...branch, headNodeId: 'node-2' },
          replacements: [],
          commit: { changesetId: 'changeset-1' },
        }),
      },
    } as never)

    const operation = methods.applyNarrativePostprocessor({
      timelineId: 'timeline-1',
      branchId: 'branch-1',
      nodeId: 'node-1',
      expectedHeadNodeId: 'node-1',
      expectedRaw: 'original',
      postprocessorKey: 'pkg/progress',
      operationId: 'operation-1',
    })
    await Promise.resolve()
    await Promise.resolve()
    await expect(methods.getNarrativePostprocessProgress({ operationId: 'operation-1' })).resolves.toMatchObject({
      progress: { message: 'Processing step 1 of 2…', current: 1, total: 2 },
    })
    release()
    await expect(operation).resolves.toMatchObject({ mutation: { changesetId: 'changeset-1' } })
    await expect(methods.getNarrativePostprocessProgress({ operationId: 'operation-1' })).resolves.toEqual({ progress: null })
  })

  it('rejects malformed operation ids and leaves unknown operations empty', async () => {
    const methods = createNarrativePostprocessRuntimeMethods({
      narrativePostprocessors: createNarrativePostprocessRegistry(),
      narratives: undefined,
    } as never)
    await expect(methods.getNarrativePostprocessProgress({ operationId: 'bad id with spaces' })).rejects.toThrow('Invalid narrative postprocess operation id')
    await expect(methods.getNarrativePostprocessProgress({ operationId: 'missing-operation' })).resolves.toEqual({ progress: null })
  })
})
