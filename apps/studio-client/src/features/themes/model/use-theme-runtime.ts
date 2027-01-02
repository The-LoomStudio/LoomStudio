import type { ThemeTransitionOrigin } from './theme-transition.js'
import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'
import type { Logger } from '@loom-studio/logging'
import type { ManagedExtensionPackage } from '../../../entities/extension.js'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import type { ThemeController } from './theme-controller.js'
import { loadCompiledIconPack, readIconPackCatalog } from './icon-pack-catalog.js'
import { parameterCss, readThemeCatalog } from './theme-catalog.js'
import { setSharedAppearanceParameter, isSharedAppearanceParameter } from './appearance-parameters.js'
import { useAppearanceStore } from '../../../shared/studio-shell/appearance-store.js'
import { useStudioLayoutStore } from '../../../shared/studio-shell/studio-layout-store.js'
import { useFileTreeIconPackStore } from '../../../shared/ui/file-tree/file-tree-icon-pack.js'
import { createThemeRuntime, themeSignature } from './theme-runtime.js'
import { styleRegistry } from './style-registry.js'
import { migrateOfficialThemes } from './official-theme-migration.js'
import { clearStartupThemeSnapshot, clearStartupThemeStyle, syncStartupThemeSnapshot } from './startup-theme-snapshot.js'
import { defaultThemeSelection, useThemeStore, type ThemeOverrides, type ThemeSelection } from './theme-store.js'

