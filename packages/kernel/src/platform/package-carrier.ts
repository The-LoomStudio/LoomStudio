import { crc32 } from 'node:zlib'
import { lstat, readFile, readdir } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { zipSync } from 'fflate'
import { unzipSafely } from './zip.js'

const pngSignature = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10])
const zipLocalHeaderSignature = Buffer.from([0x50, 0x4b, 0x03, 0x04])
const zipEmptyArchiveSignature = Buffer.from([0x50, 0x4b, 0x05, 0x06])

export const PACKAGE_PNG_KEYWORD = 'loom.package'
export const DEFAULT_MAX_PACKAGE_ENTRIES = 10_000
export const DEFAULT_MAX_PACKAGE_ENTRY_BYTES = 64 * 1024 * 1024
export const DEFAULT_MAX_PACKAGE_BYTES = 256 * 1024 * 1024
export const RECOMMENDED_PNG_CARRIER_BYTES = 16 * 1024 * 1024
export const MAX_PACKAGE_PNG_BYTES = Math.ceil(DEFAULT_MAX_PACKAGE_BYTES / 3) * 4 + 64 * 1024 * 1024

export type PackageCarrierKind = 'directory' | 'zip' | 'png-itxt' | 'png-polyglot'

export type PackageCarrierBudgetOptions = {
  maxEntryCount?: number
  maxEntryBytes?: number
  maxBundleBytes?: number
  label?: string
}

export type UnwrappedPackageCarrier = {
  carrier: PackageCarrierKind
  files: Map<string, Uint8Array>
  coverPng?: Uint8Array
}

export type PngPackagePayload = {
  mode: 'itxt' | 'polyglot'
  archive: Uint8Array
}

export function isPng(source: Uint8Array): boolean {
  return source.byteLength >= pngSignature.byteLength
    && Buffer.from(source).subarray(0, pngSignature.byteLength).equals(pngSignature)
}

export function isZip(source: Uint8Array): boolean {
  if (source.byteLength < 4) return false
  const header = Buffer.from(source).subarray(0, 4)
  return header.equals(zipLocalHeaderSignature) || header.equals(zipEmptyArchiveSignature)
}

export function validatePackageEntryPath(path: string): void {
  if (!path || path.includes('\\') || path.includes('\0') || path.includes(':')
    || path.startsWith('/') || path.split('/').some(part => part === '' || part === '.' || part === '..')) {
    throw new Error(`Unsafe package entry path: ${path}`)
  }
}

export function encodePackagePng(
  coverPng: Uint8Array,
  archive: Uint8Array,
  options?: { mode?: 'itxt' | 'polyglot'; maxArchiveBytes?: number },
): Uint8Array {
  const maxArchiveBytes = options?.maxArchiveBytes ?? DEFAULT_MAX_PACKAGE_BYTES
  if (archive.byteLength > maxArchiveBytes) {
    throw new Error(`Loom Package exceeds ${maxArchiveBytes} bytes`)
  }
  const mode = options?.mode ?? 'itxt'
  const cleanCover = stripPackagePngPayload(coverPng)
  if (mode === 'polyglot') {
    const output = Buffer.concat([Buffer.from(cleanCover), Buffer.from(archive)])
    if (output.byteLength > MAX_PACKAGE_PNG_BYTES) {
      throw new Error(`Loom Package PNG exceeds ${MAX_PACKAGE_PNG_BYTES} bytes`)
    }
    return output
  }

  const data = Buffer.concat([
    Buffer.from(PACKAGE_PNG_KEYWORD, 'latin1'),
    // PNG iTXt header: null separator + compressionFlag(0) + compressionMethod(0) + empty languageTag + null + empty translatedKeyword + null
    Buffer.from([0, 0, 0, 0, 0]),
    Buffer.from(Buffer.from(archive).toString('base64'), 'ascii'),
  ])
  const chunks = readPngChunks(cleanCover)
  const output = Buffer.concat([
    pngSignature,
    ...chunks.flatMap(chunk => chunk.type === 'IEND' ? [createChunk('iTXt', data), chunk.raw] : [chunk.raw]),
  ])
  if (output.byteLength > MAX_PACKAGE_PNG_BYTES) {
    throw new Error(`Loom Package PNG exceeds ${MAX_PACKAGE_PNG_BYTES} bytes`)
  }
  return output
}

