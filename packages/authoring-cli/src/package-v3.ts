import { lstat, mkdir, readdir, readFile, rename, writeFile } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import type { AuthoringResource, JsonObject } from '@loom-studio/shared'
import { isLoomScriptFileName, parseLoomScriptSource } from '@loom-studio/shared/loom-scripts'
import { parseExtensionManifest } from '@loom-studio/kernel/extension-host'
import {
  isPng,
  isZip,
  readPackagePngArchive,
  unwrapPackageBytes,
  wrapPackagePng,
  wrapPackageZip,
  type PackageCarrierKind,
} from '@loom-studio/kernel/platform'
import { loadResourceAuthoring, writeResourceAuthoring } from './resource-authoring.js'
import {
  compilePromptResourceArtifact,
  unpackPromptResourceArtifact,
  type CompiledPromptResourceArtifact,
} from './artifact-codec.js'
import {
  compileCardAuthoringDirectory,
  writeCardAuthoringDirectory,
  type CardRuleSpec,
  type CompiledCardAuthoring,
} from './card-authoring.js'
import { buildAndBundleSubExtensions } from './build-config.js'
import { checkSimpleStateFile, formatSimpleStateYaml } from './state-authoring.js'

type ParsedExtensionManifest = ReturnType<typeof parseExtensionManifest>
type ManifestDependencies = NonNullable<ParsedExtensionManifest['dependencies']>
type ManifestPromptResourceContribution = NonNullable<NonNullable<ParsedExtensionManifest['contributes']>['promptResources']>[number]

const encoder = new TextEncoder()
const decoder = new TextDecoder('utf-8', { fatal: true })
const maxUnifiedPackageBytes = 256 * 1024 * 1024
const maxUnifiedPackageEntries = 10_000


export type PackPromptResourceV3Options = {
  id?: string
  version?: string
  displayName?: string
  coverPng?: Uint8Array
  dependencies?: ManifestDependencies
}

export type PackPromptResourceV3Result = {
  packageId: string
  version: string
  displayName: string
  kind: 'preset' | 'extension'
  carrier: PackageCarrierKind
  contributionId: string
  resource: AuthoringResource
  artifact: CompiledPromptResourceArtifact
  omittedMounts?: {
    loreMounts?: number
    toolMounts?: number
  }
}

export type PackCardPackageV3Options = {
  id?: string
  version?: string
  displayName?: string
  coverPng?: Uint8Array
  runBuildCommands?: boolean
}

export type PackCardPackageV3Result = {
  packageId: string
  version: string
  displayName: string
  kind: 'card'
  carrier: PackageCarrierKind
  artifactId: string
  contextAssetCount: number
  stateVariableCount: number
  ruleCount: number
  scriptCount: number
  subExtensionCount: number
}

export type UnpackUnifiedPackageV3Options = {
  id?: string
  resourceContributionId?: string
}

export type UnpackUnifiedPackageV3Result = {
  packageId: string
  version: string
  kind: 'card' | 'preset' | 'extension'
  carrier: PackageCarrierKind
  contributionId: string
  resource?: AuthoringResource
  cardName?: string
}

type SerializedPresetContributionMounts = {
  loreMounts?: ManifestPromptResourceContribution['loreMounts']
  toolMounts?: ManifestPromptResourceContribution['toolMounts']
}

async function pathExists(target: string): Promise<boolean> {
  try {
    await lstat(target)
    return true
  } catch {
    return false
  }
}

/**
 * Detect whether a directory is a unified character card authoring project
 * (has `authoring/card/card.yaml`, `card/card.yaml`, or `manifest.json` with `kind: "card"`).
 */
export async function isCardProjectDirectory(sourceDirectory: string): Promise<boolean> {
  const root = resolve(sourceDirectory)
  if (await pathExists(join(root, 'authoring', 'card', 'card.yaml'))) return true
  if (await pathExists(join(root, 'card', 'card.yaml'))) return true
  const manifestPath = join(root, 'manifest.json')
  if (await pathExists(manifestPath)) {
    try {
      const parsed = JSON.parse(await readFile(manifestPath, 'utf8')) as { kind?: unknown }
      if (parsed?.kind === 'card') return true
    } catch {
      // Ignore malformed manifest here; compile/lint will report it.
    }
  }
  return false
}

/**
 * Serialize a Preset AuthoringResource's loreMounts and toolMounts into the exact
 * manifest.contributes.promptResources[] shape expected by v3 manifests.
 */
export function serializePresetContributionMounts(
  resource: Pick<AuthoringResource, 'resourceKind' | 'loreMounts' | 'toolMounts'>,
): SerializedPresetContributionMounts {
  if (resource.resourceKind !== 'preset') return {}
  const loreMounts = resource.loreMounts?.length
    ? resource.loreMounts.map((reference, orderIndex) => ({
        reference: structuredClone(reference),
        orderIndex,
      }))
    : undefined
  const toolMounts = resource.toolMounts?.length
    ? resource.toolMounts.map(mount => structuredClone(mount))
    : undefined
  return {
    ...(loreMounts ? { loreMounts } : {}),
    ...(toolMounts ? { toolMounts } : {}),
  }
}

