export type Size = { width: number; height: number }
export type QuarterTurn = 0 | 90 | 180 | 270
export type CropView = { zoom: number; x: number; y: number; rotation: QuarterTurn }
export type CropRect = { x: number; y: number; width: number; height: number }
export type Point = { x: number; y: number }

function clampValue(value: number, min: number, max: number): number {
  const result = Math.max(min, Math.min(max, value))
  return result === 0 ? 0 : result
}

export function normalizeRotation(value: number): QuarterTurn {
  const normalized = ((Math.round(value / 90) * 90) % 360 + 360) % 360
  return normalized as QuarterTurn
}

export function rotatedSize(image: Size, rotation: QuarterTurn): Size {
  return rotation === 90 || rotation === 270
    ? { width: image.height, height: image.width }
    : image
}

/** CSS/viewport scale that makes the rotated image exactly cover the crop viewport. */
export function coverScale(image: Size, viewport: Size, rotation: QuarterTurn): number {
  if (viewport.width <= 0 || viewport.height <= 0) return 1
  const rotated = rotatedSize(image, rotation)
  return Math.max(viewport.width / rotated.width, viewport.height / rotated.height)
}

export function scaleForView(image: Size, viewport: Size, view: CropView): number {
  return coverScale(image, viewport, view.rotation) * Math.max(1, view.zoom)
}

export function clampCropView(view: CropView, image: Size, viewport: Size): CropView {
  const rotation = normalizeRotation(view.rotation)
  const zoom = Math.max(1, view.zoom)
  const scale = coverScale(image, viewport, rotation) * zoom
  const rotated = rotatedSize(image, rotation)
  const limitX = Math.max(0, (rotated.width * scale - viewport.width) / 2)
  const limitY = Math.max(0, (rotated.height * scale - viewport.height) / 2)
  return {
    rotation,
    zoom,
    x: clampValue(view.x, -limitX, limitX),
    y: clampValue(view.y, -limitY, limitY),
  }
}

export function rotateCropView(view: CropView, image: Size, viewport: Size, direction: 1 | -1): CropView {
  return clampCropView({
    ...view,
    rotation: normalizeRotation(view.rotation + direction * 90),
    x: 0,
    y: 0,
  }, image, viewport)
}

/** Zoom while keeping the image point beneath the focus point stationary. */
export function zoomCropView(view: CropView, nextZoom: number, image: Size, viewport: Size, focus: Point = { x: 0, y: 0 }): CropView {
  const before = scaleForView(image, viewport, view)
  const zoom = Math.max(1, nextZoom)
  const after = coverScale(image, viewport, view.rotation) * zoom
  const ratio = after / before
  return clampCropView({
    ...view,
    zoom,
    x: focus.x - (focus.x - view.x) * ratio,
    y: focus.y - (focus.y - view.y) * ratio,
  }, image, viewport)
}

/** Crop rectangle expressed in the rotated full-image coordinate space. */
export function cropRectForView(view: CropView, image: Size, viewport: Size): CropRect {
  const clamped = clampCropView(view, image, viewport)
  if (viewport.width <= 0 || viewport.height <= 0) {
    return { x: 0, y: 0, width: image.width, height: image.height }
  }
  const scale = scaleForView(image, viewport, clamped)
  const rotated = rotatedSize(image, clamped.rotation)
  const width = Math.min(rotated.width, viewport.width / scale)
  const height = Math.min(rotated.height, viewport.height / scale)
  const centerX = rotated.width / 2 - clamped.x / scale
  const centerY = rotated.height / 2 - clamped.y / scale
  const x = Math.max(0, Math.min(rotated.width - width, centerX - width / 2))
  const y = Math.max(0, Math.min(rotated.height - height, centerY - height / 2))
  return { x, y, width, height }
}

/**
 * Limit output dimensions to the requested ratio, never upscaling the crop.
 * The explicit aspect avoids 1920×1079-style drift from an integer-sized preview viewport.
 */
export function outputSizeForCrop(crop: CropRect, max: Size, aspect = crop.width / crop.height): Size {
  if (crop.width <= 0 || crop.height <= 0 || aspect <= 0) return { width: 1, height: 1 }
  let width = max.width
  let height = width / aspect
  if (height > max.height) {
    height = max.height
    width = height * aspect
  }
  const noUpscale = Math.min(1, crop.width / width, crop.height / height)
  return {
    width: Math.max(1, Math.round(width * noUpscale)),
    height: Math.max(1, Math.round(height * noUpscale)),
  }
}

export function fitSizeToAspect(bounds: Size, aspect: number): Size {
  if (bounds.width <= 0 || bounds.height <= 0 || aspect <= 0) return { width: 0, height: 0 }
  let width = bounds.width
  let height = width / aspect
  if (height > bounds.height) {
    height = bounds.height
    width = height * aspect
  }
  return { width: Math.max(1, Math.floor(width)), height: Math.max(1, Math.floor(height)) }
}
