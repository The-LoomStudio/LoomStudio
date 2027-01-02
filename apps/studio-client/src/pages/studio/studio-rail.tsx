import type { ReactNode } from 'react'
import { useWorkbenchView } from '../../shared/studio-shell/use-workbench-view.js'
import { ChartNoAxesCombined, ChevronRight } from 'lucide-react'
import type { Translator } from '../../shared/i18n/index.js'
import type { StudioPanelId } from '../../shared/studio-shell/studio-layout-store.js'
import { useProviderConnectionStatus } from '../../shared/notifications/provider-connection-store.js'
import { useDeveloperPreferencesStore } from '../../shared/studio-shell/developer-preferences-store.js'
import { STUDIO_PANEL_PRESENTATION } from '../../shared/studio-shell/studio-panel-presentation.js'
import styles from './studio-page.module.scss'

const ADVANCED_RAIL_PANELS: ReadonlySet<StudioPanelId> = new Set([
  'state',
  'macro',
  'text-transform',
  'extensions',
  'inspector',
  'logs',
])

type StudioRailProps = {
  compact: boolean
  activePanel: StudioPanelId | null
  modelConfigured?: boolean
  recentSessions?: ReactNode
  t: Translator
  onOpenDashboard(): void
  preloadPanel?(panel: StudioPanelId): void
  togglePanel(panel: StudioPanelId): void
}

type RailTabProps = {
  activePanel: StudioPanelId | null
  label?: string
  title?: string
  panel: StudioPanelId
  status?: 'configured' | 'incomplete' | 'unknown'
  t: Translator
  preloadPanel?(panel: StudioPanelId): void
  togglePanel(panel: StudioPanelId): void
}