/**
 * Restore loreMounts and toolMounts from a v3 manifest promptResource contribution
 * back into the AuthoringResource shape for resource.yaml round-tripping.
 */
export function restorePresetContributionMounts(
  contribution: Pick<ManifestPromptResourceContribution, 'resourceKind' | 'loreMounts' | 'toolMounts'>,
): Pick<AuthoringResource, 'loreMounts' | 'toolMounts'> {
  if (contribution.resourceKind !== 'preset') return {}

  const loreMounts: NonNullable<AuthoringResource['loreMounts']> = (contribution.loreMounts ?? [])
    .map((mount, index) => ({
      orderIndex: mount.orderIndex ?? index,
      index,
      reference: mount.reference
        ? structuredClone(mount.reference)
        : mount.resourceId
          ? { kind: 'package' as const, contributionId: mount.resourceId }
          : undefined,
    }))
    .filter((item): item is { orderIndex: number; index: number; reference: NonNullable<AuthoringResource['loreMounts']>[number] } => Boolean(item.reference))
    .sort((a, b) => a.orderIndex - b.orderIndex || a.index - b.index)
    .map(item => item.reference)

  const toolMounts: NonNullable<AuthoringResource['toolMounts']> = (contribution.toolMounts ?? [])
    .map((mount, index) => ({
      ...structuredClone(mount),
      orderIndex: mount.orderIndex ?? index,
      defaultEnabled: mount.defaultEnabled ?? true,
      _sourceIndex: index,
    }))
    .sort((a, b) => a.orderIndex - b.orderIndex || a._sourceIndex - b._sourceIndex)
    .map(({ _sourceIndex: _ignored, ...mount }) => mount)

  return {
    ...(loreMounts.length ? { loreMounts } : {}),
    ...(toolMounts.length ? { toolMounts } : {}),
  }
}

function collectRequiredExternalDependencies(
  resource: AuthoringResource,
  explicitDependencies?: ManifestDependencies,
): ManifestDependencies | undefined {
  const byId = new Map<string, ManifestDependencies[number]>()
  for (const dep of explicitDependencies ?? []) {
    byId.set(dep.id, structuredClone(dep))
  }
  for (const mount of resource.toolMounts ?? []) {
    if (mount.reference?.kind === 'external' && !byId.has(mount.reference.packageId)) {
      byId.set(mount.reference.packageId, {
        id: mount.reference.packageId,
        version: '*',
        target: mount.reference.target,
      })
    }
  }
  return byId.size > 0 ? [...byId.values()] : undefined
}

function sanitizePackageId(raw: string, prefix: 'preset' | 'lore' | 'card'): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return `${prefix}.${cleaned || 'unnamed'}`
}

function sanitizeContributionId(raw: string, fallback: string): string {
  const cleaned = raw.replace(/[^A-Za-z0-9._-]+/g, '-').replace(/^[^A-Za-z0-9]+/, '')
  return cleaned || fallback
}

export function isUnifiedPackageCarrierBytes(bytes: Uint8Array): boolean {
  if (isZip(bytes)) return true
  if (isPng(bytes)) return Boolean(readPackagePngArchive(bytes))
  return false
}

async function discoverCardResourceDirs(rootDir: string): Promise<string[]> {
  const authoringRoot = (await pathExists(join(rootDir, 'authoring'))) ? join(rootDir, 'authoring') : rootDir
  const found: string[] = []
  const seen = new Set<string>()
  const addIfResource = async (candidate: string) => {
    const abs = resolve(candidate)
    if (seen.has(abs)) return
    if (await pathExists(join(abs, 'resource.yaml'))) {
      seen.add(abs)
      found.push(abs)
    }
  }
  for (const sub of ['lore', 'preset', 'presets']) {
    const dir = join(authoringRoot, sub)
    if (!(await pathExists(dir))) continue
    await addIfResource(dir)
    const entries = await readdir(dir, { withFileTypes: true })
    for (const entry of entries) {
      if (entry.isDirectory()) {
        await addIfResource(join(dir, entry.name))
      }
    }
  }
  return found
}

async function discoverCardScripts(rootDir: string): Promise<Array<{ fileName: string; source: string }>> {
  const authoringRoot = (await pathExists(join(rootDir, 'authoring'))) ? join(rootDir, 'authoring') : rootDir
  const scriptsDir = join(authoringRoot, 'scripts')
  if (!(await pathExists(scriptsDir))) return []
  const entries = (await readdir(scriptsDir, { withFileTypes: true }))
    .filter(entry => entry.isFile() && isLoomScriptFileName(entry.name))
    .sort((a, b) => a.name.localeCompare(b.name))
  const results: Array<{ fileName: string; source: string }> = []
  for (const entry of entries) {
    const fullPath = join(scriptsDir, entry.name)
    const source = await readFile(fullPath, 'utf8')
    parseLoomScriptSource(source)
    results.push({ fileName: entry.name, source })
  }
  return results
}

