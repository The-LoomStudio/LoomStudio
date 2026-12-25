import { useCommandHandler, useShortcutScope } from '../../shared/shortcuts/index.js'
import type { StudioPanelId } from '../../shared/studio-shell/studio-layout-store.js'

type UseStudioShortcutsOptions = {
  mobileDrawerOpen: boolean
  closeMobileDrawer(): void
  activePanel: StudioPanelId | null
  assetMetadataOpen: boolean
  busy: boolean
  canRedo: boolean
  canUndo: boolean
  dockOpen: boolean
  isImmersive: boolean
  closeDock(): void
  closePanel(): void
  onRedo(): void
  onUndo(): void
  onToggleWorkspace(): void
  onToggleAgentPanel(): void
  onOpenPanel(panel: StudioPanelId): void
  onOpenDashboard(): void
  onHistoryBack(): void
  onHistoryForward(): void
  setAssetMetadataOpen(open: boolean): void
  togglePanelWindowMode(): void
}

export function useStudioShortcuts(options: UseStudioShortcutsOptions) {
  const {
    mobileDrawerOpen,
    closeMobileDrawer,
    activePanel,
    assetMetadataOpen,
    busy,
    canRedo,
    canUndo,
    closeDock,
    closePanel,
    dockOpen,
    isImmersive,
    onRedo,
    onUndo,
    onToggleWorkspace,
    onToggleAgentPanel,
    onOpenPanel,
    onOpenDashboard,
    onHistoryBack,
    onHistoryForward,
    setAssetMetadataOpen,
    togglePanelWindowMode,
  } = options

  useShortcutScope('panel', activePanel !== null)

  useCommandHandler('ui.dismiss', () => {
    if (mobileDrawerOpen) {
      closeMobileDrawer()
      return true
    }
    if (assetMetadataOpen && (activePanel === 'resource' || activePanel === 'preset' || activePanel === 'agent')) {
      setAssetMetadataOpen(false)
      return true
    }
    if (activePanel !== null && isImmersive) {
      togglePanelWindowMode()
      return true
    }
    if (activePanel !== null || dockOpen) {
      if (activePanel !== null) closePanel()
      else closeDock()
      return true
    }
    return false
  }, { priority: 10 })

  useCommandHandler('edit.undo', () => {
    if (busy || !canUndo) return false
    onUndo()
    return true
  })

  useCommandHandler('edit.redo', () => {
    if (busy || !canRedo) return false
    onRedo()
    return true
  })

  useCommandHandler('workspace.toggleSidebar', () => {
    onToggleWorkspace()
    return true
  })

  useCommandHandler('workspace.toggleAgentPanel', () => {
    onToggleAgentPanel()
    return true
  })

  useCommandHandler('workspace.openSettings', () => {
    onOpenPanel('settings')
    return true
  })

  useCommandHandler('workspace.goBack', () => {
    if (activePanel === null) return false
    onHistoryBack()
    return true
  })

  useCommandHandler('workspace.goForward', () => {
    if (activePanel === null) return false
    onHistoryForward()
    return true
  })

  useCommandHandler('workspace.toggleImmersive', () => {
    if (activePanel === null) return false
    togglePanelWindowMode()
    return true
  })

  useCommandHandler('panel.openResources', () => {
    onOpenPanel('resource')
    return true
  })

  useCommandHandler('panel.openPresets', () => {
    onOpenPanel('agent')
    return true
  })

  useCommandHandler('panel.openMemory', () => {
    onOpenPanel('memory')
    return true
  })

  useCommandHandler('panel.openInspector', () => {
    onOpenPanel('inspector')
    return true
  })

  useCommandHandler('panel.openDashboard', () => {
    onOpenDashboard()
    return true
  })
}
