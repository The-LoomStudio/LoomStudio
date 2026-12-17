import { describe, expect, it } from 'vitest'
import type { CardBundleArtifact } from '@loom-studio/application-runtime'
import { unzipSync, zipSync } from 'fflate'
import {
  decodeUnifiedCardPackageBytes,
  encodeUnifiedCardPackageZip,
  inspectUnifiedPackageV3,
} from '../../../apps/studio-server/src/codecs/unified-package-v3.js'
import { defaultCardPng, encodeCardBundlePng, readCardPngArchive } from '../../../apps/studio-server/src/codecs/card-png.js'
import { normalizeOpening } from '../../../packages/application-runtime/src/cards/card.js'

describe('Unified v3 Card Package', () => {
  it('round-trips a Card artifact with release metadata through ZIP and PNG carriers', async () => {
    const release = { id: 'author.fog-harbor', version: '1.3.0', update: { manifestUrl: 'https://cdn.example/manifest.json' } }
    const artifact: CardBundleArtifact = {
      schemaVersion: 4,
      artifactId: 'local-work-identity',
      displayName: '雾港纪事',
      card: { name: '雾港纪事', description: '港口雾气' },
      contextAssets: [],
      metadata: { release },
    }
    const encoded = encodeUnifiedCardPackageZip({ artifact, avatar: { bytes: defaultCardPng, mediaType: 'image/png' } })
    const manifest = JSON.parse(new TextDecoder().decode(unzipSync(encoded)['manifest.json']!))
    expect(manifest).toMatchObject({
      manifestVersion: 3,
      kind: 'card',
      id: 'author.fog-harbor',
      version: '1.3.0',
      displayName: '雾港纪事',
      update: release.update,
    })

    const png = encodeCardBundlePng(defaultCardPng, encoded)
    const inspected = await inspectUnifiedPackageV3(png)
    expect(inspected?.kind).toBe('card')
    expect(inspected?.carrier).toBe('png-itxt')

    const decoded = await decodeUnifiedCardPackageBytes(readCardPngArchive(png)!)
    expect(decoded.artifact.artifactId).toBe('local-work-identity')
    expect(decoded.artifact.metadata?.release).toEqual(release)
    expect(decoded.artifact.card.description).toBe('港口雾气')
  })

  it('assigns missing opening IDs once and preserves them across round trips', async () => {
    const opening = normalizeOpening({ title: 'Default', content: 'Hello', alternatives: [{ title: 'Alternative', content: 'Welcome' }] })
    const artifact: CardBundleArtifact = {
      schemaVersion: 4,
      artifactId: 'opening-identity',
      displayName: 'Opening',
      card: { name: 'Opening', opening },
      contextAssets: [],
    }
    const first = await decodeUnifiedCardPackageBytes(
      encodeUnifiedCardPackageZip({ artifact, avatar: { bytes: defaultCardPng, mediaType: 'image/png' } }),
    )
    const second = await decodeUnifiedCardPackageBytes(encodeUnifiedCardPackageZip(first))
    expect(first.artifact.card.opening).toEqual(opening)
    expect(second.artifact.card.opening).toEqual(opening)
  })

  it('preserves avatar, background, and extension packages without mutating local media IDs', async () => {
    const extArchive = zipSync({
      'manifest.json': Buffer.from(JSON.stringify({ manifestVersion: 3, id: 'example.offline', version: '1.0.0', displayName: 'Offline', engines: { studio: '*' }, modules: [] })),
    })
    const artifact: CardBundleArtifact = {
      schemaVersion: 4,
      artifactId: 'artifact-1',
      displayName: '完整角色包',
      card: {
        name: '完整角色包',
        media: { avatarAssetId: 'local-avatar', coverAssetId: 'local-background' },
      },
      contextAssets: [],
      extensionPackages: [{ packageId: 'example.offline', version: '1.0.0', archiveBase64: Buffer.from(extArchive).toString('base64') }],
    }
    const encoded = encodeUnifiedCardPackageZip({
      artifact,
      avatar: { bytes: Buffer.from('avatar'), mediaType: 'image/png' },
      background: { bytes: Buffer.from('background'), mediaType: 'image/webp' },
    })
    const decoded = await decodeUnifiedCardPackageBytes(encoded)
    expect(decoded.artifact.card.media).toBeUndefined()
    expect(decoded.avatar.mediaType).toBe('image/png')
    expect(Buffer.from(decoded.avatar.bytes).toString()).toBe('avatar')
    expect(decoded.background?.mediaType).toBe('image/webp')
    expect(Buffer.from(decoded.background!.bytes).toString()).toBe('background')
    expect(decoded.artifact.extensionPackages).toEqual(artifact.extensionPackages)
  })

  it('rejects legacy v2 card ZIP packages and non-ZIP input', async () => {
    const legacyV2 = zipSync({
      'manifest.json': Buffer.from(JSON.stringify({ schema: 'loom.cardBundle.zip.v2' })),
      'card.json': Buffer.from(JSON.stringify({ name: 'Legacy' })),
    })
    await expect(decodeUnifiedCardPackageBytes(legacyV2)).rejects.toThrow('manifestVersion 3')
    await expect(decodeUnifiedCardPackageBytes(Buffer.from('not zip'))).rejects.toThrow()
  })

  it('rejects non-card unified v3 packages', async () => {
    const extPkg = zipSync({
      'manifest.json': Buffer.from(JSON.stringify({
        manifestVersion: 3,
        kind: 'extension',
        id: 'example.ext',
        version: '1.0.0',
        displayName: 'Ext',
        engines: { studio: '*' },
        modules: [],
      })),
    })
    await expect(decodeUnifiedCardPackageBytes(extPkg)).rejects.toThrow("got 'extension'")
  })
})
