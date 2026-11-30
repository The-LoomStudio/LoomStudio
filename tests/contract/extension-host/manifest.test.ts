import { parseExtensionManifest } from '@loom-studio/kernel/extension-host'
import { describe, expect, it } from 'vitest'

describe('extension manifest contract', () => {
  it('accepts client-worker modules without allowing DOM or server contributions', () => {
    const base = { manifestVersion: 2, id: 'example.worker', version: '1.0.0', displayName: 'Worker', engines: { studio: '*' } }
    const module = { id: 'logic', runtime: 'client-worker', entry: './worker.js', capabilities: { 'state.read': true, 'ui.notify': true } }
    expect(parseExtensionManifest({ ...base, modules: [module] }).modules?.[0]?.runtime).toBe('client-worker')
    expect(() => parseExtensionManifest({ ...base, modules: [{ ...module, contributes: { renderers: [{ id: 'panel' }] } }] }))
      .toThrow('cannot declare DOM or server contributions')
    expect(() => parseExtensionManifest({ ...base, modules: [{ ...module, contributes: { rpc: [{ name: 'example.worker.call' }] } }] }))
      .toThrow('cannot declare DOM or server contributions')
  })

  it('validates required manifest fields', () => {
    expect(() => parseExtensionManifest({ manifestVersion: 2 })).toThrow('Manifest id is required')
  })

  it('requires runtime contributions to use the package namespace', () => {
    const base = {
      manifestVersion: 2,
      id: 'example.secure',
      version: '0.0.0',
      displayName: 'Secure',
      engines: { studio: '^0.1.0' },
    } as const

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './dist/index.js',
        contributes: { rpc: [{ name: 'other.package.call' }] },
      }],
    })).toThrow('Manifest RPC must use package namespace')

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './dist/index.js',
        contributes: { documentTypes: [{ type: 'other.package.note' }] },
      }],
    })).toThrow('Manifest document type must use package namespace')
  })

  it('rejects package identities in Studio-reserved namespaces', () => {
    expect(() => parseExtensionManifest({
      manifestVersion: 2,
      id: 'application.custom',
      version: '0.0.0',
      displayName: 'Reserved',
      engines: { studio: '^0.1.0' },
    })).toThrow('reserved Studio namespace')
  })

  it('validates static Package presentation metadata', () => {
    const manifest = parseExtensionManifest({
      manifestVersion: 2,
      id: 'example.presented',
      version: '1.0.0',
      displayName: 'Presented',
      description: 'A presented extension.',
      icon: './icon.png',
      author: 'Loom Studio',
      homepage: 'https://example.com/extension',
      repository: 'https://github.com/example/extension',
      tags: ['prompt', 'developer-tool'],
      engines: { studio: '^0.1.0' },
    })
    expect(manifest.tags).toEqual(['prompt', 'developer-tool'])

    expect(() => parseExtensionManifest({ ...manifest, roles: ['prompt'] })).toThrow('use tags')
    expect(() => parseExtensionManifest({ ...manifest, homepage: 'javascript:alert(1)' })).toThrow('HTTP(S)')
    expect(() => parseExtensionManifest({ ...manifest, icon: './icon.svg' })).toThrow('PNG, JPEG, WebP, or GIF')
    expect(() => parseExtensionManifest({ ...manifest, tags: ['prompt', 'prompt'] })).toThrow('unique')
  })

  it('validates extension setting save modes', () => {
    const base = {
      manifestVersion: 2,
      id: 'example.settingModes',
      version: '0.0.0',
      displayName: 'Setting modes',
      engines: { studio: '^0.1.0' },
    } as const
    expect(parseExtensionManifest({
      ...base,
      contributes: { settings: [{ id: 'name', type: 'text', label: 'Name', default: '', saveMode: 'manual' }] },
    }).contributes?.settings?.[0]?.saveMode).toBe('manual')
    expect(() => parseExtensionManifest({
      ...base,
      contributes: { settings: [{ id: 'name', type: 'text', label: 'Name', default: '', saveMode: 'sometimes' }] },
    })).toThrow('saveMode')
  })

  it('validates client Renderer contributions and their surface scopes', () => {
    const base = {
      manifestVersion: 2,
      id: 'example.renderer',
      version: '0.0.0',
      displayName: 'Renderer',
      engines: { studio: '^0.1.0' },
    } as const
    const manifest = parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        contributes: {
          renderers: [{
            id: 'timeline-tail',
            name: 'Timeline Tail',
            surface: 'narrative.timeline.tail',
            instanceScope: 'timeline',
            adapter: 'shadow',
          }],
        },
      }],
    })
    expect(manifest.modules?.[0]?.contributes?.renderers?.[0]?.surface).toBe('narrative.timeline.tail')
    expect(manifest.modules?.[0]?.contributes?.renderers?.[0]?.adapter).toBe('shadow')

    expect(parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        contributes: { renderers: [{ id: 'background', name: 'Background', surface: 'shell.background', instanceScope: 'workspace' }] },
      }],
    }).modules?.[0]?.contributes?.renderers?.[0]?.surface).toBe('shell.background')

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './dist/index.js',
        contributes: { renderers: [{ id: 'tail', name: 'Tail', surface: 'narrative.timeline.tail', instanceScope: 'timeline' }] },
      }],
    })).toThrow('requires a client module')

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        contributes: { renderers: [{ id: 'tail', name: 'Tail', surface: 'narrative.timeline.tail', instanceScope: 'workspace' }] },
      }],
    })).toThrow('scope does not match surface')

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        contributes: { renderers: [{ id: 'background', name: 'Background', surface: 'shell.background', instanceScope: 'timeline' }] },
      }],
    })).toThrow('scope does not match surface')

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        contributes: { renderers: [{ id: 'tail', name: 'Tail', surface: 'narrative.timeline.tail', instanceScope: 'timeline', adapter: 'unsafe-dom' }] },
      }],
    })).toThrow('adapter is invalid')

    expect(parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        contributes: { renderers: [{ id: 'statistics', name: 'Statistics', surface: 'statistics.page', instanceScope: 'workspace' }] },
      }],
    }).modules?.[0]?.contributes?.renderers?.[0]?.surface).toBe('statistics.page')
  })

  it('validates provider data capability flags', () => {
    const base = {
      manifestVersion: 2,
      id: 'example.accounts',
      version: '0.0.0',
      displayName: 'Accounts',
      engines: { studio: '^0.1.0' },
    } as const
    expect(parseExtensionManifest({
      ...base,
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './dist/index.js',
        capabilities: { 'ai.profiles.read': true, 'ai.provider.read': true, 'events.subscribe': ['usage'] },
      }],
    }).modules?.[0]?.capabilities).toMatchObject({ 'ai.profiles.read': true, 'ai.provider.read': true, 'events.subscribe': ['usage'] })
    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './dist/index.js',
        capabilities: { 'ai.profiles.read': 'yes' },
      }],
    })).toThrow('must be a boolean')
  })

  it('validates manifest-declared Client Commands and Action Placements', () => {
    const base = {
      manifestVersion: 2,
      id: 'example.commands',
      version: '0.0.0',
      displayName: 'Commands',
      engines: { studio: '^0.1.0' },
    } as const
    const manifest = parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        contributes: {
          commands: [{ id: 'toggle', title: 'Toggle', icon: 'sparkles' }],
          actions: [
            { commandId: 'toggle', surface: 'composer.quick-actions', suggestedOrder: 10 },
            { commandId: 'toggle', surface: 'extension.workbench.actions', group: 'primary' },
          ],
        },
      }],
    })
    expect(manifest.modules?.[0]?.contributes?.commands?.[0]?.id).toBe('toggle')
    expect(manifest.modules?.[0]?.contributes?.actions).toHaveLength(2)

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        contributes: {
          commands: [{ id: 'toggle', title: 'Toggle' }],
          actions: [{ commandId: 'missing', surface: 'composer.quick-actions' }],
        },
      }],
    })).toThrow('undeclared Command')

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './dist/index.js',
        contributes: { commands: [{ id: 'toggle', title: 'Toggle' }] },
      }],
    })).toThrow('requires a client module')

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        contributes: {
          commands: [{ id: 'toggle', title: 'Toggle' }],
          actions: [
            { commandId: 'toggle', surface: 'composer.quick-actions' },
            { commandId: 'toggle', surface: 'composer.quick-actions' },
          ],
        },
      }],
    })).toThrow('placement must be unique')
  })

  it('validates Composer submit transform contributions and their capability', () => {
    const base = {
      manifestVersion: 2,
      id: 'example.composer-transform',
      version: '1.0.0',
      displayName: 'Composer Transform',
      engines: { studio: '^0.1.0' },
    } as const
    const manifest = parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        capabilities: { 'composer.submitTransform': true },
        contributes: {
          composerTransforms: [{ id: 'mojibake', surfaces: ['narrative', 'agent'], suggestedOrder: 10 }],
        },
      }],
    })
    expect(manifest.modules?.[0]?.contributes?.composerTransforms?.[0]).toMatchObject({
      id: 'mojibake', surfaces: ['narrative', 'agent'], suggestedOrder: 10,
    })

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './dist/index.js',
        capabilities: { 'composer.submitTransform': true },
        contributes: { composerTransforms: [{ id: 'mojibake', surfaces: ['narrative'] }] },
      }],
    })).toThrow('requires a client module')

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        capabilities: { 'composer.submitTransform': true },
        contributes: { composerTransforms: [{ id: 'mojibake', surfaces: ['workspace'] }] },
      }],
    })).toThrow('surfaces are invalid')

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/index.js',
        contributes: { composerTransforms: [{ id: 'mojibake', surfaces: ['narrative'] }] },
      }],
    })).toThrow('requires capabilities.composer.submitTransform')
  })

  it('validates declarative Setting contributions', () => {
    const base = {
      manifestVersion: 2,
      id: 'example.settings',
      version: '1.0.0',
      displayName: 'Settings',
      engines: { studio: '^0.1.0' },
    } as const
    const manifest = parseExtensionManifest({
      ...base,
      contributes: {
        settings: [
          { id: 'enabled', type: 'boolean', label: 'Enabled', default: true },
          { id: 'mode', type: 'select', label: 'Mode', default: 'quiet', options: [{ value: 'quiet', label: 'Quiet' }] },
          { id: 'intensity', type: 'range', label: 'Intensity', default: 5, min: 0, max: 10 },
        ],
      },
    })
    expect(manifest.contributes?.settings).toHaveLength(3)
    expect(() => parseExtensionManifest({
      ...base,
      contributes: { settings: [{ id: 'range', type: 'range', label: 'Range', default: 1 }] },
    })).toThrow('requires min and max')
    expect(() => parseExtensionManifest({
      ...base,
      contributes: { settings: [{ id: 'mode', type: 'select', label: 'Mode', default: 'missing', options: [{ value: 'quiet', label: 'Quiet' }] }] },
    })).toThrow('default must reference an option')
  })

  it('validates Package Prompt Resources and Agent Tool handlers', () => {
    const base = {
      manifestVersion: 2,
      id: 'example.capability-pack',
      version: '0.1.0',
      displayName: 'Capability Pack',
      engines: { studio: '^0.1.0' },
      contributes: {
        promptResources: [
          { id: 'lore', resourceKind: 'lore', source: './resources/setting.json' },
          {
            id: 'preset',
            resourceKind: 'preset',
            source: './resources/preset.json',
            loreMounts: [{ resourceId: 'lore' }],
            toolMounts: [
              { toolId: 'example.capability-pack/echo', defaultEnabled: true },
              { toolId: 'example.capability-pack/write', content: { targetAnchorId: '@chat.tools' } },
            ],
          },
        ],
        agentTools: [
          { id: 'example.capability-pack/echo', source: './resources/echo.tool.json' },
          { id: 'example.capability-pack/write', source: './resources/write.tool.json' },
        ],
      },
    } as const
    const manifest = parseExtensionManifest({
      ...base,
      modules: [{
        id: 'server',
        runtime: 'server',
        entry: './dist/index.js',
        contributes: {
          agentToolHandlers: [
            { toolId: 'example.capability-pack/echo' },
            { toolId: 'example.capability-pack/write' },
          ],
        },
      }],
    })
    expect(manifest.contributes?.promptResources).toHaveLength(2)
    expect(manifest.modules?.[0]?.contributes?.agentToolHandlers).toHaveLength(2)

    expect(() => parseExtensionManifest({
      ...base,
      modules: [{
        id: 'client',
        runtime: 'client',
        entry: './dist/client.js',
        contributes: { agentToolHandlers: [{ toolId: 'example.capability-pack/echo' }] },
      }],
    })).toThrow('requires a server module')
    expect(() => parseExtensionManifest({
      ...base,
      contributes: {
        ...base.contributes,
        agentTools: [{ id: 'other.package/echo', source: './resources/echo.tool.json' }],
      },
    })).toThrow('must use package namespace')
  })

  it('validates Package Text Transform Rule and Text Extractor declarations', () => {
    const base = {
      manifestVersion: 2,
      id: 'example.text-pipeline',
      version: '1.0.0',
      displayName: 'Text Pipeline',
      engines: { studio: '^0.1.0' },
    } as const
    const manifest = parseExtensionManifest({
      ...base,
      contributes: {
        transformRules: [{ id: 'hide-think', source: './resources/hide-think.json' }],
        textExtractors: [{ id: 'world-state', source: './resources/world-state.json' }],
      },
    })
    expect(manifest.contributes?.transformRules?.[0]?.id).toBe('hide-think')
    expect(manifest.contributes?.textExtractors?.[0]?.id).toBe('world-state')
    expect(() => parseExtensionManifest({
      ...base,
      contributes: { transformRules: [{ id: 'duplicate', source: './a.json' }, { id: 'duplicate', source: './b.json' }] },
    })).toThrow('id must be unique')
    expect(() => parseExtensionManifest({
      ...base,
      contributes: { textExtractors: [{ id: 'invalid id', source: '../extractor.json' }] },
    })).toThrow('id is invalid')
  })

  describe('Preset Setting references', () => {
    const parseMounts = (loreMounts: unknown[]) => parseExtensionManifest({
      manifestVersion: 2,
      id: 'example.references',
      version: '0.1.0',
      displayName: 'References',
      engines: { studio: '^0.1.0' },
      contributes: {
        promptResources: [
          { id: 'lore', resourceKind: 'lore', source: './setting.json' },
          { id: 'preset', resourceKind: 'preset', source: './preset.json', loreMounts },
        ],
      },
    })

    it.each([
      { resourceId: 'lore' },
      { reference: { kind: 'package', contributionId: 'lore' } },
      { reference: { kind: 'external', resourceId: 'missing-on-this-device' } },
      { reference: { kind: 'external', resourceId: 'external-setting', origin: {
        packageId: 'other.package', contributionId: 'knowledge', target: 'card',
      } } },
    ])('accepts supported references without requiring external resources in the package: %j', mount => {
      expect(() => parseMounts([mount])).not.toThrow()
    })

    it.each([
      {},
      { reference: null },
      { resourceId: 'lore', reference: { kind: 'package', contributionId: 'lore' } },
      { reference: { kind: 'unknown', resourceId: 'lore' } },
      { reference: { kind: 'package', contributionId: 'missing' } },
      { reference: { kind: 'package', contributionId: 'preset' } },
      { reference: { kind: 'external', resourceId: '' } },
      { reference: { kind: 'external', resourceId: 'external', origin: null } },
      { reference: { kind: 'external', resourceId: 'external', origin: {
        packageId: '', contributionId: 'knowledge', target: 'global',
      } } },
      { reference: { kind: 'external', resourceId: 'external', origin: {
        packageId: 'other.package', contributionId: 'knowledge', target: 'other',
      } } },
    ])('rejects malformed or unresolved package references: %j', mount => {
      expect(() => parseMounts([mount])).toThrow()
    })

    it('rejects duplicate package references across the legacy and current forms', () => {
      expect(() => parseMounts([
        { resourceId: 'lore' },
        { reference: { kind: 'package', contributionId: 'lore' } },
      ])).toThrow('must be unique')
    })

    it('rejects duplicate external references without conflating them with package IDs', () => {
      const external = { reference: { kind: 'external', resourceId: 'lore' } }
      expect(() => parseMounts([{ resourceId: 'lore' }, external])).not.toThrow()
      expect(() => parseMounts([external, external])).toThrow('must be unique')
    })
  })
})