export function readPackagePngITxtArchive(
  source: Uint8Array,
  options?: { maxArchiveBytes?: number },
): Uint8Array | undefined {
  const maxArchiveBytes = options?.maxArchiveBytes ?? DEFAULT_MAX_PACKAGE_BYTES
  const maxTextBytes = Math.ceil(maxArchiveBytes / 3) * 4
  const matches = readPngChunks(source).filter(
    chunk => chunk.type === 'iTXt' && readKeyword(chunk.data) === PACKAGE_PNG_KEYWORD,
  )
  if (matches.length > 1) throw new Error('Duplicate Loom Package PNG chunks')
  const chunk = matches[0]
  if (!chunk) return undefined
  const separators = readITxtSeparators(chunk.data)
  if (separators.compressionFlag !== 0 || separators.compressionMethod !== 0) {
    throw new Error('Unsupported Loom Package PNG encoding')
  }
  const bytes = chunk.data.subarray(separators.textOffset)
  if (bytes.byteLength > maxTextBytes) {
    throw new Error('Loom Package PNG payload exceeds the allowed size')
  }
  const base64 = bytes.toString('utf8')
  const archive = Buffer.from(base64, 'base64')
  if (!base64 || archive.toString('base64') !== base64) {
    throw new Error('Invalid Loom Package PNG Base64')
  }
  return archive
}

export function readPackagePngPolyglotArchive(source: Uint8Array): Uint8Array | undefined {
  const offset = readPngEndOffset(source)
  const archive = Buffer.from(source).subarray(offset)
  return isZip(archive) ? archive : undefined
}

export function readPackagePngArchive(
  source: Uint8Array,
  options?: { maxArchiveBytes?: number },
): PngPackagePayload | undefined {
  const itxtArchive = readPackagePngITxtArchive(source, options)
  const polyglotArchive = readPackagePngPolyglotArchive(source)
  if (itxtArchive && polyglotArchive) {
    throw new Error('Duplicate Loom Package PNG payloads (both iTXt and Polyglot present)')
  }
  if (itxtArchive) return { mode: 'itxt', archive: itxtArchive }
  if (polyglotArchive) return { mode: 'polyglot', archive: polyglotArchive }
  return undefined
}

export function stripPackagePngPayload(source: Uint8Array): Uint8Array {
  return Buffer.concat([
    pngSignature,
    ...readPngChunks(source)
      .filter(chunk => !['iTXt', 'tEXt', 'zTXt'].includes(chunk.type) || readKeyword(chunk.data) !== PACKAGE_PNG_KEYWORD)
      .map(chunk => chunk.raw),
  ])
}

export function stripPngTextMetadata(source: Uint8Array): Uint8Array {
  return Buffer.concat([
    pngSignature,
    ...readPngChunks(source)
      .filter(chunk => !['iTXt', 'tEXt', 'zTXt'].includes(chunk.type))
      .map(chunk => chunk.raw),
  ])
}

export function readPngImageBytes(source: Uint8Array): Uint8Array {
  return Buffer.from(source).subarray(0, readPngEndOffset(source))
}

export function wrapPackageZip(
  input: Record<string, Uint8Array> | Map<string, Uint8Array>,
  options?: PackageCarrierBudgetOptions & { level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 },
): Uint8Array {
  const maxEntryCount = options?.maxEntryCount ?? DEFAULT_MAX_PACKAGE_ENTRIES
  const maxEntryBytes = options?.maxEntryBytes ?? DEFAULT_MAX_PACKAGE_ENTRY_BYTES
  const maxBundleBytes = options?.maxBundleBytes ?? DEFAULT_MAX_PACKAGE_BYTES
  const label = options?.label ?? 'Loom Package'
  const entries = input instanceof Map ? [...input.entries()] : Object.entries(input)
  if (entries.length > maxEntryCount) {
    throw new Error(`${label} exceeds ${maxEntryCount} entries`)
  }
  const normalized: Record<string, Uint8Array> = Object.create(null)
  let totalBytes = 0
  for (const [rawPath, bytes] of entries) {
    const isDirectory = rawPath.endsWith('/')
    const cleanPath = isDirectory ? rawPath.slice(0, -1) : rawPath
    validatePackageEntryPath(cleanPath)
    if (bytes.byteLength > maxEntryBytes) {
      throw new Error(`Oversized package entry: ${rawPath}`)
    }
    totalBytes += bytes.byteLength
    if (totalBytes > maxBundleBytes) {
      throw new Error(`${label} expands beyond the allowed size`)
    }
    normalized[rawPath] = bytes
  }
  const archive = zipSync(normalized, { level: options?.level ?? 6 })
  if (archive.byteLength > maxBundleBytes) {
    throw new Error(`${label} exceeds ${maxBundleBytes} bytes`)
  }
  return archive
}

