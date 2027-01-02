import { mkdtempSync, rmSync } from 'node:fs'
import { readFile, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import type { AuthoringResource } from '@loom-studio/shared'
import { unwrapPackageBytes, wrapPackageZip } from '@loom-studio/kernel/platform'
import {
  compilePromptResourceArtifact,
  loadResourceAuthoring,
  packPromptResourcePackageV3,
  restorePresetContributionMounts,
  serializePresetContributionMounts,
  unpackUnifiedPackageV3File,
  writeResourceAuthoring,
} from '@loom-studio/authoring-cli'
import { describe, expect, it, onTestFinished } from 'vitest'

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }))
  return dir
}

function createSamplePresetResource(overrides?: Partial<AuthoringResource>): AuthoringResource {
  return {
    format: 'loom.resource.authoring',
    schemaVersion: 1,
    id: 'rpg-director',
    resourceKind: 'preset',
    rootNode: {
      id: 'rpg-director.root',
      kind: 'module',
      label: 'RPG Director Preset',
      children: [
        {
          id: 'rpg-director.system',
          kind: 'message',
          label: 'System',
          capabilities: { roleHint: 'system' },
          children: [
            {
              id: 'rpg-director.instructions',
              kind: 'entry',
              label: 'Director Instructions',
              category: 'preset',
              body: 'Coordinate scene state and call tools accurately.',
            },
            {
              id: 'rpg-director.tools-slot',
              kind: 'virtual',
              label: 'Tools Slot',
              meta: 'preset.virtual',
              capabilities: { targetAnchorId: '@chat.tools' },
            },
          ],
        },
      ],
    },
    ...overrides,
  }
}

