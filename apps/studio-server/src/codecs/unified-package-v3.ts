import type { ExtensionManifest } from '@loom-studio/extension-sdk'
import { normalizePromptResourceArtifact } from '@loom-studio/application-runtime'
import {
  normalizeCardBundleArtifact,
  type CardBundleArtifact,
  type PromptResourceArtifact,
} from '@loom-studio/application-runtime/artifacts'
import { parseExtensionManifest } from '@loom-studio/kernel/extension-host'
import {
  isPng,
  isZip,
  readPackagePngArchive,
  unwrapPackageBytes,
  wrapPackageZip,
  type PackageCarrierKind,
} from '@loom-studio/kernel/platform'
import { resourceReleaseSchema } from '@loom-studio/shared'
import { defaultCardPng, maxBundleBytes } from './card-png.js'

export { maxBundleBytes }

const maxUnifiedPackageBytes = 256 * 1024 * 1024
const maxUnifiedPackageEntries = 10_000

export type CardBundleMedia = {
  bytes: Uint8Array
  mediaType: string
}

export type UnifiedCardPackageInput = {
  artifact: CardBundleArtifact
  avatar: CardBundleMedia
  avatarSource?: 'package' | 'default'
  background?: CardBundleMedia
}

export type InspectedUnifiedPackageV3 = {
  manifest: ExtensionManifest
  kind: 'card' | 'preset' | 'extension'
  files: Map<string, Uint8Array>
  carrier: PackageCarrierKind
}

export type DecodedPromptResourceJson = {
  artifact: PromptResourceArtifact
  release?: { id: string; version: string; manifestUrl?: string }
}

export function isLikelyJsonBytes(bytes: Uint8Array): boolean {
  for (let i = 0; i < Math.min(bytes.length, 64); i++) {
    const byte = bytes[i]!
    if (byte === 0x20 || byte === 0x09 || byte === 0x0a || byte === 0x0d || (i === 0 && byte === 0xef)) continue
    return byte === 0x7b // '{'
  }
  return false
}

export function tryDecodePromptResourceJson(bytes: Uint8Array): DecodedPromptResourceJson | undefined {
  if (!isLikelyJsonBytes(bytes)) return undefined
  let parsed: unknown
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes))
  } catch {
    return undefined
  }
  if (!parsed || typeof parsed !== 'object' || (parsed as { format?: unknown }).format !== 'loom.promptResource') {
    return undefined
  }
  const artifact = normalizePromptResourceArtifact(parsed)
  const rawRelease = (artifact.metadata as { release?: unknown } | undefined)?.release
  let release: DecodedPromptResourceJson['release']
  if (rawRelease !== undefined) {
    const validated = resourceReleaseSchema.parse(rawRelease)
    release = {
      id: validated.id,
      version: validated.version,
      ...(validated.update?.manifestUrl ? { manifestUrl: validated.update.manifestUrl } : {}),
    }
  }
  return { artifact, ...(release ? { release } : {}) }
}

/**
 * Attempts to unwrap and inspect a unified v3 package from ZIP or PNG bytes.
 * Returns `undefined` if bytes are not a Loom v3 package (e.g. SillyTavern PNG or bare JSON).
 */
export async function inspectUnifiedPackageV3(bytes: Uint8Array): Promise<InspectedUnifiedPackageV3 | undefined> {
  if (!isZip(bytes)) {
    if (!isPng(bytes)) return undefined
    const pngArchive = readPackagePngArchive(bytes)
    if (!pngArchive) return undefined
  }
  const unwrapped = await unwrapPackageBytes(bytes, {
    maxEntryCount: maxUnifiedPackageEntries,
    maxEntryBytes: maxUnifiedPackageBytes,
    maxBundleBytes: maxUnifiedPackageBytes,
    label: 'Loom Package',
  })
  const manifestBytes = unwrapped.files.get('manifest.json')
  if (!manifestBytes) return undefined
  const rawManifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes)) as Record<string, unknown>
  if (!rawManifest || rawManifest.manifestVersion !== 3) return undefined
  const manifest = parseExtensionManifest(rawManifest)
  return {
    manifest,
    kind: manifest.kind ?? 'extension',
    files: unwrapped.files,
    carrier: unwrapped.carrier,
  }
}

export function decodeUnifiedPresetPackageV3(
  files: Map<string, Uint8Array>,
  manifest: ExtensionManifest,
): PromptResourceArtifact {
  const promptContributions = manifest.contributes?.promptResources ?? []
  const primary = promptContributions.find(item => item.resourceKind === 'preset') ?? promptContributions[0]
  if (!primary) {
    throw new Error(`Preset package ${manifest.id} does not declare a preset promptResource`)
  }
  const normalizedPath = primary.source.replace(/^\.\//, '')
  const rawBytes = files.get(normalizedPath)
  if (!rawBytes) {
    throw new Error(`Preset package ${manifest.id} is missing ${primary.source}`)
  }
  const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(rawBytes)) as unknown
  const artifact = normalizePromptResourceArtifact(parsed)
  if (artifact.resourceKind !== 'preset') {
    throw new Error(`Preset package ${manifest.id} primary resource is not a preset`)
  }
  return artifact
}

