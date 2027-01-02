import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import {
  ArrowLeft,
  Braces,
  ChevronDown,
  ChevronUp,
  Copy,
  ExternalLink,
  FileJson2,
  Search,
  Wrench,
  X,
} from 'lucide-react'
import { IconButton, Tabs } from '@loom-studio/ui'
import type { ChatMessage, MacroInspection, MacroSelectionMap, VariableRenderSpan } from '@loom-studio/shared'
import { computePrefixStability, type RequestTokenEstimate } from '@loom-studio/ai-gateway/contracts'
import type { AgentPreset, ProviderAccount } from '../../entities/index.js'
import type { ObservationBuild, ObservationEntry } from '../../entities/observation.js'
import type { StudioApi } from '../../shared/api/studio-api.js'
import { formatNumber, type Translator } from '../../shared/i18n/index.js'
import { MasterDetailWorkbench } from '../../shared/ui/master-detail-workbench/master-detail-workbench.js'
import { notify } from '../../shared/notifications/index.js'
import {
  canRenderPanelHeaderContribution,
  useStudioWindowHeader,
} from '../../shared/studio-shell/studio-window-header-context.js'
import {
  formatVariableValue,
  projectDebugPreview,
  type DebugMissedLoreItem,
  type DebugPromptNode,
  type DebugToolNode,
} from '../../features/debug-inspector/model/project-prompt-tree.js'
import { diffDebugPreview } from '../../features/debug-inspector/model/diff-preview.js'
import { parsePatchExpressions, useDebugPreview } from '../../features/debug-inspector/model/use-debug-preview.js'
import { useEnvironmentSnapshot } from '../../features/debug-inspector/model/use-environment-snapshot.js'
import { useStreamSearch } from '../../features/debug-inspector/model/use-stream-search.js'
import { DebugHeaderControls, type DebugSessionOption, type OpenPopoverKind } from './debug-header-controls.js'
import { DebugQuickJump, type DebugJumpTarget } from './debug-quick-jump.js'
import { DebugStreamView, type MacroOccurrenceMatch } from './debug-stream-view.js'
import { DebugEnvironmentView } from './debug-environment-view.js'
import { DebugNodeDetail, type DebugNodeSelection } from './debug-node-detail.js'
import { DebugPromptTree } from './debug-prompt-tree.js'
import { useCommandHandler, useShortcutHintText, useShortcutScope } from '../../shared/shortcuts/index.js'
import styles from './inspector-panel.module.scss'

type InspectorTab = 'preview' | 'environment'

type DetailSelection = DebugNodeSelection

export type InspectorPanelProps = {
  api?: StudioApi
  endpoint?: string
  active?: boolean
  headerMainHost?: HTMLElement | null
  headerActionsHost?: HTMLElement | null
  runId?: string
  agentSessionId?: string
  sessions?: DebugSessionOption[]
  timelineId?: string
  timelineTitle?: string
  branchId?: string
  branchLabel?: string
  activePresetId?: string
  presets?: AgentPreset[]
  providers?: ProviderAccount[]
  currentInput?: string
  macroSelections?: MacroSelectionMap
  tokenEstimate?: RequestTokenEstimate
  promptMessages?: ChatMessage[] | null
  macroInspection?: MacroInspection | null
  buildId?: string
  loadBuild?(buildId: string): Promise<ObservationEntry | null>
  onOpenMacroPanel?(): void
  onOpenStatePanel?(path?: string): void
  onOpenLogs?(): void
  onOpenResource?(resourceId: string, nodeId?: string): void
  t: Translator
}

