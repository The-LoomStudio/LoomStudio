import { t as defaultDialogT } from '../../i18n/index.js'
import { Button, Dialog, Slider } from '@loom-studio/ui'
import { RotateCcw, RotateCw, ZoomIn } from 'lucide-react'
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type PointerEvent } from 'react'
import type { Translator } from '../../i18n/index.js'
import {
  clampCropView,
  cropRectForView,
  fitSizeToAspect,
  outputSizeForCrop,
  rotateCropView,
  scaleForView,
  zoomCropView,
  type CropView,
  type Point,
  type Size,
} from './crop-math.js'
import { cropImageToFile, loadCropImage, type LoadedCropImage } from './crop-image.js'
import styles from './image-crop-dialog.module.scss'

const MIN_ZOOM = 1
const MAX_ZOOM = 4
const WHEEL_ZOOM_SPEED = 0.01

export type ImageCropDialogProps = {
  open: boolean
  file?: File
  aspect: number
  aspectLabel: string
  maxWidth: number
  maxHeight: number
  circleGuide?: boolean
  t: Translator
  onClose(): void
  onConfirm(file: File): void
}

export function ImageCropDialog(props: ImageCropDialogProps) {
  if (!props.open || !props.file) return null
  return <ImageCropDialogContent key={`${props.file.name}:${props.file.lastModified}:${props.aspect}`} {...props} file={props.file} />
}