describe('portable preset tool references', () => {
  const manifest = (toolMounts: unknown[], dependencies?: unknown[]) => ({
    manifestVersion: 2, id: 'example.consumer', version: '1.0.0', displayName: 'Consumer', engines: { studio: '*' }, dependencies,
    contributes: {
      agentTools: [{ id: 'example.consumer/local', source: './local.json' }],
      promptResources: [{ id: 'preset', resourceKind: 'preset', source: './preset.json', toolMounts }],
    },
  })
  it('accepts host, declared dependency and legacy local references without inventing definitions', () => {
    const mounts = [
      { toolId: 'example.consumer/local' },
      { reference: { kind: 'host', toolId: 'official/search_context' } },
      { reference: { kind: 'external', packageId: 'example.tools', contributionId: 'example.tools/search', target: 'global' } },
    ]
    expect(parseExtensionManifest(manifest(mounts, [{ id: 'example.tools', version: '^1.0.0' }])).contributes?.promptResources?.[0]?.toolMounts).toHaveLength(3)
    expect(() => parseExtensionManifest(manifest([mounts[2]]))).toThrow('declared dependency')
    expect(() => parseExtensionManifest(manifest([{ toolId: 'official/search_context' }]))).toThrow('undeclared Agent Tool')
    expect(() => parseExtensionManifest(manifest([{ toolId: 'example.consumer/local', reference: { kind: 'host', toolId: 'official/search_context' } }]))).toThrow('exactly one')
    expect(() => parseExtensionManifest(manifest([{ toolId: 'example.consumer/local' }, { reference: { kind: 'package', contributionId: 'example.consumer/local' } }]))).toThrow('unique')
  })
})
