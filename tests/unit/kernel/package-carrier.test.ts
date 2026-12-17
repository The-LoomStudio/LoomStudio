import { mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  PACKAGE_PNG_KEYWORD,
  encodePackagePng,
  isPng,
  isZip,
  readPackagePngArchive,
  readPngImageBytes,
  stripPackagePngPayload,
  unwrapPackageBytes,
  unwrapPackageDirectory,
  validatePackageEntryPath,
  wrapPackagePng,
  wrapPackageZip,
} from '@loom-studio/kernel/platform'
import { defaultCardPng } from '../../../apps/studio-server/src/codecs/card-png.js'

const sampleFiles = {
  'manifest.json': Buffer.from(JSON.stringify({ manifestVersion: 3, id: 'demo.pkg', version: '1.0.0' }), 'utf8'),
  'assets/readme.txt': Buffer.from('hello unified carrier', 'utf8'),
}

describe('Unified Package Carrier (Directory / ZIP / PNG iTXt & Polyglot)', () => {
  it('wraps and unwraps ZIP carriers and normalizes a single top-level wrapper directory', async () => {
    const zip = wrapPackageZip(sampleFiles)
    expect(isZip(zip)).toBe(true)
    expect(isPng(zip)).toBe(false)

    const unwrapped = await unwrapPackageBytes(zip)
    expect(unwrapped.carrier).toBe('zip')
    expect(unwrapped.coverPng).toBeUndefined()
    expect(Buffer.from(unwrapped.files.get('assets/readme.txt')!).toString('utf8')).toBe('hello unified carrier')

    const nestedZip = wrapPackageZip({
      'demo-pkg-1.0.0/manifest.json': sampleFiles['manifest.json'],
      'demo-pkg-1.0.0/assets/readme.txt': sampleFiles['assets/readme.txt'],
    })
    const unwrappedNested = await unwrapPackageBytes(nestedZip)
    expect(unwrappedNested.carrier).toBe('zip')
    expect(unwrappedNested.files.has('manifest.json')).toBe(true)
    expect(Buffer.from(unwrappedNested.files.get('assets/readme.txt')!).toString('utf8')).toBe('hello unified carrier')
  })

  it('wraps and unwraps PNG iTXt (loom.package) and Polyglot carriers cleanly', async () => {
    const pngItxt = wrapPackagePng(defaultCardPng, sampleFiles, { mode: 'itxt' })
    expect(isPng(pngItxt)).toBe(true)
    expect(Buffer.from(pngItxt).includes(Buffer.from(PACKAGE_PNG_KEYWORD, 'latin1'))).toBe(true)
    const itxtUnwrapped = await unwrapPackageBytes(pngItxt)
    expect(itxtUnwrapped.carrier).toBe('png-itxt')
    expect(Buffer.from(itxtUnwrapped.coverPng!).equals(defaultCardPng)).toBe(true)
    expect(Buffer.from(itxtUnwrapped.files.get('assets/readme.txt')!).toString('utf8')).toBe('hello unified carrier')

    const pngPolyglot = wrapPackagePng(defaultCardPng, sampleFiles, { mode: 'polyglot' })
    expect(isPng(pngPolyglot)).toBe(true)
    expect(Buffer.from(readPngImageBytes(pngPolyglot)).equals(defaultCardPng)).toBe(true)
    const polyglotUnwrapped = await unwrapPackageBytes(pngPolyglot)
    expect(polyglotUnwrapped.carrier).toBe('png-polyglot')
    expect(Buffer.from(polyglotUnwrapped.coverPng!).equals(defaultCardPng)).toBe(true)
    expect(Buffer.from(polyglotUnwrapped.files.get('assets/readme.txt')!).toString('utf8')).toBe('hello unified carrier')

    expect(Buffer.from(stripPackagePngPayload(pngItxt)).equals(defaultCardPng)).toBe(true)
  })

  it('rejects ambiguous dual payloads (both iTXt and Polyglot in one PNG)', () => {
    const zip = wrapPackageZip(sampleFiles)
    const itxtPng = encodePackagePng(defaultCardPng, zip, { mode: 'itxt' })
    const dual = Buffer.concat([Buffer.from(itxtPng), Buffer.from(zip)])
    expect(() => readPackagePngArchive(dual)).toThrow('Duplicate Loom Package PNG payloads')
  })

  it('unwraps directory carriers and rejects symbolic links', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-carrier-dir-'))
    try {
      await mkdir(join(dir, 'assets'), { recursive: true })
      await mkdir(join(dir, '.git'), { recursive: true })
      await writeFile(join(dir, '.git', 'HEAD'), 'ref: refs/heads/main\n')
      await writeFile(join(dir, 'manifest.json'), sampleFiles['manifest.json'])
      await writeFile(join(dir, 'assets', 'readme.txt'), sampleFiles['assets/readme.txt'])

      const unwrapped = await unwrapPackageDirectory(dir)
      expect(unwrapped.carrier).toBe('directory')
      expect(unwrapped.files.has('.git/HEAD')).toBe(false)
      expect(Buffer.from(unwrapped.files.get('assets/readme.txt')!).toString('utf8')).toBe('hello unified carrier')

      await symlink(join(dir, 'manifest.json'), join(dir, 'link.json'))
      await expect(unwrapPackageDirectory(dir)).rejects.toThrow('cannot contain symbolic links')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('enforces path traversal and size/entry budgets', async () => {
    expect(() => validatePackageEntryPath('../escape.txt')).toThrow('Unsafe package entry path')
    expect(() => validatePackageEntryPath('/abs/path.txt')).toThrow('Unsafe package entry path')
    expect(() => validatePackageEntryPath('a\\b.txt')).toThrow('Unsafe package entry path')

    const zip = wrapPackageZip(sampleFiles)
    await expect(unwrapPackageBytes(zip, { maxEntryCount: 1 })).rejects.toThrow('exceeds 1 entries')
    await expect(unwrapPackageBytes(zip, { maxBundleBytes: 10 })).rejects.toThrow('exceeds 10 bytes')
  })
})