export function InspectorPanel(props: InspectorPanelProps) {
  const isActive = props.active ?? true
  const windowHeader = useStudioWindowHeader()
  const [tab, setTab] = useState<InspectorTab>('preview')
  const [mobilePane, setMobilePane] = useState<'master' | 'detail'>('master')
  const [selection, setSelection] = useState<DetailSelection>({ kind: 'stream' })
  const [openPopover, setOpenPopover] = useState<OpenPopoverKind>(null)

  useEffect(() => {
    if (!openPopover) return
    const handlePopoverOutsideClick = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null
      if (!target) return
      if (target.closest('[data-debug-popover="true"]')) return
      setOpenPopover(null)
    }
    document.addEventListener('pointerdown', handlePopoverOutsideClick)
    return () => document.removeEventListener('pointerdown', handlePopoverOutsideClick)
  }, [openPopover])
  const [quickJumpOpen, setQuickJumpOpen] = useState(false)
  const [focusedMacroName, setFocusedMacroName] = useState<string>()
  const [inspectedSpan, setInspectedSpan] = useState<VariableRenderSpan | null>(null)
  const [macroMatchIndex, setMacroMatchIndex] = useState(0)
  const [focusedEnvPath, setFocusedEnvPath] = useState<string>()
  const [viewMode, setViewMode] = useState<'full' | 'skeleton'>('full')
  const [showAnnotations, setShowAnnotations] = useState(true)
  const [highlightMacros, setHighlightMacros] = useState(true)
  const [onlySearchMatches, setOnlySearchMatches] = useState(false)
  const [showDiff, setShowDiff] = useState(true)
  const [onlyChanged, setOnlyChanged] = useState(false)
  const [impactDrawerOpen, setImpactDrawerOpen] = useState(false)
  const [payloadDrawerOpen, setPayloadDrawerOpen] = useState(false)
  const [patchDraft, setPatchDraft] = useState('')
  const [selectedSessionIdOverride, setSelectedSessionIdOverride] = useState<string | undefined>(undefined)
  const searchInputRef = useRef<HTMLInputElement>(null)

  const effectiveSessionId = useMemo(() => {
    if (selectedSessionIdOverride && props.sessions?.some(s => s.id === selectedSessionIdOverride)) {
      return selectedSessionIdOverride
    }
    return props.agentSessionId ?? props.sessions?.[0]?.id
  }, [selectedSessionIdOverride, props.sessions, props.agentSessionId])

  const activeSessionOption = useMemo(
    () => props.sessions?.find(s => s.id === effectiveSessionId),
    [props.sessions, effectiveSessionId],
  )
  const isAgentSessionPreview = activeSessionOption?.kind === 'agent'

  const debugPreview = useDebugPreview({
    api: props.api,
    active: isActive,
    agentSessionId: effectiveSessionId,
    timelineId: isAgentSessionPreview ? undefined : props.timelineId,
    branchId: isAgentSessionPreview ? undefined : props.branchId,
    currentInput: props.currentInput,
    macroSelections: props.macroSelections,
    buildId: props.buildId,
    loadBuild: props.loadBuild,
  })

  const effectivePresetId = debugPreview.preview?.effectivePreset?.id
    ?? debugPreview.presetIdOverride
    ?? props.activePresetId

  const envSnapshot = useEnvironmentSnapshot({
    api: props.api,
    active: isActive && tab === 'environment',
    timelineId: isAgentSessionPreview ? undefined : props.timelineId,
    branchId: isAgentSessionPreview ? undefined : props.branchId,
    agentSessionId: effectiveSessionId,
    presetId: effectivePresetId,
  })

  const effectiveBuild: ObservationBuild | undefined = debugPreview.preview?.debugObservation
    ?? debugPreview.historicalEntry?.build
  const effectiveMessages = debugPreview.preview?.messages
    ?? effectiveBuild?.messages
    ?? props.promptMessages
    ?? []
  const effectiveEstimate = debugPreview.preview?.tokenEstimate ?? props.tokenEstimate
  const effectiveTools = debugPreview.preview?.toolExposures ?? []
  const effectiveMacroInspection = debugPreview.preview?.macroInspection
    ?? effectiveBuild?.macroInspection
    ?? props.macroInspection

  const effectivePromptBuildDiagnostics = debugPreview.preview?.promptBuildTrace?.diagnostics

  const projection = useMemo(() => projectDebugPreview({
    build: effectiveBuild,
    messages: effectiveMessages,
    tokenEstimate: effectiveEstimate,
    toolExposures: effectiveTools,
    macroInspection: effectiveMacroInspection,
    promptBuildDiagnostics: effectivePromptBuildDiagnostics,
    activePresetId: effectivePresetId,
  }), [effectiveBuild, effectiveMessages, effectiveEstimate, effectiveTools, effectiveMacroInspection, effectivePromptBuildDiagnostics, effectivePresetId])

  const previewScopeKey = `${effectiveSessionId ?? ''}::${effectivePresetId ?? ''}`
  const lastMessagesSnapshotRef = useRef<{ key: string; messages: ChatMessage[] } | null>(null)
  const [previousScopeMessages, setPreviousScopeMessages] = useState<ChatMessage[] | null>(null)

  useEffect(() => {
    const prev = lastMessagesSnapshotRef.current
    if (!prev || prev.key !== previewScopeKey) {
      setPreviousScopeMessages(null)
    } else if (prev.messages !== effectiveMessages) {
      setPreviousScopeMessages(prev.messages)
    }
    lastMessagesSnapshotRef.current = { key: previewScopeKey, messages: effectiveMessages }
  }, [previewScopeKey, effectiveMessages])

  const prefixStability = useMemo(() => {
    const compareBase = debugPreview.hasStateOverrides && debugPreview.baselinePreview?.messages
      ? debugPreview.baselinePreview.messages
      : previousScopeMessages
    if (!compareBase || compareBase.length === 0 || effectiveMessages.length === 0) return null
    return computePrefixStability(compareBase, effectiveMessages)
  }, [debugPreview.hasStateOverrides, debugPreview.baselinePreview?.messages, previousScopeMessages, effectiveMessages])

  const activeModelSelection = debugPreview.preview?.effectivePreset?.model
  const activeProviderAccount = useMemo(
    () => (activeModelSelection ? props.providers?.find(p => p.id === activeModelSelection.providerProfileId) : undefined),
    [activeModelSelection, props.providers],
  )
  const activeModelConfig = activeModelSelection && activeProviderAccount
    ? activeProviderAccount.modelConfigs?.[activeModelSelection.modelId]
    : undefined

  const streamSearch = useStreamSearch(projection.streamMessages)

  // Compute all occurrences of the currently inspected macro for sticky prev/next navigation
  const activeMacroName = focusedMacroName
    ?? (inspectedSpan ? (inspectedSpan.resolvedPath || inspectedSpan.requestedPath) : undefined)

  const macroMatches = useMemo<MacroOccurrenceMatch[]>(() => {
    if (!activeMacroName) return []
    const totalChars = Math.max(
      1,
      projection.streamMessages.reduce((sum, m) => sum + m.text.length + 1, 0),
    )
    const list: MacroOccurrenceMatch[] = []
    let offset = 0
    for (const msg of projection.streamMessages) {
      for (let i = 0; i < msg.spans.length; i += 1) {
        const span = msg.spans[i]!
        if (span.resolvedPath === activeMacroName || span.requestedPath === activeMacroName) {
          list.push({
            id: `macro:${msg.index}:${i}`,
            messageIndex: msg.index,
            spanIndex: i,
            span,
            trackPosition: Math.min(0.99, (offset + Math.max(0, span.start)) / totalChars),
          })
        }
      }
      offset += msg.text.length + 1
    }
    return list
  }, [activeMacroName, projection.streamMessages])

  const safeMacroIndex = macroMatches.length > 0
    ? ((macroMatchIndex % macroMatches.length) + macroMatches.length) % macroMatches.length
    : 0
  const activeMacroMatch = macroMatches[safeMacroIndex]
  const activeMacroSpan = activeMacroMatch?.span ?? inspectedSpan
  const activeMacroRef = activeMacroName
    ? projection.macroRefs.find(m => m.name === activeMacroName || m.path === activeMacroName)
    : undefined

  const handleInspectSpan = useCallback((span: VariableRenderSpan | null, messageIndex?: number, spanIndex?: number) => {
    if (!span) {
      setInspectedSpan(null)
      setFocusedMacroName(undefined)
      setMacroMatchIndex(0)
      return
    }
    const name = span.resolvedPath || span.requestedPath
    setInspectedSpan(span)
    setFocusedMacroName(name)
    if (messageIndex !== undefined && spanIndex !== undefined) {
      const targetId = `macro:${messageIndex}:${spanIndex}`
      let idx = 0
      for (const msg of projection.streamMessages) {
        for (let i = 0; i < msg.spans.length; i += 1) {
          const s = msg.spans[i]!
          if (s.resolvedPath === name || s.requestedPath === name) {
            if (`macro:${msg.index}:${i}` === targetId) {
              setMacroMatchIndex(idx)
              return
            }
            idx += 1
          }
        }
      }
    }
    setMacroMatchIndex(0)
  }, [projection.streamMessages])

  const clearMacroFocus = useCallback(() => {
    setInspectedSpan(null)
    setFocusedMacroName(undefined)
    setMacroMatchIndex(0)
  }, [])

  const prevMacroMatch = useCallback(() => {
    if (macroMatches.length === 0) return
    setMacroMatchIndex(prev => (prev - 1 + macroMatches.length) % macroMatches.length)
  }, [macroMatches.length])

  const nextMacroMatch = useCallback(() => {
    if (macroMatches.length === 0) return
    setMacroMatchIndex(prev => (prev + 1) % macroMatches.length)
  }, [macroMatches.length])

  // Reset diff toggles if state overrides are cleared
  useEffect(() => {
    if (!debugPreview.hasStateOverrides) {
      if (onlyChanged) setOnlyChanged(false)
      if (impactDrawerOpen) setImpactDrawerOpen(false)
    }
  }, [debugPreview.hasStateOverrides, onlyChanged, impactDrawerOpen])

  // Semantic diff against baseline (only active for state-patch what-if overrides, never on plain preset switch)
  const baselineProjection = useMemo(() => {
    if (!debugPreview.hasStateOverrides || !debugPreview.baselinePreview) return null
    const base = debugPreview.baselinePreview
    return projectDebugPreview({
      build: base.debugObservation,
      messages: base.messages ?? base.debugObservation?.messages ?? [],
      tokenEstimate: base.tokenEstimate,
      toolExposures: base.toolExposures ?? [],
      macroInspection: base.macroInspection ?? base.debugObservation?.macroInspection,
      promptBuildDiagnostics: base.promptBuildTrace?.diagnostics,
      activePresetId: base.effectivePreset?.id ?? effectivePresetId,
    })
  }, [debugPreview.hasStateOverrides, debugPreview.baselinePreview, effectivePresetId])

  const previewDiff = useMemo(
    () => diffDebugPreview(baselineProjection, projection),
    [baselineProjection, projection],
  )

  const quickJumpShortcutText = useShortcutHintText('inspector.quickJump')
  const findShortcutText = useShortcutHintText('inspector.find')

  useShortcutScope('inspector', isActive)

  useCommandHandler('inspector.quickJump', () => {
    setOpenPopover(null)
    setQuickJumpOpen(true)
    return true
  }, { enabled: isActive })

  useCommandHandler('inspector.find', () => {
    setTab('preview')
    setSelection({ kind: 'stream' })
    setMobilePane('detail')
    window.setTimeout(() => searchInputRef.current?.focus(), 0)
    return true
  }, { enabled: isActive })

  useCommandHandler('ui.dismiss', () => {
    if (quickJumpOpen) return false
    if (activeMacroName) {
      clearMacroFocus()
      return true
    }
    if (openPopover) {
      setOpenPopover(null)
      return true
    }
    if (streamSearch.query) {
      streamSearch.clear()
      return true
    }
    return false
  }, { enabled: isActive, priority: 20 })

  const selectedNode: DebugPromptNode | undefined = selection.kind === 'node'
    ? projection.flatActiveNodes.find(n => n.id === selection.id)
    : undefined
  const selectedTool: DebugToolNode | undefined = selection.kind === 'tool'
    ? projection.toolNodes.find(t => t.id === selection.id)
    : undefined
  const selectedMissed: DebugMissedLoreItem | undefined = selection.kind === 'missed'
    ? projection.missedLoreBuckets.flatMap(b => b.items).find(item => item.id === selection.id)
    : undefined

  const sessionPresetLabel = useMemo(() => {
    if (activeSessionOption?.presetLabel) return activeSessionOption.presetLabel
    if (!debugPreview.presetIdOverride && debugPreview.preview?.effectivePreset?.label) {
      return debugPreview.preview.effectivePreset.label
    }
    if (!props.activePresetId) return undefined
    return props.presets?.find(p => p.id === props.activePresetId)?.rootNode.label ?? props.activePresetId
  }, [activeSessionOption?.presetLabel, debugPreview.presetIdOverride, debugPreview.preview?.effectivePreset?.label, props.activePresetId, props.presets])

  const activePresetLabel = useMemo(() => {
    if (debugPreview.preview?.effectivePreset?.label) {
      return debugPreview.preview.effectivePreset.label
    }
    const id = debugPreview.presetIdOverride ?? props.activePresetId
    if (!id) return sessionPresetLabel
    return props.presets?.find(p => p.id === id)?.rootNode.label ?? id
  }, [debugPreview.preview?.effectivePreset?.label, debugPreview.presetIdOverride, props.activePresetId, props.presets, sessionPresetLabel])

  const handleJump = useCallback((target: DebugJumpTarget) => {
    setOpenPopover(null)
    if (target.kind === 'env-file') {
      setTab('environment')
      setFocusedEnvPath(target.path)
      return
    }
    setTab('preview')
    setMobilePane('detail')
    if (target.kind === 'node') {
      setSelection({ kind: 'node', id: target.id })
    } else if (target.kind === 'missed') {
      setSelection({ kind: 'missed', id: target.id })
    } else if (target.kind === 'tool') {
      setSelection({ kind: 'tool', id: target.id })
    } else if (target.kind === 'macro') {
      setSelection({ kind: 'stream' })
      setFocusedMacroName(target.name)
      setMacroMatchIndex(0)
    }
  }, [])

  const handleDumpToConsole = useCallback(() => {
    console.groupCollapsed('[LoomStudio Debug Inspector] Prompt Preview Snapshot')
    console.log('Effective Preset:', debugPreview.preview?.effectivePreset ?? props.activePresetId)
    console.log('What-if Overrides:', {
      presetIdOverride: debugPreview.presetIdOverride,
      statePatches: debugPreview.statePatches,
    })
    console.log('Token Breakdown:', projection.tokenSegments, 'Total:', projection.totalTokens)
    console.log('Messages:', effectiveMessages)
    console.log('Tools:', effectiveTools)
    console.log('Anomalies:', projection.anomalies)
    console.log('Debug Observation:', effectiveBuild)
    console.groupEnd()
    notify.success('已将调试快照输出到浏览器 DevTools Console')
  }, [debugPreview, effectiveBuild, effectiveMessages, effectiveTools, projection, props.activePresetId])

  const handleCopyPlainText = useCallback(async () => {
    const text = projection.streamMessages
      .map(msg => `[#${msg.index + 1} ${msg.role}]\n${msg.text}`)
      .join('\n\n')
    try {
      await navigator.clipboard.writeText(text)
      notify.success('已复制完整发送流纯文本')
    } catch {
      notify.warning('无法访问剪贴板，请检查浏览器权限')
    }
  }, [projection.streamMessages])

  const handleCopyJson = useCallback(async () => {
    const payload = JSON.stringify({
      preset: debugPreview.preview?.effectivePreset ?? activePresetLabel ?? props.activePresetId,
      totalTokens: projection.totalTokens,
      tokenSegments: projection.tokenSegments,
      messages: effectiveMessages,
      tools: effectiveTools,
    }, null, 2)
    try {
      await navigator.clipboard.writeText(payload)
      notify.success('已复制完整发送流 JSON')
    } catch {
      console.log('[LoomStudio Debug Inspector JSON]', payload)
      notify.info('已输出 JSON 到 DevTools Console')
    }
  }, [activePresetLabel, debugPreview.preview?.effectivePreset, effectiveMessages, effectiveTools, projection.tokenSegments, projection.totalTokens, props.activePresetId])

  const handleApplyPatchDraft = useCallback(() => {
    const entries = parsePatchExpressions(patchDraft)
    if (entries.length === 0) {
      notify.warning('请输入 path=value 格式（支持多行），例如 affection=80')
      return
    }
    debugPreview.addStatePatches(entries)
    setPatchDraft('')
  }, [debugPreview, patchDraft])

  const handleRefresh = useCallback(() => {
    if (tab === 'environment') envSnapshot.refresh()
    else debugPreview.refresh()
  }, [tab, envSnapshot, debugPreview])

  const tabBar = (
    <Tabs<InspectorTab>
      activeId={tab}
      onChange={setTab}
      ariaLabel="调试视图"
      size="compact"
      items={[
        { id: 'preview', label: '发送预览' },
        { id: 'environment', label: '环境快照' },
      ]}
    />
  )

  const headerControls = (
    <DebugHeaderControls
      projection={projection}
      debugPreview={debugPreview}
      openPopover={openPopover}
      onTogglePopover={kind => setOpenPopover(prev => (prev === kind ? null : kind))}
      onClosePopover={() => setOpenPopover(null)}
      onOpenQuickJump={() => {
        setOpenPopover(null)
        setQuickJumpOpen(true)
      }}
      onJump={handleJump}
      onRefresh={handleRefresh}
      onDumpToConsole={handleDumpToConsole}
      patchDraft={patchDraft}
      onPatchDraftChange={setPatchDraft}
      onApplyPatchDraft={handleApplyPatchDraft}
    />
  )

  const canUseWindowHeader = Boolean(
    props.headerMainHost
    && canRenderPanelHeaderContribution(windowHeader.activePanel, 'inspector', windowHeader.actionsTarget),
  )
  const canUseDialogHeader = !canUseWindowHeader && Boolean(props.headerActionsHost)

  const isStateMacro = Boolean(
    activeMacroSpan && (activeMacroSpan.source === 'timeline' || activeMacroSpan.source === 'global'),
  ) || Boolean(activeMacroRef?.kind === 'state')

  const isAnchorStreamNode = Boolean(
    selectedNode
    && (selectedNode.nodeKind === 'virtual' || selectedNode.nodeKind === 'anchor-group' || (selectedNode.injectedEntries && selectedNode.injectedEntries.length > 0)),
  )

  return (
    <section
      className={styles.inspector}
      data-loom-component="overlay-utility-layer"
      data-loom-object="inspector-panel"
    >
      {canUseWindowHeader && props.headerMainHost && windowHeader.actionsTarget ? (
        <>
          {createPortal(
            <div className={styles.windowHeaderMain}>
              <span className={styles.windowHeaderTitle}>
                <Wrench size={15} aria-hidden="true" />
                <span>调试</span>
              </span>
              {tabBar}
            </div>,
            props.headerMainHost,
          )}
          {createPortal(headerControls, windowHeader.actionsTarget)}
        </>
      ) : canUseDialogHeader && props.headerActionsHost ? (
        createPortal(
          <div className={styles.windowHeaderMain}>
            {tabBar}
            {headerControls}
          </div>,
          props.headerActionsHost,
        )
      ) : (
        <header className={styles.header}>
          <div className={styles.headerLeft}>{tabBar}</div>
          {headerControls}
        </header>
      )}

      {/* ─── Main Body ─────────────────────────────────────────────────── */}
      <div className={styles.body}>
        {tab === 'preview' ? (
          <MasterDetailWorkbench
            t={props.t}
            navigationScope="local"
            className={styles.workbench}
            defaultMasterWidth={268}
            masterMinWidth={210}
            backLabel="返回目录"
            mobilePane={mobilePane}
            onMobilePaneChange={setMobilePane}
            master={
              <DebugPromptTree
                projection={projection}
                previewDiff={previewDiff}
                previewStatus={debugPreview.status}
                hasStateOverrides={debugPreview.hasStateOverrides}
                selection={selection}
                sessions={props.sessions}
                effectiveSessionId={effectiveSessionId}
                activeSessionOption={activeSessionOption}
                presets={props.presets}
                providers={props.providers}
                defaultPresetId={props.activePresetId}
                effectivePresetId={effectivePresetId}
                presetIdOverride={debugPreview.presetIdOverride}
                onSelect={next => {
                  setSelection(next)
                  setMobilePane('detail')
                }}
                onSelectSession={id => {
                  setSelectedSessionIdOverride(id)
                  debugPreview.setPresetIdOverride(undefined)
                }}
                onPresetIdOverride={debugPreview.setPresetIdOverride}
                onOpenResource={props.onOpenResource}
                t={props.t}
              />
            }
          >
            {/* ─── Detail Pane ───────────────────────────────────────── */}
            <div className={styles.detailPane}>
              <div className={styles.detailToolbar}>
                <div className={styles.detailToolbarLeft}>
                  {selection.kind !== 'stream' ? (
                    <button
                      type="button"
                      className={styles.toolbarToggleButton}
                      onClick={() => setSelection({ kind: 'stream' })}
                    >
                      <ArrowLeft size={13} aria-hidden="true" />
                      <span>返回完整流</span>
                    </button>
                  ) : null}
                  <span className={styles.breadcrumbTitle}>
                    {selection.kind === 'stream'
                      ? '完整发送流'
                      : selection.kind === 'missed-overview'
                        ? '未命中条目'
                        : selectedNode?.label ?? selectedTool?.name ?? selectedMissed?.label ?? '节点详情'}
                  </span>
                  {selection.kind === 'node' && selectedNode?.anchorId ? (
                    <code className={styles.anchorHeaderCode}>{selectedNode.anchorId}</code>
                  ) : null}
                </div>

                <div className={styles.detailToolbarRight}>
                  {selection.kind === 'stream' ? (
                    <>
                      <button
                        type="button"
                        className={styles.toolbarToggleButton}
                        aria-pressed={viewMode === 'skeleton'}
                        data-active={viewMode === 'skeleton' ? 'true' : undefined}
                        onClick={() => setViewMode(v => (v === 'skeleton' ? 'full' : 'skeleton'))}
                        title="切换骨架折叠视图（仅展示每条消息前 4 行）"
                      >
                        骨架
                      </button>

                      <button
                        type="button"
                        className={styles.toolbarToggleButton}
                        aria-pressed={showAnnotations}
                        data-active={showAnnotations ? 'true' : undefined}
                        onClick={() => setShowAnnotations(v => !v)}
                        title="切换显示来源边注芯片"
                      >
                        边注
                      </button>

                      <button
                        type="button"
                        className={styles.toolbarToggleButton}
                        aria-pressed={highlightMacros}
                        data-active={highlightMacros ? 'true' : undefined}
                        onClick={() => setHighlightMacros(v => !v)}
                        title="切换高亮宏与状态展开值"
                      >
                        标出宏
                      </button>

                      {streamSearch.query.trim() ? (
                        <button
                          type="button"
                          className={styles.toolbarToggleButton}
                          aria-pressed={onlySearchMatches}
                          data-active={onlySearchMatches ? 'true' : undefined}
                          onClick={() => setOnlySearchMatches(v => !v)}
                        >
                          仅看命中
                        </button>
                      ) : null}

                      {debugPreview.hasStateOverrides && previewDiff?.hasChanges ? (
                        <>
                          <button
                            type="button"
                            className={styles.toolbarToggleButton}
                            aria-pressed={showDiff}
                            data-active={showDiff ? 'true' : undefined}
                            onClick={() => setShowDiff(v => !v)}
                            title="切换行级 Diff 对比视图"
                          >
                            对比 Diff
                          </button>
                          <button
                            type="button"
                            className={styles.toolbarToggleButton}
                            aria-pressed={onlyChanged}
                            data-active={onlyChanged ? 'true' : undefined}
                            onClick={() => setOnlyChanged(v => !v)}
                          >
                            仅看变化 ({previewDiff.changedMessageCount})
                          </button>
                        </>
                      ) : null}

                      <span className={styles.toolbarDivider} aria-hidden="true" />
                    </>
                  ) : null}

                  {/* Floating Macro & Refs Popover */}
                  <div className={styles.headerControl} data-debug-popover="true">
                    <button
                      type="button"
                      className={styles.toolbarToggleButton}
                      aria-expanded={openPopover === 'macros'}
                      data-active={openPopover === 'macros' || Boolean(activeMacroName) ? 'true' : undefined}
                      onClick={() => setOpenPopover(prev => prev === 'macros' ? null : 'macros')}
                    >
                      <Braces size={13} aria-hidden="true" />
                      <span>宏与引用 ({projection.macroRefs.length})</span>
                      <ChevronDown size={12} aria-hidden="true" />
                    </button>
                    {openPopover === 'macros' ? (
                      <div className={styles.popoverPanel} role="dialog" aria-label="宏与引用索引">
                        <div className={styles.popoverHeader}>
                          <span>宏与状态引用 ({projection.macroRefs.length})</span>
                          <IconButton size="small" onClick={() => setOpenPopover(null)} aria-label="关闭">
                            <X size={13} aria-hidden="true" />
                          </IconButton>
                        </div>
                        {projection.macroRefs.length === 0 ? (
                          <div className={styles.emptyState}>本次编排未读取宏或状态变量。</div>
                        ) : (
                          <div className={styles.popoverList}>
                            {projection.macroRefs.map(macro => (
                              <button
                                key={macro.name}
                                type="button"
                                className={styles.popoverRow}
                                onClick={() => handleJump({ kind: 'macro', name: macro.name })}
                              >
                                <span className={styles.popoverRowHead}>
                                  <code>{`{{${macro.name}}}`}</code>
                                  <span className={macro.status === 'ok' ? styles.envBadgeOk : macro.status === 'error' ? styles.envBadgeError : styles.envBadgeWarn}>
                                    {macro.status === 'empty' ? '空值' : macro.kind}
                                  </span>
                                </span>
                                <span className={styles.popoverRowSub}>
                                  {macro.resolvedValue || '（空字符串）'} · {macro.occurrenceCount} 处展开
                                  {macro.conditionCount > 0 ? ` · ${macro.conditionCount} 处条件` : ''}
                                </span>
                              </button>
                            ))}
                          </div>
                        )}
                      </div>
                    ) : null}
                  </div>

                  {/* Inline ⌘F Stream Search + Export */}
                  {selection.kind === 'stream' ? (
                    <>
                      <div
                        className={styles.searchBox}
                        data-invalid={streamSearch.regexError ? 'true' : undefined}
                        title={streamSearch.regexError ?? undefined}
                      >
                        <Search size={12} aria-hidden="true" />
                        <input
                          ref={searchInputRef}
                          type="text"
                          placeholder={findShortcutText ? `流内查找 (${findShortcutText})…` : '流内查找…'}
                          aria-label="在完整发送流中查找"
                          value={streamSearch.query}
                          onChange={event => streamSearch.setQuery(event.target.value)}
                          onKeyDown={event => {
                            if (event.key === 'Enter' && !event.nativeEvent.isComposing) {
                              event.preventDefault()
                              if (event.shiftKey) streamSearch.prev()
                              else streamSearch.next()
                            } else if (event.key === 'Escape' && streamSearch.query) {
                              event.stopPropagation()
                              streamSearch.clear()
                            }
                          }}
                        />
                        <button
                          type="button"
                          className={styles.searchToggle}
                          aria-pressed={streamSearch.caseSensitive}
                          data-active={streamSearch.caseSensitive ? 'true' : undefined}
                          title="区分大小写"
                          aria-label="区分大小写"
                          onClick={streamSearch.toggleCaseSensitive}
                        >
                          Aa
                        </button>
                        <button
                          type="button"
                          className={styles.searchToggle}
                          aria-pressed={streamSearch.useRegex}
                          data-active={streamSearch.useRegex ? 'true' : undefined}
                          title={streamSearch.regexError ? `正则语法错误：${streamSearch.regexError}` : '使用正则表达式'}
                          aria-label="使用正则表达式"
                          onClick={streamSearch.toggleUseRegex}
                        >
                          .*
                        </button>
                        {streamSearch.query ? (
                          <>
                            <span className={styles.searchCount}>
                              {streamSearch.matches.length > 0 ? `${streamSearch.activeIndex + 1}/${streamSearch.matches.length}` : '0/0'}
                            </span>
                            <button
                              type="button"
                              className={styles.searchNavButton}
                              onClick={streamSearch.prev}
                              aria-label="上一处匹配"
                            >
                              <ChevronUp size={12} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className={styles.searchNavButton}
                              onClick={streamSearch.next}
                              aria-label="下一处匹配"
                            >
                              <ChevronDown size={12} aria-hidden="true" />
                            </button>
                            <button
                              type="button"
                              className={styles.searchNavButton}
                              onClick={streamSearch.clear}
                              aria-label="清除搜索"
                            >
                              <X size={12} aria-hidden="true" />
                            </button>
                          </>
                        ) : null}
                      </div>

                      <IconButton
                        size="small"
                        aria-label="复制纯文本"
                        title="复制完整发送流纯文本"
                        onClick={() => { void handleCopyPlainText() }}
                      >
                        <Copy size={14} aria-hidden="true" />
                      </IconButton>

                      <IconButton
                        size="small"
                        aria-label="输出 JSON"
                        title="复制完整发送流 JSON"
                        onClick={() => { void handleCopyJson() }}
                      >
                        <FileJson2 size={14} aria-hidden="true" />
                      </IconButton>
                    </>
                  ) : null}
                </div>
              </div>

              {/* Sticky Unified Macro Inspection Bar (docked below toolbar, with prev/next occurrence jump) */}
              {selection.kind === 'stream' && activeMacroName ? (
                <div className={styles.macroStickyBar} role="region" aria-label="宏展开定位条">
                  <div className={styles.macroStickyLeft}>
                    <code className={styles.macroStickyToken}>
                      {activeMacroSpan?.rawToken ?? `{{${activeMacroName}}}`}
                    </code>
                    <span className={styles.macroStickyArrow} aria-hidden="true">→</span>
                    <span
                      className={activeMacroSpan?.isEmpty ? styles.macroStickyValueEmpty : styles.macroStickyValue}
                      title={activeMacroSpan ? formatVariableValue(activeMacroSpan.value) : activeMacroRef?.resolvedValue}
                    >
                      {activeMacroSpan?.isEmpty
                        ? '（空字符串）'
                        : (activeMacroSpan ? formatVariableValue(activeMacroSpan.value) : activeMacroRef?.resolvedValue) || '（无展开值）'}
                    </span>
                    <span className={styles.macroStickySource}>
                      来源: {activeMacroSpan?.source ?? activeMacroRef?.source ?? 'runtime'}
                    </span>
                  </div>
                  <div className={styles.macroStickyRight}>
                    <span className={styles.searchCount}>
                      {macroMatches.length > 0 ? `${safeMacroIndex + 1}/${macroMatches.length}` : '0/0'}
                    </span>
                    <button
                      type="button"
                      className={styles.searchNavButton}
                      onClick={prevMacroMatch}
                      disabled={macroMatches.length === 0}
                      aria-label="上一处宏展开"
                    >
                      <ChevronUp size={13} aria-hidden="true" />
                    </button>
                    <button
                      type="button"
                      className={styles.searchNavButton}
                      onClick={nextMacroMatch}
                      disabled={macroMatches.length === 0}
                      aria-label="下一处宏展开"
                    >
                      <ChevronDown size={13} aria-hidden="true" />
                    </button>
                    {isStateMacro && props.onOpenStatePanel ? (
                      <button
                        type="button"
                        className={styles.toolbarToggleButton}
                        onClick={() => props.onOpenStatePanel!(activeMacroName)}
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                        <span>状态面板</span>
                      </button>
                    ) : props.onOpenMacroPanel ? (
                      <button
                        type="button"
                        className={styles.toolbarToggleButton}
                        onClick={props.onOpenMacroPanel}
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                        <span>宏面板</span>
                      </button>
                    ) : null}
                    <button
                      type="button"
                      className={styles.searchNavButton}
                      onClick={clearMacroFocus}
                      aria-label="关闭宏定位"
                    >
                      <X size={13} aria-hidden="true" />
                    </button>
                  </div>
                </div>
              ) : null}

              {/* Collapsible Merged Payload & Cache Prefix Stability Summary Bar */}
              {selection.kind === 'stream' && (effectiveMessages.length > 0 || activeModelSelection) ? (
                <div className={styles.impactBar} role="region" aria-label="载荷与缓存前缀摘要">
                  <div className={styles.impactBarMain}>
                    <div className={styles.impactSummaryGroup}>
                      <span>载荷摘要：</span>
                      <span className={styles.envBadge}>
                        {activeModelSelection
                          ? `${activeProviderAccount?.displayName ?? activeModelSelection.providerProfileId} / ${activeModelSelection.modelId}`
                          : '未绑定模型'}
                      </span>
                      <span className={styles.treeMeta}>
                        {effectiveMessages.length} 消息 · {effectiveTools.length} 工具
                      </span>
                      {prefixStability ? (
                        <span className={prefixStability.prefixStableRatio >= 1 ? styles.envBadgeOk : styles.envBadgeWarn}>
                          前缀稳定 {Math.round(prefixStability.prefixStableRatio * 100)}%
                          {prefixStability.firstDivergedIndex !== undefined
                            ? `（#${prefixStability.firstDivergedIndex + 1} 起击穿）`
                            : ''}
                        </span>
                      ) : null}
                      {activeModelConfig?.temperature !== undefined ? (
                        <span className={styles.treeMeta}>temp {activeModelConfig.temperature}</span>
                      ) : null}
                      {activeModelConfig?.thinkingEffort ? (
                        <span className={styles.treeMeta}>thinking {activeModelConfig.thinkingEffort}</span>
                      ) : null}
                      {activeModelConfig?.cacheStrategy ? (
                        <span className={styles.treeMeta}>cache {activeModelConfig.cacheStrategy}</span>
                      ) : null}
                    </div>
                    <button
                      type="button"
                      className={styles.headerInlineAction}
                      aria-expanded={payloadDrawerOpen}
                      onClick={() => setPayloadDrawerOpen(v => !v)}
                    >
                      <span>{payloadDrawerOpen ? '收起载荷摘要' : '展开载荷摘要'}</span>
                    </button>
                  </div>
                  {payloadDrawerOpen ? (
                    <div className={styles.impactDrawer}>
                      <div className={styles.impactDrawerGroup}>
                        <span className={styles.impactDrawerTitle}>模型根级参数（Provider / 模型面板）</span>
                        <div className={styles.impactDrawerList}>
                          {activeModelConfig ? (
                            <span className={styles.treeMeta}>
                              {[
                                activeModelConfig.temperature !== undefined ? `temperature=${activeModelConfig.temperature}` : null,
                                activeModelConfig.topP !== undefined ? `topP=${activeModelConfig.topP}` : null,
                                activeModelConfig.maxOutputTokens !== undefined ? `maxOutputTokens=${activeModelConfig.maxOutputTokens}` : null,
                                activeModelConfig.thinkingEffort ? `thinkingEffort=${activeModelConfig.thinkingEffort}` : null,
                                activeModelConfig.cacheStrategy ? `cacheStrategy=${activeModelConfig.cacheStrategy}` : null,
                                activeModelConfig.customBody && Object.keys(activeModelConfig.customBody).length > 0
                                  ? `customBody(${Object.keys(activeModelConfig.customBody).join(', ')})`
                                  : null,
                                activeModelConfig.customHeaders && Object.keys(activeModelConfig.customHeaders).length > 0
                                  ? `customHeaders(${Object.keys(activeModelConfig.customHeaders).join(', ')})`
                                  : null,
                              ].filter(Boolean).join(' · ') || '使用模型默认参数'}
                            </span>
                          ) : (
                            <span className={styles.treeMeta}>使用模型默认参数（未配置独立根级参数）</span>
                          )}
                        </div>
                      </div>
                      {prefixStability ? (
                        <div className={styles.impactDrawerGroup}>
                          <span className={styles.impactDrawerTitle}>Prompt 缓存前缀稳定性</span>
                          <div className={styles.impactDrawerList}>
                            <span className={styles.treeMeta}>
                              稳定前缀 {prefixStability.stablePrefixCount}/{prefixStability.totalPreviousCount} 条消息
                              {prefixStability.firstDivergedIndex !== undefined
                                ? ` · 首次分叉位于消息 #${prefixStability.firstDivergedIndex + 1}`
                                : ' · 与上一次预览前缀完全一致'}
                            </span>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {/* State-Override Semantic Impact Bar (entries flipped + macros changed + token delta) */}
              {selection.kind === 'stream' && debugPreview.hasStateOverrides && previewDiff ? (
                <div className={styles.impactBar} role="region" aria-label="试跑覆写影响摘要">
                  <div className={styles.impactBarMain}>
                    <div className={styles.impactSummaryGroup}>
                      <span>覆写影响：</span>
                      {!previewDiff.hasChanges ? (
                        <span>未引起发送流或条目变化</span>
                      ) : (
                        <>
                          {previewDiff.activatedEntries.length > 0 ? (
                            <span className={styles.diffBadgeAdded}>+{previewDiff.activatedEntries.length} 条目命中</span>
                          ) : null}
                          {previewDiff.deactivatedEntries.length > 0 ? (
                            <span className={styles.diffBadgeRemoved}>-{previewDiff.deactivatedEntries.length} 条目失效</span>
                          ) : null}
                          {previewDiff.modifiedEntries.length > 0 ? (
                            <span className={styles.diffBadgeModified}>~{previewDiff.modifiedEntries.length} 条目内容变化</span>
                          ) : null}
                          {previewDiff.macroChanges.length > 0 ? (
                            <span className={styles.envBadge}>{previewDiff.macroChanges.length} 宏变化</span>
                          ) : null}
                          <span className={styles.diffTokenDelta}>
                            {previewDiff.tokenDelta > 0 ? `+${formatNumber(previewDiff.tokenDelta)}` : formatNumber(previewDiff.tokenDelta)} tok
                          </span>
                        </>
                      )}
                    </div>
                    {previewDiff.hasChanges && (previewDiff.activatedEntries.length > 0 || previewDiff.deactivatedEntries.length > 0 || previewDiff.modifiedEntries.length > 0 || previewDiff.macroChanges.length > 0) ? (
                      <button
                        type="button"
                        className={styles.headerInlineAction}
                        aria-expanded={impactDrawerOpen}
                        onClick={() => setImpactDrawerOpen(v => !v)}
                      >
                        <span>{impactDrawerOpen ? '收起明细' : '查看影响明细'}</span>
                      </button>
                    ) : null}
                  </div>
                  {impactDrawerOpen && previewDiff.hasChanges ? (
                    <div className={styles.impactDrawer}>
                      {previewDiff.activatedEntries.length > 0 ? (
                        <div className={styles.impactDrawerGroup}>
                          <span className={styles.impactDrawerTitle}>新命中条目</span>
                          <div className={styles.impactDrawerList}>
                            {previewDiff.activatedEntries.map(entry => (
                              <button
                                key={`act:${entry.id}`}
                                type="button"
                                className={styles.impactDrawerItem}
                                onClick={() => setSelection({ kind: 'node', id: entry.id })}
                              >
                                <span className={styles.treeDiffAdded}>+</span>
                                <span>{entry.label}</span>
                                <span className={styles.treeMeta}>+{formatNumber(entry.estimatedTokens)}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {previewDiff.deactivatedEntries.length > 0 ? (
                        <div className={styles.impactDrawerGroup}>
                          <span className={styles.impactDrawerTitle}>失效 / 被裁剪条目</span>
                          <div className={styles.impactDrawerList}>
                            {previewDiff.deactivatedEntries.map(entry => (
                              <button
                                key={`deact:${entry.id}`}
                                type="button"
                                className={styles.impactDrawerItem}
                                onClick={() => setSelection({ kind: 'missed', id: entry.id })}
                              >
                                <span className={styles.treeDiffRemoved}>-</span>
                                <span>{entry.label}</span>
                                {entry.reason ? <span className={styles.treeMeta}>{entry.reason}</span> : null}
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                      {previewDiff.macroChanges.length > 0 ? (
                        <div className={styles.impactDrawerGroup}>
                          <span className={styles.impactDrawerTitle}>宏展开值变化</span>
                          <div className={styles.impactDrawerList}>
                            {previewDiff.macroChanges.map(m => (
                              <button
                                key={`macro:${m.name}`}
                                type="button"
                                className={styles.impactDrawerItem}
                                onClick={() => handleJump({ kind: 'macro', name: m.name })}
                              >
                                <code>{`{{${m.name}}}`}</code>
                                <span className={styles.treeMeta}>{m.before || '∅'} → {m.after || '∅'}</span>
                              </button>
                            ))}
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : null}
                </div>
              ) : null}

              {debugPreview.status === 'error' ? (
                <div className={styles.emptyState} role="alert">
                  预览计算失败：{debugPreview.error}
                </div>
              ) : selection.kind === 'stream' ? (
                <DebugStreamView
                  toolNodes={projection.toolNodes}
                  messages={projection.streamMessages}
                  viewMode={viewMode}
                  showAnnotations={showAnnotations}
                  highlightMacros={highlightMacros}
                  onlySearchMatches={onlySearchMatches}
                  showDiff={Boolean(debugPreview.hasStateOverrides && showDiff)}
                  onlyChanged={Boolean(debugPreview.hasStateOverrides && onlyChanged)}
                  previewDiff={debugPreview.hasStateOverrides ? previewDiff : null}
                  searchQuery={streamSearch.query}
                  matches={streamSearch.matches}
                  activeMatch={streamSearch.activeMatch}
                  macroMatches={macroMatches}
                  activeMacroMatchId={activeMacroMatch?.id}
                  onInspectSpan={handleInspectSpan}
                  onSelectSourceNode={id => setSelection({ kind: 'node', id })}
                  onSelectTool={id => setSelection({ kind: 'tool', id })}
                />
              ) : (
                <DebugNodeDetail
                  selectedNode={selectedNode}
                  selectedMissed={selectedMissed}
                  selectedTool={selectedTool}
                  missedLoreBuckets={projection.missedLoreBuckets}
                  isMissedOverview={selection.kind === 'missed-overview'}
                  isAnchorStreamNode={isAnchorStreamNode}
                  onSelect={setSelection}
                  onAddStatePatch={debugPreview.addStatePatch}
                  onOpenResource={props.onOpenResource}
                />
              )}
            </div>
          </MasterDetailWorkbench>
        ) : (
          <DebugEnvironmentView
            api={props.api}
            state={envSnapshot}
            focusedPath={focusedEnvPath}
            presetLabel={activePresetLabel}
            activePresetId={effectivePresetId}
            timelineId={isAgentSessionPreview ? undefined : props.timelineId}
            timelineTitle={isAgentSessionPreview ? undefined : props.timelineTitle}
            branchId={isAgentSessionPreview ? undefined : props.branchId}
            branchLabel={isAgentSessionPreview ? undefined : props.branchLabel}
            agentSessionId={effectiveSessionId}
            sessionLabel={activeSessionOption?.label}
            t={props.t}
          />
        )}
      </div>

      {/* ─── Footer ────────────────────────────────────────────────────── */}
      <footer className={styles.footer}>
        <span>
          {[quickJumpShortcutText && `${quickJumpShortcutText} 全盘跳转`, findShortcutText && `${findShortcutText} 文内查找`, '点击高亮宏查看展开来源'].filter(Boolean).join(' · ')}
        </span>
        <div className={styles.footerLinks}>
          {props.onOpenMacroPanel ? (
            <button type="button" className={styles.footerLink} onClick={props.onOpenMacroPanel}>
              打开宏面板
            </button>
          ) : null}
          {props.onOpenStatePanel ? (
            <button type="button" className={styles.footerLink} onClick={() => props.onOpenStatePanel?.()}>
              打开状态面板
            </button>
          ) : null}
          {props.onOpenLogs ? (
            <button type="button" className={styles.footerLink} onClick={props.onOpenLogs}>
              查看关联日志 →
            </button>
          ) : null}
        </div>
      </footer>

      <DebugQuickJump
        open={quickJumpOpen}
        onClose={() => setQuickJumpOpen(false)}
        projection={projection}
        snapshot={envSnapshot.snapshot}
        onSelect={handleJump}
      />
    </section>
  )
}