export function wrapPackagePng(
  coverPng: Uint8Array,
  input: Record<string, Uint8Array> | Map<string, Uint8Array>,
  options?: PackageCarrierBudgetOptions & { mode?: 'itxt' | 'polyglot'; level?: 0 | 1 | 2 | 3 | 4 | 5 | 6 | 7 | 8 | 9 },
): Uint8Array {
  const archive = wrapPackageZip(input, options)
  return encodePackagePng(coverPng, archive, {
    mode: options?.mode,
    maxArchiveBytes: options?.maxBundleBytes,
  })
}

export async function unwrapPackageBytes(
  source: Uint8Array,
  options?: PackageCarrierBudgetOptions,
): Promise<UnwrappedPackageCarrier> {
  const maxEntryCount = options?.maxEntryCount ?? DEFAULT_MAX_PACKAGE_ENTRIES
  const maxEntryBytes = options?.maxEntryBytes ?? DEFAULT_MAX_PACKAGE_ENTRY_BYTES
  const maxBundleBytes = options?.maxBundleBytes ?? DEFAULT_MAX_PACKAGE_BYTES
  const label = options?.label ?? 'Loom Package'

  let carrier: PackageCarrierKind
  let archiveBytes: Uint8Array
  let coverPng: Uint8Array | undefined

  if (isPng(source)) {
    const payload = readPackagePngArchive(source, { maxArchiveBytes: maxBundleBytes })
    if (!payload) {
      throw new Error(`${label} PNG does not contain a Loom Package payload`)
    }
    carrier = payload.mode === 'itxt' ? 'png-itxt' : 'png-polyglot'
    archiveBytes = payload.archive
    coverPng = stripPackagePngPayload(readPngImageBytes(source))
  } else if (isZip(source)) {
    carrier = 'zip'
    archiveBytes = source
  } else {
    throw new Error(`Unsupported ${label} carrier format`)
  }

  if (archiveBytes.byteLength > maxBundleBytes) {
    throw new Error(`${label} exceeds ${maxBundleBytes} bytes`)
  }

  const rawFiles = await unzipSafely(archiveBytes, {
    maxEntryCount,
    maxEntryBytes,
    maxBundleBytes,
    validatePath: validatePackageEntryPath,
    label,
  })

  return {
    carrier,
    files: normalizeSingleRootDirectory(rawFiles),
    ...(coverPng ? { coverPng } : {}),
  }
}

export async function unwrapPackageDirectory(
  directory: string,
  options?: PackageCarrierBudgetOptions,
): Promise<UnwrappedPackageCarrier> {
  const maxEntryCount = options?.maxEntryCount ?? DEFAULT_MAX_PACKAGE_ENTRIES
  const maxEntryBytes = options?.maxEntryBytes ?? DEFAULT_MAX_PACKAGE_ENTRY_BYTES
  const maxBundleBytes = options?.maxBundleBytes ?? DEFAULT_MAX_PACKAGE_BYTES
  const label = options?.label ?? 'Loom Package'
  const rootPath = resolve(directory)
  const rootStat = await lstat(rootPath)
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
    throw new Error(`${label} source must be a real directory`)
  }

  const files = new Map<string, Uint8Array>()
  const budget = { entries: 0, bytes: 0 }
  const walk = async (currentDir: string, prefix: string): Promise<void> => {
    const entries = await readdir(currentDir, { withFileTypes: true })
    for (const entry of entries) {
      if (!prefix && ['.git', 'node_modules', '.loom-source.json', '.loom-zip-install'].includes(entry.name)) {
        continue
      }
      const relativePath = `${prefix}${entry.name}`
      validatePackageEntryPath(relativePath)
      const fullPath = join(currentDir, entry.name)
      const info = await lstat(fullPath)
      if (info.isSymbolicLink()) {
        throw new Error(`${label} cannot contain symbolic links: ${relativePath}`)
      }
      if (info.isDirectory()) {
        await walk(fullPath, `${relativePath}/`)
        continue
      }
      if (!info.isFile()) {
        throw new Error(`${label} contains an unsupported file type: ${relativePath}`)
      }
      budget.entries += 1
      if (budget.entries > maxEntryCount) {
        throw new Error(`${label} exceeds ${maxEntryCount} entries`)
      }
      if (info.size > maxEntryBytes) {
        throw new Error(`Oversized directory entry: ${relativePath}`)
      }
      budget.bytes += info.size
      if (budget.bytes > maxBundleBytes) {
        throw new Error(`${label} expands beyond the allowed size`)
      }
      files.set(relativePath, await readFile(fullPath))
    }
  }
  await walk(rootPath, '')
  return { carrier: 'directory', files }
}

