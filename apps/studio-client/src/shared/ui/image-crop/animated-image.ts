const MAX_ANIMATION_SCAN_BYTES = 1024 * 1024

function startsWithAscii(bytes: Uint8Array, value: string): boolean {
  if (bytes.length < value.length) return false
  for (let index = 0; index < value.length; index += 1) {
    if (bytes[index] !== value.charCodeAt(index)) return false
  }
  return true
}

function includesAscii(bytes: Uint8Array, value: string): boolean {
  if (value.length === 0) return true
  const first = value.charCodeAt(0)
  outer: for (let index = 0; index <= bytes.length - value.length; index += 1) {
    if (bytes[index] !== first) continue
    for (let offset = 1; offset < value.length; offset += 1) {
      if (bytes[index + offset] !== value.charCodeAt(offset)) continue outer
    }
    return true
  }
  return false
}

/**
 * Detect the common animated raster containers without decoding the whole file.
 * GIF is treated as animated; static GIFs simply skip cropping as well.
 */
export function isAnimatedImageBytes(bytes: Uint8Array, mediaType?: string): boolean {
  const type = mediaType?.toLowerCase()
  if (type === 'image/gif' || startsWithAscii(bytes, 'GIF87a') || startsWithAscii(bytes, 'GIF89a')) return true
  if (type === 'image/apng') return true
  if (startsWithAscii(bytes, '\x89PNG\r\n\x1a\n')) return includesAscii(bytes, 'acTL')
  if (startsWithAscii(bytes, 'RIFF') && bytes.length >= 12 && startsWithAscii(bytes.subarray(8), 'WEBP')) {
    return includesAscii(bytes, 'ANIM') || includesAscii(bytes, 'ANMF')
  }
  if (bytes.length >= 12 && startsWithAscii(bytes.subarray(4), 'ftyp')) {
    const brands = new Set(['avis', 'msf1'])
    for (let offset = 8; offset + 4 <= Math.min(bytes.length, 64); offset += 4) {
      const brand = String.fromCharCode(bytes[offset]!, bytes[offset + 1]!, bytes[offset + 2]!, bytes[offset + 3]!)
      if (brands.has(brand)) return true
    }
  }
  return false
}

export async function isAnimatedImageFile(file: File): Promise<boolean> {
  if (file.type.toLowerCase() === 'image/gif') return true
  try {
    const bytes = new Uint8Array(await file.slice(0, Math.min(file.size, MAX_ANIMATION_SCAN_BYTES)).arrayBuffer())
    return isAnimatedImageBytes(bytes, file.type)
  } catch {
    return false
  }
}
