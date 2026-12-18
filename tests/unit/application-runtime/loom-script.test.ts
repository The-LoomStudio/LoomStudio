import { createApplicationRuntime } from '@loom-studio/application-runtime'
import { createApplicationRuntimeContext } from '../../../packages/application-runtime/src/foundation/application-context.js'
import { createLoomScriptsRuntimeMethods } from '../../../packages/application-runtime/src/runtime/loom-scripts-runtime.js'
import { createBlobStore } from '@loom-studio/kernel/asset-store'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createNarrativeStore, createPromptResourceStore } from '@loom-studio/application-runtime/data'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseLoomScriptSource, serializeLoomScriptMetadata } from '../../../packages/application-runtime/src/scripts/loom-script-codec.js'
import { snapshotLoomScriptMounts } from '../../../packages/application-runtime/src/scripts/loom-script-resolution.js'

const roots: string[] = []

afterEach(async () => {
  await Promise.all(roots.splice(0).map(root => rm(root, { recursive: true, force: true })))
})

describe('Loom Script codec and store', () => {
  it('commits a scope import and disabled initial mount together, preserving declared ordering', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const target = { kind: 'card' as const, cardId: 'role' }
      const source = '---\nid: scoped.rule\nname: Scoped\nregex: x\norder: 17\n---\ny'
      const { script } = await runtime.importLoomScript({ owner: target, fileName: 'rule.md', source, mount: { target } })
      const restarted = createApplicationRuntime(fixture)
      expect((await restarted.listLoomScriptMounts({ target })).mounts).toEqual([
        expect.objectContaining({ scriptDocumentId: script.id, target, orderIndex: 17, enabled: false,
          grantedCapabilities: [], settings: {}, runtimeRevision: 0 }),
      ])
      expect((await restarted.exportLoomScript({ scriptDocumentId: script.id })).artifact.source).toBe(source)
    } finally { await fixture.dataEngine.close() }
  })

  it('rolls back the script document when its initial mount cannot be created', async () => {
    const fixture = await createFixture()
    const runtime = createLoomScriptsRuntimeMethods({ ...createApplicationRuntimeContext(fixture), createId: prefix => {
      if (prefix === 'loom-script-mount') throw new Error('mount write unavailable')
      return `${prefix}-rollback`
    } })
    try {
      await expect(runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'script.loom.js', source: source(),
        mount: { target: { kind: 'user' }, orderIndex: 3 } })).rejects.toThrow('mount write unavailable')
      expect((await runtime.listLoomScripts()).scripts).toEqual([])
      expect((await runtime.listLoomScriptMounts()).mounts).toEqual([])
    } finally { await fixture.dataEngine.close() }
  })

  it('persists Markdown ordering without rewriting or restarting, and deletes its adoptions', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const source = '---\nid: example.md\nname: Rule\nregex: x\norder: 10\n---\ny'
      const { script } = await runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'rule.md', source })
      expect(script.source.mediaType).toBe('text/markdown')
      const { mount } = await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: script.id, orderIndex: 10 })
      const enabled = (await runtime.updateLoomScriptMount({ mountId: mount.id, expectedVersion: mount.version, enabled: true, orderIndex: 10, grantedCapabilities: [] })).mount
      await runtime.reorderLoomScripts({ groups: [{ owner: { kind: 'user' }, scriptIds: [script.id], groupOrder: 0 }] })
      const restartedRuntime = createApplicationRuntime(fixture)
      expect((await restartedRuntime.listLoomScriptMounts()).mounts[0]).toMatchObject({ orderIndex: 0, enabled: true, runtimeRevision: enabled.runtimeRevision, origin: { groupOrder: 0 } })
      expect((await restartedRuntime.exportLoomScript({ scriptDocumentId: script.id })).artifact.source).toBe(source)
      await expect(runtime.reorderLoomScripts({ target: { kind: 'card', cardId: 'other' }, groups: [{ owner: { kind: 'user' }, scriptIds: [script.id] }] })).rejects.toThrow('Adopt')
      await runtime.deleteLoomScript({ scriptDocumentId: script.id, expectedVersion: script.version })
      expect((await runtime.listLoomScriptMounts()).mounts).toEqual([])
      expect((await runtime.listLoomScripts()).scripts).toEqual([])
    } finally { await fixture.dataEngine.close() }
  })

  it('resolves precedence before reading invalid obsolete settings and can browse disabled mounts', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const code = hostSource('client').replace('// ==/LoomScript==',
        '// @setting {"key":"obsolete","label":"旧配置","type":"string","default":"old"}\n// ==/LoomScript==')
      const { script } = await runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'obsolete.loom.js', source: code })
      const { mount: global } = await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: script.id, orderIndex: 0 })
      await runtime.updateLoomScriptMount({ mountId: global.id, expectedVersion: global.version, enabled: false,
        orderIndex: 0, grantedCapabilities: [], settings: { obsolete: 'saved' } })
      const { mount: role } = await runtime.createLoomScriptMount({ target: { kind: 'card', cardId: 'role' }, scriptDocumentId: script.id, orderIndex: 0 })
      await runtime.updateLoomScript({ scriptDocumentId: script.id, expectedVersion: script.version, fileName: 'obsolete.loom.js', source: hostSource('client') })
      expect((await runtime.resolveLoomScriptRendererMounts({ cardId: 'role' })).mounts).toEqual([
        expect.objectContaining({ mountId: role.id, enabled: false, settings: {} }),
      ])
      expect((await runtime.resolveLoomScriptRendererMounts()).mounts).toEqual([
        expect.objectContaining({ mountId: global.id, enabled: false, settings: {} }),
      ])
      expect((await runtime.getLoomScriptSettings({ mountId: global.id })).validationError).toContain('obsolete')
    } finally { await fixture.dataEngine.close() }
  })

  it('stores configuration separately, captures it only on activation/refresh, and lets explicit role OFF mask global', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const configuredSource = hostSource('client').replace('// ==/LoomScript==',
        '// @setting {"key":"caption","label":"显示名称","type":"string","default":"旁白"}\n// @setting {"key":"size","label":"字号","type":"number","default":12,"min":8,"max":40}\n// ==/LoomScript==')
      const { script } = await runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'settings.loom.js', source: configuredSource })
      const { mount: global } = await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: script.id, orderIndex: 0 })
      const enabledGlobal = (await runtime.updateLoomScriptMount({ mountId: global.id, expectedVersion: global.version,
        enabled: true, orderIndex: 0, grantedCapabilities: ['state.read', 'runtime.client'], settings: { caption: '记录员' } })).mount
      const globalBefore = (await runtime.resolveLoomScriptRendererMounts()).mounts[0]!
      expect(globalBefore.settings).toEqual({ caption: '记录员', size: 12 })
      const saved = (await runtime.updateLoomScriptMount({ mountId: global.id, expectedVersion: enabledGlobal.version,
        enabled: true, orderIndex: 0, grantedCapabilities: enabledGlobal.grantedCapabilities, settings: { caption: '作者' } })).mount
      const globalAfter = (await runtime.resolveLoomScriptRendererMounts()).mounts[0]!
      expect(globalAfter.mountVersion).toBe(globalBefore.mountVersion)
      expect(globalAfter.settings).toEqual(globalBefore.settings)
      expect((await runtime.exportLoomScript({ scriptDocumentId: script.id })).artifact.source).toBe(configuredSource)
      expect((await runtime.getLoomScript({ scriptDocumentId: script.id })).script.version).toBe(script.version)
      await expect(runtime.updateLoomScriptMount({ mountId: global.id, expectedVersion: saved.version, enabled: true,
        orderIndex: 0, grantedCapabilities: saved.grantedCapabilities, settings: { size: 100 } })).rejects.toThrow()

      const { mount: role } = await runtime.createLoomScriptMount({ target: { kind: 'card', cardId: 'role' }, scriptDocumentId: script.id, orderIndex: 0 })
      expect((await runtime.resolveLoomScriptRendererMounts({ cardId: 'role' })).mounts).toEqual([
        expect.objectContaining({ mountId: role.id, enabled: false }),
      ])
      const roleEnabled = (await runtime.updateLoomScriptMount({ mountId: role.id, expectedVersion: role.version,
        enabled: true, orderIndex: 0, grantedCapabilities: ['state.read', 'runtime.client'], settings: { size: 18 } })).mount
      expect((await runtime.resolveLoomScriptRendererMounts({ cardId: 'role' })).mounts).toEqual([
        expect.objectContaining({ mountId: role.id, settings: { caption: '记录员', size: 18 } }),
      ])
      await runtime.refreshLoomScriptMount({ mountId: global.id, expectedVersion: saved.version })
      expect((await runtime.resolveLoomScriptRendererMounts({ cardId: 'role' })).mounts[0]?.settings).toEqual({ caption: '记录员', size: 18 })
      const roleRefreshed = (await runtime.refreshLoomScriptMount({ mountId: role.id, expectedVersion: roleEnabled.version })).mount
      expect((await runtime.resolveLoomScriptRendererMounts({ cardId: 'role' })).mounts[0]?.settings).toEqual({ caption: '作者', size: 18 })
      expect((await runtime.resolveLoomScriptRendererMounts({ cardId: 'different-role' })).mounts[0]?.mountId).toBe(global.id)
      expect(await runtime.getLoomScriptSettings({ mountId: role.id })).toMatchObject({
        saved: { size: 18 }, adopted: { caption: '作者', size: 18 }, effective: { caption: '作者', size: 18 },
      })
      await runtime.updateLoomScript({ scriptDocumentId: script.id, expectedVersion: script.version, fileName: 'settings.loom.js',
        source: configuredSource.split('\n').filter(line => !line.includes('"key":"size"')).join('\n') })
      const obsolete = await runtime.getLoomScriptSettings({ mountId: role.id })
      expect(obsolete.validationError).toContain('size')
      expect(obsolete.saved).toEqual({ size: 18 })
      expect(obsolete.effective).toBeUndefined()
      const cleared = (await runtime.updateLoomScriptMount({ mountId: role.id, expectedVersion: roleRefreshed.version,
        enabled: true, orderIndex: 0, grantedCapabilities: roleRefreshed.grantedCapabilities, settings: {} })).mount
      expect((await runtime.getLoomScriptSettings({ mountId: role.id })).validationError).toBeUndefined()
      await runtime.deleteLoomScriptMount({ mountId: role.id, expectedVersion: cleared.version })
      expect((await runtime.resolveLoomScriptRendererMounts({ cardId: 'role' })).mounts[0]?.mountId).toBe(global.id)

    } finally { await fixture.dataEngine.close() }
  })

  it('captures the current revision on activation before source edits without startup repair', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const { script } = await runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'snapshot.loom.js', source: source() })
      const { mount } = await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: script.id, orderIndex: 0 })
      expect(mount.adoptedDocumentVersion).toBeUndefined()
      expect(mount.adoptedSettings).toBeUndefined()
      const { mount: adopted } = await runtime.updateLoomScriptMount({ mountId: mount.id, expectedVersion: mount.version,
        enabled: true, orderIndex: 0, grantedCapabilities: ['state.read'] })
      expect(adopted).toMatchObject({ adoptedDocumentVersion: script.version, adoptedSettings: {}, runtimeRevision: 1 })
      await runtime.updateLoomScript({ scriptDocumentId: script.id, expectedVersion: script.version, fileName: 'snapshot.loom.js', source: hostSource('client') })
      expect((await runtime.resolveLoomScriptRendererMounts()).mounts[0]?.script.runtime).toBe('client')
      const { mount: pinned } = await runtime.createLoomScriptMount({ target: { kind: 'card', cardId: 'pinned-role' },
        scriptDocumentId: script.id, orderIndex: 0, pinnedDocumentVersion: script.version })
      const enabledPin = (await runtime.updateLoomScriptMount({ mountId: pinned.id, expectedVersion: pinned.version,
        enabled: true, orderIndex: 0, grantedCapabilities: ['state.read', 'runtime.client'] })).mount
      expect(enabledPin.adoptedDocumentVersion).toBe(script.version)
      const refreshedPin = (await runtime.refreshLoomScriptMount({ mountId: enabledPin.id, expectedVersion: enabledPin.version })).mount
      expect(refreshedPin.adoptedDocumentVersion).toBe(script.version)
    } finally { await fixture.dataEngine.close() }
  })

  it.each(['client', 'client-worker', 'server'] as const)('imports %s scripts without Renderers and requires trust before adopting their saved version', async environment => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const imported = await runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'background.loom.js', source: hostSource(environment) })
      expect(imported.script).toMatchObject({ runtime: environment, contributions: [], requestedCapabilities: ['state.read', `runtime.${environment}`] })
      const saved = await runtime.updateLoomScript({
        scriptDocumentId: imported.script.id, expectedVersion: imported.script.version,
        fileName: 'background.loom.js', source: hostSource(environment, 2),
      })
      expect((await runtime.listLoomScriptMounts()).mounts).toEqual([])
      expect((await runtime.resolveLoomScriptRendererMounts()).mounts).toEqual([])

      const { mount } = await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: imported.script.id, orderIndex: 0 })
      expect(mount).toMatchObject({ enabled: false, grantedCapabilities: [] })
      expect(mount.adoptedDocumentVersion).toBeUndefined()
      const update = { mountId: mount.id, expectedVersion: mount.version, enabled: true, orderIndex: 0 }
      await expect(runtime.updateLoomScriptMount({ ...update, grantedCapabilities: ['state.read'] })).rejects.toThrow('Explicit trust is required')
      expect((await runtime.listLoomScriptMounts()).mounts).toEqual([mount])
      const enabled = await runtime.updateLoomScriptMount({ ...update, grantedCapabilities: ['state.read', `runtime.${environment}`] })
      expect(enabled.mount.adoptedDocumentVersion).toBe(saved.script.version)
      expect((await runtime.resolveLoomScriptRendererMounts()).mounts).toEqual([expect.objectContaining({
        mountId: mount.id, source: hostSource(environment, 2),
        script: expect.objectContaining({ runtime: environment, version: saved.script.version, contributions: [] }),
      })])
    } finally {
      await fixture.dataEngine.close()
    }
  })

  it('keeps the adopted source and runtime after saving and adopts the authorized replacement only on refresh', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const imported = await runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'background.loom.js', source: hostSource('server') })
      const { mount } = await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: imported.script.id, orderIndex: 0 })
      const enabled = await runtime.updateLoomScriptMount({
        mountId: mount.id, expectedVersion: mount.version, enabled: true, orderIndex: 0,
        grantedCapabilities: ['state.read', 'runtime.server'],
      })
      const saved = await runtime.updateLoomScript({
        scriptDocumentId: imported.script.id, expectedVersion: imported.script.version,
        fileName: 'background.loom.js', source: hostSource('client', 2),
      })
      expect((await runtime.listLoomScriptMounts()).mounts).toEqual([enabled.mount])
      expect((await runtime.resolveLoomScriptRendererMounts()).mounts).toEqual([expect.objectContaining({
        source: hostSource('client', 2), script: expect.objectContaining({ runtime: 'client', version: saved.script.version }),
      })])
      await expect(runtime.refreshLoomScriptMount({ mountId: mount.id, expectedVersion: enabled.mount.version }))
        .rejects.toThrow('Explicit trust is required')
      expect((await runtime.listLoomScriptMounts()).mounts).toEqual([enabled.mount])
      const authorized = await runtime.updateLoomScriptMount({
        mountId: mount.id, expectedVersion: enabled.mount.version, enabled: true, orderIndex: 0,
        grantedCapabilities: ['state.read', 'runtime.server', 'runtime.client'],
      })
      const refreshed = await runtime.refreshLoomScriptMount({ mountId: mount.id, expectedVersion: authorized.mount.version })
      expect(refreshed.mount.adoptedDocumentVersion).toBe(saved.script.version)
      expect((await runtime.resolveLoomScriptRendererMounts()).mounts).toEqual([expect.objectContaining({
        source: hostSource('client', 2), script: expect.objectContaining({ runtime: 'client', version: saved.script.version }),
      })])
    } finally {
      await fixture.dataEngine.close()
    }
  })

  it('resolves the same retained mount after its source is restored', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const { script } = await runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'restored.loom.js', source: source() })
      const { mount } = await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: script.id, orderIndex: 0 })
      const enabled = await runtime.updateLoomScriptMount({
        mountId: mount.id, expectedVersion: mount.version, enabled: true, orderIndex: 0, grantedCapabilities: ['state.read'],
      })
      const snapshot = (await fixture.documents.get(script.id))!
      await fixture.documents.delete({ id: script.id, expectedVersion: script.version })
      expect((await runtime.resolveLoomScriptRendererMounts()).unavailableMounts).toEqual([
        expect.objectContaining({ mountId: mount.id, reason: 'script-missing', severity: 'warning' }),
      ])
      await fixture.documents.write({
        id: snapshot.id,
        type: snapshot.type,
        content: snapshot.content,
        meta: snapshot.meta,
        expectedVersion: 'new',
        actor: { kind: 'system', id: 'test' },
      })
      const restored = await runtime.resolveLoomScriptRendererMounts()
      expect(restored.unavailableMounts).toEqual([])
      expect(restored.mounts).toEqual([expect.objectContaining({
        mountId: mount.id, enabled: true, grantedCapabilities: ['state.read'],
        script: expect.objectContaining({ id: script.id }),
      })])
      expect((await runtime.listLoomScriptMounts()).mounts).toEqual([enabled.mount])
    } finally {
      await fixture.dataEngine.close()
    }
  })

  it.each(['keep-play-data', 'delete-play-data', 'uninstall'] as const)('retains unavailable references without blocking healthy scripts after %s', async mode => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const { card } = await runtime.createCard({ name: 'Removed owner' })
      const other = (await runtime.createCard({ name: 'Healthy owner' })).card
      const { timeline } = await runtime.createNarrativeTimeline({ cardId: other.id })
      const installation = await runtime.importExtensionPackageResources({
        packageId: 'example.scripts', packageVersion: '1.0.0', target: { kind: 'card', cardId: card.id },
        promptResources: [], agentTools: [], transformRules: [], textExtractors: [],
      })
      const imported = await runtime.importLoomScript({
        owner: { kind: 'extension', packageId: 'example.scripts', installationId: installation.installationId },
        fileName: 'private.loom.js', source: source(),
      })
      const healthy = await runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'healthy.loom.js', source: source() })
      const enabledMounts = []
      for (const script of [imported.script, healthy.script]) {
        const { mount } = await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: script.id, orderIndex: enabledMounts.length })
        const enabled = await runtime.updateLoomScriptMount({
          mountId: mount.id, expectedVersion: mount.version, enabled: true, orderIndex: mount.orderIndex, grantedCapabilities: ['state.read'],
        })
        enabledMounts.push(enabled.mount)
      }
      if (mode === 'uninstall') {
        await runtime.uninstallExtensionInstallation({
          packageId: 'example.scripts', target: { kind: 'card', cardId: card.id },
          expectedInstallationVersion: (await fixture.documents.get(installation.installationId))!.version,
        })
      } else {
        await runtime.deleteCard({ cardId: card.id, includePlayData: mode === 'delete-play-data', includePromptResources: true, permanent: true })
      }
      for (const context of [undefined, { timelineId: timeline.id }]) {
        const result = await runtime.resolveLoomScriptRendererMounts(context)
        expect(result.mounts.map(mount => mount.script.id)).toEqual([healthy.script.id])
        expect(result.unavailableMounts).toEqual([expect.objectContaining({
          mountId: enabledMounts[0]!.id, scriptDocumentId: imported.script.id,
          enabled: true, available: false, severity: 'warning',
          reason: 'installation-missing',
        })])
      }
      expect((await runtime.listLoomScriptMounts({ target: { kind: 'user' } })).mounts).toEqual(enabledMounts)
      const failure = new Error('Document storage unavailable')
      const read = vi.spyOn(fixture.documents, 'get').mockRejectedValueOnce(failure)
      try {
        await expect(runtime.resolveLoomScriptRendererMounts()).rejects.toBe(failure)
      } finally {
        read.mockRestore()
      }
    } finally {
      await fixture.dataEngine.close()
    }
  })

  it('parses multiple contributions and serializes canonical Metadata', () => {
    const metadata = parseLoomScriptSource(source())
    expect(metadata.contributions.map(item => item.kind === 'renderer' ? item.renderer.id : item.id)).toEqual(['status-panel', 'status-tail'])
    expect(parseLoomScriptSource(`${serializeLoomScriptMetadata(metadata)}\nexport const renderers = {}`)).toEqual(metadata)
  })

  it('keeps installed scripts sandboxed and resolves private sources only for their actual Card', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const a = (await runtime.createCard({ name: 'A' })).card
      const b = (await runtime.createCard({ name: 'B' })).card
      const timelineA = (await runtime.createNarrativeTimeline({ cardId: a.id })).timeline
      const timelineB = (await runtime.createNarrativeTimeline({ cardId: b.id })).timeline
      const installed = await runtime.importExtensionPackageResources({
        packageId: 'example.scripts', packageVersion: '1.0.0', target: { kind: 'card', cardId: a.id },
        promptResources: [], agentTools: [], transformRules: [], textExtractors: [],
      })
      const owner = { kind: 'extension' as const, packageId: 'example.scripts', installationId: installed.installationId }
      await expect(runtime.importLoomScript({
        owner: { ...owner, packageId: 'other.package' }, fileName: 'alice.loom.js', source: source(),
      })).rejects.toThrow('owner does not match')
      expect((await runtime.listLoomScripts()).scripts).toEqual([])
      const { script } = await runtime.importLoomScript({ owner, fileName: 'alice.loom.js', source: source() })
      expect(script.runtime).toBe('client-sandbox')
      const { mount } = await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: script.id, orderIndex: 0 })
      await runtime.updateLoomScriptMount({
        mountId: mount.id, expectedVersion: mount.version, enabled: true, orderIndex: 0, grantedCapabilities: ['state.read'],
      })
      expect((await runtime.resolveLoomScriptRendererMounts({ timelineId: timelineA.id })).mounts).toHaveLength(1)
      expect((await runtime.resolveLoomScriptRendererMounts({ timelineId: timelineB.id })).mounts).toEqual([])
      expect((await runtime.resolveLoomScriptRendererMounts()).mounts).toEqual([])
    } finally {
      await fixture.dataEngine.close()
    }
  })

  it.each([
    ['missing field', source().replace('// @name         Alice UI\n', ''), 'Missing Loom Script Metadata field: @name'],
    ['duplicate field', source().replace('// @name         Alice UI', '// @name         Alice UI\n// @name         Again'), 'Duplicate Loom Script Metadata field: @name'],
    ['unknown field', source().replace('// @name         Alice UI', '// @name         Alice UI\n// @kind         renderer'), 'Unknown Loom Script Metadata field: @kind'],
    ['duplicate contribution', source().replace('"id":"status-tail"', '"id":"status-panel"'), 'Duplicate Loom Script contribution id'],
    ['invalid input', source().replace('match:alice.status', 'network:anywhere'), 'Unsupported Loom Script contribution input'],
  ])('rejects %s', (_label, input, message) => {
    expect(() => parseLoomScriptSource(input)).toThrow(message)
  })

  it('atomically stores source bytes, exports byte-exact text, and keeps Mount grants independent', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture) as any
    const imported = await runtime.importLoomScript({
      owner: { kind: 'card', cardId: 'card-1' },
      fileName: 'alice.loom.js',
      source: source('\r\n'),
    })
    const exported = await runtime.exportLoomScript({ scriptDocumentId: imported.script.id })
    expect(exported.artifact.source).toBe(source('\r\n'))
    expect(imported.script.metadataId).toBe('alice.presentation')
    expect(imported.script.id).not.toBe(imported.script.metadataId)

    const createdMount = await runtime.createLoomScriptMount({
      target: { kind: 'card', cardId: 'card-1' },
      scriptDocumentId: imported.script.id,
      orderIndex: 4,
    })
    expect(createdMount.mount).toMatchObject({ enabled: false, grantedCapabilities: [] })
    const updatedMount = await runtime.updateLoomScriptMount({
      mountId: createdMount.mount.id,
      expectedVersion: createdMount.mount.version,
      enabled: true,
      orderIndex: 4,
      grantedCapabilities: ['state.read'],
    })
    expect(updatedMount.mount).toMatchObject({ enabled: true, grantedCapabilities: ['state.read'] })
  })

  it('rejects invalid Metadata without a partial Document and reimports duplicate Metadata as independent copies', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture) as any
    await expect(runtime.importLoomScript({
      owner: { kind: 'card', cardId: 'card-1' },
      fileName: 'broken.loom.js',
      source: 'export const renderers = {}',
    })).rejects.toThrow('Metadata must start')
    await expect(fixture.documents.list({ type: 'airp.loomScript' })).resolves.toMatchObject({ items: [] })

    const original = await runtime.importLoomScript({ owner: { kind: 'card', cardId: 'card-1' }, fileName: 'alice.loom.js', source: source() })
    const sameBytes = await runtime.importLoomScript({ owner: { kind: 'card', cardId: 'card-1' }, fileName: 'alice.loom.js', source: source() })
    const changedSource = source().replace('export const value = 1', 'export const value = 2')
    const changed = await runtime.importLoomScript({
      owner: { kind: 'card', cardId: 'card-1' },
      fileName: 'alice.loom.js',
      source: changedSource,
    })
    expect(new Set([original.script.id, sameBytes.script.id, changed.script.id]).size).toBe(3)
    expect((await runtime.listLoomScripts()).scripts).toHaveLength(3)
    expect((await runtime.exportLoomScript({ scriptDocumentId: original.script.id })).artifact.source).toBe(source())
    await runtime.updateLoomScript({
      scriptDocumentId: sameBytes.script.id, expectedVersion: sameBytes.script.version,
      fileName: 'alice.loom.js', source: changedSource,
    })
    expect((await runtime.exportLoomScript({ scriptDocumentId: sameBytes.script.id })).artifact.source).toBe(changedSource)
    expect((await runtime.exportLoomScript({ scriptDocumentId: original.script.id })).artifact.source).toBe(source())
  })

  it('uses current Card Script mounts in existing Timelines and does not revive removed mounts', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    const { card } = await runtime.createCard({ name: 'Script card' })
    const imported = await runtime.importLoomScript({
      owner: { kind: 'card', cardId: card.id },
      fileName: 'alice.loom.js',
      source: source(),
    })
    const createdMount = await runtime.createLoomScriptMount({
      target: { kind: 'card', cardId: card.id },
      scriptDocumentId: imported.script.id,
      orderIndex: 0,
    })
    const enabled = await runtime.updateLoomScriptMount({
      mountId: createdMount.mount.id,
      expectedVersion: createdMount.mount.version,
      enabled: true,
      orderIndex: 0,
      grantedCapabilities: ['state.read'],
    })
    const { timeline, branch } = await runtime.createNarrativeTimeline({ cardId: card.id })
    const context = (await fixture.documents.get(`timeline-runtime-context:${timeline.id}`))!
    assert.ok(context.content && typeof context.content === 'object' && !Array.isArray(context.content))
    await fixture.documents.write({
      id: context.id, type: context.type, expectedVersion: context.version,
      content: { ...context.content, loomScriptMounts: (await snapshotLoomScriptMounts(fixture, { kind: 'card', cardId: card.id })).snapshots },
    })
    const target = { scope: 'timeline' as const, timelineId: timeline.id, branchId: branch.id }
    const state = await runtime.getStateSnapshot({ target })
    const before = await runtime.resolveLoomScriptRendererMounts({ timelineId: timeline.id })
    expect(before.mounts[0]?.source).toContain('export const value = 1')

    const updated = await runtime.updateLoomScript({
      scriptDocumentId: imported.script.id,
      expectedVersion: imported.script.version,
      fileName: 'alice.loom.js',
      source: source().replace('export const value = 1', 'export const value = 2'),
    })

    const { mounts } = await runtime.resolveLoomScriptRendererMounts({ timelineId: timeline.id })
    expect(mounts).toHaveLength(1)
    expect(mounts[0]).toMatchObject({ enabled: true, grantedCapabilities: ['state.read'], script: { version: updated.script.version } })
    expect(mounts[0]?.source).toContain('export const value = 2')
    const refreshed = await runtime.refreshLoomScriptMount({ mountId: enabled.mount.id, expectedVersion: enabled.mount.version })
    const afterRefresh = await runtime.resolveLoomScriptRendererMounts({ timelineId: timeline.id })
    expect(afterRefresh.mounts[0]?.script.version).toBe(updated.script.version)
    expect(afterRefresh.mounts[0]?.source).toContain('export const value = 2')
    await fixture.documents.delete({ id: refreshed.mount.id, expectedVersion: refreshed.mount.version })
    expect((await runtime.resolveLoomScriptRendererMounts({ timelineId: timeline.id })).mounts).toEqual([])
    expect(await runtime.getStateSnapshot({ target })).toEqual(state)
    await fixture.dataEngine.close()
  })

  it('keeps package contributions independent despite duplicate Metadata and saves edits under the installation owner', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const input = {
        packageId: 'example.scripts', packageVersion: '1.0.0',
        promptResources: [], agentTools: [], transformRules: [], textExtractors: [],
        loomScripts: ['first', 'second'].map(id => ({ contribution: { id, source: `./${id}.loom.js` }, source: source() })),
      }
      const imported = await runtime.importExtensionPackageResources(input)
      const first = (await runtime.getLoomScript({ scriptDocumentId: imported.loomScripts![0]!.scriptId })).script
      const second = (await runtime.getLoomScript({ scriptDocumentId: imported.loomScripts![1]!.scriptId })).script
      expect(first.id).not.toBe(second.id)
      const editedSource = source('\r\n').replace('value = 1', 'value = 2')
      const updated = await runtime.updateLoomScript({ scriptDocumentId: first.id, expectedVersion: first.version, fileName: first.source.fileName, source: editedSource })
      expect(updated.script.owner).toEqual({ kind: 'extension', packageId: input.packageId, installationId: imported.installationId })
      expect(updated.script.id).toBe(first.id)
      expect((await runtime.exportLoomScript({ scriptDocumentId: first.id })).artifact.source).toBe(editedSource)
      expect((await runtime.exportLoomScript({ scriptDocumentId: second.id })).artifact.source).toBe(source())
      await runtime.importExtensionPackageResources(input)
      expect((await runtime.exportLoomScript({ scriptDocumentId: first.id })).artifact.source).toBe(editedSource)
      expect((await runtime.listLoomScripts({ owner: { kind: 'user' } })).scripts).toEqual([])
    } finally {
      await fixture.dataEngine.close()
    }
  })

  it('expands {{$config.key}} in Markdown rules, auto-syncs declarative mounts, and prunes obsolete overrides on save/refresh', async () => {
    const fixture = await createFixture()
    const runtime = createApplicationRuntime(fixture)
    try {
      const mdV1 = [
        '---',
        'id: rule.status',
        'name: 状态卡',
        'version: 1.0.0',
        'regex: "<status>(?<v>[^<]+)</status>"',
        'phases: [display]',
        'roles: [assistant]',
        'min_depth: 0',
        'max_depth: 2',
        'out_of_depth: hide',
        'prompt_clean_depth: 5',
        'settings:',
        '  - key: accent',
        '    label: 点缀色',
        '    type: string',
        '    default: "#gold"',
        '  - key: legacy',
        '    label: 旧配置',
        '    type: string',
        '    default: "old"',
        '---',
        '<span data-color="{{$config.accent}}">$<v></span>',
      ].join('\n')
      const { script } = await runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'status.rule.md', source: mdV1 })
      const { mount } = await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: script.id, orderIndex: 0 })
      const active = (await runtime.updateLoomScriptMount({
        mountId: mount.id,
        expectedVersion: mount.version,
        enabled: true,
        orderIndex: 0,
        grantedCapabilities: [],
        settings: { accent: '$blue', legacy: 'custom' },
        ruleUsage: { rule: { maxDepth: 1, promptCleanDepth: 4 } },
      })).mount

      const preview = await runtime.previewLoomScript({ source: mdV1, text: '<status>80</status>', role: 'assistant', depth: 0, settings: { accent: '$1blue' } })
      expect(preview.output).toBe('<span data-color="$1blue">80</span>')

      const mdV2 = (mdV1.slice(0, mdV1.indexOf('  - key: legacy')) + mdV1.slice(mdV1.indexOf('---', 4)))
        .replace('min_depth: 0', 'min_depth: 3')
        .replace('max_depth: 2', 'max_depth: 5')
      const updated = (await runtime.updateLoomScript({ scriptDocumentId: script.id, expectedVersion: script.version, fileName: 'status.rule.md', source: mdV2 })).script
      const refreshedMount = (await runtime.listLoomScriptMounts({ scriptDocumentId: script.id })).mounts[0]!
      expect(refreshedMount.adoptedDocumentVersion).toBe(updated.version)
      expect(refreshedMount.settings).toEqual({ accent: '$blue' })
      // Incompatible maxDepth (1 < min_depth 3) is pruned while compatible promptCleanDepth (4) survives.
      expect(refreshedMount.ruleUsage).toEqual({ rule: { promptCleanDepth: 4 } })
      expect((await runtime.getLoomScriptSettings({ mountId: active.id })).validationError).toBeUndefined()

      // Runtime scripts validate rendererUsage and prune deleted renderer/setting keys on refresh.
      const rtV1 = source().replace('// ==/LoomScript==', '// @setting {"key":"obsolete","label":"旧项","type":"string","default":"x"}\n// ==/LoomScript==')
      const rtImported = await runtime.importLoomScript({ owner: { kind: 'user' }, fileName: 'ui.loom.js', source: rtV1 })
      const rtMount = (await runtime.createLoomScriptMount({ target: { kind: 'user' }, scriptDocumentId: rtImported.script.id, orderIndex: 0 })).mount
      const rtEnabled = (await runtime.updateLoomScriptMount({
        mountId: rtMount.id,
        expectedVersion: rtMount.version,
        enabled: true,
        orderIndex: 0,
        grantedCapabilities: ['state.read'],
        settings: { obsolete: 'kept-until-refresh' },
        rendererUsage: { 'status-panel': { maxDepth: 0, outOfDepth: 'hide' }, 'status-tail': { enabled: false } },
      })).mount
      await runtime.updateLoomScript({ scriptDocumentId: rtImported.script.id, expectedVersion: rtImported.script.version, fileName: 'ui.loom.js', source: source() })
      const upgraded = (await runtime.refreshLoomScriptMount({ mountId: rtEnabled.id, expectedVersion: rtEnabled.version })).mount
      expect(upgraded.settings).toEqual({})
      expect(upgraded.rendererUsage).toEqual({ 'status-panel': { maxDepth: 0, outOfDepth: 'hide' }, 'status-tail': { enabled: false } })
    } finally {
      await fixture.dataEngine.close()
    }
  })
})