async function writeArchiveAtomically(outputFile: string, payload: Uint8Array): Promise<void> {
  try {
    const existing = await lstat(outputFile)
    if (existing.isSymbolicLink() || existing.isDirectory()) {
      throw new Error(`Pack output must be an ordinary file path: ${outputFile}`)
    }
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
  }
  await mkdir(dirname(outputFile), { recursive: true })
  const tempFile = `${outputFile}.tmp-${process.pid}-${Date.now()}`
  await writeFile(tempFile, payload)
  await rename(tempFile, outputFile)
}

/**
 * Compile a unified character card authoring project (`authoring/card/card.yaml`,
 * `openings/*.md`, `authoring/lore/`, `authoring/state/state.yaml`, `authoring/rules/`,
 * and optional `extensions/<name>/` via `loom.build.yaml`) into a host-importable
 * manifestVersion 3 Card package (`.zip` or `.png` carrier).
 */
export async function packCardPackageV3(
  sourceDirectory: string,
  outputFile: string,
  options: PackCardPackageV3Options = {},
): Promise<PackCardPackageV3Result> {
  const rootDir = resolve(sourceDirectory)
  const compiledCard = await compileCardAuthoringDirectory(rootDir)

  let rootManifest: Record<string, unknown> = {}
  const manifestPath = join(rootDir, 'manifest.json')
  if (await pathExists(manifestPath)) {
    rootManifest = JSON.parse(await readFile(manifestPath, 'utf8')) as Record<string, unknown>
  }

  const packageId = options.id?.trim()
    || compiledCard.id?.trim()
    || (typeof rootManifest.id === 'string' && rootManifest.id.trim() ? rootManifest.id.trim() : '')
    || sanitizePackageId(compiledCard.name, 'card')
  const version = options.version?.trim()
    || compiledCard.version?.trim()
    || (typeof rootManifest.version === 'string' && rootManifest.version.trim() ? rootManifest.version.trim() : '')
    || '1.0.0'
  const displayName = options.displayName?.trim()
    || (typeof rootManifest.displayName === 'string' && rootManifest.displayName.trim() ? rootManifest.displayName.trim() : '')
    || compiledCard.name

  // 1. Compile embedded lore / preset context assets
  const resourceDirs = await discoverCardResourceDirs(rootDir)
  const contextAssets: CompiledPromptResourceArtifact['rootNode'][] = []
  const contextAssetSettings: Record<string, Record<string, unknown>> = {}
  for (const dir of resourceDirs) {
    const resource = await loadResourceAuthoring(dir)
    const artifact = compilePromptResourceArtifact(resource)
    contextAssets.push(artifact.rootNode)
    const settings: Record<string, unknown> = {}
    if (artifact.metadata) settings.metadata = artifact.metadata
    if (artifact.macros && Object.keys(artifact.macros).length) settings.macros = artifact.macros
    if (artifact.macroOptions && Object.keys(artifact.macroOptions).length) settings.macroOptions = artifact.macroOptions
    if (artifact.macroDefaultLabels && Object.keys(artifact.macroDefaultLabels).length) settings.macroDefaultLabels = artifact.macroDefaultLabels
    if (artifact.useCardLore !== undefined) settings.useCardLore = artifact.useCardLore
    if (artifact.useGlobalLore !== undefined) settings.useGlobalLore = artifact.useGlobalLore
    if (artifact.useCardText !== undefined) settings.useCardText = artifact.useCardText
    if (artifact.useGlobalText !== undefined) settings.useGlobalText = artifact.useGlobalText
    if (Object.keys(settings).length > 0) {
      contextAssetSettings[artifact.rootNode.id] = settings
    }
  }

  // 2. Compile optional authoring/state/state.yaml (or authoring/state.yaml)
  const stateCandidates = [
    join(rootDir, 'authoring', 'state', 'state.yaml'),
    join(rootDir, 'authoring', 'state.yaml'),
    join(rootDir, 'state.yaml'),
  ]
  let compiledState: Awaited<ReturnType<typeof checkSimpleStateFile>> | undefined
  for (const candidate of stateCandidates) {
    if (await pathExists(candidate)) {
      compiledState = await checkSimpleStateFile(candidate, {
        templateIdPrefix: `card-var.${packageId}`,
      })
      break
    }
  }

  // 3. Compile authoring/rules/*.yaml into host CardBundleArtifact text pipeline drafts
  const textTransformRules: Array<Record<string, unknown>> = []
  const textExtractors: Array<Record<string, unknown>> = []
  for (const [idx, rule] of compiledCard.rules.entries()) {
    const orderIndex = rule.orderIndex ?? idx
    if (rule.kind === 'extractor') {
      textExtractors.push({
        name: rule.name || rule.id,
        enabled: rule.enabled !== false,
        orderIndex,
        targets: ['narrative'],
        matcher: {
          kind: 'regex',
          pattern: rule.pattern,
          flags: rule.flags ?? 'g',
        },
        strategy: 'latest-valid',
        parser: 'text',
      })
    } else {
      textTransformRules.push({
        name: rule.name || rule.id,
        enabled: rule.enabled !== false,
        orderIndex,
        targets: ['narrative'],
        phases: ['display'],
        matcher: {
          kind: 'regex',
          pattern: rule.pattern,
          flags: rule.flags ?? 'g',
        },
        effect: {
          kind: 'replace',
          replacement: rule.replacement ?? '',
        },
      })
    }
  }

  // 4. Discover and validate optional authoring/scripts/*.loom.* card scripts
  const discoveredScripts = await discoverCardScripts(rootDir)
  const scriptAttachments = discoveredScripts.map((item, idx) => ({
    orderIndex: idx,
    resourceOrigin: 'card' as const,
    script: {
      format: 'loom.script' as const,
      schemaVersion: 1 as const,
      fileName: item.fileName,
      source: item.source,
    },
  }))

  // 5. Build and bundle optional card sub-extensions into extensionPackages (DA-01)
  const bundledSubExts = await buildAndBundleSubExtensions(rootDir, {
    runBuildCommands: options.runBuildCommands,
  })
  const extensionPackages = bundledSubExts.map(ext => ({
    packageId: ext.packageId,
    version: ext.version?.trim() || '1.0.0',
    archiveBase64: ext.zipBase64,
  }))

  // 5b. Preserve optional extensionPayloads and global state definitions round-tripped from unpack
  const readOptionalJson = async (filePath: string): Promise<unknown> => {
    if (!(await pathExists(filePath))) return undefined
    return JSON.parse(await readFile(filePath, 'utf8')) as unknown
  }
  const extensionPayloads = await readOptionalJson(join(rootDir, 'authoring', 'card', 'extension-payloads.json'))
  const globalStateDefinitions = await readOptionalJson(join(rootDir, 'authoring', 'state', 'definitions.json'))

  // 6. Assemble CardBundleArtifact (schemaVersion: 4)
  const artifactId = packageId
  const cardBundle: Record<string, unknown> = {
    schemaVersion: 4,
    artifactId,
    displayName,
    ...(compiledCard.description !== undefined ? { description: compiledCard.description } : {}),
    card: {
      name: compiledCard.name,
      ...(compiledCard.userName ? { userName: compiledCard.userName } : {}),
      ...(compiledCard.description !== undefined ? { description: compiledCard.description } : {}),
      ...(compiledCard.tags?.length ? { tags: compiledCard.tags } : {}),
      ...(compiledCard.authorNote ? { authorNote: compiledCard.authorNote } : {}),
      cardVersion: version,
      opening: compiledCard.opening,
      ...(compiledCard.macros && Object.keys(compiledCard.macros).length ? { macros: compiledCard.macros } : {}),
    },
    contextAssets,
    ...(Object.keys(contextAssetSettings).length > 0 ? { contextAssetSettings } : {}),
    ...(globalStateDefinitions !== undefined ? { state: globalStateDefinitions } : {}),
    ...(compiledState?.stateTemplates.length ? { stateTemplates: compiledState.stateTemplates } : {}),
    ...(compiledState?.timelineStateBindings.length ? { timelineStateBindings: compiledState.timelineStateBindings } : {}),
    ...(scriptAttachments.length > 0 ? { scriptAttachments } : {}),
    ...(extensionPackages.length > 0 ? { extensionPackages } : {}),
    ...(extensionPayloads !== undefined ? { extensionPayloads } : {}),
    ...(textTransformRules.length > 0 ? { textTransformRules } : {}),
    ...(textExtractors.length > 0 ? { textExtractors } : {}),
    metadata: {
      release: {
        id: packageId,
        version,
      },
    } as JsonObject,
  }

  // 6. Resolve optional avatar & background media assets (options.coverPng > local assets/avatar.* & assets/background.*)
  const mediaExtensions = ['.png', '.webp', '.jpg', '.jpeg', '.gif', '.avif'] as const
  const resolveLocalMedia = async (stem: 'avatar' | 'background'): Promise<{ archivePath: string; bytes: Uint8Array } | undefined> => {
    for (const ext of mediaExtensions) {
      const rel = `assets/${stem}${ext}`
      const full = join(rootDir, 'assets', `${stem}${ext}`)
      if (await pathExists(full)) {
        return { archivePath: rel, bytes: await readFile(full) }
      }
    }
    return undefined
  }
  const avatarMedia = options.coverPng
    ? { archivePath: 'assets/avatar.png', bytes: options.coverPng }
    : await resolveLocalMedia('avatar')
  const backgroundMedia = await resolveLocalMedia('background')

  const rawManifest = {
    manifestVersion: 3 as const,
    kind: 'card' as const,
    id: packageId,
    version,
    displayName,
    engines: { studio: '*' },
    ...(rootManifest.update && typeof rootManifest.update === 'object' ? { update: rootManifest.update } : {}),
    character: {
      source: 'character.json',
      ...(avatarMedia ? { avatar: avatarMedia.archivePath } : {}),
      ...(backgroundMedia ? { background: backgroundMedia.archivePath } : {}),
    },
    modules: [],
  }
  const manifest = parseExtensionManifest(rawManifest)

  const files: Record<string, Uint8Array> = {
    'manifest.json': encoder.encode(JSON.stringify(manifest, null, 2) + '\n'),
    'character.json': encoder.encode(JSON.stringify(cardBundle, null, 2) + '\n'),
    ...(avatarMedia ? { [avatarMedia.archivePath]: avatarMedia.bytes } : {}),
    ...(backgroundMedia ? { [backgroundMedia.archivePath]: backgroundMedia.bytes } : {}),
  }

  let carrier: PackageCarrierKind = 'zip'
  let payload: Uint8Array
  if (options.coverPng) {
    if (!isPng(options.coverPng)) {
      throw new Error('Cover image must be a valid PNG file')
    }
    payload = wrapPackagePng(options.coverPng, files)
    carrier = 'png-itxt'
  } else {
    payload = wrapPackageZip(files)
  }

  await writeArchiveAtomically(outputFile, payload)

  return {
    packageId: manifest.id,
    version: manifest.version,
    displayName: manifest.displayName,
    kind: 'card',
    carrier,
    artifactId,
    contextAssetCount: contextAssets.length,
    stateVariableCount: compiledState?.timelineStateBindings.length ?? 0,
    ruleCount: compiledCard.rules.length,
    scriptCount: scriptAttachments.length,
    subExtensionCount: extensionPackages.length,
  }
}

