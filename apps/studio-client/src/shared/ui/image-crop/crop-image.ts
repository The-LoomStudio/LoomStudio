import { cropRectForView, outputSizeForCrop, type CropView, type Size } from './crop-math.js'

export type LoadedCropImage = {
  image: CanvasImageSource
  size: Size
  dispose(): void
}

type CropImageInput = {
  source: CanvasImageSource
  sourceSize: Size
  view: CropView
  viewport: Size
  maxSize: Size
  aspect: number
  fileName: string
}

function canvasBlob(canvas: HTMLCanvasElement, mediaType: string, quality?: number): Promise<Blob> {
  return new Promise((resolve, reject) => {
    canvas.toBlob(blob => {
      if (blob) resolve(blob)
      else reject(new Error(`Canvas could not encode ${mediaType}`))
    }, mediaType, quality)
  })
}

async function encodeCanvas(canvas: HTMLCanvasElement): Promise<{ blob: Blob; extension: 'webp' | 'png' }> {
  try {
    const webp = await canvasBlob(canvas, 'image/webp', 0.92)
    if (webp.type === 'image/webp') return { blob: webp, extension: 'webp' }
  } catch {
    // Fall through to PNG on browsers without WebP encoding support.
  }
  return { blob: await canvasBlob(canvas, 'image/png'), extension: 'png' }
}

function outputFileName(fileName: string, extension: string): string {
  const base = fileName.replace(/\.[^.]+$/, '').trim() || 'image'
  return `${base}-cropped.${extension}`
}

export function renderCropCanvas(input: CropImageInput): { canvas: HTMLCanvasElement; output: Size; crop: ReturnType<typeof cropRectForView> } {
  const crop = cropRectForView(input.view, input.sourceSize, input.viewport)
  const output = outputSizeForCrop(crop, input.maxSize, input.aspect)
  const canvas = document.createElement('canvas')
  canvas.width = output.width
  canvas.height = output.height
  const context = canvas.getContext('2d')
  if (!context) throw new Error('Canvas 2D context is unavailable')
  context.imageSmoothingEnabled = true
  context.imageSmoothingQuality = 'high'
  const rotated = input.view.rotation === 90 || input.view.rotation === 270
    ? { width: input.sourceSize.height, height: input.sourceSize.width }
    : input.sourceSize
  const scaleX = output.width / crop.width
  const scaleY = output.height / crop.height
  context.setTransform(scaleX, 0, 0, scaleY, -crop.x * scaleX, -crop.y * scaleY)
  context.translate(rotated.width / 2, rotated.height / 2)
  context.rotate(input.view.rotation * Math.PI / 180)
  context.drawImage(input.source, -input.sourceSize.width / 2, -input.sourceSize.height / 2)
  return { canvas, output, crop }
}

export async function cropImageToFile(input: CropImageInput): Promise<File> {
  const { canvas } = renderCropCanvas(input)
  const { blob, extension } = await encodeCanvas(canvas)
  return new File([blob], outputFileName(input.fileName, extension), {
    type: blob.type,
    lastModified: Date.now(),
  })
}

export async function loadCropImage(file: File): Promise<LoadedCropImage> {
  if (typeof createImageBitmap === 'function') {
    try {
      const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' })
      return {
        image: bitmap,
        size: { width: bitmap.width, height: bitmap.height },
        dispose: () => bitmap.close(),
      }
    } catch {
      // Fall back to an HTML image for browsers or formats that reject ImageBitmap decoding.
    }
  }
  const url = URL.createObjectURL(file)
  const image = new Image()
  image.decoding = 'async'
  try {
    await new Promise<void>((resolve, reject) => {
      image.onload = () => resolve()
      image.onerror = () => reject(new Error('Image decode failed'))
      image.src = url
    })
    if (!image.naturalWidth || !image.naturalHeight) throw new Error('Image has no intrinsic size')
    return {
      image,
      size: { width: image.naturalWidth, height: image.naturalHeight },
      dispose: () => {
        image.src = ''
        URL.revokeObjectURL(url)
      },
    }
  } catch (error) {
    URL.revokeObjectURL(url)
    throw error
  }
}
