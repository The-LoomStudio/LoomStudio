import { Fragment, Suspense, lazy, useContext, useEffect, useMemo, useRef, useState, type KeyboardEvent, type ReactNode } from 'react'
import { DatabaseBackup, Globe, Info, Keyboard, Network, Palette, Terminal } from 'lucide-react'
import { SearchField } from '@loom-studio/ui'
import { AboutLinks } from './about-links.js'
import studioLogoUrl from '../../shared/assets/logo.svg'
import { useWorkbenchView } from '../../shared/studio-shell/use-workbench-view.js'
import { StudioPanelActive } from '../../shared/studio-shell/studio-panel-active.js'
import type { UserBackgroundLibrary } from '../../features/backgrounds/model/use-user-backgrounds.js'
import { useStudioLayoutStore } from '../../shared/studio-shell/studio-layout-store.js'
import type { ThemeController } from '../../features/themes/model/theme-controller.js'
import type { ModelProfile, ProviderAccount } from '../../entities/index.js'
import type { NetworkSettings, StudioApi } from '../../shared/api/studio-api.js'
import type { Locale, Translator } from '../../shared/i18n/index.js'
import { MasterDetailWorkbench } from '../../shared/ui/master-detail-workbench/master-detail-workbench.js'
import { useAppearanceStore } from '../../shared/studio-shell/appearance-store.js'
import { useShortcutCapability } from '../../shared/shortcuts/index.js'
import { AppearanceGeneralView } from './appearance-general-view.js'
import { BackgroundMaterialsView, type BackgroundOption } from './background-materials-view.js'
import { DataSettingsView } from './data-settings-view.js'
import { DeveloperSettingsView } from './developer-settings-view.js'
import { GeneralSettingsView } from './general-settings-view.js'
import { NetworkSettingsView, resolveNetworkSettingsPayload } from './network-settings-view.js'
import { SettingsGroup, SettingsPage, SettingsRow } from './settings-primitives.js'
import { searchSettings, type AppearanceSubTab, type SettingsSearchEntry } from './settings-search-index.js'
import styles from './settings-panel.module.scss'

export { resolveNetworkSettingsPayload, searchSettings }

const LazyShortcutsSettingsView = lazy(async () => ({
  default: (await import('./shortcuts-settings-view.js')).ShortcutsSettingsView,
}))

export type SettingsCategory = 'general' | 'appearance' | 'shortcuts' | 'network' | 'data' | 'developer' | 'about'

const ALL_CATEGORIES: readonly SettingsCategory[] = [
  'general',
  'appearance',
  'shortcuts',
  'network',
  'data',
  'developer',
  'about',
]

