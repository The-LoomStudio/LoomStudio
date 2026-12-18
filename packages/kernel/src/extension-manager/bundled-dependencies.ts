import { createHash } from 'node:crypto'
import { lstat, readFile, realpath } from 'node:fs/promises'
import { isAbsolute, join, relative, resolve, sep } from 'node:path'
import type { ExtensionManifest } from '@loom-studio/extension-sdk'
import { parseExtensionManifest } from '../extension-host/index.js'
import { satisfiesExtensionVersion } from './extension-download.js'
import {
  installExtensionPackageFromZip,
  maxPackageBytes,
  readExtensionPackageZip,
  type InstalledExtensionPackage,
  type PromptResourceFileLoader,
} from './extension-package-installer.js'

export const MAX_BUNDLED_DEPENDENCIES = 16

export type BundledDependencyAction = 'install' | 'skip' | 'conflict'

export type PlannedBundledDependency = {
  packageId: string
  bundledVersion: string
  requiredVersion: string
  installedVersion?: string
  path: string
  sha256: string
  action: BundledDependencyAction
  reason: string
  candidate?: InstalledExtensionPackage
}

export type InstalledPackageVersion = {
  version: string
}

/**
 * Resolves and validates `manifest.bundledDependencies` according to the pragmatic policy:
 * - Bounded count (max 16) and cumulative size budget.
 * - Optional SHA-256 verification and strict manifestVersion: 3 parsing (supports ZIP and PNG carriers).
 * - If not installed locally -> `action: 'install'` (staged as an ordinary independent package).
 * - If a compatible version is already installed locally -> `action: 'skip'` (keep existing local package).
 * - If an incompatible version is already installed locally -> `action: 'conflict'` (never silently overwrite; keep local and prompt user explicitly).
 */
export async function planBundledDependencies(options: {
  packageDirectory: string
  manifest: ExtensionManifest
  installedPackages: ReadonlyMap<string, InstalledPackageVersion>
  stagingRoot?: string
  maxBundledCount?: number
  maxTotalBytes?: number
  loadPromptResourceFiles?: PromptResourceFileLoader
}): Promise<PlannedBundledDependency[]> {
  const declarations = options.manifest.bundledDependencies ?? []
  if (declarations.length === 0) return []

  const maxCount = options.maxBundledCount ?? MAX_BUNDLED_DEPENDENCIES
  if (declarations.length > maxCount) {
    throw new Error(`Bundled dependencies exceed maximum count (${maxCount})`)
  }

  const maxBytes = options.maxTotalBytes ?? maxPackageBytes
  const packageRoot = await realpath(resolve(options.packageDirectory))
  let totalBytes = 0
  const seenIds = new Set<string>()
  const planned: PlannedBundledDependency[] = []

  for (const decl of declarations) {
    if (seenIds.has(decl.id)) {
      throw new Error(`Duplicate bundled dependency declaration: ${decl.id}`)
    }
    seenIds.add(decl.id)

    const resolvedPath = resolve(packageRoot, decl.path)
    const rel = relative(packageRoot, resolvedPath)
    if (!rel || rel === '..' || rel.startsWith(`..${sep}`) || isAbsolute(rel)) {
      throw new Error(`Bundled dependency path escapes package root: ${decl.path}`)
    }
    const realTarget = await realpath(resolvedPath)
    const realRel = relative(packageRoot, realTarget)
    if (!realRel || realRel === '..' || realRel.startsWith(`..${sep}`) || isAbsolute(realRel)) {
      throw new Error(`Bundled dependency path escapes package root: ${decl.path}`)
    }

    const fileStat = await lstat(realTarget)
    if (!fileStat.isFile() || fileStat.isSymbolicLink()) {
      throw new Error(`Bundled dependency must be a regular file: ${decl.path}`)
    }
    totalBytes += fileStat.size
    if (totalBytes > maxBytes) {
      throw new Error(`Bundled dependencies exceed total size limit (${maxBytes} bytes)`)
    }

    const bytes = new Uint8Array(await readFile(realTarget))
    const digest = createHash('sha256').update(bytes).digest('hex')
    if (decl.sha256 && digest !== decl.sha256.toLowerCase()) {
      throw new Error(`Bundled dependency checksum mismatch for ${decl.id}: expected ${decl.sha256}, got ${digest}`)
    }

    const files = await readExtensionPackageZip(bytes)
    const manifestBytes = files['manifest.json']
    if (!manifestBytes) {
      throw new Error(`Bundled dependency ${decl.id} is missing manifest.json`)
    }
    const bundledManifest = parseExtensionManifest(
      JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(manifestBytes)) as unknown,
    )
    if (bundledManifest.id !== decl.id) {
      throw new Error(`Bundled dependency identity mismatch: declared ${decl.id}, found ${bundledManifest.id}`)
    }
    if (!satisfiesExtensionVersion(bundledManifest.version, decl.version)) {
      throw new Error(
        `Bundled dependency version ${bundledManifest.version} does not satisfy declared range ${decl.version} for ${decl.id}`,
      )
    }

    const installed = options.installedPackages.get(decl.id)
    if (installed) {
      if (satisfiesExtensionVersion(installed.version, decl.version)) {
        planned.push({
          packageId: decl.id,
          bundledVersion: bundledManifest.version,
          requiredVersion: decl.version,
          installedVersion: installed.version,
          path: decl.path,
          sha256: digest,
          action: 'skip',
          reason: `本地已安装兼容版本 ${installed.version}，将复用本地包。`,
        })
      } else {
        planned.push({
          packageId: decl.id,
          bundledVersion: bundledManifest.version,
          requiredVersion: decl.version,
          installedVersion: installed.version,
          path: decl.path,
          sha256: digest,
          action: 'conflict',
          reason: `本地已安装版本 ${installed.version} 与附带版本 ${bundledManifest.version}（要求 ${decl.version}）存在冲突；不会自动覆盖，保留本地版本等待显式确认。`,
        })
      }
      continue
    }

    const candidate = options.stagingRoot
      ? await installExtensionPackageFromZip({
          source: bytes,
          installedDirectory: join(options.stagingRoot, 'bundled-dependencies'),
          flat: true,
          loadPromptResourceFiles: options.loadPromptResourceFiles,
        })
      : undefined

    planned.push({
      packageId: decl.id,
      bundledVersion: bundledManifest.version,
      requiredVersion: decl.version,
      path: decl.path,
      sha256: digest,
      action: 'install',
      reason: `本地尚未安装，将作为独立包安装 ${decl.id}@${bundledManifest.version}。`,
      ...(candidate ? { candidate } : {}),
    })
  }

  return planned
}
