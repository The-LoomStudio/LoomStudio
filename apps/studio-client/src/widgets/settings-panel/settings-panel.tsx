import { AboutLinks } from './about-links.js'
import studioLogoUrl from '../../shared/assets/logo.png'
import { useWorkbenchView } from '../../shared/studio-shell/use-workbench-view.js'
import type { UserBackgroundLibrary } from '../../features/backgrounds/model/use-user-backgrounds.js'
import { useStudioLayoutStore } from '../../shared/studio-shell/studio-layout-store.js'
import { ThemeSettings } from '../../features/themes/ui/theme-settings.js'
import type { ThemeController } from '../../features/themes/model/theme-controller.js'
import { Suspense, lazy, useEffect, useState, type FormEvent } from 'react'
import { AlignJustify, Columns3, Copy, DatabaseBackup, Eye, EyeOff, FileText, Globe, Info, Keyboard, Layers, Network, Palette, RefreshCw, RotateCcw, Save, Terminal, Type, ZoomIn } from 'lucide-react'
import { Button, Slider, Checkbox } from '@loom-studio/ui'
import type { ModelProfile, ProviderAccount } from '../../entities/index.js'
import type { NetworkSettings, StudioApi } from '../../shared/api/studio-api.js'
import { notify } from '../../shared/notifications/index.js'
import type { Locale, Translator } from '../../shared/i18n/index.js'
import { localeLabels, supportedLocales } from '../../shared/i18n/index.js'
import { MasterDetailWorkbench } from '../../shared/ui/master-detail-workbench/master-detail-workbench.js'
import { HelpPopover } from '../../shared/ui/help-popover/index.js'
import { useMotionPreferenceStore, type MotionPreference } from '../../shared/hooks/use-motion-preference.js'
import { APPEARANCE_DEFAULTS, useAppearanceStore, type SendShortcut } from '../../shared/studio-shell/appearance-store.js'
import { useDeveloperPreferencesStore } from '../../shared/studio-shell/developer-preferences-store.js'
import { useTokenDisplaySettings } from '../../shared/tokenizer/settings.js'
import { useShortcutCapability } from '../../shared/shortcuts/index.js'
import { BackgroundMaterialsView, type BackgroundOption } from './background-materials-view.js'
import styles from './settings-panel.module.scss'

const LazyShortcutsSettingsView = lazy(async () => ({
  default: (await import('./shortcuts-settings-view.js')).ShortcutsSettingsView,
}))

type SettingsCategory = 'general' | 'shortcuts' | 'network' | 'appearance' | 'about'