function ImageCropDialogContent(props: ImageCropDialogProps & { file: File }) {
  const t = props.t
  const wrapRef = useRef<HTMLDivElement>(null)
  const stageRef = useRef<HTMLDivElement>(null)
  const canvasRef = useRef<HTMLCanvasElement>(null)
  const pointers = useRef(new Map<number, Point>())
  const [viewport, setViewport] = useState<Size>({ width: 0, height: 0 })
  const [source, setSource] = useState<LoadedCropImage>()
  const [view, setView] = useState<CropView>({ zoom: 1, x: 0, y: 0, rotation: 0 })
  const [loading, setLoading] = useState(true)
  const [processing, setProcessing] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [processError, setProcessError] = useState('')

  useEffect(() => {
    let disposed = false
    let loaded: LoadedCropImage | undefined
    setSource(undefined)
    setLoading(true)
    setLoadError('')
    setProcessError('')
    setView({ zoom: 1, x: 0, y: 0, rotation: 0 })
    void loadCropImage(props.file).then(result => {
      if (disposed) {
        result.dispose()
        return
      }
      loaded = result
      setSource(result)
      setLoading(false)
    }).catch(cause => {
      if (disposed) return
      setLoading(false)
      setLoadError(cause instanceof Error ? cause.message : String(cause))
    })
    return () => {
      disposed = true
      loaded?.dispose()
    }
  }, [props.file])

  useLayoutEffect(() => {
    const wrap = wrapRef.current
    if (!wrap) return
    const measure = () => {
      const bounds = { width: wrap.clientWidth, height: wrap.clientHeight }
      setViewport(current => {
        const next = fitSizeToAspect(bounds, props.aspect)
        return current.width === next.width && current.height === next.height ? current : next
      })
    }
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(wrap)
    return () => observer.disconnect()
  }, [props.aspect])

  useEffect(() => {
    if (!source || viewport.width <= 0 || viewport.height <= 0) return
    setView(current => clampCropView(current, source.size, viewport))
  }, [source, viewport])

  useLayoutEffect(() => {
    const canvas = canvasRef.current
    if (!canvas || !source || viewport.width <= 0 || viewport.height <= 0) return
    const ratio = Math.min(globalThis.devicePixelRatio || 1, 2)
    const pixelWidth = Math.max(1, Math.round(viewport.width * ratio))
    const pixelHeight = Math.max(1, Math.round(viewport.height * ratio))
    if (canvas.width !== pixelWidth) canvas.width = pixelWidth
    if (canvas.height !== pixelHeight) canvas.height = pixelHeight
    const context = canvas.getContext('2d')
    if (!context) return
    context.setTransform(1, 0, 0, 1, 0, 0)
    context.clearRect(0, 0, pixelWidth, pixelHeight)
    context.setTransform(ratio, 0, 0, ratio, 0, 0)
    context.imageSmoothingEnabled = true
    context.imageSmoothingQuality = 'high'
    context.translate(viewport.width / 2 + view.x, viewport.height / 2 + view.y)
    context.rotate(view.rotation * Math.PI / 180)
    const scale = scaleForView(source.size, viewport, view)
    context.scale(scale, scale)
    context.drawImage(source.image, -source.size.width / 2, -source.size.height / 2)
  }, [source, viewport, view])

  useEffect(() => {
    const stage = stageRef.current
    if (!stage || !source || viewport.width <= 0 || viewport.height <= 0) return
    const wheel = (event: WheelEvent) => {
      event.preventDefault()
      const delta = event.deltaY * (event.deltaMode === 1 ? 16 : event.deltaMode === 2 ? viewport.height : 1)
      const focus = pointInViewport(event.clientX, event.clientY, stage, viewport)
      setView(current => zoomCropView(
        current,
        current.zoom * Math.exp(-Math.max(-100, Math.min(100, delta)) * WHEEL_ZOOM_SPEED),
        source.size,
        viewport,
        focus,
      ))
    }
    stage.addEventListener('wheel', wheel, { passive: false })
    return () => stage.removeEventListener('wheel', wheel)
  }, [source, viewport])

  const crop = useMemo(() => {
    if (!source || viewport.width <= 0 || viewport.height <= 0) return undefined
    return cropRectForView(view, source.size, viewport)
  }, [source, viewport, view])
  const output = useMemo(() => crop ? outputSizeForCrop(crop, { width: props.maxWidth, height: props.maxHeight }, props.aspect) : undefined, [crop, props.aspect, props.maxHeight, props.maxWidth])

  function pointInViewport(clientX: number, clientY: number, element: HTMLElement, size: Size): Point {
    const rect = element.getBoundingClientRect()
    return { x: clientX - rect.left - size.width / 2, y: clientY - rect.top - size.height / 2 }
  }

  function pointerDown(event: PointerEvent<HTMLDivElement>) {
    if (!source || event.button !== 0 || pointers.current.size >= 2) return
    event.currentTarget.focus()
    pointers.current.set(event.pointerId, pointInViewport(event.clientX, event.clientY, event.currentTarget, viewport))
    event.currentTarget.setPointerCapture(event.pointerId)
  }

  function pointerMove(event: PointerEvent<HTMLDivElement>) {
    if (!source || !pointers.current.has(event.pointerId)) return
    const before = [...pointers.current.values()]
    pointers.current.set(event.pointerId, pointInViewport(event.clientX, event.clientY, event.currentTarget, viewport))
    const after = [...pointers.current.values()]
    setView(current => {
      if (before.length === 1) {
        const deltaX = after[0]!.x - before[0]!.x
        const deltaY = after[0]!.y - before[0]!.y
        return clampCropView({ ...current, x: current.x + deltaX, y: current.y + deltaY }, source.size, viewport)
      }
      if (before.length < 2) return current
      const center = (points: Point[]) => ({ x: (points[0]!.x + points[1]!.x) / 2, y: (points[0]!.y + points[1]!.y) / 2 })
      const distance = (points: Point[]) => Math.hypot(points[0]!.x - points[1]!.x, points[0]!.y - points[1]!.y)
      const oldDistance = distance(before)
      if (!oldDistance) return current
      const oldCenter = center(before)
      const newCenter = center(after)
      const zoomed = zoomCropView(current, current.zoom * distance(after) / oldDistance, source.size, viewport, oldCenter)
      return clampCropView({ ...zoomed, x: zoomed.x + newCenter.x - oldCenter.x, y: zoomed.y + newCenter.y - oldCenter.y }, source.size, viewport)
    })
  }

  function rotate(direction: 1 | -1) {
    if (!source) return
    setView(current => rotateCropView(current, source.size, viewport, direction))
  }

  function reset() {
    setView({ zoom: 1, x: 0, y: 0, rotation: 0 })
  }

  async function confirm() {
    if (!source || !crop || processing) return
    setProcessing(true)
    setProcessError('')
    try {
      const file = await cropImageToFile({
        source: source.image,
        sourceSize: source.size,
        view,
        viewport,
        maxSize: { width: props.maxWidth, height: props.maxHeight },
        aspect: props.aspect,
        fileName: props.file.name,
      })
      props.onConfirm(file)
    } catch (cause) {
      setProcessing(false)
      setProcessError(cause instanceof Error ? cause.message : String(cause))
    }
  }

  const sliderValue = Math.min(MAX_ZOOM, Math.max(MIN_ZOOM, view.zoom))

  return <Dialog closeLabel={defaultDialogT('common.close')}
    className={styles.dialog}
    dismissible={!processing}
    open
    title={t('imageCrop.title')}
    onClose={processing ? () => undefined : props.onClose}
    actions={<>
      <Button disabled={processing} onClick={props.onClose}>{t('common.cancel')}</Button>
      <Button disabled={!source || loading || processing || Boolean(loadError)} onClick={() => void confirm()}>
        {processing ? t('imageCrop.processing') : t('imageCrop.confirm')}
      </Button>
    </>}
  >
    <div className={styles.content}>
      <p className={styles.description}>{t('imageCrop.description')}</p>
      <div className={styles.stageWrap} ref={wrapRef}>
        {loading ? <p className={styles.status} role="status">{t('imageCrop.loading')}</p> : null}
        {loadError ? <p className={styles.error} role="alert">{t('imageCrop.loadFailed')}</p> : null}
        <div
          ref={stageRef}
          className={styles.stage}
          hidden={loading || Boolean(loadError)}
          style={{ width: viewport.width || undefined, height: viewport.height || undefined }}
          tabIndex={0}
          role="application"
          aria-label={t('imageCrop.title')}
          onPointerDown={pointerDown}
          onPointerMove={pointerMove}
          onPointerUp={event => {
            pointers.current.delete(event.pointerId)
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
          }}
          onPointerCancel={event => {
            pointers.current.delete(event.pointerId)
            if (event.currentTarget.hasPointerCapture(event.pointerId)) event.currentTarget.releasePointerCapture(event.pointerId)
          }}
          onLostPointerCapture={event => pointers.current.delete(event.pointerId)}
          onKeyDown={event => {
            if (!source) return
            const step = event.shiftKey ? 30 : 10
            if (event.key === 'ArrowLeft' || event.key === 'ArrowRight' || event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault()
              const x = event.key === 'ArrowLeft' ? -step : event.key === 'ArrowRight' ? step : 0
              const y = event.key === 'ArrowUp' ? -step : event.key === 'ArrowDown' ? step : 0
              setView(current => clampCropView({ ...current, x: current.x + x, y: current.y + y }, source.size, viewport))
            } else if (event.key === '+' || event.key === '=') {
              event.preventDefault()
              setView(current => zoomCropView(current, current.zoom * 1.15, source.size, viewport))
            } else if (event.key === '-') {
              event.preventDefault()
              setView(current => zoomCropView(current, current.zoom / 1.15, source.size, viewport))
            } else if (event.key.toLowerCase() === 'r') {
              event.preventDefault()
              rotate(event.shiftKey ? -1 : 1)
            }
          }}
        >
          <canvas ref={canvasRef} className={styles.canvas} aria-hidden="true" />
          <span className={styles.grid} aria-hidden="true" />
          {props.circleGuide ? <span className={styles.circleGuide} aria-hidden="true" /> : null}
          <span className={styles.aspectBadge} aria-hidden="true">{props.aspectLabel}</span>
          <span className={styles.cropBorder} aria-hidden="true" />
        </div>
      </div>
      <div className={styles.toolbar}>
        <div className={styles.toolGroup}>
          <Button aria-label={t('imageCrop.rotateLeft')} title={t('imageCrop.rotateLeft')} variant="ghost" disabled={!source || processing} onClick={() => rotate(-1)}>
            <RotateCcw size={16} aria-hidden="true" />
          </Button>
          <Button aria-label={t('imageCrop.rotateRight')} title={t('imageCrop.rotateRight')} variant="ghost" disabled={!source || processing} onClick={() => rotate(1)}>
            <RotateCw size={16} aria-hidden="true" />
          </Button>
          <Button variant="ghost" disabled={!source || processing} onClick={reset}>{t('imageCrop.reset')}</Button>
        </div>
        <label className={styles.zoom}>
          <ZoomIn size={16} aria-hidden="true" />
          <Slider
            aria-label={t('imageCrop.zoom')}
            disabled={!source || processing}
            min={MIN_ZOOM}
            max={MAX_ZOOM}
            step={0.01}
            defaultValue={MIN_ZOOM}
            value={sliderValue}
            formatValue={value => `${Math.round(value * 100)}%`}
            onValueChange={value => source && setView(current => zoomCropView(current, value, source.size, viewport))}
          />
        </label>
        <span className={styles.output}>{output ? t('imageCrop.outputSize', { width: output.width, height: output.height }) : null}</span>
      </div>
      {processError ? <p className={styles.error} role="alert">{t('imageCrop.processFailed')}</p> : null}
    </div>
  </Dialog>
}
