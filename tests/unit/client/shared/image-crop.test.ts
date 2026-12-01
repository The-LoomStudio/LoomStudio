import { describe, expect, it } from 'vitest'
import {
  clampCropView,
  coverScale,
  cropRectForView,
  fitSizeToAspect,
  outputSizeForCrop,
  rotatedSize,
  rotateCropView,
  zoomCropView,
  type CropView,
} from '../../../../apps/studio-client/src/shared/ui/image-crop/crop-math.js'
import { isAnimatedImageBytes } from '../../../../apps/studio-client/src/shared/ui/image-crop/animated-image.js'

const centered: CropView = { zoom: 1, x: 0, y: 0, rotation: 0 }

describe('image crop geometry', () => {
  it('fits a fixed-aspect stage inside its available bounds', () => {
    expect(fitSizeToAspect({ width: 600, height: 400 }, 1)).toEqual({ width: 400, height: 400 })
    expect(fitSizeToAspect({ width: 600, height: 900 }, 3 / 4)).toEqual({ width: 600, height: 800 })
    expect(fitSizeToAspect({ width: 600, height: 400 }, 16 / 9)).toEqual({ width: 600, height: 337 })
  })

  it('swaps dimensions for quarter turns and computes a cover scale', () => {
    expect(rotatedSize({ width: 1000, height: 500 }, 90)).toEqual({ width: 500, height: 1000 })
    expect(coverScale({ width: 1000, height: 500 }, { width: 100, height: 100 }, 0)).toBe(0.2)
    expect(coverScale({ width: 1000, height: 500 }, { width: 100, height: 100 }, 90)).toBe(0.2)
  })

  it('clamps panning to the image edges', () => {
    const clamped = clampCropView({ ...centered, x: 1000, y: -1000 }, { width: 1000, height: 500 }, { width: 100, height: 100 })
    expect(clamped.x).toBe(50)
    expect(clamped.y).toBe(0)
  })

  it('maps a centered viewport into the rotated image coordinate space', () => {
    const landscape = { width: 1000, height: 500 }
    const viewport = { width: 100, height: 100 }
    expect(cropRectForView(centered, landscape, viewport)).toEqual({ x: 250, y: 0, width: 500, height: 500 })
    expect(cropRectForView({ ...centered, rotation: 90 }, landscape, viewport)).toEqual({ x: 0, y: 250, width: 500, height: 500 })
  })

  it('keeps the focused image point stable while zooming', () => {
    const zoomed = zoomCropView(centered, 2, { width: 1000, height: 1000 }, { width: 100, height: 100 }, { x: 25, y: 0 })
    expect(zoomed.x).toBeCloseTo(-25)
    expect(zoomed.y).toBeCloseTo(0)
  })

  it('resets pan when rotating and preserves a valid zoom', () => {
    const rotated = rotateCropView({ zoom: 2, x: 25, y: -10, rotation: 0 }, { width: 1000, height: 500 }, { width: 100, height: 100 }, 1)
    expect(rotated.rotation).toBe(90)
    expect(rotated.x).toBe(0)
    expect(rotated.y).toBe(0)
    expect(rotated.zoom).toBe(2)
  })

  it('caps output size without upscaling', () => {
    expect(outputSizeForCrop({ x: 0, y: 0, width: 500, height: 500 }, { width: 1024, height: 1024 })).toEqual({ width: 500, height: 500 })
    expect(outputSizeForCrop({ x: 0, y: 0, width: 4000, height: 3000 }, { width: 1920, height: 1080 })).toEqual({ width: 1440, height: 1080 })
    expect(outputSizeForCrop({ x: 0, y: 0, width: 4000, height: 2250 }, { width: 1920, height: 1080 }, 16 / 9)).toEqual({ width: 1920, height: 1080 })
    expect(outputSizeForCrop({ x: 0, y: 0, width: 1200, height: 1200 }, { width: 1024, height: 1024 }, 1)).toEqual({ width: 1024, height: 1024 })
  })
})

describe('animated image detection', () => {
  it('treats GIF as animated', () => {
    expect(isAnimatedImageBytes(new TextEncoder().encode('GIF89a rest'), 'image/gif')).toBe(true)
  })

  it('detects APNG animation control chunks', () => {
    const bytes = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...new TextEncoder().encode('IHDRacTLIDAT')])
    expect(isAnimatedImageBytes(bytes, 'image/png')).toBe(true)
    expect(isAnimatedImageBytes(new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10, ...new TextEncoder().encode('IHDRIDAT')]), 'image/png')).toBe(false)
  })

  it('detects animated WebP containers', () => {
    const header = new TextEncoder().encode('RIFF0000WEBP')
    const bytes = new Uint8Array([...header, ...new TextEncoder().encode('ANIM')])
    expect(isAnimatedImageBytes(bytes, 'image/webp')).toBe(true)
  })
})