export function StudioRail(props: StudioRailProps) {
  const [recentView, setRecentView] = useWorkbenchView('rail.history', 'collapsed', ['collapsed', 'expanded'] as const)
  const [advancedView, setAdvancedView] = useWorkbenchView('rail.advanced', 'collapsed', ['collapsed', 'expanded'] as const)
  const recentOpen = recentView === 'expanded'
  const isAdvancedActive = props.activePanel !== null && ADVANCED_RAIL_PANELS.has(props.activePanel)
  const advancedOpen = advancedView === 'expanded' || isAdvancedActive
  const creatorDebugToolsEnabled = useDeveloperPreferencesStore(state => state.creatorDebugToolsEnabled)
  const hasConnectionError = useProviderConnectionStatus(state => state.hasError)
  const connectionError = useProviderConnectionStatus(state => state.lastError)
  const modelStatus = hasConnectionError
    ? 'incomplete'
    : props.modelConfigured === undefined
      ? 'unknown'
      : props.modelConfigured ? 'configured' : 'incomplete'
  const baseModelLabel = props.t(props.modelConfigured === false ? 'rail.modelIncomplete' : 'rail.model')
  const modelTitle = hasConnectionError && connectionError ? `${baseModelLabel} · ${connectionError}` : baseModelLabel
  const advancedLabel = props.t('rail.groupAdvanced')

  return (
    <nav className={styles.studioRail} aria-label={props.t('rail.label')} data-loom-component="utility-rail">
      <div className={styles.railTopSection}>
        <div className={styles.railGroup}>
          <div className={styles.railGroupLabel}>{props.t('rail.groupConfig')}</div>
          <RailTab activePanel={props.activePanel} label={baseModelLabel} title={modelTitle} panel="model" preloadPanel={props.preloadPanel} status={modelStatus} t={props.t} togglePanel={props.togglePanel} />
          <RailTab activePanel={props.activePanel} panel="agent" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
        </div>

        <div className={styles.railGroup}>
          <div className={styles.railGroupLabel}>{props.t('rail.groupEdit')}</div>
          <RailTab activePanel={props.activePanel} panel="user" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
          <RailTab activePanel={props.activePanel} panel="resource" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
          <RailTab activePanel={props.activePanel} panel="memory" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
        </div>

        <div className={styles.railGroup}>
          <div className={styles.railGroupLabel}>{props.t('rail.groupPlay')}</div>
          <RailTab activePanel={props.activePanel} panel="play" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
          <div className={styles.railPlayRow}>
            <RailTab activePanel={props.activePanel} panel="recent" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
            {props.recentSessions && !props.compact ? (
              <button className={styles.railPlayToggle} type="button" aria-expanded={recentOpen} aria-label={props.t('recentCharacters.title')} onClick={() => setRecentView(value => value === 'expanded' ? 'collapsed' : 'expanded')}>
                <ChevronRight className={styles.railDisclosureChevron} data-open={recentOpen || undefined} aria-hidden="true" />
              </button>
            ) : null}
          </div>
          {props.recentSessions ? (
            <div
              className={styles.railRecentDisclosure}
              data-open={recentOpen && !props.compact}
              inert={!recentOpen || props.compact}
            >
              <div>{props.recentSessions}</div>
            </div>
          ) : null}
        </div>

        <div className={styles.railDivider} aria-hidden="true" />

        <div className={styles.railGroup}>
          <button
            className={styles.railGroupToggle}
            type="button"
            aria-expanded={advancedOpen}
            aria-label={advancedLabel}
            title={advancedLabel}
            data-active={isAdvancedActive || undefined}
            onClick={() => setAdvancedView(value => value === 'expanded' ? 'collapsed' : 'expanded')}
          >
            <span className={styles.railGroupToggleText}>{advancedLabel}</span>
            <span className={styles.railGroupToggleIcon} aria-hidden="true">
              <ChevronRight className={styles.railDisclosureChevron} data-open={advancedOpen || undefined} />
            </span>
          </button>
          <div
            className={styles.railAdvancedDisclosure}
            data-expanded={advancedOpen}
            inert={!advancedOpen}
          >
            <div className={styles.railAdvancedList}>
              <RailTab activePanel={props.activePanel} panel="state" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
              <RailTab activePanel={props.activePanel} panel="macro" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
              <RailTab activePanel={props.activePanel} panel="text-transform" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
              <RailTab activePanel={props.activePanel} panel="extensions" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
              {(creatorDebugToolsEnabled || props.activePanel === 'inspector') ? (
                <RailTab activePanel={props.activePanel} panel="inspector" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
              ) : null}
              <RailTab activePanel={props.activePanel} panel="logs" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
              <button
                className={styles.railTab}
                type="button"
                aria-haspopup="dialog"
                title={props.t('dashboard.open')}
                onClick={props.onOpenDashboard}
              >
                <ChartNoAxesCombined aria-hidden="true" />
                <span className={styles.railLabel}>{props.t('dashboard.open')}</span>
              </button>
            </div>
          </div>
        </div>
      </div>
      <div className={styles.railBottomSection}>
        <RailTab activePanel={props.activePanel} panel="settings" preloadPanel={props.preloadPanel} t={props.t} togglePanel={props.togglePanel} />
      </div>
    </nav>
  )
}

function RailTab(props: RailTabProps) {
  const active = props.activePanel === props.panel
  const incomplete = props.status === 'incomplete'
  const presentation = STUDIO_PANEL_PRESENTATION[props.panel]
  const label = props.label ?? props.t(presentation.labelKey)
  const Icon = presentation.Icon

  return (
    <button
      aria-label={label}
      aria-controls={`studio-${props.panel}-panel`}
      aria-expanded={active}
      className={[
        styles.railTab,
        active ? styles.railTabActive : '',
        incomplete ? styles.railTabIncomplete : '',
      ].filter(Boolean).join(' ')}
      data-status={props.status}
      title={props.title ?? label}
      type="button"
      onFocus={() => props.preloadPanel?.(props.panel)}
      onMouseEnter={() => props.preloadPanel?.(props.panel)}
      onPointerDown={() => props.preloadPanel?.(props.panel)}
      onClick={() => props.togglePanel(props.panel)}
    >
      <Icon aria-hidden="true" />
      <span className={styles.railLabel}>{label}</span>
    </button>
  )
}
