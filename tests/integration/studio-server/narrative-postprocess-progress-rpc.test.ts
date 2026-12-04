import { describe, expect, it } from 'vitest'
import { callRpc, withStudioServer } from './helpers.js'

describe('Narrative postprocess progress RPC', () => {
  it('returns no progress for an unknown operation and rejects malformed operation ids', async () => {
    await withStudioServer(async port => {
      await expect(callRpc(port, 'application.getNarrativePostprocessProgress', {
        operationId: 'unknown-operation',
      })).resolves.toEqual({ progress: null })
      await expect(callRpc(port, 'application.getNarrativePostprocessProgress', {
        operationId: 'invalid operation id',
      })).rejects.toThrow()
    })
  })
})
