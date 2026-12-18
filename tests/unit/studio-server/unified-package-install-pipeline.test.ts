import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createApplicationRuntime, type CardBundleArtifact } from '@loom-studio/application-runtime'
import { createPromptResourceStore } from '@loom-studio/application-runtime/data'
import { createAssetStore, createBlobStore } from '@loom-studio/kernel/asset-store'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { planBundledDependencies } from '@loom-studio/kernel/extension-manager'
import { encodePackagePng, wrapPackageZip } from '@loom-studio/kernel/platform'
import { createId, nowIso } from '@loom-studio/shared'
import { strToU8 } from 'fflate'
import { describe, expect, it } from 'vitest'
import { defaultCardPng } from '../../../apps/studio-server/src/codecs/card-png.js'
import { createCardTransferService } from '../../../apps/studio-server/src/codecs/card-transfer-service.js'
import { encodeUnifiedCardPackageZip } from '../../../apps/studio-server/src/codecs/unified-package-v3.js'
import { createResourceDownloadUse } from '../../../apps/studio-server/src/resource-adoption/download-use.js'
import { createResourceDownloadService } from '../../../apps/studio-server/src/resource-downloads/service.js'

const sha256 = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')

function makeDepZip(id: string, version: string) {
  return wrapPackageZip({
    'manifest.json': strToU8(JSON.stringify({
      manifestVersion: 3,
      kind: 'extension',
      id,
      version,
      displayName: `Dep ${id}`,
      engines: { studio: '*' },
      modules: [],
    })),
  })
}

async function waitReady(service: ReturnType<typeof createResourceDownloadService>, taskId: string) {
  for (let i = 0; i < 100; i++) {
    const t = service.get(taskId)
    if (!['queued', 'downloading'].includes(t.status)) return t
    await new Promise(resolve => setTimeout(resolve, 5))
  }
  throw new Error('Download task timed out')
}