function hostSource(runtime: 'client' | 'client-worker' | 'server', version = 1): string {
  return source().split('\n')
    .filter(line => !line.startsWith('// @contribution'))
    .join('\n')
    .replace('// @runtime      client-sandbox', `// @runtime      ${runtime}`)
    .replace('export const value = 1', `export function activate(ctx) { return ${version}; }`)
}

function source(newline = '\n'): string {
  return [
    '// ==LoomScript==',
    '// @format       1',
    '// @id           alice.presentation',
    '// @name         Alice UI',
    '// @version      1.0.0',
    '// @runtime      client-sandbox',
    '// @capability   state.read',
    '// @contribution {"kind":"renderer","id":"status-panel","surface":"narrative.entry.inline","scope":"node","inputs":["match:alice.status"]}',
    '// @contribution {"kind":"renderer","id":"status-tail","surface":"narrative.timeline.tail","scope":"timeline","inputs":["artifact:alice.summary"]}',
    '// ==/LoomScript==',
    'export const value = 1',
    '',
  ].join(newline)
}

async function createFixture() {
  let sequence = 0
  const createId = (prefix: string) => `${prefix}-${++sequence}`
  const now = () => '2026-09-11T00:00:00.000Z'
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now })
  const rootDirectory = await mkdtemp(join(tmpdir(), 'loom-script-test-'))
  roots.push(rootDirectory)
  return {
    now,
    dataEngine: engine,
    documents: createSqliteDocumentStore({ engine }),
    promptResources: createPromptResourceStore({ engine, createId, now }),
    narratives: createNarrativeStore({ engine, createId, now }),
    blobs: createBlobStore({ engine, rootDirectory, createId, now }),
  }
}
