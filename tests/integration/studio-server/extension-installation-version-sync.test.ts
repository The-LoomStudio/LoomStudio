import { mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createStudioServer } from '../../../apps/studio-server/src/main.js'
import { resolveLoomStudioLocalPaths } from '@loom-studio/kernel/platform'
import { createMemorySecretBackend } from '@loom-studio/kernel/secret-store'
import { extensionInstallationId } from '@loom-studio/extension-sdk'
import { callRpc } from './helpers.js'

const temporaryDirectories: string[] = []
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

const packageId = 'example.version-sync'

async function writeVersionedPackage(directory: string, version: string): Promise<void> {
  await mkdir(directory, { recursive: true })
  await writeFile(join(directory, 'manifest.json'), JSON.stringify({
    manifestVersion: 3,
    id: packageId,
    version,
    displayName: 'Version Sync',
    engines: { studio: '^0.1.0' },
    participation: 'timeline',
    modules: [{
      id: 'server',
      runtime: 'server',
      entry: './index.js',
      contributes: { rpc: [{ name: `${packageId}.version` }] },
    }],
  }))
  await writeFile(join(directory, 'index.js'), `
export function activate(ctx) {
  ctx.rpc.register('${packageId}.version', () => ({ version: '${version}' }))
}
`)
}

describe('Studio Server extension installation version sync', () => {
  it('blocks mismatched module activation, syncs local package records, and reconciles adopted versions on re-enable', async () => {
    const root = await realpath(await mkdtemp(join(tmpdir(), 'loom-extension-version-sync-')))
    temporaryDirectories.push(root)
    const sourceDirectory = join(root, 'package-source')
    const installedDirectory = join(root, 'app/extensions')
    await writeVersionedPackage(sourceDirectory, '1.0.0')
    const options = {
      localPaths: resolveLoomStudioLocalPaths({ home: join(root, 'home'), environment: {} }),
      extensionRootDirectory: join(root, 'empty-repository'),
      extensionInstalledDirectory: installedDirectory,
      secretBackend: createMemorySecretBackend(),
    }
    const installationId = extensionInstallationId(packageId, { kind: 'global' })
    let timelineId = ''
    let branchId = ''

    const first = createStudioServer(options)
    try {
      const { port } = await first.listen(0)
      await callRpc(port, 'extensions.installPackage', { sourceDirectory })
      await callRpc(port, 'extensions.enableModule', { packageId, moduleId: 'server' })
      await expect(callRpc(port, 'extensions.invoke', { packageId, method: `${packageId}.version`, params: {} }))
        .resolves.toEqual({ version: '1.0.0' })
      const { card } = await callRpc<{ card: { id: string } }>(port, 'application.createCard', { name: 'Version sync' })
      const timeline = await callRpc<{ timeline: { id: string }; branch: { id: string } }>(
        port, 'application.createNarrativeTimeline', { cardId: card.id },
      )
      timelineId = timeline.timeline.id
      branchId = timeline.branch.id
      const adoption = await callRpc<Record<string, unknown>>(port, 'application.previewTimelineExtensionAdoption', {
        timelineId, branchId, installationId,
      })
      await callRpc(port, 'application.adoptTimelineExtension', adoption)
      const participation = await callRpc<{ entries: Array<{ installationId: string; packageVersion: string; installationVersion: number }> }>(
        port, 'application.getTimelineExtensionParticipation', { timelineId },
      )
      expect(participation.entries.find(entry => entry.installationId === installationId)).toMatchObject({
        packageVersion: '1.0.0', installationVersion: 1,
      })
    } finally { await first.close() }

    // Simulate a local in-place code update without importing resources through the host.
    await writeVersionedPackage(join(installedDirectory, packageId), '2.0.0')

    const second = createStudioServer(options)
    try {
      const { port } = await second.listen(0)
      const { items } = await callRpc<{ items: Array<{ packageId: string; version: string }> }>(port, 'extensions.listPackages', {})
      expect(items.find(item => item.packageId === packageId)?.version).toBe('2.0.0')
      await expect(callRpc(port, 'extensions.invoke', { packageId, method: `${packageId}.version`, params: {} })).rejects.toThrow()
      await expect(callRpc(port, 'extensions.enableModule', { packageId, moduleId: 'server' }))
        .rejects.toThrow('installation record is out of date')

      const { installations } = await callRpc<{ installations: Array<{ id: string; version: number; packageVersion: string }> }>(
        port, 'application.listExtensionInstallations', {},
      )
      const installation = installations.find(item => item.id === installationId)!
      expect(installation).toMatchObject({ version: 1, packageVersion: '1.0.0' })
      const preview = await callRpc<{ fingerprint: string; items: unknown[] }>(port, 'extensions.previewPackageResources', {
        packageId, packageVersion: '2.0.0', expectedInstallationVersion: installation.version,
        target: { kind: 'global' },
      })
      expect(preview.items).toEqual([])
      await expect(callRpc(port, 'extensions.updatePackageResources', {
        packageId, packageVersion: '2.0.0', expectedInstallationVersion: installation.version,
        expectedPreviewFingerprint: preview.fingerprint, target: { kind: 'global' },
      })).rejects.toThrow('Extension installation targets are not exposed by this endpoint yet')
      await expect(callRpc(port, 'extensions.updatePackageResources', {
        packageId, packageVersion: '2.0.0', expectedInstallationVersion: installation.version,
        expectedPreviewFingerprint: preview.fingerprint,
      })).resolves.toMatchObject({ version: '2.0.0' })
      await expect(callRpc(port, 'extensions.invoke', { packageId, method: `${packageId}.version`, params: {} }))
        .resolves.toEqual({ version: '2.0.0' })

      // Timeline 参与记录在重新启用时对齐当前 installation/package version。
      await callRpc(port, 'application.updateTimelineExtensionParticipation', {
        timelineId, installationId, enabled: false,
      })
      await callRpc(port, 'application.updateTimelineExtensionParticipation', {
        timelineId, installationId, enabled: true,
      })
      const participation = await callRpc<{ entries: Array<{ installationId: string; packageVersion: string; installationVersion: number; enabled: boolean }> }>(
        port, 'application.getTimelineExtensionParticipation', { timelineId },
      )
      expect(participation.entries.find(entry => entry.installationId === installationId)).toMatchObject({
        packageVersion: '2.0.0', installationVersion: 2, enabled: true,
      })
      await expect(callRpc(port, 'extensions.invoke', { packageId, method: `${packageId}.version`, params: {} }))
        .resolves.toEqual({ version: '2.0.0' })
    } finally { await second.close() }
  })
})