describe('Phase 3: bundledDependencies pragmatic policy (Contract 4)', () => {
  it('plans install when missing, skip when compatible, and conflict (no overwrite) when incompatible', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-bundled-test-'))
    try {
      const depA = makeDepZip('dep.alpha', '1.2.0')
      const depB = encodePackagePng(defaultCardPng, makeDepZip('dep.beta', '2.0.0'), { mode: 'itxt' })
      const depC = makeDepZip('dep.gamma', '3.0.0')

      const pkgDir = join(dir, 'parent')
      await mkdir(join(pkgDir, 'bundled-dependencies'), { recursive: true })
      await writeFile(join(pkgDir, 'bundled-dependencies', 'alpha.zip'), depA)
      await writeFile(join(pkgDir, 'bundled-dependencies', 'beta.png'), depB)
      await writeFile(join(pkgDir, 'bundled-dependencies', 'gamma.zip'), depC)

      const manifest = {
        manifestVersion: 3 as const,
        kind: 'extension' as const,
        id: 'author.parent',
        version: '1.0.0',
        displayName: 'Parent',
        engines: { studio: '*' },
        modules: [],
        bundledDependencies: [
          { id: 'dep.alpha', version: '^1.0.0', path: 'bundled-dependencies/alpha.zip', sha256: sha256(depA) },
          { id: 'dep.beta', version: '^2.0.0', path: 'bundled-dependencies/beta.png', sha256: sha256(depB) },
          { id: 'dep.gamma', version: '^3.0.0', path: 'bundled-dependencies/gamma.zip', sha256: sha256(depC) },
        ],
      }

      const installed = new Map<string, { version: string }>([
        ['dep.beta', { version: '2.1.0' }], // compatible -> skip
        ['dep.gamma', { version: '1.5.0' }], // incompatible -> conflict
      ])

      const plan = await planBundledDependencies({
        packageDirectory: pkgDir,
        manifest,
        installedPackages: installed,
        stagingRoot: join(dir, 'staging'),
      })

      expect(plan).toHaveLength(3)
      expect(plan[0]).toMatchObject({ packageId: 'dep.alpha', bundledVersion: '1.2.0', action: 'install' })
      expect(plan[0]!.candidate?.manifest.id).toBe('dep.alpha')
      expect(plan[1]).toMatchObject({ packageId: 'dep.beta', bundledVersion: '2.0.0', installedVersion: '2.1.0', action: 'skip' })
      expect(plan[1]!.candidate).toBeUndefined()
      expect(plan[2]).toMatchObject({ packageId: 'dep.gamma', bundledVersion: '3.0.0', installedVersion: '1.5.0', action: 'conflict' })
      expect(plan[2]!.candidate).toBeUndefined()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects bundledDependency sha256 mismatch', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-bundled-sha-'))
    try {
      const depA = makeDepZip('dep.alpha', '1.0.0')
      const pkgDir = join(dir, 'parent')
      await mkdir(join(pkgDir, 'bundled-dependencies'), { recursive: true })
      await writeFile(join(pkgDir, 'bundled-dependencies', 'alpha.zip'), depA)

      const manifest = {
        manifestVersion: 3 as const,
        kind: 'extension' as const,
        id: 'author.parent',
        version: '1.0.0',
        displayName: 'Parent',
        engines: { studio: '*' },
        modules: [],
        bundledDependencies: [
          { id: 'dep.alpha', version: '1.0.0', path: 'bundled-dependencies/alpha.zip', sha256: '0'.repeat(64) },
        ],
      }

      await expect(planBundledDependencies({
        packageDirectory: pkgDir,
        manifest,
        installedPackages: new Map(),
      })).rejects.toThrow('checksum mismatch')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})

describe('Phase 3: Unified v3 package & pure single-file JSON routing', () => {
  it('routes bare single-file Preset JSON, unified v3 Preset ZIP, and unified v3 Card PNG/ZIP through download & adoption', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-unified-routing-'))
    const engine = createSqliteDataEngine({ filename: ':memory:', createId, now: nowIso })
    const documents = createSqliteDocumentStore({ engine })
    const promptResources = createPromptResourceStore({ engine })
    const blobs = createBlobStore({ engine, rootDirectory: dir, createId, now: nowIso })
    const assets = createAssetStore({ engine, blobs, createId, now: nowIso })
    const runtime = createApplicationRuntime({ dataEngine: engine, documents, promptResources, blobs, mediaAssets: { get: id => assets.getMediaAsset(id) } })
    const cards = createCardTransferService({ applicationRuntime: runtime, assets, importConversions: {} as never })

    const presetArtifact = {
      format: 'loom.promptResource' as const,
      schemaVersion: 2 as const,
      resourceKind: 'preset' as const,
      displayName: 'Pure JSON Preset',
      metadata: { release: { id: 'author.pure-preset', version: '1.0.0' } },
      rootNode: { id: 'root', kind: 'module' as const, label: 'Root', children: [] },
    }
    const barePresetJson = strToU8(JSON.stringify(presetArtifact))

    const unifiedPresetZip = wrapPackageZip({
      'manifest.json': strToU8(JSON.stringify({
        manifestVersion: 3,
        kind: 'preset',
        id: 'author.unified-preset',
        version: '2.0.0',
        displayName: 'Unified Preset',
        engines: { studio: '*' },
        modules: [],
        contributes: {
          promptResources: [{ id: 'main', resourceKind: 'preset', source: 'preset.json' }],
        },
        dependencies: [{ id: 'dep.shared', version: '^1.0.0' }],
      })),
      'preset.json': strToU8(JSON.stringify({ ...presetArtifact, displayName: 'Unified Preset JSON' })),
    })

    const cardArtifact: CardBundleArtifact = {
      schemaVersion: 4,
      artifactId: 'luna',
      displayName: 'Luna',
      card: { name: 'Luna' },
      contextAssets: [],
    }
    const unifiedCardZip = encodeUnifiedCardPackageZip(
      { artifact: cardArtifact, avatar: { bytes: defaultCardPng, mediaType: 'image/png' } },
      { id: 'author.luna', version: '1.0.0', displayName: 'Luna' },
    )
    const unifiedCardPng = encodePackagePng(defaultCardPng, unifiedCardZip, { mode: 'itxt' })

    const payloads = new Map<string, Uint8Array>([
      ['https://cdn.example/pure.json', barePresetJson],
      ['https://cdn.example/unified-preset.zip', unifiedPresetZip],
      ['https://cdn.example/unified-card.png', unifiedCardPng],
    ])

    const downloads = createResourceDownloadService({
      directory: join(dir, 'downloads'),
      transport: async url => {
        const value = payloads.get(url)
        if (!value) throw new Error(`404: ${url}`)
        return value
      },
    })
    await downloads.initialize()
    const use = createResourceDownloadUse({ downloads, runtime, cards, extensions: {} as never })

    try {
      // 1. Bare single-file Preset JSON
      const r1 = await downloads.resolve({ url: 'https://cdn.example/pure.json', kind: 'preset' })
      const t1 = await downloads.start({ candidateId: r1.candidates[0]!.id })
      expect(await waitReady(downloads, t1.id)).toMatchObject({ status: 'ready', packageId: 'author.pure-preset', version: '1.0.0' })
      expect((await downloads.prepareDependencies(t1.id)).unsupported).toContain('Single-file preset JSON')
      const p1 = await use.preview(t1.id)
      const c1 = await use.commit(t1.id, p1.token, 'test')
      expect(c1.kind).toBe('preset')
      expect(c1.id).toBeTruthy()

      // 2. Unified v3 Preset ZIP
      const r2 = await downloads.resolve({ url: 'https://cdn.example/unified-preset.zip', kind: 'preset' })
      const t2 = await downloads.start({ candidateId: r2.candidates[0]!.id })
      expect(await waitReady(downloads, t2.id)).toMatchObject({ status: 'ready', packageId: 'author.unified-preset', version: '2.0.0' })
      const deps2 = await downloads.prepareDependencies(t2.id)
      expect(deps2.dependencies).toEqual([{ id: 'dep.shared', version: '^1.0.0' }])
      const p2 = await use.preview(t2.id)
      const c2 = await use.commit(t2.id, p2.token, 'test')
      expect(c2.kind).toBe('preset')
      expect(c2.id).toBeTruthy()

      // 3. Unified v3 Card PNG (iTXt loom.package)
      const r3 = await downloads.resolve({ url: 'https://cdn.example/unified-card.png', kind: 'card' })
      const t3 = await downloads.start({ candidateId: r3.candidates[0]!.id })
      expect(await waitReady(downloads, t3.id)).toMatchObject({ status: 'ready', packageId: 'author.luna', version: '1.0.0' })
      const p3 = await use.preview(t3.id)
      const c3 = await use.commit(t3.id, p3.token, 'test')
      expect(c3.kind).toBe('card')
      expect(c3.id).toBeTruthy()
      const importedCard = await runtime.getCard({ cardId: c3.id! })
      expect(importedCard.card.name).toBe('Luna')

      // 4. Kind mismatch rejection
      const r4 = await downloads.resolve({ url: 'https://cdn.example/unified-preset.zip', kind: 'card' })
      const t4 = await downloads.start({ candidateId: r4.candidates[0]!.id })
      expect(await waitReady(downloads, t4.id)).toMatchObject({ status: 'failed', error: expect.stringContaining("does not match requested kind 'card'") })
    } finally {
      await downloads.close()
      await engine.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
