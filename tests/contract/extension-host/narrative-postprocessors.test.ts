import { describe, expect, it, vi } from 'vitest'
import type { ExtensionHostOptions } from '@loom-studio/kernel/extension-host'
import { createExtensionFixture, createExtensionHostHarness } from './helpers.js'

const lease = {
  timelineId: 'timeline-1',
  installationId: 'extension-installation:["global","example.postprocess"]',
  installationVersion: 1,
  generation: 'generation-1',
}

function fixture(capabilities: Record<string, boolean>, source?: string) {
  return createExtensionFixture('narrative-postprocess', {
    manifest: {
      manifestVersion: 2,
      id: 'example.postprocess',
      version: '1.0.0',
      displayName: 'Narrative Postprocessor',
      participation: 'timeline',
      engines: { studio: '^0.1.0' },
      modules: [{
        id: 'server', runtime: 'server', entry: './dist/index.js', capabilities,
      }],
    },
    source: source ?? `export function activate(ctx) {
      ctx.narrative.registerPostprocessor({
        id: 'example.postprocess/rewrite',
        label: '修改正文',
        description: '单独使用工具处理当前叙事正文',
        process: async input => ({ text: 'processed:' + input.text })
      })
    }`,
  })
}

describe('Extension narrative postprocessor contract', () => {
  it('registers inside Timeline work and borrows a plugin credential only through the Host closure', async () => {
    const registerNarrativePostprocessor = vi.fn<NonNullable<ExtensionHostOptions['registerNarrativePostprocessor']>>(() => ({ dispose() {} }))
    const credentialInputs: Array<Parameters<NonNullable<ExtensionHostOptions['useExtensionCredential']>>[0]> = []
    const useExtensionCredential: NonNullable<ExtensionHostOptions['useExtensionCredential']> = async (
      input, _signal, operation,
    ) => {
      credentialInputs.push(input)
      return await operation('secret-value')
    }
    const timelineWorkInputs: Array<Parameters<NonNullable<ExtensionHostOptions['runTimelineWork']>>[0]> = []
    const runTimelineWork: NonNullable<ExtensionHostOptions['runTimelineWork']> = async (input, work) => {
      timelineWorkInputs.push(input)
      return await work({ lease, signal: new AbortController().signal })
    }
    const harness = createExtensionHostHarness({
      registerNarrativePostprocessor,
      useExtensionCredential,
      runTimelineWork,
      assertTimelineWork: async () => undefined,
    })
    const source = `export function activate(ctx) {
      ctx.narrative.registerPostprocessor({
        id: 'example.postprocess/rewrite',
        label: '修改正文',
        description: '单独使用工具处理当前叙事正文',
        process: async input => {
          input.reportProgress?.({ message: 'Processing step 1 of 2…', current: 1, total: 2 })
          return {
            text: await ctx.credentials.use({ key: 'apiKey' }, async value => value + ':' + input.text)
          }
        }
      })
    }`
    await harness.extensionHost.discover(fixture({ 'narrative.postprocess': true, 'credentials.use': true }, source))
    await expect(harness.extensionHost.activate('example.postprocess', 'server')).resolves.toMatchObject({ instance: { state: 'active' } })
    const processor = registerNarrativePostprocessor.mock.calls[0]![0]
    expect(processor).toMatchObject({
      id: 'example.postprocess/rewrite',
      label: '修改正文',
      description: '单独使用工具处理当前叙事正文',
    })
    const reportProgress = vi.fn()
    await expect(processor.process({
      mode: 'manual',
      text: 'body',
      nodeId: 'node-1',
      target: { scope: 'timeline', timelineId: 'timeline-1', branchId: 'branch-1' },
      signal: new AbortController().signal,
      reportProgress,
    })).resolves.toEqual({ text: 'secret-value:body' })
    expect(reportProgress).toHaveBeenCalledWith({ message: 'Processing step 1 of 2…', current: 1, total: 2 })
    expect(timelineWorkInputs[0]).toMatchObject({ timelineId: 'timeline-1', branchId: 'branch-1' })
    expect(credentialInputs).toEqual([
      { packageId: 'example.postprocess', target: { kind: 'global' }, scope: { kind: 'global' }, key: 'apiKey' },
    ])
  })

  it('requires narrative.postprocess and credentials.use capabilities', async () => {
    for (const [capabilities, source] of [
      [{ 'credentials.use': true }, undefined],
      [{ 'narrative.postprocess': true }, `export function activate(ctx) {
        ctx.narrative.registerPostprocessor({
          id: 'example.postprocess/rewrite', label: 'Rewrite', process: async () => ({ text: 'x' })
        });
        await ctx.credentials.use({ key: 'apiKey' }, async value => value)
      }`],
    ] as const) {
      const registerNarrativePostprocessor = vi.fn(() => ({ dispose() {} }))
      const harness = createExtensionHostHarness({ registerNarrativePostprocessor })
      await harness.extensionHost.discover(fixture(capabilities, source))
      await expect(harness.extensionHost.activate('example.postprocess', 'server')).resolves.toMatchObject({ instance: { state: 'activation_failed' } })
      expect(registerNarrativePostprocessor).not.toHaveBeenCalled()
    }
  })

  it('rejects processor ids outside the package namespace', async () => {
    const registerNarrativePostprocessor = vi.fn(() => ({ dispose() {} }))
    const harness = createExtensionHostHarness({ registerNarrativePostprocessor })
    const source = `export function activate(ctx) {
      ctx.narrative.registerPostprocessor({
        id: 'another.package/rewrite', label: 'Rewrite', process: async () => ({ text: 'x' })
      })
    }`
    await harness.extensionHost.discover(fixture({ 'narrative.postprocess': true }, source))
    await expect(harness.extensionHost.activate('example.postprocess', 'server')).resolves.toMatchObject({ instance: { state: 'activation_failed' } })
    expect(registerNarrativePostprocessor).not.toHaveBeenCalled()
  })
})