export function decodeUnifiedCardPackageV3(
  files: Map<string, Uint8Array>,
  manifest: ExtensionManifest,
): UnifiedCardPackageInput {
  if (!manifest.character) {
    throw new Error(`Card package ${manifest.id} is missing manifest.character`)
  }
  const characterPath = manifest.character.source.replace(/^\.\//, '')
  const characterBytes = files.get(characterPath)
  if (!characterBytes) {
    throw new Error(`Card package ${manifest.id} is missing ${manifest.character.source}`)
  }
  const parsed = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(characterBytes)) as CardBundleArtifact
  const artifact = normalizeCardBundleArtifact(parsed)

  const readOptionalMedia = (relativePath: string | undefined): CardBundleMedia | undefined => {
    if (!relativePath) return undefined
    const normalized = relativePath.replace(/^\.\//, '')
    const mediaBytes = files.get(normalized)
    if (!mediaBytes) throw new Error(`Card package ${manifest.id} is missing ${relativePath}`)
    return { bytes: mediaBytes, mediaType: readCardMediaType(normalized) }
  }

  const packageAvatar = readOptionalMedia(manifest.character.avatar)
  const avatar = packageAvatar ?? { bytes: defaultCardPng, mediaType: 'image/png' }
  const background = readOptionalMedia(manifest.character.background)
  return {
    artifact,
    avatar,
    avatarSource: packageAvatar ? 'package' : 'default',
    ...(background ? { background } : {}),
  }
}

export async function decodeUnifiedCardPackageBytes(bytes: Uint8Array): Promise<UnifiedCardPackageInput> {
  if (bytes.byteLength > maxBundleBytes) {
    throw new Error(`Loom Card package exceeds ${maxBundleBytes} bytes`)
  }
  const unified = await inspectUnifiedPackageV3(bytes)
  if (!unified) {
    throw new Error('Unsupported Card package format; expected a unified manifestVersion 3 Card package')
  }
  if (unified.kind !== 'card') {
    throw new Error(`Expected a Card package (kind: 'card'), got '${unified.kind}'`)
  }
  return decodeUnifiedCardPackageV3(unified.files, unified.manifest)
}

function encodeUnifiedCardPackageFiles(
  input: UnifiedCardPackageInput,
  options?: { id?: string; version?: string; displayName?: string },
): Record<string, Uint8Array> {
  const artifact = structuredClone(normalizeCardBundleArtifact(input.artifact))
  delete artifact.card.media
  const avatarExt = extensionForMediaType(input.avatar.mediaType)
  const avatarPath = `assets/avatar${avatarExt}`
  const backgroundPath = input.background
    ? `assets/background${extensionForMediaType(input.background.mediaType)}`
    : undefined

  const rawRelease = artifact.metadata?.release
  const release = rawRelease !== undefined ? resourceReleaseSchema.safeParse(rawRelease) : undefined
  const parsedRelease = release?.success ? release.data : undefined
  const packageId = options?.id ?? parsedRelease?.id ?? sanitizePackageId(artifact.artifactId || artifact.card.name || 'card')
  const version = options?.version ?? parsedRelease?.version ?? '1.0.0'
  const displayName = options?.displayName ?? artifact.displayName ?? artifact.card.name ?? packageId

  const manifest: ExtensionManifest = {
    manifestVersion: 3,
    kind: 'card',
    id: packageId,
    version,
    displayName,
    ...(parsedRelease?.update ? { update: parsedRelease.update } : {}),
    engines: { studio: '*' },
    character: {
      source: 'character.json',
      avatar: avatarPath,
      ...(backgroundPath ? { background: backgroundPath } : {}),
    },
    modules: [],
  }

  const encoder = new TextEncoder()
  return {
    'manifest.json': encoder.encode(JSON.stringify(manifest, null, 2)),
    'character.json': encoder.encode(JSON.stringify(artifact, null, 2)),
    [avatarPath]: input.avatar.bytes,
    ...(backgroundPath && input.background ? { [backgroundPath]: input.background.bytes } : {}),
  }
}

export function encodeUnifiedCardPackageZip(
  input: UnifiedCardPackageInput,
  options?: { id?: string; version?: string; displayName?: string },
): Uint8Array {
  return wrapPackageZip(encodeUnifiedCardPackageFiles(input, options))
}

export function readCardMediaType(path: string, declared?: unknown): string {
  if (declared !== undefined) {
    if (typeof declared !== 'string' || !/^[a-z0-9!#$%&'*+.^_`|~-]+\/[a-z0-9!#$%&'*+.^_`|~-]+$/i.test(declared)) {
      throw new Error(`Invalid Card media type: ${path}`)
    }
    return declared
  }
  const extension = path.slice(path.lastIndexOf('.')).toLowerCase()
  switch (extension) {
    case '.apng': return 'image/apng'
    case '.svg': return 'image/svg+xml'
    case '.avif': return 'image/avif'
    case '.mp4': return 'video/mp4'
    case '.webm': return 'video/webm'
    case '.jpg':
    case '.jpeg': return 'image/jpeg'
    case '.webp': return 'image/webp'
    case '.gif': return 'image/gif'
    case '.png': return 'image/png'
    default: throw new Error(`Unsupported Card media type: ${path}`)
  }
}

function sanitizePackageId(raw: string): string {
  const cleaned = raw.toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '')
  return `card.${cleaned || 'unnamed'}`
}

function extensionForMediaType(mediaType: string): string {
  switch (mediaType.toLowerCase()) {
    case 'image/png': return '.png'
    case 'image/apng': return '.apng'
    case 'image/svg+xml': return '.svg'
    case 'image/avif': return '.avif'
    case 'video/mp4': return '.mp4'
    case 'video/webm': return '.webm'
    case 'image/jpeg': return '.jpg'
    case 'image/webp': return '.webp'
    case 'image/gif': return '.gif'
    default: return '.png'
  }
}
