import { resourceReleaseSchema } from '@loom-studio/shared'
import type { PromptResourceArtifact } from '@loom-studio/application-runtime/artifacts'
import { zipSync } from 'fflate'
import { unzipSafely } from '@loom-studio/kernel/platform'
import { validateBundlePath } from './card-bundle-files.js'
import { isPromptResourceFilesIndex, projectPromptResourceFiles, restorePromptResourceFiles } from './prompt-resource-files.js'

const maxBundleBytes = 16 * 1024 * 1024

export function encodePromptResourceZip(artifact: PromptResourceArtifact): Uint8Array {
  const files: Record<string, Uint8Array> = Object.create(null)
  const index = projectPromptResourceFiles(artifact, files)
  files['index.json'] = new TextEncoder().encode(JSON.stringify(index, null, 2) + '\n')
  files['manifest.json'] = new TextEncoder().encode(JSON.stringify({
    ...(artifact.metadata?.release ? { release: resourceReleaseSchema.parse(artifact.metadata.release) } : {}),
    schema: 'loom.promptResource.zip.v2', resourceKind: artifact.resourceKind, artifactPath: 'index.json',
  }))
  return zipSync(files)
}

export async function decodePromptResourceZip(source: Uint8Array): Promise<PromptResourceArtifact> {
  if (source.byteLength > maxBundleBytes) throw new Error('Prompt Resource ZIP exceeds maximum size')
  const files = await unzipSafely(source, {
    maxEntryCount: 10_000,
    maxEntryBytes: maxBundleBytes,
    maxBundleBytes,
    validatePath: validateBundlePath,
    label: 'Prompt Resource ZIP',
  })
  const manifestBytes = files.get('manifest.json')
  if (!manifestBytes) throw new Error('Prompt Resource ZIP is missing its manifest or resource')
  const manifest = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes))
  if (!(manifest.schema === 'loom.promptResource.zip.v2' && manifest.artifactPath === 'index.json')) throw new Error('Invalid Prompt Resource ZIP manifest')
  const artifactBytes = files.get(manifest.artifactPath)
  if (!artifactBytes) throw new Error('Prompt Resource ZIP is missing its manifest or resource')
  const stored = JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(artifactBytes))
  if (!isPromptResourceFilesIndex(stored)) throw new Error('Invalid Prompt Resource ZIP artifact')
  const artifact = restorePromptResourceFiles(stored, files)
  if (manifest.release !== undefined) artifact.metadata = { ...artifact.metadata, release: resourceReleaseSchema.parse(manifest.release) }
  if (artifact.resourceKind !== manifest.resourceKind) throw new Error('Invalid Prompt Resource ZIP artifact')
  return artifact
}
