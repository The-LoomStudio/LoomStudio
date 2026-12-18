import { expect, it } from 'vitest'
import { createExtensionFixture, createExtensionHostHarness } from './helpers.js'

it('requires Timeline scope and capability, then respects aborted work signal after async reads', async () => {
  const controller = new AbortController()
  const harness = createExtensionHostHarness({
    runTimelineWork: async (_input, work) => work({ signal: controller.signal }),
    readExtensionNarrative: async target => {
      controller.abort(new Error('aborted'))
      return { source: { ...target, throughNodeId: null, nodeIds: [], digest: 'empty' }, nodes: [], complete: true }
    },
  })
  for (const capability of [false, true]) {
    const id = capability ? 'example.reader' : 'example.denied'
    await harness.extensionHost.discover(createExtensionFixture(id, {
      manifest: { manifestVersion: 3, id, displayName: id, version: '1.0.0', participation: 'timeline', engines: { studio: '^0.1.0' },
        modules: [{ id: 'server', runtime: 'server', entry: './dist/index.js', capabilities: { 'narrative.read': capability },
          contributes: { rpc: [{ name: `${id}.read` }] } }] },
      source: `export function activate(ctx) {
        ctx.rpc.register('${id}.read', p => {
          const read = () => ctx.narrative.read({ selection: { kind: 'tail', count: 1 } });
          return p.managed ? ctx.timeline.run({ scope: 'timeline', timelineId: 't', branchId: 'b' }, read) : read();
        });
      }`,
    }))
    await harness.extensionHost.activate(id, 'server')
  }
  try {
    await expect(harness.kernel.callRpc('example.denied.read', { managed: true })).rejects.toThrow('narrative.read')
    await expect(harness.kernel.callRpc('example.reader.read', {})).rejects.toThrow('ctx.timeline.run')
    await expect(harness.kernel.callRpc('example.reader.read', { managed: true })).rejects.toThrow('aborted')
  } finally { await harness.extensionHost.disposeAll() }
})
