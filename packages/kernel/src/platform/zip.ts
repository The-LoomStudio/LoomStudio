import { crc32 } from 'node:zlib'
import { Unzip, UnzipInflate, UnzipPassThrough } from 'fflate'
import { readZipChecksums } from '../asset-store/index.js'

export type UnzipSafelyOptions = {
  maxEntryCount: number
  maxEntryBytes: number
  maxBundleBytes: number
  validatePath(path: string): void
  filterEntry?(name: string): boolean
  label?: string
}

/**
 * Stream-decompresses a ZIP buffer with central-directory verification, CRC32 checks,
 * and strict per-entry / total uncompressed byte budgets.
 */
export function unzipSafely(source: Uint8Array, options: UnzipSafelyOptions): Promise<Map<string, Uint8Array>> {
  const label = options.label ?? 'ZIP archive'
  return new Promise((resolve, reject) => {
    const checksums = readZipChecksums(source, options.maxEntryCount)
    const files = new Map<string, Uint8Array>()
    let entryCount = 0
    let declaredTotal = 0
    let actualTotal = 0
    let pending = 0
    let inputComplete = false
    let settled = false
    const seenPaths = new Set<string>()
    const fail = (error: unknown) => {
      if (settled) return
      settled = true
      reject(error instanceof Error ? error : new Error(String(error)))
    }
    const finish = () => {
      if (!settled && inputComplete && pending === 0) {
        if (seenPaths.size !== checksums.size) {
          fail(new Error('ZIP local entries do not match the central directory'))
          return
        }
        settled = true
        resolve(files)
      }
    }
    const unzip = new Unzip(file => {
      try {
        const directory = file.name.endsWith('/')
        const cleanName = directory ? file.name.slice(0, -1) : file.name
        if (!checksums.has(file.name)) throw new Error(`ZIP entry is missing from the central directory: ${file.name}`)
        if (seenPaths.has(file.name)) throw new Error(`Duplicate ZIP entry path: ${file.name}`)
        seenPaths.add(file.name)
        entryCount += 1
        if (entryCount > options.maxEntryCount) throw new Error(`${label} exceeds ${options.maxEntryCount} entries`)
        if (options.filterEntry && !options.filterEntry(file.name)) return
        options.validatePath(cleanName)
        if (file.originalSize !== undefined && (!Number.isSafeInteger(file.originalSize) || file.originalSize < 0 || file.originalSize > options.maxEntryBytes)) {
          throw new Error(`Invalid or oversized ZIP entry: ${file.name}`)
        }
        declaredTotal += file.originalSize ?? 0
        if (declaredTotal > options.maxBundleBytes) throw new Error(`${label} expands beyond the allowed size`)
        const chunks: Uint8Array[] = []
        let actualSize = 0
        let checksum = 0
        pending += 1
        file.ondata = (error, data, final) => {
          if (settled) return
          if (error) {
            fail(error)
            return
          }
          actualSize += data.byteLength
          actualTotal += data.byteLength
          if ((file.originalSize !== undefined && actualSize > file.originalSize) || actualSize > options.maxEntryBytes
            || actualTotal > options.maxBundleBytes || (directory && actualSize !== 0)) {
            fail(new Error(`ZIP entry exceeds its declared size: ${file.name}`))
            return
          }
          chunks.push(data)
          checksum = crc32(data, checksum)
          if (!final) return
          if (checksum !== checksums.get(file.name)) {
            fail(new Error(`ZIP checksum mismatch: ${file.name}`))
            return
          }
          if (file.originalSize !== undefined && actualSize !== file.originalSize) {
            fail(new Error(`ZIP entry size mismatch: ${file.name}`))
            return
          }
          if (!directory) files.set(file.name, Buffer.concat(chunks))
          pending -= 1
          finish()
        }
        file.start()
      } catch (error) {
        fail(error)
      }
    })
    unzip.register(UnzipPassThrough)
    unzip.register(UnzipInflate)
    try {
      const chunkSize = 64 * 1024
      for (let offset = 0; offset < source.byteLength && !settled; offset += chunkSize) {
        unzip.push(source.subarray(offset, offset + chunkSize), offset + chunkSize >= source.byteLength)
      }
      if (pending > 0 && !settled) throw new Error(`Truncated ${label} ZIP entry`)
      inputComplete = true
      finish()
    } catch (error) {
      fail(error)
    }
  })
}
