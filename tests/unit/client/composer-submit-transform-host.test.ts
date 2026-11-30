import type { ClientExtensionActivationContext } from '@loom-studio/extension-sdk'
import { describe, expect, it, vi } from 'vitest'
import { createUnavailableClientExtensionDataApi } from '../../support/client/client-extension-data.js'
import { createClientExtensionHost, type ManagedClientExtensionPackage } from '../../../apps/studio-client/src/features/extension-renderers/model/client-extension-host.js'
import { createComposerSubmitTransformRegistry } from '../../../apps/studio-client/src/features/extension-renderers/model/composer-submit-transform-registry.js'
import { createClientRendererHost } from '../../../apps/studio-client/src/shared/extension-renderer-runtime/client-renderer-host.js'

function packageWithTransform(enabled = true): ManagedClientExtensionPackage {
  return {
    packageId: 'example.composer',
    version: '1.0.0',
    displayName: 'Composer Example',
    tags: [],
    available: true,
    sourceKinds: ['repository'],
    modules: [{
      packageId: 'example.composer',
      moduleId: 'client',
      runtimeKind: 'client',
      entryUrl: '/extensions/example.composer/1.0.0/files/client.js',
      requestedCapabilities: { 'composer.submitTransform': true },
      desired: { enabled },
      contributions: {
        composerTransforms: [{ id: 'mojibake', surfaces: ['narrative', 'agent'], suggestedOrder: 10 }],
      },
    }],
  }
}

describe('Client extension Composer submit transforms', () => {
  it('registers and disposes a declared transform with the module lifecycle', async () => {
    const registry = createComposerSubmitTransformRegistry()
    const loadModule = vi.fn(async () => ({
      activate: (context: ClientExtensionActivationContext) => {
        context.composerTransforms.register('mojibake', input => ({ content: `transformed:${input.content}` }))
      },
    }))
    const host = createClientExtensionHost({
      data: createUnavailableClientExtensionDataApi(),
      rendererHost: createClientRendererHost(),
      loadModule,
      composerTransforms: registry,
    })
    const extensionPackage = packageWithTransform()
    try {
      await host.reconcile([extensionPackage])
      expect(registry.registrations()).toHaveLength(1)
      expect(registry.apply({ surface: 'narrative', mode: 'roleplay', content: 'hello', attachmentCount: 0 })).toEqual({
        content: 'transformed:hello',
        applied: ['mojibake'],
      })
      expect(registry.apply({ surface: 'agent', content: 'hello', attachmentCount: 0 }).content).toBe('transformed:hello')
      await host.reconcile([packageWithTransform(false)])
      expect(registry.registrations()).toEqual([])
      expect(registry.apply({ surface: 'narrative', content: 'hello', attachmentCount: 0 }).content).toBe('hello')
    } finally {
      await host.dispose()
    }
  })

  it('reports transform failures without blocking the submission', async () => {
    const registry = createComposerSubmitTransformRegistry()
    const host = createClientExtensionHost({
      data: createUnavailableClientExtensionDataApi(),
      rendererHost: createClientRendererHost(),
      composerTransforms: registry,
      loadModule: async () => ({
        activate: context => {
          context.composerTransforms.register('mojibake', () => { throw new Error('transform exploded') })
        },
      }),
    })
    try {
      await host.reconcile([packageWithTransform()])
      expect(registry.apply({ surface: 'narrative', content: 'hello', attachmentCount: 0 })).toEqual({ content: 'hello', applied: [] })
      expect(host.diagnostics().some(item => item.code === 'client-extension.composer_transform_failed')).toBe(true)
    } finally {
      await host.dispose()
    }
  })

  it('degrades a module when a declared transform is not registered', async () => {
    const registry = createComposerSubmitTransformRegistry()
    const host = createClientExtensionHost({
      data: createUnavailableClientExtensionDataApi(),
      rendererHost: createClientRendererHost(),
      composerTransforms: registry,
      loadModule: async () => ({ activate: () => undefined }),
    })
    try {
      await host.reconcile([packageWithTransform()])
      expect(registry.registrations()).toEqual([])
      expect(host.diagnostics().some(item => item.code === 'client-extension.composer_transform_not_registered')).toBe(true)
    } finally {
      await host.dispose()
    }
  })
})