export function resolveNetworkSettingsPayload(
  proxyMode: NetworkSettings['proxyMode'],
  proxyUrl?: string,
): { proxyMode: NetworkSettings['proxyMode']; proxyUrl?: string } {
  return {
    proxyMode,
    ...(proxyMode === 'manual' ? { proxyUrl } : {}),
  }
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
  const [category, setCategory] = useWorkbenchView<SettingsCategory>('settings.category', 'general', ['general', 'shortcuts', 'network', 'appearance', 'about'])
  useEffect(() => {
    if (!shortcutsEnabled && category === 'shortcuts') setCategory('general')
  }, [shortcutsEnabled, category, setCategory])
  const [mobilePane, setMobilePane] = useState<'master' | 'detail'>('master')
  const [backingUp, setBackingUp] = useState(false)
  const [backupSettings, setBackupSettings] = useState<{ enabled: boolean; retentionDays: number; backupDirectory?: string; effectiveBackupDirectory: string }>()
  const [backupRetentionDraft, setBackupRetentionDraft] = useState('7')
  const [backupDirDraft, setBackupDirDraft] = useState('')
  const [backupSaving, setBackupSaving] = useState(false)
  const [devBridgeSettings, setDevBridgeSettings] = useState<{ enabled: boolean; token: string | null }>()
  const [devBridgeSaving, setDevBridgeSaving] = useState(false)
  const [showDevToken, setShowDevToken] = useState(false)
  useEffect(() => {
    if (props.requestedCategory) { setCategory(props.requestedCategory); setMobilePane('detail') }
  }, [props.requestedCategory, props.previewBackgroundId])
  useEffect(() => {
    if (category !== 'general' || !props.backupSettingsApi) return
    let cancelled = false
    void props.backupSettingsApi.getBackup().then(result => {
      if (cancelled) return
      setBackupSettings(result)
      setBackupRetentionDraft(String(result.retentionDays))
      setBackupDirDraft(result.backupDirectory ?? '')
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [category, props.backupSettingsApi])
  useEffect(() => {
    if (category !== 'general' || !props.developerBridgeSettingsApi) return
    let cancelled = false
    void props.developerBridgeSettingsApi.getDeveloperBridge().then(result => {
      if (cancelled) return
      setDevBridgeSettings(result)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [category, props.developerBridgeSettingsApi])
  const [networkError, setNetworkError] = useState<string>()
  const [proxyMode, setProxyMode] = useState(props.networkSettings.proxyMode)
  const [proxyUrl, setProxyUrl] = useState(props.networkSettings.proxyUrl ?? '')
  const tokenMultiplier = useTokenDisplaySettings(state => state.multiplier)
  const setTokenMultiplier = useTokenDisplaySettings(state => state.setMultiplier)
  const previewBackgroundId = useAppearanceStore(state => state.scopedBackground && state.scopedBackground.cardId === props.backgroundCardId
    ? state.scopedBackground.id : state.background?.id ?? null)
  const focusComposerOnStartup = useAppearanceStore(state => state.focusComposerOnStartup)
  const setFocusComposerOnStartup = useAppearanceStore(state => state.setFocusComposerOnStartup)
  const creatorDebugToolsEnabled = useDeveloperPreferencesStore(state => state.creatorDebugToolsEnabled)
  const setCreatorDebugToolsEnabled = useDeveloperPreferencesStore(state => state.setCreatorDebugToolsEnabled)
  const sendShortcut = useAppearanceStore(state => state.sendShortcut)
  const setSendShortcut = useAppearanceStore(state => state.setSendShortcut)
  const narrativeFontSize = useAppearanceStore(state => state.narrativeFontSize)
  const setNarrativeFontSize = useAppearanceStore(state => state.setNarrativeFontSize)
  const narrativeLineHeight = useAppearanceStore(state => state.narrativeLineHeight)
  const setNarrativeLineHeight = useAppearanceStore(state => state.setNarrativeLineHeight)
  const resetNarrativeTypography = useAppearanceStore(state => state.resetNarrativeTypography)
  const previewFollowState = useAppearanceStore(state => state.followAI)
  const explicitOverrides = useAppearanceStore(state => state.explicitOverrides)
  const resetCanvasWidth = useAppearanceStore(state => state.resetCanvasWidth)
  const resetMaterial = useAppearanceStore(state => state.resetMaterial)
  const uiScaleOverridden = useStudioLayoutStore(state => state.uiScaleOverridden)
  const resetUiScale = useStudioLayoutStore(state => state.resetUiScale)
  const previewMaterial = useAppearanceStore(state => state.material)
  const previewCanvasWidth = useAppearanceStore(state => state.canvasWidth ?? 720)
  const setPreviewBackground = useAppearanceStore(state => state.setBackground)
  const setScopedBackground = useAppearanceStore(state => state.setScopedBackground)
  const setPreviewFollowState = useAppearanceStore(state => state.setFollowAI)
  const setMaterialParameter = useAppearanceStore(state => state.setMaterialParameter)
  const setPreviewMaterial = useAppearanceStore(state => state.setMaterial)
  const setPreviewCanvasWidth = useAppearanceStore(state => state.setCanvasWidth)
  const narrativeOverscan = useAppearanceStore(state => state.narrativeOverscan)
  const setNarrativeOverscan = useAppearanceStore(state => state.setNarrativeOverscan)
  const motionPreference = useMotionPreferenceStore(state => state.preference)
  const setMotionPreference = useMotionPreferenceStore(state => state.setPreference)
  const [computedAppearance, setComputedAppearance] = useState({ uiScale: props.uiScale, canvasWidth: previewCanvasWidth, blur: previewMaterial.blur, opacity: previewMaterial.opacity })
  useEffect(() => {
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
    return () => { cancelAnimationFrame(frame); document.removeEventListener('loom:theme-changed', refresh) }
  }, [category, explicitOverrides, previewMaterial, previewCanvasWidth, props.uiScale, uiScaleOverridden, props.customCss])
  const effectiveMaterial = {
    ...previewMaterial,
    blur: explicitOverrides.blur ? previewMaterial.blur : computedAppearance.blur,
    opacity: explicitOverrides.opacity ? previewMaterial.opacity : computedAppearance.opacity,
  }
  const backgrounds = props.backgrounds ?? []
  const categories: ReadonlyArray<{ id: SettingsCategory; label: string; icon: typeof Globe }> = [
    { id: 'general', label: props.t('settings.general'), icon: Globe },
    ...(shortcutsEnabled ? [{ id: 'shortcuts' as const, label: props.t('settings.shortcuts'), icon: Keyboard }] : []),
    { id: 'network', label: props.t('settings.network'), icon: Network },
    { id: 'appearance', label: props.t('settings.appearance'), icon: Palette },
    { id: 'about', label: props.t('settings.about'), icon: Info },
  ]

  useEffect(() => {
    setProxyMode(props.networkSettings.proxyMode)
    setProxyUrl(props.networkSettings.proxyUrl ?? '')
  }, [props.networkSettings.proxyMode, props.networkSettings.proxyUrl])

  async function saveNetworkSettings(event: FormEvent) {
    event.preventDefault()
    setNetworkError(undefined)
    try {
      await props.onUpdateNetworkSettings(resolveNetworkSettingsPayload(proxyMode, proxyUrl))
    } catch (error) {
      setNetworkError(error instanceof Error ? error.message : String(error))
    }
  }

  const defaultModelValue = props.defaultModel
    ? `${props.defaultModel.providerProfileId}:${props.defaultModel.modelId}`
    : ''
  const accountNameById = new Map((props.providerAccounts ?? []).map(account => [account.id, account.displayName]))

  return (
    <section className={styles.settingsPanel} data-loom-component="settings-panel">
      <MasterDetailWorkbench
        t={props.t}
        navigationScope="local"
        className={styles.workbench}
        defaultMasterWidth={200}
        masterMinWidth={160}
        backLabel={props.t('settings.back')}
        mobilePane={mobilePane}
        onMobilePaneChange={setMobilePane}
        master={(
          <nav aria-label={props.t('settings.categories')} className={styles.masterNav}>
            {categories.map(({ id, label, icon: Icon }) => (
              <button
                key={id}
                aria-current={category === id ? 'page' : undefined}
                className={styles.navItem}
                type="button"
                onClick={() => { setCategory(id); setMobilePane('detail') }}
              >
                <Icon aria-hidden="true" size={16} />
                <span>{label}</span>
              </button>
            ))}
          </nav>
        )}
      >
        <div className={styles.detailPane}>
          <header className={styles.detailHeader}>
            <h3>{categories.find(item => item.id === category)?.label}</h3>
          </header>
          {category === 'general' ? (
            <>
              <section className={styles.settingSection}>
                <label className={styles.settingRow}>
                  <span>{props.t('app.localeLabel')}</span>
                  <select value={props.locale} disabled={props.localePending} aria-busy={props.localePending} onChange={event => props.onChangeLocale(event.target.value as Locale)}>
                    {supportedLocales.map(locale => <option key={locale} value={locale}>{localeLabels[locale]}</option>)}
                  </select>
                </label>
                {props.onChangeDefaultModel ? (
                  <label className={styles.settingRow}>
                    <span className={styles.labelWithHelp}>
                      <span>{props.t('settings.defaultModel')}</span>
                      <HelpPopover label={props.t('settings.defaultModel')}>
                        {props.t('settings.defaultModelHelp')}
                      </HelpPopover>
                    </span>
                    <select
                      value={defaultModelValue}
                      disabled={props.busy}
                      onChange={event => {
                        const value = event.target.value
                        if (!value) {
                          void props.onChangeDefaultModel?.(null)
                          return
                        }
                        const matched = (props.modelProfiles ?? []).find(profile => profile.id === value)
                        if (matched) {
                          void props.onChangeDefaultModel?.({
                            providerProfileId: matched.providerAccountId,
                            modelId: matched.providerModelId,
                          })
                        }
                      }}
                    >
                      <option value="">{props.t('settings.defaultModelNone')}</option>
                      {(props.modelProfiles ?? []).map(profile => {
                        const accountName = accountNameById.get(profile.providerAccountId)
                        return (
                          <option key={profile.id} value={profile.id}>
                            {accountName ? `${accountName} · ${profile.displayName}` : profile.displayName}
                          </option>
                        )
                      })}
                    </select>
                  </label>
                ) : null}
                {!shortcutsEnabled ? (
                  <label className={styles.settingRow}>
                    <span className={styles.labelWithHelp}>
                      <span>{props.t('settings.sendShortcut')}</span>
                      <HelpPopover label={props.t('settings.sendShortcut')}>
                        {props.t('settings.sendShortcutHelp')}
                      </HelpPopover>
                    </span>
                    <select value={sendShortcut} onChange={event => setSendShortcut(event.target.value as SendShortcut)}>
                      <option value="enter">{props.t('settings.sendShortcutEnter')}</option>
                      <option value="mod-enter">{props.t('settings.sendShortcutModEnter')}</option>
                    </select>
                  </label>
                ) : null}
              </section>

              <section className={styles.settingSection}>
                <h4 className={styles.sectionTitle}>{props.t('settings.readingTypography')}</h4>
                <Slider
                  icon={<Type size={14} />}
                  label={props.t('settings.narrativeFontSize')}
                  min={13}
                  max={24}
                  step={1}
                  defaultValue={APPEARANCE_DEFAULTS.narrativeFontSize}
                  value={narrativeFontSize ?? 15}
                  formatValue={v => `${v}px`}
                  onValueChange={val => setNarrativeFontSize(val)}
                />
                <Slider
                  icon={<AlignJustify size={14} />}
                  label={props.t('settings.narrativeLineHeight')}
                  min={1.3}
                  max={2.2}
                  step={0.05}
                  defaultValue={APPEARANCE_DEFAULTS.narrativeLineHeight}
                  value={narrativeLineHeight ?? 1.75}
                  formatValue={v => v.toFixed(2)}
                  onValueChange={val => setNarrativeLineHeight(Number(val.toFixed(2)))}
                />
                {narrativeFontSize !== APPEARANCE_DEFAULTS.narrativeFontSize || narrativeLineHeight !== APPEARANCE_DEFAULTS.narrativeLineHeight ? (
                  <Button
                    type="button"
                    onClick={() => {
                      resetNarrativeTypography()
                    }}
                  >
                    {props.t('settings.themeRestoreParameter')}
                  </Button>
                ) : null}
              </section>

              {(props.backupSettingsApi || props.onCreateBackup || props.onOpenLogs || props.onRerunOnboarding) ? (
                <section className={styles.settingSection}>
                  <h4 className={styles.sectionTitle}>{props.t('settings.maintenance')}</h4>
                  {backupSettings && props.backupSettingsApi ? (
                    <>
                      <label className={styles.settingRow}>
                        <span className={styles.labelWithHelp}>
                          <span>每日自动冷备</span>
                          <HelpPopover label="每日自动冷备">
                            应用启动时自动备份 SQLite 数据库，每天最多生成一份，超过保留天数的旧自动备份会按天清理。
                          </HelpPopover>
                        </span>
                        <Checkbox
                          disabled={backupSaving}
                          checked={backupSettings.enabled}
                          onChange={event => {
                            const nextEnabled = event.currentTarget.checked
                            setBackupSaving(true)
                            void props.backupSettingsApi!.updateBackup({ enabled: nextEnabled })
                              .then(updated => {
                                setBackupSettings(updated)
                                notify.success(nextEnabled ? '已开启每日自动冷备' : '已关闭每日自动冷备')
                              })
                              .catch(error => notify.failure('保存备份策略失败', error))
                              .finally(() => setBackupSaving(false))
                          }}
                        />
                      </label>
                      <label className={styles.settingRow}>
                        <span>自动备份保留天数</span>
                        <input
                          type="number"
                          min={1}
                          max={365}
                          step={1}
                          disabled={backupSaving}
                          value={backupRetentionDraft}
                          onChange={event => setBackupRetentionDraft(event.currentTarget.value)}
                        />
                      </label>
                      <label className={styles.settingRow}>
                        <span>备份存放目录</span>
                        <input
                          type="text"
                          disabled={backupSaving}
                          placeholder={backupSettings.effectiveBackupDirectory}
                          value={backupDirDraft}
                          onChange={event => setBackupDirDraft(event.currentTarget.value)}
                        />
                      </label>
                      {(backupRetentionDraft !== String(backupSettings.retentionDays) || backupDirDraft.trim() !== (backupSettings.backupDirectory ?? '')) ? (
                        <Button
                          type="button"
                          disabled={backupSaving}
                          onClick={() => {
                            const parsedDays = Math.max(1, Math.min(365, Math.floor(Number(backupRetentionDraft) || backupSettings.retentionDays)))
                            const nextDir = backupDirDraft.trim()
                            setBackupSaving(true)
                            void props.backupSettingsApi!.updateBackup({
                              retentionDays: parsedDays,
                              backupDirectory: nextDir,
                            })
                              .then(updated => {
                                setBackupSettings(updated)
                                setBackupRetentionDraft(String(updated.retentionDays))
                                setBackupDirDraft(updated.backupDirectory ?? '')
                                notify.success('已保存自动冷备策略')
                              })
                              .catch(error => notify.failure('保存备份策略失败', error))
                              .finally(() => setBackupSaving(false))
                          }}
                        >
                          <Save aria-hidden="true" size={15} />
                          保存备份策略
                        </Button>
                      ) : null}
                    </>
                  ) : null}
                  <div className={styles.maintenanceActions}>
                    {props.onCreateBackup ? (
                      <Button
                        type="button"
                        disabled={backingUp}
                        onClick={() => {
                          setBackingUp(true)
                          void props.onCreateBackup!().finally(() => setBackingUp(false))
                        }}
                      >
                        <DatabaseBackup aria-hidden="true" size={15} />
                        {backingUp ? props.t('settings.backingUp') : props.t('settings.backupDatabase')}
                      </Button>
                    ) : null}
                    {props.onOpenLogs ? (
                      <Button type="button" onClick={props.onOpenLogs}>
                        <FileText aria-hidden="true" size={15} />
                        {props.t('settings.openLogsReport')}
                      </Button>
                    ) : null}
                    {props.onRerunOnboarding ? (
                      <Button type="button" onClick={props.onRerunOnboarding}>
                        <RotateCcw aria-hidden="true" size={15} />
                        {props.t('settings.rerunOnboarding')}
                      </Button>
                    ) : null}
                  </div>
                </section>
              ) : null}

              {props.developerBridgeSettingsApi && devBridgeSettings ? (
                <section className={styles.settingSection}>
                  <h4 className={styles.sectionTitle}>外部开发工具 / CLI 接入</h4>
                  <label className={styles.settingRow}>
                    <span className={styles.labelWithHelp}>
                      <span>允许本地 CLI / 外部开发工具接入</span>
                      <HelpPopover label="外部开发工具 / CLI 接入">
                        默认关闭。开启后，本地 authoring-cli 或 AI Agent 需携带下方令牌才能向当前 LoomStudio 导入角色卡或同步开发目标。导入卡中的脚本与扩展默认保持停用，正式角色卡受保护不会被静默覆盖。
                      </HelpPopover>
                    </span>
                    <Checkbox
                      disabled={devBridgeSaving}
                      checked={devBridgeSettings.enabled}
                      onChange={event => {
                        const nextEnabled = event.currentTarget.checked
                        setDevBridgeSaving(true)
                        void props.developerBridgeSettingsApi!.updateDeveloperBridge({ enabled: nextEnabled })
                          .then(updated => {
                            setDevBridgeSettings(updated)
                            notify.success(nextEnabled ? '已开启外部 CLI 接入' : '已关闭外部 CLI 接入')
                          })
                          .catch(error => notify.failure('更新外部 CLI 接入设置失败', error))
                          .finally(() => setDevBridgeSaving(false))
                      }}
                    />
                  </label>
                  {devBridgeSettings.enabled && devBridgeSettings.token ? (
                    <div className={styles.devBridgeTokenBox}>
                      <label className={styles.settingRow}>
                        <span>访问令牌（Bearer Token）</span>
                        <div className={styles.devBridgeTokenRow}>
                          <input
                            readOnly
                            type={showDevToken ? 'text' : 'password'}
                            value={devBridgeSettings.token}
                            aria-label="开发者桥接访问令牌"
                          />
                          <Button
                            type="button"
                            onClick={() => setShowDevToken(prev => !prev)}
                          >
                            {showDevToken ? <EyeOff aria-hidden="true" size={14} /> : <Eye aria-hidden="true" size={14} />}
                            {showDevToken ? '隐藏' : '显示'}
                          </Button>
                          <Button
                            type="button"
                            onClick={() => {
                              void navigator.clipboard.writeText(devBridgeSettings.token!)
                                .then(() => notify.success('已复制访问令牌'))
                                .catch(error => notify.failure('复制令牌失败', error))
                            }}
                          >
                            <Copy aria-hidden="true" size={14} />
                            复制令牌
                          </Button>
                          <Button
                            type="button"
                            disabled={devBridgeSaving}
                            onClick={() => {
                              setDevBridgeSaving(true)
                              void props.developerBridgeSettingsApi!.updateDeveloperBridge({ regenerateToken: true })
                                .then(updated => {
                                  setDevBridgeSettings(updated)
                                  notify.success('已重新生成访问令牌，旧令牌立即失效')
                                })
                                .catch(error => notify.failure('重新生成令牌失败', error))
                                .finally(() => setDevBridgeSaving(false))
                            }}
                          >
                            <RefreshCw aria-hidden="true" size={14} />
                            重新生成
                          </Button>
                        </div>
                      </label>
                      <div className={styles.devBridgeHint}>
                        <code>export LOOM_DEV_TOKEN=&quot;{showDevToken ? devBridgeSettings.token : '••••••••••••'}&quot;</code>
                        <Button
                          type="button"
                          onClick={() => {
                            void navigator.clipboard.writeText(`export LOOM_DEV_TOKEN="${devBridgeSettings.token!}"`)
                              .then(() => notify.success('已复制环境变量命令'))
                              .catch(error => notify.failure('复制命令失败', error))
                          }}
                        >
                          <Terminal aria-hidden="true" size={14} />
                          复制环境变量命令
                        </Button>
                      </div>
                    </div>
                  ) : null}
                </section>
              ) : null}

              <section className={styles.settingSection}>
                <h4 className={styles.sectionTitle}>创作者与调试</h4>
                <label className={styles.settingRow}>
                  <span className={styles.labelWithHelp}>
                    <span>启用创作者调试工具</span>
                    <HelpPopover label="创作者调试工具">
                      开启后，在侧边栏高级工具与输入框快捷操作中显示「调试预览」入口，用于查看提示词编排、宏展开来源、未命中世界书原因、试跑覆写与环境快照。关闭时零运行开销。
                    </HelpPopover>
                  </span>
                  <Checkbox
                    checked={creatorDebugToolsEnabled}
                    onChange={event => setCreatorDebugToolsEnabled(event.currentTarget.checked)}
                  />
                </label>
              </section>

              <details className={styles.advancedDetails}>
                <summary>{props.t('settings.advanced')}</summary>
                <div className={styles.advancedBody}>
                  <section className={styles.settingSection}>
                    <label className={styles.settingRow}>
                      <span className={styles.labelWithHelp}>
                        <span>{props.t('settings.focusComposerOnStartup')}</span>
                        <HelpPopover label={props.t('settings.focusComposerOnStartup')}>
                          {props.t('settings.focusComposerOnStartupHelp')}
                        </HelpPopover>
                      </span>
                      <Checkbox checked={focusComposerOnStartup} onChange={event => setFocusComposerOnStartup(event.currentTarget.checked)} />
                    </label>
                  </section>
                  <section className={styles.settingSection}>
                    <label className={styles.settingRow}>
                      <span className={styles.labelWithHelp}>
                        <span>{props.t('tokens.displayMultiplier')}</span>
                        <HelpPopover label={props.t('tokens.displayMultiplier')}>
                          {props.t('tokens.displayMultiplierHelp')}
                        </HelpPopover>
                      </span>
                      <input aria-label={props.t('tokens.displayMultiplier')} type="number" min="0.01" step="0.05"
                        value={tokenMultiplier} onChange={event => {
                          const value = event.currentTarget.valueAsNumber
                          if (Number.isFinite(value) && value > 0) setTokenMultiplier(value)
                        }} />
                    </label>
                  </section>
                </div>
              </details>
            </>
          ) : category === 'shortcuts' && shortcutsEnabled ? (
            <Suspense fallback={null}>
              <LazyShortcutsSettingsView t={props.t} />
            </Suspense>
          ) : category === 'network' ? (
            <form className={styles.settingSection} onSubmit={event => { void saveNetworkSettings(event) }}>
              <label className={styles.settingRow}>
                <span>{props.t('settings.proxyMode')}</span>
                <select disabled={props.busy} value={proxyMode}
                  onChange={event => setProxyMode(event.target.value as NetworkSettings['proxyMode'])}>
                  <option value="system">{props.t('settings.proxyModeSystem')}</option>
                  <option value="direct">{props.t('settings.proxyModeDirect')}</option>
                  <option value="manual">{props.t('settings.proxyModeManual')}</option>
                </select>
              </label>
              {proxyMode === 'manual' ? (
                <label className={styles.settingRow}>
                  <span>{props.t('settings.proxyUrl')}</span>
                  <input disabled={props.busy} required placeholder="http://127.0.0.1:7890"
                    value={proxyUrl} onChange={event => setProxyUrl(event.target.value)} />
                </label>
              ) : null}
              {networkError ? <p role="alert">{networkError}</p> : null}
              <p className={styles.networkStatus}>
                {props.networkSettings.systemProxyDetected ? props.t('settings.systemProxyDetected') : props.t('settings.systemProxyNotDetected')}
              </p>
              <Button disabled={props.busy || (proxyMode === 'manual' && !proxyUrl.trim())} type="submit">
                <Save aria-hidden="true" size={16} />{props.t('settings.saveNetwork')}
              </Button>
            </form>
          ) : category === 'appearance' ? (
            <BackgroundMaterialsView
              previewBackgroundId={props.previewBackgroundId}
              library={props.backgroundLibrary}
              t={props.t}
              backgrounds={backgrounds}
              followState={previewFollowState}
              material={effectiveMaterial}
              selectedId={previewBackgroundId}
              general={(
                <div className={styles.generalSettings}>
                  {props.themeController ? <ThemeSettings controller={props.themeController} t={props.t} /> : null}
                  <section className={styles.settingSection}>
                    <Slider
                      icon={<ZoomIn size={14} />}
                      label={props.t('settings.uiScale')}
                      min={80}
                      max={125}
                      step={5}
                      defaultValue={100}
                      value={uiScaleOverridden ? props.uiScale : computedAppearance.uiScale}
                      formatValue={v => `${v}%`}
                      onValueChange={val => props.onChangeUiScale(val)}
                    />
                    <Button type="button" disabled={!uiScaleOverridden} onClick={resetUiScale}>{props.t('settings.themeRestoreParameter')}</Button>
                  </section>
                  <section className={styles.settingSection}>
                    <div className={styles.labelWithHelp}>
                      <span className={styles.sectionTitle}>{props.t('settings.canvasWidth')}</span>
                      <HelpPopover label={props.t('settings.canvasWidth')}>
                        {props.t('settings.canvasWidthDesc')}
                      </HelpPopover>
                    </div>
                    <Slider
                      icon={<Columns3 size={14} />}
                      label={props.t('settings.canvasWidth')}
                      min={540}
                      max={1120}
                      step={20}
                      defaultValue={APPEARANCE_DEFAULTS.canvasWidth}
                      value={explicitOverrides.canvasWidth ? previewCanvasWidth : computedAppearance.canvasWidth}
                      formatValue={v => `${v}px`}
                      onValueChange={val => setPreviewCanvasWidth(val)}
                    />
                    <Button type="button" disabled={!explicitOverrides.canvasWidth} onClick={resetCanvasWidth}>{props.t('settings.themeRestoreParameter')}</Button>
                  </section>
                  <section className={styles.settingSection}>
                    <label className={styles.settingRow}>
                      <span className={styles.labelWithHelp}>
                        <span>{props.t('settings.motion')}</span>
                        <HelpPopover label={props.t('settings.motion')}>
                          {props.t('settings.motionDesc')}
                        </HelpPopover>
                      </span>
                      <select value={motionPreference} onChange={event => setMotionPreference(event.target.value as MotionPreference)}>
                        <option value="system">{props.t('settings.motionSystem')}</option>
                        <option value="full">{props.t('settings.motionFull')}</option>
                        <option value="reduce">{props.t('settings.motionReduce')}</option>
                      </select>
                    </label>
                  </section>
                  <section className={styles.settingSection}>
                    <Button type="button" onClick={resetMaterial}>{props.t('settings.themeRestoreParameter')} · {props.t('appearance.surfaceMode')}</Button>
                  </section>
                  <details className={styles.advancedDetails}>
                    <summary>{props.t('settings.advanced')}</summary>
                    <div className={styles.advancedBody}>
                      <section className={styles.settingSection}>
                        <div className={styles.labelWithHelp}>
                          <span className={styles.sectionTitle}>{props.t('settings.narrativeOverscan')}</span>
                          <HelpPopover label={props.t('settings.narrativeOverscan')}>
                            {props.t('settings.narrativeOverscanHelp')}
                          </HelpPopover>
                        </div>
                        <Slider
                          icon={<Layers size={14} />}
                          label={props.t('settings.narrativeOverscan')}
                          min={0}
                          max={50}
                          step={1}
                          defaultValue={5}
                          value={narrativeOverscan}
                          formatValue={v => `${v}`}
                          onValueChange={val => setNarrativeOverscan(val)}
                        />
                      </section>
                      <section className={styles.settingSection}>
                        <label className={styles.settingRow}>
                          <span>{props.t('settings.customCss')}</span>
                          <textarea className={styles.customCssTextarea} placeholder={props.t('settings.customCssPlaceholder')}
                            spellCheck={false} value={props.customCss} onChange={event => props.onChangeCustomCss(event.target.value)} />
                        </label>
                      </section>
                    </div>
                  </details>
                </div>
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
          ) : (
            <section className={styles.settingSection}>
              <div className={styles.aboutBrand}>
                <img src={studioLogoUrl} alt="" width={64} height={64} />
                <div><h4>Loom Studio</h4><span>v{STUDIO_VERSION}</span></div>
              </div>
              <AboutLinks locale={props.locale} t={props.t} />
            </section>
          )}
        </div>
      </MasterDetailWorkbench>
    </section>
  )
}

declare const __LOOM_STUDIO_VERSION__: string

const STUDIO_VERSION = typeof __LOOM_STUDIO_VERSION__ === 'string' ? __LOOM_STUDIO_VERSION__ : '0.0.0-developer-preview'