export function useThemeRuntime(input: {
  packages: readonly ManagedExtensionPackage[]
  ready: boolean
  catalogFailed?: boolean
  authorize: (packageId: string, moduleId: string, grants?: Parameters<StudioApi['extensions']['enable']>[2]) => Promise<unknown>
  logger?: Logger
}): ThemeController & { startupReady: boolean } {
  const entries = useMemo(() => readThemeCatalog(input.packages), [input.packages])
  const iconPacks = useMemo(() => readIconPackCatalog(input.packages), [input.packages])
  const registryRevision = useSyncExternalStore(styleRegistry.subscribe, styleRegistry.revision, styleRegistry.revision)
  const selection = useThemeStore(state => state.selection)
  const iconPack = useThemeStore(state => state.iconPack)
  const loreRootCharacterAvatar = useThemeStore(state => state.loreRootCharacterAvatar)
  const runtime = useRef<ReturnType<typeof createThemeRuntime> | undefined>(undefined)
  const [startupReady, setStartupReady] = useState(false)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<string>()
  const request = useRef(0)
  const latest = useRef({ entries })
  latest.current = { entries }

  const apply = useCallback(async (selection: ThemeSelection, overrides: ThemeOverrides = useThemeStore.getState().overrides, origin?: ThemeTransitionOrigin) => {
    if (!runtime.current) return
    const sequence = ++request.current
    setBusy(true); setError(undefined)
    try {
      const success = await runtime.current.apply(latest.current.entries, selection, overrides, origin)
      if (sequence === request.current && success) {
        const store = useThemeStore.getState()
        store.commit(selection, overrides)
        syncStartupThemeSnapshot(Boolean(selection.theme || selection.enhancements.length > 0 || store.customCss.trim()))
        input.logger?.info(`Theme applied · ${selection.theme ?? 'default'}`, {
          event: 'theme.applied',
          data: { theme: selection.theme ?? 'default', enhancementCount: selection.enhancements.length },
        })
      }
    } catch (reason) {
      if (sequence === request.current) {
        clearStartupThemeStyle()
        const errorMsg = reason instanceof Error ? reason.message : String(reason)
        setError(errorMsg)
        input.logger?.error('Theme application failed', {
          event: 'theme.failed',
          error: { message: errorMsg },
        })
      }
    } finally { if (sequence === request.current) { setBusy(false); setStartupReady(true) } }
  }, [input.logger])

  const reset = useCallback(() => {
    request.current++
    runtime.current?.reset()
    clearStartupThemeSnapshot()
    const store = useThemeStore.getState()
    store.commit(defaultThemeSelection, store.overrides)
    store.setCustomCss('')
    store.setIconPack(null)
    store.setLoreRootCharacterAvatar(true)
    useFileTreeIconPackStore.getState().setActivePack(null)
    setError(undefined); setBusy(false); setStartupReady(true)
    input.logger?.info('Theme reset to default', { event: 'theme.reset' })
  }, [input.logger])

  useEffect(() => {
    const instance = createThemeRuntime(setError)
    runtime.current = instance
    const recover = (event: KeyboardEvent) => {
      if (event.ctrlKey && event.altKey && event.shiftKey && event.code === 'KeyT') {
        event.preventDefault(); reset()
      }
    }
    window.addEventListener('keydown', recover, true)
    // Recovery is available even if a stylesheet obscures all ordinary controls.
    if (new URLSearchParams(location.search).get('appearance') === 'native') reset()
    return () => {
      request.current++
      window.removeEventListener('keydown', recover, true)
      instance.dispose()
      if (runtime.current === instance) runtime.current = undefined
    }
  }, [reset])

  const reconcile = useCallback(() => {
    if (!input.ready || !runtime.current) return
    const currentEntries = latest.current.entries
    const saved = useThemeStore.getState()
    const { selection, overrides } = migrateOfficialThemes(saved.selection, saved.overrides, currentEntries)
    if (selection !== saved.selection || overrides !== saved.overrides) saved.commit(selection, overrides)
    const available = (key: string) => {
      const entry = currentEntries.find(item => item.key === key)
      return entry?.available && (!entry.definition.moduleId || selection.cssOnly.includes(key) || entry.module?.desired.enabled)
    }
    const next = {
      ...selection,
      theme: selection.theme && available(selection.theme) ? selection.theme : null,
      enhancements: selection.enhancements.filter(available),
    }
    if (next.theme !== selection.theme || next.enhancements.length !== selection.enhancements.length) {
      void apply(next, overrides).then(() => setError('Unavailable or disabled style contributions were removed; native appearance remains available.'))
      return
    }
    if (runtime.current.signature() === themeSignature(currentEntries, selection, overrides)) return
    void apply(selection, overrides)
  }, [input.ready, apply])

  useEffect(() => {
    reconcile()
  }, [entries, registryRevision, reconcile])

  useEffect(() => {
    if (input.catalogFailed && !input.ready) setStartupReady(true)
  }, [input.catalogFailed, input.ready])

  useEffect(() => {
    if (!input.ready) return
    const readAppearanceKey = (state: ReturnType<typeof useAppearanceStore.getState>) =>
      JSON.stringify([state.explicitOverrides, state.canvasWidth, state.material.blur, state.material.opacity])
    const readScaleKey = (state: ReturnType<typeof useStudioLayoutStore.getState>) =>
      `${state.uiScaleOverridden}/${state.uiScale}`
    let lastAppearanceKey = readAppearanceKey(useAppearanceStore.getState())
    let lastScaleKey = readScaleKey(useStudioLayoutStore.getState())
    const unsubAppearance = useAppearanceStore.subscribe(state => {
      const nextKey = readAppearanceKey(state)
      if (nextKey === lastAppearanceKey) return
      lastAppearanceKey = nextKey
      reconcile()
    })
    const unsubScale = useStudioLayoutStore.subscribe(state => {
      const nextKey = readScaleKey(state)
      if (nextKey === lastScaleKey) return
      lastScaleKey = nextKey
      reconcile()
    })
    return () => {
      unsubAppearance()
      unsubScale()
    }
  }, [input.ready, reconcile])

  useEffect(() => {
    const selectedKey = iconPack
    if (!selectedKey) {
      useFileTreeIconPackStore.getState().setActivePack(null)
      return
    }
    if (!input.ready) return
    const entry = iconPacks.find(item => item.key === selectedKey && item.available)
    if (!entry) {
      useFileTreeIconPackStore.getState().setActivePack(null)
      useThemeStore.getState().setIconPack(null)
      return
    }
    const controller = new AbortController()
    void loadCompiledIconPack(entry, controller.signal)
      .then(compiled => {
        if (!controller.signal.aborted) {
          useFileTreeIconPackStore.getState().setActivePack(compiled)
        }
      })
      .catch(reason => {
        if (controller.signal.aborted) return
        useFileTreeIconPackStore.getState().setActivePack(null)
        input.logger?.error(`Icon pack load failed · ${entry.key}`, {
          event: 'iconPack.failed',
          error: { message: reason instanceof Error ? reason.message : String(reason) },
        })
      })
    return () => { controller.abort() }
  }, [iconPacks, iconPack, input.ready, input.logger])

  useEffect(() => {
    const style = document.createElement('style')
    style.dataset.loomUserStyles = ''
    const syncCustomCss = (state: ReturnType<typeof useThemeStore.getState>) => {
      style.textContent = `@layer loom-user { ${state.customCss} }`
      document.dispatchEvent(new Event('loom:theme-changed'))
      if (startupReady) {
        syncStartupThemeSnapshot(Boolean(state.selection.theme || state.selection.enhancements.length > 0 || state.customCss.trim()))
      }
    }
    document.head.append(style)
    syncCustomCss(useThemeStore.getState())
    let lastCss = useThemeStore.getState().customCss
    let lastSelection = useThemeStore.getState().selection
    let lastOverrides = useThemeStore.getState().overrides
    const unsubscribe = useThemeStore.subscribe(state => {
      if (state.customCss === lastCss && state.selection === lastSelection && state.overrides === lastOverrides) return
      lastCss = state.customCss
      lastSelection = state.selection
      lastOverrides = state.overrides
      syncCustomCss(state)
    })
    return () => {
      unsubscribe()
      style.remove()
    }
  }, [startupReady])

  const selectIconPack = useCallback((key: string | null) => {
    useThemeStore.getState().setIconPack(key)
  }, [])
  const setLoreRootCharacterAvatar = useCallback((enabled: boolean) => {
    useThemeStore.getState().setLoreRootCharacterAvatar(enabled)
  }, [])

  return {
    entries, selection, iconPacks, iconPack,
    loreRootCharacterAvatar, busy, error, startupReady,
    selectIconPack, setLoreRootCharacterAvatar,
    apply: (selection, origin) => apply(selection, undefined, origin),
    async authorize(entry) {
      if (!entry.module) return
      setBusy(true); setError(undefined)
      try {
        // Explicit user action authorizes code execution only; existing capability grants are not expanded.
        await input.authorize(entry.packageId, entry.module.moduleId, entry.module.desired.grants)
        input.logger?.info(`Theme module authorized · ${entry.packageId}`, {
          event: 'theme.authorized',
          data: { packageId: entry.packageId, moduleId: entry.module.moduleId },
        })
      } catch (reason) {
        const errorMsg = reason instanceof Error ? reason.message : String(reason)
        setError(errorMsg)
        input.logger?.error(`Theme authorization failed · ${entry.packageId}`, {
          event: 'theme.authorize.failed',
          data: { packageId: entry.packageId, moduleId: entry.module.moduleId },
          error: { message: errorMsg },
        })
      } finally { setBusy(false) }
    },
    async setParameter(entry, id, value) {
      const parameter = entry.definition.parameters?.find(item => item.id === id)
      if (!parameter) throw new Error(`Unknown appearance parameter: ${id}`)
      if (value !== undefined) parameterCss(parameter, value)
      if (isSharedAppearanceParameter(parameter.variable)) {
        setSharedAppearanceParameter(parameter.variable, value)
        return
      }
      const store = useThemeStore.getState()
      const overrides = structuredClone(store.overrides)
      overrides[entry.key] ??= {}
      if (value === undefined) delete overrides[entry.key][id]
      else overrides[entry.key][id] = value
      await apply(store.selection, overrides)
    },
    reset,
  }
}
