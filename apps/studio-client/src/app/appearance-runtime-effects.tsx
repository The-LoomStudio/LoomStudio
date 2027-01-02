import { useEffect } from 'react'
import { useAppearanceStore } from '../shared/studio-shell/appearance-store.js'
import { createAppearanceCss } from '../features/themes/model/appearance-parameters.js'

export type AppearanceRuntimeEffectsProps = {
  appearanceBackground?: { key: string; image: string }
  uiScale: number
  uiScaleOverridden: boolean
}

export function AppearanceRuntimeEffects({
  appearanceBackground,
  uiScale,
  uiScaleOverridden,
}: AppearanceRuntimeEffectsProps) {
  const appearance = useAppearanceStore()

  useEffect(() => {
    const root = document.documentElement
    root.dataset.loomMaterialPreview = appearance.material.mode
    if (appearance.material.mode === 'glass' && (appearance.material.glassPanels ?? true)) {
      root.dataset.loomGlassPanels = 'true'
    } else {
      delete root.dataset.loomGlassPanels
    }
    if (appearance.material.mode !== 'solid' && appearance.material.fullBackdrop) {
      root.dataset.loomFullBackdrop = 'true'
    } else {
      delete root.dataset.loomFullBackdrop
    }
    root.style.setProperty('--loom-background-dim', String(Math.max(0, Math.min(0.8, (appearance.backgroundDim ?? 0) / 100))))
    if (appearanceBackground) {
      root.dataset.loomPreviewBackground = appearanceBackground.key
      root.style.setProperty('--loom-preview-wallpaper', `url(${JSON.stringify(appearanceBackground.image)})`)
    } else {
      delete root.dataset.loomPreviewBackground
      root.style.removeProperty('--loom-preview-wallpaper')
    }
  }, [appearanceBackground, appearance.backgroundDim, appearance.canvasWidth, appearance.material])

  useEffect(() => {
    const sheet = document.createElement('style')
    sheet.textContent = createAppearanceCss(appearance, uiScale, uiScaleOverridden)
    document.head.append(sheet)
    document.dispatchEvent(new Event('loom:theme-changed'))
    return () => { sheet.remove() }
  }, [
    appearance.canvasWidth,
    appearance.narrativeFontSize,
    appearance.narrativeLineHeight,
    appearance.material,
    appearance.explicitOverrides,
    uiScale,
    uiScaleOverridden,
  ])

  return null
}
