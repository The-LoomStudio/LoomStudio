import { readFileSync } from 'node:fs'
import {
  encodePackagePng,
  isPng,
  readPackagePngITxtArchive,
  readPackagePngPolyglotArchive,
  readPngImageBytes,
  stripPackagePngPayload,
  stripPngTextMetadata,
} from '@loom-studio/kernel/platform'
import { maxBundleBytes } from './card-bundle-zip.js'

const maxBundleTextBytes = Math.ceil(maxBundleBytes / 3) * 4
export const maxCardPngBytes = maxBundleTextBytes + 64 * 1024 * 1024

export function encodeCardBundlePng(source: Uint8Array, archive: Uint8Array): Uint8Array {
  return encodePackagePng(source, archive, { mode: 'itxt', maxArchiveBytes: maxBundleBytes })
}

export function readCardPngArchive(source: Uint8Array): Uint8Array | undefined {
  return readPackagePngITxtArchive(source, { maxArchiveBytes: maxBundleBytes })
}

export function stripLoomCardPayload(source: Uint8Array): Uint8Array {
  return stripPackagePngPayload(source)
}

export { isPng, readPngImageBytes, stripPngTextMetadata }

export function createPolyglotCardPng(source: Uint8Array, archive: Uint8Array): Uint8Array {
  return encodePackagePng(source, archive, { mode: 'polyglot', maxArchiveBytes: maxBundleBytes })
}

export function readPolyglotArchive(source: Uint8Array): Uint8Array | undefined {
  return readPackagePngPolyglotArchive(source)
}

export const defaultCardPng = stripPngTextMetadata(
  readFileSync(new URL('../../../../public/images/default-card.png', import.meta.url)),
)