function normalizeSingleRootDirectory(files: Map<string, Uint8Array>): Map<string, Uint8Array> {
  if (files.has('manifest.json')) return files
  let singlePrefix: string | undefined
  for (const path of files.keys()) {
    const slash = path.indexOf('/')
    if (slash <= 0) return files
    const top = path.slice(0, slash + 1)
    if (singlePrefix === undefined) singlePrefix = top
    else if (singlePrefix !== top) return files
  }
  if (!singlePrefix || !files.has(`${singlePrefix}manifest.json`)) return files
  const stripped = new Map<string, Uint8Array>()
  for (const [path, bytes] of files.entries()) {
    const nextPath = path.slice(singlePrefix.length)
    if (nextPath) stripped.set(nextPath, bytes)
  }
  return stripped
}

function readPngChunks(source: Uint8Array): Array<{ type: string; data: Buffer; raw: Buffer }> {
  const bytes = Buffer.from(source)
  if (!isPng(bytes)) throw new Error('Expected a PNG file')
  const chunks: Array<{ type: string; data: Buffer; raw: Buffer }> = []
  let offset = pngSignature.byteLength
  while (offset < bytes.byteLength) {
    if (offset + 12 > bytes.byteLength) throw new Error('Truncated PNG chunk')
    const length = bytes.readUInt32BE(offset)
    const end = offset + 12 + length
    if (end > bytes.byteLength) throw new Error('Truncated PNG chunk data')
    const type = bytes.toString('latin1', offset + 4, offset + 8)
    const data = bytes.subarray(offset + 8, offset + 8 + length)
    chunks.push({ type, data, raw: bytes.subarray(offset, end) })
    offset = end
    if (type === 'IEND') break
  }
  if (chunks.at(-1)?.type !== 'IEND') throw new Error('PNG is missing IEND')
  return chunks
}

function readPngEndOffset(source: Uint8Array): number {
  const bytes = Buffer.from(source)
  if (!isPng(bytes)) throw new Error('Expected a PNG file')
  let offset = pngSignature.byteLength
  while (offset < bytes.byteLength) {
    if (offset + 12 > bytes.byteLength) throw new Error('Truncated PNG chunk')
    const length = bytes.readUInt32BE(offset)
    const end = offset + 12 + length
    if (end > bytes.byteLength) throw new Error('Truncated PNG chunk data')
    if (bytes.toString('latin1', offset + 4, offset + 8) === 'IEND') return end
    offset = end
  }
  throw new Error('PNG is missing IEND')
}

function createChunk(type: string, data: Uint8Array): Buffer {
  const typeBytes = Buffer.from(type, 'latin1')
  const chunk = Buffer.allocUnsafe(12 + data.byteLength)
  chunk.writeUInt32BE(data.byteLength, 0)
  typeBytes.copy(chunk, 4)
  Buffer.from(data).copy(chunk, 8)
  chunk.writeUInt32BE(crc32(Buffer.concat([typeBytes, Buffer.from(data)])), 8 + data.byteLength)
  return chunk
}

function readKeyword(data: Buffer): string {
  const separator = data.indexOf(0)
  return separator < 0 ? '' : data.toString('latin1', 0, separator)
}

function readITxtSeparators(data: Buffer): { compressionFlag: number; compressionMethod: number; textOffset: number } {
  const keywordEnd = data.indexOf(0)
  if (keywordEnd < 0 || keywordEnd + 4 >= data.byteLength) throw new Error('Invalid PNG iTXt chunk')
  const languageEnd = data.indexOf(0, keywordEnd + 3)
  if (languageEnd < 0) throw new Error('Invalid PNG iTXt language tag')
  const translatedEnd = data.indexOf(0, languageEnd + 1)
  if (translatedEnd < 0) throw new Error('Invalid PNG iTXt translated keyword')
  return {
    compressionFlag: data[keywordEnd + 1]!,
    compressionMethod: data[keywordEnd + 2]!,
    textOffset: translatedEnd + 1,
  }
}
