import { describe, expect, it } from 'vitest'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import {
  decodeUnifiedCardPackageV3,
  inspectUnifiedPackageV3,
} from '../../../apps/studio-server/src/codecs/unified-package-v3.js'
import {
  compileCardAuthoringDirectory,
  initAuthoringProject,
  lintAuthoringTarget,
  packExtensionDirectory,
  packPromptResourcePackageV3,
} from '../../../packages/authoring-cli/src/index.js'

const cliScript = resolve('packages/authoring-cli/src/cli.ts')

async function runCli(...args: string[]) {
  const child = spawn(process.execPath, ['--import', 'tsx', cliScript, ...args])
  let stdout = ''
  let stderr = ''
  child.stdout.on('data', chunk => { stdout += String(chunk) })
  child.stderr.on('data', chunk => { stderr += String(chunk) })
  const [code] = await once(child, 'close')
  return { code: Number(code), stdout, stderr }
}

describe('WP-09 + Rework: loom-author init templates, card v3 pack/unpack & ext pack', () => {
  it('scaffolds card-minimal -> root lint/inspect/preview --offline/pack -> host v3 decode -> unpack -> re-lint', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-init-minimal-'))
    try {
      const projectDir = join(dir, 'my-minimal')
      const initRes = await runCli('init', projectDir, '--template', 'card-minimal', '--id', 'author.minimal', '--display-name', 'Minimal Hero', '--json')
      expect(initRes.code, initRes.stderr).toBe(0)
      const initPayload = JSON.parse(initRes.stdout.trim())
      expect(initPayload.template).toBe('card-minimal')

      // Root-level lint
      const lintRes = await runCli('lint', projectDir, '--json')
      expect(lintRes.code, lintRes.stderr).toBe(0)
      expect(JSON.parse(lintRes.stdout.trim()).ok).toBe(true)

      // Root-level inspect
      const inspectRes = await runCli('inspect', projectDir, '--json')
      expect(inspectRes.code, inspectRes.stderr).toBe(0)

      // Root-level preview --offline
      const previewRes = await runCli('preview', '--offline', projectDir, '--input', 'Hello!', '--json')
      expect(previewRes.code, previewRes.stderr).toBe(0)
      const previewPayload = JSON.parse(previewRes.stdout.trim())
      expect(previewPayload.messages.length).toBeGreaterThan(0)

      // Root-level pack -> v3 zip
      const outZip = join(dir, 'minimal-card.zip')
      const packRes = await runCli('pack', projectDir, '--out', outZip, '--json')
      expect(packRes.code, packRes.stderr).toBe(0)
      const packPayload = JSON.parse(packRes.stdout.trim())
      expect(packPayload.kind).toBe('card')
      expect(packPayload.packageId).toBe('author.minimal')

      // Host native decode check
      const zipBytes = await readFile(outZip)
      const inspected = await inspectUnifiedPackageV3(zipBytes)
      expect(inspected).toBeDefined()
      expect(inspected!.manifest.kind).toBe('card')
      const decoded = decodeUnifiedCardPackageV3(inspected!.files, inspected!.manifest)
      expect(decoded.artifact.schemaVersion).toBe(4)
      expect(decoded.artifact.card.name).toBe('Minimal Hero')
      const minimalOpening = decoded.artifact.card.opening
      expect(typeof minimalOpening === 'string' ? minimalOpening : minimalOpening?.content).toContain('harbor fog')

      // Unpack back to authoring workspace & re-lint
      const unpackedDir = join(dir, 'minimal-unpacked')
      const unpackRes = await runCli('unpack', outZip, '--out', unpackedDir, '--json')
      expect(unpackRes.code, unpackRes.stderr).toBe(0)
      const unpackPayload = JSON.parse(unpackRes.stdout.trim())
      expect(unpackPayload.kind).toBe('card')

      const relintRes = await runCli('lint', unpackedDir, '--json')
      expect(relintRes.code, relintRes.stderr).toBe(0)
      expect(JSON.parse(relintRes.stdout.trim()).ok).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('scaffolds card-rpg -> root lint/inspect/preview --offline/pack -> host v3 decode -> unpack -> re-lint', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-init-rpg-'))
    try {
      const projectDir = join(dir, 'my-rpg')
      const initRes = await runCli('init', projectDir, '--template', 'card-rpg', '--id', 'author.harbor', '--display-name', 'Harbor Mystery', '--json')
      expect(initRes.code, initRes.stderr).toBe(0)
      const initPayload = JSON.parse(initRes.stdout.trim())
      expect(initPayload.template).toBe('card-rpg')
      expect(initPayload.files).toContain('tests/prompt-matrix.yaml')
      expect(initPayload.files).toContain('tests/scenarios/01-smoke.yaml')
      expect(initPayload.files).toContain('authoring/state/state.yaml')

      // Root-level lint (validates manifest.json, authoring/lore, authoring/state/state.yaml, authoring/card, authoring/rules)
      const lintRes = await runCli('lint', projectDir, '--json')
      expect(lintRes.code, lintRes.stderr).toBe(0)
      expect(JSON.parse(lintRes.stdout.trim()).ok).toBe(true)

      // Root-level inspect
      const inspectRes = await runCli('inspect', projectDir, '--json')
      expect(inspectRes.code, inspectRes.stderr).toBe(0)

      // Root-level preview --offline (discovers authoring/lore/resource.yaml + authoring/state/state.yaml)
      const previewRes = await runCli('preview', '--offline', projectDir, '--input', 'Look around the dockhouse', '--json')
      expect(previewRes.code, previewRes.stderr).toBe(0)
      const previewPayload = JSON.parse(previewRes.stdout.trim())
      expect(previewPayload.messages.length).toBeGreaterThan(0)
      expect(previewPayload.activations.filter((a: { active: boolean }) => a.active).length).toBeGreaterThan(0)

      const compiledCard = await compileCardAuthoringDirectory(projectDir)
      expect(typeof compiledCard.opening.content).toBe('string')
      expect(compiledCard.opening.content).toContain('harbor fog')
      expect(compiledCard.rules.length).toBe(1)

      // Root-level pack -> v3 card zip
      const outZip = join(dir, 'harbor-card.zip')
      const packRes = await runCli('pack', projectDir, '--out', outZip, '--json')
      expect(packRes.code, packRes.stderr).toBe(0)
      const packPayload = JSON.parse(packRes.stdout.trim())
      expect(packPayload.kind).toBe('card')
      expect(packPayload.contextAssetCount).toBe(1)
      expect(packPayload.ruleCount).toBe(1)
      expect(packPayload.stateVariableCount).toBeGreaterThan(0)

      // Host native decode check (same code path as Studio import)
      const zipBytes = await readFile(outZip)
      const inspected = await inspectUnifiedPackageV3(zipBytes)
      expect(inspected).toBeDefined()
      expect(inspected!.manifest.kind).toBe('card')
      const decoded = decodeUnifiedCardPackageV3(inspected!.files, inspected!.manifest)
      expect(decoded.artifact.schemaVersion).toBe(4)
      expect(decoded.artifact.card.name).toBe('Harbor Mystery')
      const rpgOpening = decoded.artifact.card.opening
      expect(typeof rpgOpening === 'string' ? rpgOpening : rpgOpening?.content).toContain('harbor fog')
      expect(decoded.artifact.contextAssets.length).toBeGreaterThan(0)
      expect(decoded.artifact.timelineStateBindings?.length).toBeGreaterThan(0)
      expect(decoded.artifact.textTransformRules?.length).toBe(1)

      // Unpack back to authoring workspace & re-lint
      const unpackedDir = join(dir, 'harbor-unpacked')
      const unpackRes = await runCli('unpack', outZip, '--out', unpackedDir, '--json')
      expect(unpackRes.code, unpackRes.stderr).toBe(0)
      const unpackPayload = JSON.parse(unpackRes.stdout.trim())
      expect(unpackPayload.kind).toBe('card')
      expect(unpackPayload.cardName).toBe('Harbor Mystery')

      const relintRes = await runCli('lint', unpackedDir, '--json')
      expect(relintRes.code, relintRes.stderr).toBe(0)
      expect(JSON.parse(relintRes.stdout.trim()).ok).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('lint catches invalid regex inside authoring/rules/*.yaml', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-lint-card-rule-'))
    try {
      const projectDir = join(dir, 'bad-rule-card')
      await initAuthoringProject(projectDir, { template: 'card-rpg', id: 'author.bad-rule' })
      await writeFile(
        join(projectDir, 'authoring', 'rules', '010-strip-ooc.yaml'),
        'name: Broken Regex\nkind: transform\npattern: "[unclosed"\nreplacement: ""\n',
        'utf8',
      )
      const lint = await lintAuthoringTarget(projectDir)
      expect(lint.ok).toBe(false)
      expect(lint.diagnostics.some(d => d.ruleId === 'card.rule-regex-invalid')).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('scaffolds preset template -> lint passes -> packs to v3 zip', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-init-preset-'))
    try {
      const projectDir = join(dir, 'my-preset')
      await initAuthoringProject(projectDir, { template: 'preset', id: 'author.clean-preset' })
      const lint = await lintAuthoringTarget(projectDir)
      expect(lint.ok).toBe(true)
      const outZip = join(dir, 'preset.zip')
      const packed = await packPromptResourcePackageV3(projectDir, outZip, { id: 'author.clean-preset' })
      expect(packed.kind).toBe('preset')
      expect(packed.carrier).toBe('zip')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('scaffolds extension-renderer template and packs cleanly via ext pack CLI', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-init-ext-'))
    try {
      const extDir = join(dir, 'my-renderer')
      await initAuthoringProject(extDir, { template: 'extension-renderer', id: 'author.hud-renderer' })

      const outZip = join(dir, 'hud-renderer.zip')
      const res = await runCli('ext', 'pack', extDir, '--out', outZip, '--json')
      expect(res.code).toBe(0)
      const payload = JSON.parse(res.stdout.trim())
      expect(payload.packageId).toBe('author.hud-renderer')
      expect(payload.version).toBe('1.0.0')
      expect(payload.fileCount).toBeGreaterThanOrEqual(4)

      // Direct API check
      const outZip2 = join(dir, 'hud-renderer-2.zip')
      const direct = await packExtensionDirectory(extDir, outZip2)
      expect(direct.packageId).toBe('author.hud-renderer')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