describe('Preset toolMounts & loreMounts lossless round-trip', () => {
  it('round-trips host and external toolMounts + external loreMounts through pack -> unpack -> pack identically', async () => {
    const workDir = makeTempDir('loom-wp02-roundtrip-')
    const srcDir = join(workDir, 'src')
    const pkg1Path = join(workDir, 'preset-1.zip')
    const unpackedDir = join(workDir, 'unpacked')
    const pkg2Path = join(workDir, 'preset-2.zip')

    const original = createSamplePresetResource({
      loreMounts: [
        {
          kind: 'external',
          resourceId: 'lore-world-atlas',
          origin: {
            packageId: 'acme.world-pack',
            contributionId: 'atlas-lore',
            target: 'global',
          },
        },
        {
          kind: 'external',
          resourceId: 'lore-local-rules',
        },
      ],
      toolMounts: [
        {
          reference: { kind: 'host', toolId: 'official/state.patch' },
          orderIndex: 0,
          defaultEnabled: true,
          provider: { order: 2 },
        },
        {
          reference: {
            kind: 'external',
            packageId: 'acme.combat-tools',
            contributionId: 'acme.combat-tools/roll_dice',
            target: 'card',
          },
          orderIndex: 1,
          defaultEnabled: false,
          activation: { kind: 'keyword', keywords: ['attack', 'roll'] },
          content: { targetAnchorId: '@chat.tools', localDepth: 3 },
        },
      ],
    })

    await writeResourceAuthoring(srcDir, original)

    const packed1 = await packPromptResourcePackageV3(srcDir, pkg1Path, {
      id: 'acme.rpg-director',
      version: '1.2.0',
    })
    expect(packed1.omittedMounts).toBeUndefined()

    const unpackedBytes1 = await unwrapPackageBytes(await readFile(pkg1Path))
    const manifest1 = JSON.parse(new TextDecoder().decode(unpackedBytes1.files.get('manifest.json')!))
    expect(manifest1.dependencies).toEqual([
      { id: 'acme.combat-tools', version: '*', target: 'card' },
    ])
    expect(manifest1.contributes.promptResources[0].loreMounts).toEqual([
      { reference: original.loreMounts![0], orderIndex: 0 },
      { reference: original.loreMounts![1], orderIndex: 1 },
    ])
    expect(manifest1.contributes.promptResources[0].toolMounts).toEqual(original.toolMounts)

    const unpackedResult = await unpackUnifiedPackageV3File(pkg1Path, unpackedDir)
    expect(unpackedResult.resource?.loreMounts).toEqual(original.loreMounts)
    expect(unpackedResult.resource?.toolMounts).toEqual(original.toolMounts)

    const reloaded = await loadResourceAuthoring(unpackedDir)
    expect(reloaded.loreMounts).toEqual(original.loreMounts)
    expect(reloaded.toolMounts).toEqual(original.toolMounts)

    const packed2 = await packPromptResourcePackageV3(unpackedDir, pkg2Path, {
      id: 'acme.rpg-director',
      version: '1.2.0',
    })
    expect(packed2.omittedMounts).toBeUndefined()

    const unpackedBytes2 = await unwrapPackageBytes(await readFile(pkg2Path))
    const manifest2 = JSON.parse(new TextDecoder().decode(unpackedBytes2.files.get('manifest.json')!))
    expect(manifest2).toEqual(manifest1)
  })

  it('restores host, package, and external toolMounts + package and external loreMounts when unpacking a multi-contribution v3 extension package', async () => {
    const workDir = makeTempDir('loom-wp02-ext-unpack-')
    const extZipPath = join(workDir, 'multi-ext.zip')
    const unpackedDir = join(workDir, 'unpacked-preset')

    const presetResource = createSamplePresetResource({
      loreMounts: [
        { kind: 'package', contributionId: 'bundled-lore' },
        { kind: 'external', resourceId: 'external-lore-id' },
      ],
      toolMounts: [
        {
          reference: { kind: 'host', toolId: 'official/read_context' },
          orderIndex: 0,
          defaultEnabled: true,
          provider: { order: 0 },
        },
        {
          reference: { kind: 'package', contributionId: 'acme.rpg-suite/inspect_inventory' },
          orderIndex: 1,
          defaultEnabled: true,
          activation: { kind: 'always' },
          provider: { order: 1 },
        },
        {
          reference: {
            kind: 'external',
            packageId: 'acme.dice-engine',
            contributionId: 'acme.dice-engine/roll',
            target: 'global',
          },
          orderIndex: 2,
          defaultEnabled: false,
          content: { targetAnchorId: '@chat.tools', localDepth: 2 },
        },
      ],
    })

    const compiledPreset = compilePromptResourceArtifact(presetResource)
    const serializedMounts = serializePresetContributionMounts(presetResource)

    const manifest = {
      manifestVersion: 3,
      kind: 'extension',
      id: 'acme.rpg-suite',
      version: '2.0.0',
      displayName: 'Acme RPG Suite',
      engines: { studio: '*' },
      dependencies: [
        { id: 'acme.dice-engine', version: '^1.0.0', target: 'global' },
      ],
      contributes: {
        agentTools: [
          { id: 'acme.rpg-suite/inspect_inventory', source: 'tools/inspect-inventory.json' },
        ],
        promptResources: [
          {
            id: 'bundled-lore',
            resourceKind: 'lore',
            source: 'lore/bundled.json',
          },
          {
            id: 'rpg-director',
            resourceKind: 'preset',
            source: 'presets/director.json',
            ...serializedMounts,
          },
        ],
      },
      modules: [],
    }

    const encoder = new TextEncoder()
    const zipBytes = wrapPackageZip({
      'manifest.json': encoder.encode(JSON.stringify(manifest, null, 2)),
      'presets/director.json': encoder.encode(JSON.stringify(compiledPreset, null, 2)),
      'lore/bundled.json': encoder.encode('{}'),
      'tools/inspect-inventory.json': encoder.encode('{}'),
    })
    await writeFile(extZipPath, zipBytes)

    const unpacked = await unpackUnifiedPackageV3File(extZipPath, unpackedDir, {
      resourceContributionId: 'rpg-director',
    })
    expect(unpacked.contributionId).toBe('rpg-director')
    expect(unpacked.resource?.loreMounts).toEqual(presetResource.loreMounts)
    expect(unpacked.resource?.toolMounts).toEqual(presetResource.toolMounts)

    const reloaded = await loadResourceAuthoring(unpackedDir)
    expect(reloaded.loreMounts).toEqual(presetResource.loreMounts)
    expect(reloaded.toolMounts).toEqual(presetResource.toolMounts)

    const restoredHelper = restorePresetContributionMounts({
      resourceKind: 'preset',
      loreMounts: [{ resourceId: 'bundled-lore', orderIndex: 0 }],
      toolMounts: [{ reference: { kind: 'host', toolId: 'official/read_context' } }],
    })
    expect(restoredHelper.loreMounts).toEqual([{ kind: 'package', contributionId: 'bundled-lore' }])
    expect(restoredHelper.toolMounts).toEqual([
      { reference: { kind: 'host', toolId: 'official/read_context' }, orderIndex: 0, defaultEnabled: true },
    ])
  })
})