function highlightMatch(text: string, query: string): ReactNode {
  const tokens = query.trim().split(/\s+/).filter(Boolean)
  if (tokens.length === 0) return text
  const escaped = tokens.map(token => token.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
  const pattern = new RegExp(`(${escaped.join('|')})`, 'gi')
  const parts = text.split(pattern)
  if (parts.length <= 1) return text
  return parts.map((part, index) => (
    index % 2 === 1
      ? <mark key={index} className={styles.searchMark}>{part}</mark>
      : <Fragment key={index}>{part}</Fragment>
  ))
}

export function SettingsPanel(props: {
  backgroundLibrary?: UserBackgroundLibrary
  requestedCategory?: SettingsCategory
  previewBackgroundId?: string
  themeController?: ThemeController
  busy: boolean
  customCss: string
  locale: Locale
  localePending?: boolean
  networkSettings: NetworkSettings
  backgrounds?: readonly BackgroundOption[]
  backgroundCardId?: string
  uiScale: number
  modelProfiles?: ModelProfile[]
  providerAccounts?: ProviderAccount[]
  defaultModel?: { providerProfileId: string; modelId: string } | null
  onChangeDefaultModel?(model: { providerProfileId: string; modelId: string } | null): Promise<void>
  backupSettingsApi?: Pick<StudioApi['settings'], 'getBackup' | 'updateBackup'>
  developerBridgeSettingsApi?: Pick<StudioApi['settings'], 'getDeveloperBridge' | 'updateDeveloperBridge'>
  onCreateBackup?(): Promise<void>
  onOpenLogs?(): void
  onRerunOnboarding?(): void
  onChangeCustomCss(value: string): void
  onChangeLocale(locale: Locale): void
  onChangeUiScale(value: number): void
  onUpdateNetworkSettings(value: { proxyMode: NetworkSettings['proxyMode']; proxyUrl?: string }): Promise<void>
  t: Translator
}) {
  const shortcutsEnabled = useShortcutCapability()
  const hasDataTools = Boolean(
    props.backupSettingsApi || props.onCreateBackup || props.onOpenLogs || props.onRerunOnboarding,
  )
  const [category, setCategory] = useWorkbenchView<SettingsCategory>('settings.category', 'general', ALL_CATEGORIES)

  useEffect(() => {
    if (!shortcutsEnabled && category === 'shortcuts') setCategory('general')
    else if (!hasDataTools && category === 'data') setCategory('general')
  }, [shortcutsEnabled, hasDataTools, category, setCategory])

  const [mobilePane, setMobilePane] = useState<'master' | 'detail'>('master')
  const [searchQuery, setSearchQuery] = useState('')
  const [activeSearchIndex, setActiveSearchIndex] = useState(0)
  const [appearanceTabRequest, setAppearanceTabRequest] = useState<{ page: AppearanceSubTab; token: number }>()
  const [forceAppearanceAdvancedOpen, setForceAppearanceAdvancedOpen] = useState(false)
  const [pendingFocus, setPendingFocus] = useState<{ settingId: string; token: number }>()
  const detailPaneRef = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (props.requestedCategory) {
      setCategory(props.requestedCategory)
      setMobilePane('detail')
    }
  }, [props.requestedCategory, props.previewBackgroundId, setCategory])

  useEffect(() => {
    if (!pendingFocus) return
    let highlightTimer: number | undefined
    let frame1 = 0
    let frame2 = 0
    frame1 = requestAnimationFrame(() => {
      frame2 = requestAnimationFrame(() => {
        const container = detailPaneRef.current
        if (!container) return
        const target = container.querySelector<HTMLElement>(`[data-setting-id="${CSS.escape(pendingFocus.settingId)}"]`)
        if (!target) return
        target.scrollIntoView({ behavior: 'smooth', block: 'center' })
        target.removeAttribute('data-setting-highlighted')
        // Trigger reflow so consecutive jumps to the same setting replay the pulse.
        void target.offsetWidth
        target.setAttribute('data-setting-highlighted', 'true')
        highlightTimer = window.setTimeout(() => {
          target.removeAttribute('data-setting-highlighted')
        }, 1450)
      })
    })
    return () => {
      cancelAnimationFrame(frame1)
      cancelAnimationFrame(frame2)
      if (highlightTimer !== undefined) window.clearTimeout(highlightTimer)
    }
  }, [pendingFocus, category, appearanceTabRequest, forceAppearanceAdvancedOpen])

  const previewBackgroundId = useAppearanceStore(state =>
    state.scopedBackground && state.scopedBackground.cardId === props.backgroundCardId
      ? state.scopedBackground.id
      : state.background?.id ?? null,
  )
  const previewFollowState = useAppearanceStore(state => state.followAI)
  const backgroundDim = useAppearanceStore(state => state.backgroundDim)
  const explicitOverrides = useAppearanceStore(state => state.explicitOverrides)
  const uiScaleOverridden = useStudioLayoutStore(state => state.uiScaleOverridden)
  const previewMaterial = useAppearanceStore(state => state.material)
  const previewCanvasWidth = useAppearanceStore(state => state.canvasWidth ?? 720)
  const setPreviewBackground = useAppearanceStore(state => state.setBackground)
  const setScopedBackground = useAppearanceStore(state => state.setScopedBackground)
  const setBackgroundDim = useAppearanceStore(state => state.setBackgroundDim)
  const setPreviewFollowState = useAppearanceStore(state => state.setFollowAI)
  const setMaterialParameter = useAppearanceStore(state => state.setMaterialParameter)
  const setPreviewMaterial = useAppearanceStore(state => state.setMaterial)

  const [computedAppearance, setComputedAppearance] = useState({
    uiScale: props.uiScale,
    canvasWidth: previewCanvasWidth,
    blur: previewMaterial.blur,
    opacity: previewMaterial.opacity,
  })

  const panelActive = useContext(StudioPanelActive)

  useEffect(() => {
    if (!panelActive) return
    let frame = 0
    const refresh = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const css = getComputedStyle(document.documentElement)
        const read = (name: string, fallback: number) => {
          const value = Number.parseFloat(css.getPropertyValue(name))
          return Number.isFinite(value) ? value : fallback
        }
        setComputedAppearance({
          uiScale: read('--loom-ui-scale', props.uiScale / 100) * 100,
          canvasWidth: read('--loom-canvas-width', previewCanvasWidth),
          blur: read('--loom-preview-blur', previewMaterial.blur),
          opacity: read('--loom-preview-opacity', previewMaterial.opacity),
        })
      })
    }
    refresh()
    document.addEventListener('loom:theme-changed', refresh)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('loom:theme-changed', refresh)
    }
  }, [panelActive, category, explicitOverrides, previewMaterial, previewCanvasWidth, props.uiScale, uiScaleOverridden, props.customCss])

  const effectiveMaterial = {
    ...previewMaterial,
    blur: explicitOverrides.blur ? previewMaterial.blur : computedAppearance.blur,
    opacity: explicitOverrides.opacity ? previewMaterial.opacity : computedAppearance.opacity,
  }
  const backgrounds = props.backgrounds ?? []

  const categories: ReadonlyArray<{ id: SettingsCategory; label: string; icon: typeof Globe }> = useMemo(() => [
    { id: 'general', label: props.t('settings.general'), icon: Globe },
    { id: 'appearance', label: props.t('settings.appearance'), icon: Palette },
    ...(shortcutsEnabled ? [{ id: 'shortcuts' as const, label: props.t('settings.shortcuts'), icon: Keyboard }] : []),
    { id: 'network', label: props.t('settings.network'), icon: Network },
    ...(hasDataTools ? [{ id: 'data' as const, label: props.t('settings.data'), icon: DatabaseBackup }] : []),
    { id: 'developer', label: props.t('settings.developer'), icon: Terminal },
    { id: 'about', label: props.t('settings.about'), icon: Info },
  ], [props.t, shortcutsEnabled, hasDataTools])

  const categoryIconById = useMemo(
    () => new Map(categories.map(item => [item.id, item.icon])),
    [categories],
  )

  const trimmedQuery = searchQuery.trim()
  const searchGroups = useMemo(
    () => (trimmedQuery ? searchSettings(trimmedQuery, categories, props.t, { shortcutsEnabled, hasDataTools }) : []),
    [trimmedQuery, categories, props.t, shortcutsEnabled, hasDataTools],
  )

  const flatSearchEntries = useMemo(
    () => searchGroups.flatMap(group => group.items.map(item => item.entry)),
    [searchGroups],
  )

  useEffect(() => {
    setActiveSearchIndex(0)
  }, [trimmedQuery])

  function jumpToCategory(targetCategory: SettingsCategory) {
    setCategory(targetCategory)
    setMobilePane('detail')
  }

  function jumpToEntry(entry: SettingsSearchEntry) {
    setCategory(entry.category)
    if (entry.category === 'appearance' && entry.subTab) {
      setAppearanceTabRequest(prev => ({ page: entry.subTab!, token: (prev?.token ?? 0) + 1 }))
    }
    if (entry.expandAdvanced) {
      setForceAppearanceAdvancedOpen(true)
    }
    setMobilePane('detail')
    setPendingFocus(prev => ({ settingId: entry.id, token: (prev?.token ?? 0) + 1 }))
  }

  function handleSearchKeyDown(event: KeyboardEvent<HTMLInputElement>) {
    if (event.key === 'Escape') {
      if (searchQuery) {
        event.preventDefault()
        setSearchQuery('')
      }
      return
    }
    if (!trimmedQuery || flatSearchEntries.length === 0) return
    if (event.key === 'ArrowDown') {
      event.preventDefault()
      setActiveSearchIndex(prev => (prev + 1) % flatSearchEntries.length)
    } else if (event.key === 'ArrowUp') {
      event.preventDefault()
      setActiveSearchIndex(prev => (prev - 1 + flatSearchEntries.length) % flatSearchEntries.length)
    } else if (event.key === 'Enter') {
      const target = flatSearchEntries[activeSearchIndex] ?? flatSearchEntries[0]
      if (target) {
        event.preventDefault()
        jumpToEntry(target)
      }
    }
  }

  let runningFlatIndex = -1

  return (
    <section className={styles.settingsPanel} data-loom-component="settings-panel">
      <MasterDetailWorkbench
        t={props.t}
        navigationScope="local"
        className={styles.workbench}
        defaultMasterWidth={224}
        masterMinWidth={184}
        backLabel={props.t('settings.back')}
        mobilePane={mobilePane}
        onMobilePaneChange={setMobilePane}
        master={(
          <div className={styles.masterSidebar}>
            <div className={styles.masterSearch}>
              <SearchField
                aria-label={props.t('settings.searchPlaceholder')}
                placeholder={props.t('settings.searchPlaceholder')}
                clearLabel={props.t('agent.clearSearch')}
                value={searchQuery}
                onChange={event => setSearchQuery(event.target.value)}
                onClear={() => setSearchQuery('')}
                onKeyDown={handleSearchKeyDown}
              />
            </div>

            {trimmedQuery ? (
              <div className={styles.searchResults} role="region" aria-label={props.t('settings.searchPlaceholder')}>
                {searchGroups.length === 0 ? (
                  <p className={styles.searchEmpty}>{props.t('settings.searchEmpty')}</p>
                ) : (
                  searchGroups.map(group => {
                    const Icon = categoryIconById.get(group.category) ?? Globe
                    return (
                      <div key={group.category} className={styles.searchGroup}>
                        <button
                          type="button"
                          className={styles.searchCategoryHeading}
                          onClick={() => jumpToCategory(group.category)}
                        >
                          <Icon aria-hidden="true" size={15} />
                          <span>{highlightMatch(group.categoryLabel, trimmedQuery)}</span>
                        </button>
                        {group.items.length > 0 ? (
                          <div className={styles.searchGroupItems}>
                            {group.items.map(item => {
                              runningFlatIndex += 1
                              const isActive = runningFlatIndex === activeSearchIndex
                              return (
                                <button
                                  key={item.entry.id}
                                  type="button"
                                  className={styles.searchItem}
                                  data-active={isActive ? 'true' : undefined}
                                  onClick={() => jumpToEntry(item.entry)}
                                >
                                  {highlightMatch(item.title, trimmedQuery)}
                                </button>
                              )
                            })}
                          </div>
                        ) : null}
                      </div>
                    )
                  })
                )}
              </div>
            ) : (
              <nav aria-label={props.t('settings.categories')} className={styles.masterNav}>
                {categories.map(({ id, label, icon: Icon }) => (
                  <button
                    key={id}
                    aria-current={category === id ? 'page' : undefined}
                    className={styles.navItem}
                    type="button"
                    onClick={() => jumpToCategory(id)}
                  >
                    <Icon aria-hidden="true" size={16} />
                    <span>{label}</span>
                  </button>
                ))}
              </nav>
            )}
          </div>
        )}
      >
        <div className={styles.detailPane} ref={detailPaneRef}>
          <header className={styles.detailHeader}>
            <h3>{categories.find(item => item.id === category)?.label}</h3>
          </header>

          {category === 'general' ? (
            <GeneralSettingsView
              busy={props.busy}
              locale={props.locale}
              localePending={props.localePending}
              shortcutsEnabled={shortcutsEnabled}
              modelProfiles={props.modelProfiles}
              providerAccounts={props.providerAccounts}
              defaultModel={props.defaultModel}
              onChangeDefaultModel={props.onChangeDefaultModel}
              onChangeLocale={props.onChangeLocale}
              t={props.t}
            />
          ) : category === 'appearance' ? (
            <BackgroundMaterialsView
              previewBackgroundId={props.previewBackgroundId}
              requestedPage={appearanceTabRequest?.page}
              requestedPageToken={appearanceTabRequest?.token}
              library={props.backgroundLibrary}
              t={props.t}
              backgrounds={backgrounds}
              backgroundDim={backgroundDim}
              followState={previewFollowState}
              material={effectiveMaterial}
              selectedId={previewBackgroundId}
              onBackgroundDimChange={setBackgroundDim}
              general={(
                <AppearanceGeneralView
                  themeController={props.themeController}
                  uiScale={props.uiScale}
                  computedUiScale={computedAppearance.uiScale}
                  computedCanvasWidth={computedAppearance.canvasWidth}
                  customCss={props.customCss}
                  forceAdvancedOpen={forceAppearanceAdvancedOpen}
                  onChangeUiScale={props.onChangeUiScale}
                  onChangeCustomCss={props.onChangeCustomCss}
                  t={props.t}
                />
              )}
              onFollowStateChange={setPreviewFollowState}
              onMaterialChange={material => {
                setPreviewMaterial({ ...material, blur: previewMaterial.blur, opacity: previewMaterial.opacity })
                if (material.blur !== effectiveMaterial.blur) setMaterialParameter('blur', material.blur)
                if (material.opacity !== effectiveMaterial.opacity) setMaterialParameter('opacity', material.opacity)
              }}
              onSelect={id => {
                const background = backgrounds.find(item => item.id === id)
                if (background?.scope) {
                  setScopedBackground({ id: background.id, image: background.image, ...background.scope })
                } else {
                  setPreviewBackground(background ?? null)
                }
              }}
            />
          ) : category === 'shortcuts' && shortcutsEnabled ? (
            <Suspense fallback={null}>
              <LazyShortcutsSettingsView t={props.t} />
            </Suspense>
          ) : category === 'network' ? (
            <NetworkSettingsView
              busy={props.busy}
              networkSettings={props.networkSettings}
              onUpdateNetworkSettings={props.onUpdateNetworkSettings}
              t={props.t}
            />
          ) : category === 'data' && hasDataTools ? (
            <DataSettingsView
              backupSettingsApi={props.backupSettingsApi}
              onCreateBackup={props.onCreateBackup}
              onOpenLogs={props.onOpenLogs}
              onRerunOnboarding={props.onRerunOnboarding}
              t={props.t}
            />
          ) : category === 'developer' ? (
            <DeveloperSettingsView
              developerBridgeSettingsApi={props.developerBridgeSettingsApi}
              t={props.t}
            />
          ) : (
            <SettingsPage>
              <SettingsGroup>
                <SettingsRow settingId="aboutVersion" interactive={false}>
                  <div className={styles.aboutBrand}>
                    <img src={studioLogoUrl} alt="" width={56} height={56} />
                    <div>
                      <h4>Loom Studio</h4>
                      <span>v{STUDIO_VERSION}</span>
                    </div>
                  </div>
                </SettingsRow>
              </SettingsGroup>
              <AboutLinks locale={props.locale} t={props.t} />
            </SettingsPage>
          )}
        </div>
      </MasterDetailWorkbench>
    </section>
  )
}

declare const __LOOM_STUDIO_VERSION__: string

const STUDIO_VERSION = typeof __LOOM_STUDIO_VERSION__ === 'string' ? __LOOM_STUDIO_VERSION__ : '0.0.0-developer-preview'