/**
 * Compile a multi-file Preset or Lore authoring directory into a standard manifestVersion 3
 * unified package (ZIP or PNG carrier when `coverPng` is provided).
 */
export async function packPromptResourcePackageV3(
  sourceDirectory: string,
  outputFile: string,
  options: PackPromptResourceV3Options = {},
): Promise<PackPromptResourceV3Result> {
  const resource = await loadResourceAuthoring(sourceDirectory)
  const artifact = compilePromptResourceArtifact(resource)

  const kind: 'preset' | 'extension' = resource.resourceKind === 'preset' ? 'preset' : 'extension'
  const packageId = options.id?.trim() || sanitizePackageId(resource.id, resource.resourceKind)
  const version = options.version?.trim() || '1.0.0'
  const displayName = options.displayName?.trim() || resource.rootNode.label.trim() || packageId
  const contributionId = sanitizeContributionId(resource.id, resource.resourceKind)
  const sourceFile = `${resource.resourceKind}.json`
  // For standalone single-resource Preset packages, only mounts whose targets exist outside the package
  // (host / external) are valid in manifest.json; package-scoped mounts targeting sibling contributions
  // from a parent extension are omitted and reported in omittedMounts.
  const standaloneLoreMounts = resource.resourceKind === 'preset'
    ? (resource.loreMounts ?? []).filter(ref => ref.kind !== 'package')
    : undefined
  const standaloneToolMounts = resource.resourceKind === 'preset'
    ? (resource.toolMounts ?? []).filter(mount => mount.reference?.kind !== 'package')
    : undefined
  const omittedLoreCount = resource.resourceKind === 'preset'
    ? (resource.loreMounts?.length ?? 0) - (standaloneLoreMounts?.length ?? 0)
    : (resource.loreMounts?.length ?? 0)
  const omittedToolCount = resource.resourceKind === 'preset'
    ? (resource.toolMounts?.length ?? 0) - (standaloneToolMounts?.length ?? 0)
    : (resource.toolMounts?.length ?? 0)

  const serializedMounts = serializePresetContributionMounts({
    resourceKind: resource.resourceKind,
    ...(standaloneLoreMounts?.length ? { loreMounts: standaloneLoreMounts } : {}),
    ...(standaloneToolMounts?.length ? { toolMounts: standaloneToolMounts } : {}),
  })
  const dependencies = collectRequiredExternalDependencies(
    { ...resource, ...(standaloneToolMounts ? { toolMounts: standaloneToolMounts } : {}) },
    options.dependencies,
  )

  const rawManifest = {
    manifestVersion: 3 as const,
    kind,
    id: packageId,
    version,
    displayName,
    engines: { studio: '*' },
    ...(dependencies ? { dependencies } : {}),
    contributes: {
      promptResources: [
        {
          id: contributionId,
          resourceKind: resource.resourceKind,
          source: sourceFile,
          ...serializedMounts,
        },
      ],
    },
    modules: [],
  }
  const manifest = parseExtensionManifest(rawManifest)

  const files: Record<string, Uint8Array> = {
    'manifest.json': encoder.encode(JSON.stringify(manifest, null, 2) + '\n'),
    [sourceFile]: encoder.encode(JSON.stringify(artifact, null, 2) + '\n'),
  }

  let carrier: PackageCarrierKind = 'zip'
  let payload: Uint8Array
  if (options.coverPng) {
    if (!isPng(options.coverPng)) {
      throw new Error('Cover image must be a valid PNG file')
    }
    payload = wrapPackagePng(options.coverPng, files)
    carrier = 'png-itxt'
  } else {
    payload = wrapPackageZip(files)
  }

  await writeArchiveAtomically(outputFile, payload)

  const omittedMounts = {
    ...(omittedLoreCount > 0 ? { loreMounts: omittedLoreCount } : {}),
    ...(omittedToolCount > 0 ? { toolMounts: omittedToolCount } : {}),
  }

  return {
    packageId: manifest.id,
    version: manifest.version,
    displayName: manifest.displayName,
    kind,
    carrier,
    contributionId,
    resource,
    artifact,
    ...(Object.keys(omittedMounts).length ? { omittedMounts } : {}),
  }
}

/**
 * Unwrap a manifestVersion 3 unified package (ZIP or PNG carrier) and unpack either:
 * - a `kind: 'card'` package into a full unified card authoring project, OR
 * - a Preset/Lore promptResource package into a multi-file authoring directory,
 * restoring manifest-declared loreMounts and toolMounts into resource.yaml.
 */
export async function unpackUnifiedPackageV3File(
  inputFile: string,
  outputDirectory: string,
  options: UnpackUnifiedPackageV3Options = {},
): Promise<UnpackUnifiedPackageV3Result> {
  const info = await lstat(inputFile)
  if (info.isSymbolicLink() || !info.isFile()) {
    throw new Error(`Unpack input must be an ordinary package file: ${inputFile}`)
  }
  if (info.size > maxUnifiedPackageBytes) {
    throw new Error(`Unpack input exceeds ${maxUnifiedPackageBytes} bytes: ${inputFile}`)
  }

  const bytes = await readFile(inputFile)
  if (!isUnifiedPackageCarrierBytes(bytes)) {
    throw new Error(`Unsupported package file; expected a v3 ZIP or PNG package: ${inputFile}`)
  }

  const unwrapped = await unwrapPackageBytes(bytes, {
    maxEntryCount: maxUnifiedPackageEntries,
    maxEntryBytes: maxUnifiedPackageBytes,
    maxBundleBytes: maxUnifiedPackageBytes,
    label: 'Loom Package',
  })

  const manifestBytes = unwrapped.files.get('manifest.json')
  if (!manifestBytes) {
    throw new Error(`Unified package is missing manifest.json: ${inputFile}`)
  }

  let rawManifest: unknown
  try {
    rawManifest = JSON.parse(decoder.decode(manifestBytes))
  } catch (error) {
    throw new Error(`${inputFile}: Invalid manifest.json (${error instanceof Error ? error.message : String(error)})`, { cause: error })
  }
  const manifest = parseExtensionManifest(rawManifest)

  // Branch A: unified v3 Card package (kind: 'card')
  if (manifest.kind === 'card' && manifest.character) {
    const outRoot = resolve(outputDirectory)
    const characterPath = manifest.character.source.replace(/^\.\//, '')
    const characterBytes = unwrapped.files.get(characterPath)
    if (!characterBytes) {
      throw new Error(`Card package ${manifest.id} is missing ${manifest.character.source}`)
    }
    const bundle = JSON.parse(decoder.decode(characterBytes)) as Record<string, unknown>
    const rawCard = (bundle.card ?? {}) as Record<string, unknown>
    const rawOpening = rawCard.opening
    const opening = typeof rawOpening === 'string'
      ? { id: 'default', content: rawOpening }
      : (rawOpening && typeof rawOpening === 'object' && !Array.isArray(rawOpening))
        ? {
            id: typeof (rawOpening as Record<string, unknown>).id === 'string' ? (rawOpening as Record<string, unknown>).id as string : 'default',
            ...(typeof (rawOpening as Record<string, unknown>).title === 'string' ? { title: (rawOpening as Record<string, unknown>).title as string } : {}),
            content: typeof (rawOpening as Record<string, unknown>).content === 'string' ? (rawOpening as Record<string, unknown>).content as string : '',
            ...(Array.isArray((rawOpening as Record<string, unknown>).alternatives)
              ? { alternatives: (rawOpening as Record<string, unknown>).alternatives as CompiledCardAuthoring['opening']['alternatives'] }
              : {}),
          }
        : { id: 'default', content: '' }

    const rules: CardRuleSpec[] = []
    if (Array.isArray(bundle.textTransformRules)) {
      for (const [idx, item] of bundle.textTransformRules.entries()) {
        if (!item || typeof item !== 'object') continue
        const r = item as Record<string, unknown>
        const matcher = (r.matcher ?? {}) as Record<string, unknown>
        const effect = (r.effect ?? {}) as Record<string, unknown>
        if (typeof matcher.pattern !== 'string') continue
        rules.push({
          id: typeof r.name === 'string' && r.name.trim() ? r.name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-') : `rule-${idx + 1}`,
          kind: 'rule',
          name: typeof r.name === 'string' ? r.name : undefined,
          enabled: r.enabled !== false,
          pattern: matcher.pattern,
          flags: typeof matcher.flags === 'string' ? matcher.flags : undefined,
          replacement: typeof effect.replacement === 'string' ? effect.replacement : '',
          orderIndex: typeof r.orderIndex === 'number' ? r.orderIndex : idx,
        })
      }
    }
    if (Array.isArray(bundle.textExtractors)) {
      for (const [idx, item] of bundle.textExtractors.entries()) {
        if (!item || typeof item !== 'object') continue
        const r = item as Record<string, unknown>
        const matcher = (r.matcher ?? {}) as Record<string, unknown>
        if (typeof matcher.pattern !== 'string') continue
        rules.push({
          id: typeof r.name === 'string' && r.name.trim() ? r.name.trim().toLowerCase().replace(/[^a-z0-9._-]+/g, '-') : `extractor-${idx + 1}`,
          kind: 'extractor',
          name: typeof r.name === 'string' ? r.name : undefined,
          enabled: r.enabled !== false,
          pattern: matcher.pattern,
          flags: typeof matcher.flags === 'string' ? matcher.flags : undefined,
          orderIndex: typeof r.orderIndex === 'number' ? r.orderIndex : idx,
        })
      }
    }

    const compiledCard: CompiledCardAuthoring = {
      id: manifest.id,
      name: typeof rawCard.name === 'string' ? rawCard.name : manifest.displayName,
      ...(typeof rawCard.userName === 'string' ? { userName: rawCard.userName } : {}),
      ...(typeof rawCard.description === 'string' ? { description: rawCard.description } : {}),
      version: manifest.version,
      ...(typeof rawCard.authorNote === 'string' ? { authorNote: rawCard.authorNote } : {}),
      ...(Array.isArray(rawCard.tags) ? { tags: rawCard.tags.map(String) } : {}),
      opening,
      rules,
      ...(rawCard.macros && typeof rawCard.macros === 'object' && !Array.isArray(rawCard.macros)
        ? { macros: rawCard.macros as Record<string, string> }
        : {}),
    }

    await mkdir(outRoot, { recursive: true })
    await writeFile(join(outRoot, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n', 'utf8')
    await writeCardAuthoringDirectory(outRoot, compiledCard)

    // Unpack embedded contextAssets (lore / preset)
    if (Array.isArray(bundle.contextAssets)) {
      const settingsMap = (bundle.contextAssetSettings && typeof bundle.contextAssetSettings === 'object')
        ? bundle.contextAssetSettings as Record<string, Record<string, unknown>>
        : {}
      const assetItems: Array<{ idx: number; resourceKind: 'preset' | 'lore'; unpacked: AuthoringResource }> = []
      const countByKind = new Map<'preset' | 'lore', number>()
      for (const [idx, rawNode] of bundle.contextAssets.entries()) {
        if (!rawNode || typeof rawNode !== 'object') continue
        const node = rawNode as Record<string, unknown>
        const resourceKind = node.category === 'preset' ? 'preset' : 'lore'
        const settings = typeof node.id === 'string' ? settingsMap[node.id] : undefined
        const pseudoArtifact = {
          format: 'loom.promptResource',
          schemaVersion: 2,
          resourceKind,
          rootNode: node,
          ...(settings ?? {}),
        }
        const unpacked = unpackPromptResourceArtifact(pseudoArtifact)
        assetItems.push({ idx, resourceKind, unpacked })
        countByKind.set(resourceKind, (countByKind.get(resourceKind) ?? 0) + 1)
      }
      const usedDirsByKind = new Map<'preset' | 'lore', Set<string>>()
      for (const { idx, resourceKind, unpacked } of assetItems) {
        const multiple = (countByKind.get(resourceKind) ?? 0) > 1
        let targetSubdir = join(outRoot, 'authoring', resourceKind)
        if (multiple) {
          const used = usedDirsByKind.get(resourceKind) ?? new Set<string>()
          usedDirsByKind.set(resourceKind, used)
          const baseName = sanitizeContributionId(unpacked.id, `asset-${idx + 1}`)
          let candidate = baseName
          let suffix = 2
          while (used.has(candidate)) {
            candidate = `${baseName}-${suffix}`
            suffix += 1
          }
          used.add(candidate)
          targetSubdir = join(outRoot, 'authoring', resourceKind, candidate)
        }
        await writeResourceAuthoring(targetSubdir, unpacked)
      }
    }

    // Unpack embedded stateTemplates / timelineStateBindings into authoring/state/state.yaml
    if (Array.isArray(bundle.timelineStateBindings) && bundle.timelineStateBindings.length > 0) {
      const stateYaml = formatSimpleStateYaml({
        stateTemplates: Array.isArray(bundle.stateTemplates) ? bundle.stateTemplates : undefined,
        timelineStateBindings: bundle.timelineStateBindings,
      })
      await mkdir(join(outRoot, 'authoring', 'state'), { recursive: true })
      await writeFile(join(outRoot, 'authoring', 'state', 'state.yaml'), stateYaml, 'utf8')
    }
    if (bundle.state !== undefined) {
      await mkdir(join(outRoot, 'authoring', 'state'), { recursive: true })
      await writeFile(join(outRoot, 'authoring', 'state', 'definitions.json'), JSON.stringify(bundle.state, null, 2) + '\n', 'utf8')
    }

    // Unpack embedded scriptAttachments into authoring/scripts/
    if (Array.isArray(bundle.scriptAttachments) && bundle.scriptAttachments.length > 0) {
      const scriptsOutDir = join(outRoot, 'authoring', 'scripts')
      await mkdir(scriptsOutDir, { recursive: true })
      for (const rawAttachment of bundle.scriptAttachments) {
        if (!rawAttachment || typeof rawAttachment !== 'object') continue
        const script = (rawAttachment as Record<string, unknown>).script as Record<string, unknown> | undefined
        if (!script || typeof script.fileName !== 'string' || typeof script.source !== 'string') continue
        const safeName = basename(script.fileName)
        if (!isLoomScriptFileName(safeName)) continue
        await writeFile(join(scriptsOutDir, safeName), script.source, 'utf8')
      }
    }

    // Unpack embedded sub-extensions into extensions/<packageId>/ so repack preserves them
    if (Array.isArray(bundle.extensionPackages) && bundle.extensionPackages.length > 0) {
      const usedExtDirs = new Set<string>()
      for (const [idx, rawPkg] of bundle.extensionPackages.entries()) {
        if (!rawPkg || typeof rawPkg !== 'object') continue
        const pkg = rawPkg as Record<string, unknown>
        if (typeof pkg.archiveBase64 !== 'string' || !pkg.archiveBase64.trim()) continue
        const baseName = sanitizeContributionId(typeof pkg.packageId === 'string' ? pkg.packageId : '', `ext-${idx + 1}`)
        let dirName = baseName
        let suffix = 2
        while (usedExtDirs.has(dirName)) {
          dirName = `${baseName}-${suffix}`
          suffix += 1
        }
        usedExtDirs.add(dirName)
        const extOutDir = resolve(outRoot, 'extensions', dirName)
        const extUnwrapped = await unwrapPackageBytes(new Uint8Array(Buffer.from(pkg.archiveBase64, 'base64')), {
          maxEntryCount: maxUnifiedPackageEntries,
          maxEntryBytes: maxUnifiedPackageBytes,
          maxBundleBytes: maxUnifiedPackageBytes,
          label: `Card Sub-Extension (${dirName})`,
        })
        await mkdir(extOutDir, { recursive: true })
        for (const [entryRelPath, entryBytes] of extUnwrapped.files.entries()) {
          const safeTarget = resolve(extOutDir, entryRelPath)
          if (safeTarget !== extOutDir && !safeTarget.startsWith(`${extOutDir}/`) && !safeTarget.startsWith(`${extOutDir}\\`)) {
            continue
          }
          await mkdir(dirname(safeTarget), { recursive: true })
          await writeFile(safeTarget, entryBytes)
        }
      }
    }
    if (bundle.extensionPayloads !== undefined) {
      await mkdir(join(outRoot, 'authoring', 'card'), { recursive: true })
      await writeFile(
        join(outRoot, 'authoring', 'card', 'extension-payloads.json'),
        JSON.stringify(bundle.extensionPayloads, null, 2) + '\n',
        'utf8',
      )
    }

    // Preserve avatar & background media assets if present
    for (const rawMediaPath of [manifest.character.avatar, manifest.character.background]) {
      if (!rawMediaPath) continue
      const mediaPath = rawMediaPath.replace(/^\.\//, '')
      const mediaBytes = unwrapped.files.get(mediaPath)
      if (mediaBytes) {
        await mkdir(dirname(join(outRoot, mediaPath)), { recursive: true })
        await writeFile(join(outRoot, mediaPath), mediaBytes)
      }
    }

    return {
      packageId: manifest.id,
      version: manifest.version,
      kind: 'card',
      carrier: unwrapped.carrier,
      contributionId: manifest.id,
      cardName: compiledCard.name,
    }
  }

  // Branch B: Preset / Lore unified package
  const contributions = manifest.contributes?.promptResources ?? []
  if (contributions.length === 0) {
    throw new Error(`Unified package ${manifest.id} does not declare any promptResources to unpack`)
  }

  const selected = options.resourceContributionId
    ? contributions.find(item => item.id === options.resourceContributionId)
    : contributions.find(item => item.resourceKind === 'preset') ?? contributions[0]
  if (!selected) {
    throw new Error(`Prompt Resource contribution not found in package ${manifest.id}: ${options.resourceContributionId}`)
  }

  const normalizedSource = selected.source.replace(/^\.\//, '')
  const resourceBytes = unwrapped.files.get(normalizedSource)
  if (!resourceBytes) {
    throw new Error(`Unified package ${manifest.id} is missing ${selected.source}`)
  }

  let parsedArtifact: unknown
  try {
    parsedArtifact = JSON.parse(decoder.decode(resourceBytes))
  } catch (error) {
    throw new Error(`${selected.source}: Invalid JSON (${error instanceof Error ? error.message : String(error)})`, { cause: error })
  }

  const restoredMounts = restorePresetContributionMounts(selected)
  const unpacked = unpackPromptResourceArtifact(parsedArtifact, {
    id: options.id ?? selected.id,
  })
  const resource: AuthoringResource = {
    ...unpacked,
    ...restoredMounts,
  }
  await writeResourceAuthoring(outputDirectory, resource)

  return {
    packageId: manifest.id,
    version: manifest.version,
    kind: manifest.kind ?? 'extension',
    carrier: unwrapped.carrier,
    contributionId: selected.id,
    resource,
  }
}
