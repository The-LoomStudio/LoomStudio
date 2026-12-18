import { formatNumber, t as defaultDialogT } from '../../shared/i18n/index.js'
import { useWorkbenchView } from '../../shared/studio-shell/use-workbench-view.js'
import { ResourceUnavailable } from '../../shared/ui/resource-unavailable/resource-unavailable.js'
import type { ResourceSearchReveal } from '../../shared/lib/search-match.js'
import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ArrowLeft, ArrowUpRight, BookCopy, ScanEye, Trash2, X } from 'lucide-react'
import { DEFAULT_ASSET_VIEW_STATE, useStudioLayoutStore } from '../../shared/studio-shell/studio-layout-store.js'
import { AssetWorkbenchLayout } from '../../shared/ui/asset-workbench-layout/asset-workbench-layout.js'
import { HelpPopover } from '../../shared/ui/help-popover/index.js'
import { PanelTabs } from '../../shared/ui/panel-tabs/index.js'
import { normalizeSearchText } from '../../shared/lib/text.js'
import { readPromptResourceWorkbenchRoot } from '../../features/prompt-resources/model/prompt-resource-view.js'
import { ContextAssetEditor, ContextAssetExplorer } from '../../features/prompt-resources/ui/context-asset-workbench.js'
import { findContextAssetNode, findContextAssetPath, findContextAssetByVirtualPath } from '../../features/prompt-resources/model/context-asset-tree.js'
import { PromptResourceToolbar } from '../../features/prompt-resources/ui/prompt-resource-toolbar/prompt-resource-toolbar.js'
import { useResourceTokenSnapshot } from '../../features/prompt-resources/model/use-resource-token-snapshot.js'
import { Dialog, SearchField } from '@loom-studio/ui'
import type { Card, ContextAssetNode, PromptResource, LoreMount, LoreMountSource } from '../../entities/index.js'
import type { CharacterCardSummary } from '../../features/cards/model/character-card-summary.js'
import type { Translator } from '../../shared/i18n/index.js'
import styles from './context-workbench.module.scss'
import { loreRevealExpandedIds, readLoreTreeMeta, resolveLoreScope, resolveLoreTarget } from './lore-target.js'

function summarizeLoreResource(resource: PromptResource): { entries: number; estimatedTokens: number } {
  let entries = 0
  let chars = 0
  const visit = (node: ContextAssetNode) => {
    if (node.kind === 'entry' || node.kind === 'script') {
      entries += 1
      chars += (node.body?.length ?? 0) + (node.label?.length ?? 0)
    }
    for (const child of node.children ?? []) visit(child)
  }
  visit(resource.rootNode)
  return { entries, estimatedTokens: chars > 0 ? Math.ceil(chars / 3) : 0 }
}

type ContextWorkbenchProps = {
  extensionInstallations?: import('../../entities/index.js').ListExtensionInstallationsResult['installations']
  card?: Card
  cards?: CharacterCardSummary[]
  activePreset?: { id: string; name: string; useCardLore: boolean; useGlobalLore: boolean }
  onOpenPreset?: (presetId: string) => void
  onCopyNodeToResource?: (id: string, targetResourceId: string) => Promise<string | undefined>
  onMoveNodeToResource?: (id: string, targetResourceId: string) => Promise<string | undefined>
  resources: PromptResource[]
  loreMounts: LoreMount[]
  onChangeNode: (id: string, partial: Partial<ContextAssetNode>) => void
  draftResourceIds: string[]
  onDiscardDraft(resourceId: string): void
  onRetryDraft(resourceId: string): Promise<void>
  onRenameNode(id: string, label: string): Promise<void>
  onCommitNode: (id: string, partial: Partial<ContextAssetNode>) => void
  onBatchToggleEnabled?: (ids: string[], enabled: boolean) => Promise<{ failedIds: string[]; error?: string }>
  onMoveNode: (draggedId: string, targetId: string, position: 'before' | 'inside' | 'after') => void
  onAddNode: (parentId: string) => Promise<string | undefined>
  onAddFolderNode?: (parentId: string) => Promise<string | undefined>
  onDuplicateNode: (id: string) => Promise<string | undefined>
  onDeleteNode: (id: string, selectedId?: string) => Promise<string | undefined>
  onCreateResource: (resourceKind: PromptResource['resourceKind']) => Promise<string | undefined>
  onDuplicateResource: (resourceId: string) => Promise<string | undefined>
  onDeleteResource: (resourceId: string, options?: { permanent?: boolean }) => Promise<void>
  onImportResource: (file: File) => Promise<string | undefined>
  onExportResource: (resourceId: string) => Promise<void>
  onReplaceLoreMounts: (source: LoreMountSource, loreResourceIds: string[]) => Promise<void>
  onReplaceCardResources: (cardId: string, resourceIds: string[], expectedVersion?: number) => Promise<void>
  selectedResourceId?: string
  onSelectResource?: (resourceId: string, replace?: boolean) => void
  routeAssetId?: string
  routeResourceId?: string
  globalSearchQuery?: string
  searchMatch?: ResourceSearchReveal
  searchQuery: string
  onSearchQueryChange(value: string): void
  t: Translator
  workspaceId: string
}

export function ContextWorkbench(props: ContextWorkbenchProps) {
  const viewId = useId()
  const metadataOpen = useStudioLayoutStore(state => state.assetMetadataOpen)
  const textEditorMode = useStudioLayoutStore(state => state.textEditorMode)
  const explorerLayout = useStudioLayoutStore(state => state.assetLayouts.resources)
  const explorerView = explorerLayout.views[props.workspaceId] ?? DEFAULT_ASSET_VIEW_STATE
  const setExpandedIds = useStudioLayoutStore(state => state.setAssetExpandedIds)
  const setExplorerWidth = useStudioLayoutStore(state => state.setAssetExplorerWidth)
  const setAssetPane = useStudioLayoutStore(state => state.setAssetPane)
  const openAssetDetail = useStudioLayoutStore(state => state.openAssetDetail)
  const setSelectedId = useStudioLayoutStore(state => state.setAssetSelectedId)
  const setMetadataOpen = useStudioLayoutStore(state => state.setAssetMetadataOpen)
  const setTextEditorMode = useStudioLayoutStore(state => state.setTextEditorMode)
  const searchQuery = props.searchQuery
  const [pendingDelete, setPendingDelete] = useState<PromptResource>()
  const [permanentDelete, setPermanentDelete] = useState(false)
  const [deleting, setDeleting] = useState(false)
  const [deleteError, setDeleteError] = useState<string>()
  const [bindingOpen, setBindingOpen] = useState(false)
  const [transferState, setTransferState] = useState<{ mode: 'copy' | 'move'; nodeId: string; sourceResourceId: string }>()
  const [openedAllResourceId, setOpenedAllResourceId] = useState<string>()
  const [allBooksQuery, setAllBooksQuery] = useState('')
  const [internalSelectedResourceId, setInternalSelectedResourceId] = useState<string>()
  const [temporarySelection, setTemporarySelection] = useState<{
    resourceId: string; nodeId: string; routeAssetId?: string; requestId?: number
  }>()
  const [temporaryExpansion, setTemporaryExpansion] = useState<{ key: string; ids: string[] }>()
  const revealedRoute = useRef<string | undefined>(undefined)
  const mobilePane = useStudioLayoutStore(state => state.assetPanes.resources[props.workspaceId] ?? 'explorer')

  const loreResources = useMemo(
    () => props.resources.filter(resource => resource.resourceKind === 'lore'),
    [props.resources],
  )
  const cardResourceIds = useMemo(() => new Set(props.card?.promptResourceIds ?? []), [props.card?.promptResourceIds])
  const unavailableBoundIds = [...cardResourceIds].filter(id => !props.resources.some(resource => resource.id === id))
  const routeTargetResource = useMemo(() => {
    if (props.routeResourceId) return loreResources.find(resource => resource.id === props.routeResourceId)
    if (!props.routeAssetId) return undefined
    return loreResources.find(r => r.id === props.routeAssetId || Boolean(findContextAssetNode([r.rootNode], props.routeAssetId)))
  }, [props.routeResourceId, props.routeAssetId, loreResources])

  const [scopeFilter, setScopeFilter] = useWorkbenchView<'current' | 'global' | 'all'>('lore.scope', 'current', ['current', 'global', 'all'])

  const globalMountIds = useMemo(() => new Set(
    props.loreMounts
      .filter(m => m.source.id === 'global')
      .map(m => m.loreResourceId)
  ), [props.loreMounts])

  const cardPoolResources = useMemo(
    () => resolveLoreScope(loreResources, globalMountIds, cardResourceIds, props.extensionInstallations ?? [], 'current'),
    [loreResources, globalMountIds, cardResourceIds, props.extensionInstallations],
  )
  const globalPoolResources = useMemo(
    () => resolveLoreScope(loreResources, globalMountIds, cardResourceIds, props.extensionInstallations ?? [], 'global'),
    [loreResources, globalMountIds, cardResourceIds, props.extensionInstallations],
  )
  const useCardLore = props.activePreset?.useCardLore ?? true
  const useGlobalLore = props.activePreset?.useGlobalLore ?? true
  const loreStatusTone: 'active' | 'warning' = useCardLore && useGlobalLore ? 'active' : 'warning'
  const loreStatusSummary = useCardLore && useGlobalLore
    ? props.t('context.loreStatus.bothActive')
    : !useCardLore && !useGlobalLore
      ? props.t('context.loreStatus.allDisabled')
      : !useGlobalLore
        ? props.t('context.loreStatus.globalDisabled')
        : props.t('context.loreStatus.cardDisabled')

  const openedAllResource = scopeFilter === 'all' && openedAllResourceId
    ? loreResources.find(resource => resource.id === openedAllResourceId)
    : undefined
  const collection = useMemo(() => {
    if (scopeFilter === 'all') return openedAllResource ? [openedAllResource] : []
    return resolveLoreScope(loreResources, globalMountIds, cardResourceIds, props.extensionInstallations ?? [], scopeFilter)
  }, [loreResources, globalMountIds, cardResourceIds, props.extensionInstallations, scopeFilter, openedAllResource])
  const target = resolveLoreTarget(collection, loreResources, props.routeResourceId)
  const showAllBooksCatalog = scopeFilter === 'all' && !openedAllResource && !target.temporary
  const targetResources = target.resources
  const revealKey = JSON.stringify([props.routeResourceId, props.routeAssetId, props.searchMatch?.requestId])
  const temporaryExpandedIds = temporaryExpansion?.key === revealKey ? temporaryExpansion.ids
    : target.target ? loreRevealExpandedIds(target.target.rootNode, props.routeAssetId) : []
  const requestedSelectedId = target.temporary
    ? (temporarySelection && temporarySelection.resourceId === props.routeResourceId
      && temporarySelection.routeAssetId === props.routeAssetId
      && temporarySelection.requestId === props.searchMatch?.requestId
      ? temporarySelection.nodeId : props.routeAssetId ?? target.target!.rootNode.id)
    : explorerView.selectedId
  const selectedNodeResource = requestedSelectedId ? targetResources.find(r => r.id === requestedSelectedId || Boolean(findContextAssetNode([r.rootNode], requestedSelectedId))) : undefined
  const selectedResource = selectedNodeResource
    ?? targetResources.find(resource => resource.id === (props.routeResourceId ?? props.selectedResourceId ?? internalSelectedResourceId))
    ?? targetResources[0]
  const selectedResourceId = selectedResource?.id
  const selectedId = selectedNodeResource && requestedSelectedId !== selectedNodeResource.id
    ? requestedSelectedId : selectedResource?.rootNode.id
  const tokenResource = targetResources.find(resource => resource.id === selectedResourceId)
  const tokenSnapshot = useResourceTokenSnapshot(tokenResource ? [tokenResource.rootNode] : [], `${props.workspaceId}:${selectedResourceId ?? ''}`)

  const displayNodes: ContextAssetNode[] = useMemo(() => {
    return targetResources.map(resource => {
      const origin = resource.origin
      const isBuiltin = origin?.kind === 'builtin'
      const isExtension = origin?.kind === 'extension-package'
      const installation = isExtension
        ? props.extensionInstallations?.find(inst => inst.id === origin.installationId && inst.packageId === origin.packageId)
        : undefined
      const originLabel = isBuiltin
        ? props.t('promptResource.official')
        : isExtension
          ? (installation?.packageId ?? origin.packageId)
          : props.t('agent.sources.workspace')

      const isGlobalInstallation = isExtension && installation?.target.kind === 'global'
      const isGlobal = globalMountIds.has(resource.id) || isGlobalInstallation || isBuiltin
      const isCurrent = cardResourceIds.has(resource.id)
      const scopeBadge = isGlobal && isCurrent ? props.t('context.scope.globalAndCurrent') : isGlobal ? props.t('context.scope.globalDefault') : isCurrent ? props.t('context.scope.currentCard') : undefined
      const meta = [scopeBadge, originLabel].filter(Boolean).join(' · ')

      const root = readPromptResourceWorkbenchRoot(resource)
      const children = (root.children ?? []) as ContextAssetNode[]

      return {
        ...root,
        id: resource.rootNode.id,
        label: resource.rootNode.label,
        kind: 'folder',
        category: 'lore-root',
        meta: target.temporary ? undefined : meta,
        children,
      }
    })
  }, [targetResources, target.temporary, globalMountIds, cardResourceIds, props.extensionInstallations, props.t])

  const workbenchNodes = displayNodes
  const selectedNode = findContextAssetNode(workbenchNodes, selectedId)
  const selectedLoreResource = targetResources.find(r => r.id === selectedId)
  const hasDetailSelection = Boolean(selectedNode || selectedLoreResource)

  const bindingResources = props.resources
  const readonlyGlobalIds = useMemo(() => {
    if (scopeFilter === 'current') return new Set<string>()
    const ids = new Set<string>()
    for (const res of loreResources) {
      const origin = res.origin
      const isExtension = origin?.kind === 'extension-package'
      const installation = origin?.kind === 'extension-package'
        ? props.extensionInstallations?.find(inst => inst.id === origin.installationId && inst.packageId === origin.packageId)
        : undefined
      if ((isExtension && installation?.target.kind === 'global') || origin?.kind === 'builtin') {
        ids.add(res.id)
      }
    }
    return ids
  }, [scopeFilter, loreResources, props.extensionInstallations])

  const boundIds = useMemo(() => {
    if (scopeFilter === 'current') return props.card?.promptResourceIds ?? []
    return [...new Set([...globalMountIds, ...readonlyGlobalIds])]
  }, [scopeFilter, globalMountIds, readonlyGlobalIds, props.card?.promptResourceIds])

  useEffect(() => {
    if (!props.routeAssetId || target.temporary) return
    openAssetDetail('resources', props.workspaceId, props.routeAssetId)
  }, [openAssetDetail, props.routeResourceId, props.routeAssetId, props.searchMatch?.requestId, target.temporary, props.workspaceId])

  useEffect(() => {
    const handleNavigate = (event: Event) => {
      const detail = (event as CustomEvent<{ path: string }>).detail
      if (!detail?.path) return
      
      const matchedNode = findContextAssetByVirtualPath(workbenchNodes, detail.path)
      if (matchedNode) {
        openAssetDetail('resources', props.workspaceId, matchedNode.id)
        
        const pathNodes = findContextAssetPath(workbenchNodes, matchedNode.id)
        const expandedIds = new Set(explorerView.expandedIds ?? [])
        let changed = false
        for (const pathNode of pathNodes) {
          if (!expandedIds.has(pathNode.id)) {
            expandedIds.add(pathNode.id)
            changed = true
          }
        }
        if (changed) {
          setExpandedIds('resources', props.workspaceId, [...expandedIds])
        }
      }
    }
    
    window.addEventListener('loom:navigate', handleNavigate)
    return () => window.removeEventListener('loom:navigate', handleNavigate)
  }, [workbenchNodes, explorerView.expandedIds, props.workspaceId, setExpandedIds, openAssetDetail])

  useEffect(() => {
    if (target.temporary || target.unavailable) return
    if (explorerView.selectedId !== selectedId) setSelectedId('resources', props.workspaceId, selectedId)
  }, [target.temporary, target.unavailable, props.workspaceId, explorerView.selectedId, selectedId, setSelectedId])

  useEffect(() => {
    if (!target.temporary) return
    const previous = useStudioLayoutStore.getState().assetPanes.resources[props.workspaceId] ?? 'explorer'
    setAssetPane('resources', props.workspaceId, 'detail')
    return () => setAssetPane('resources', props.workspaceId, previous)
  }, [target.temporary, props.workspaceId, setAssetPane])

  useEffect(() => {
    if (!target.temporary) setTemporaryExpansion(undefined)
  }, [target.temporary])

  useEffect(() => {
    if (!props.routeResourceId) { revealedRoute.current = undefined; return }
    if (target.temporary || !target.target || revealedRoute.current === revealKey) return
    revealedRoute.current = revealKey
    const previous = useStudioLayoutStore.getState().assetLayouts.resources.views[props.workspaceId]?.expandedIds ?? []
    setExpandedIds('resources', props.workspaceId, [...new Set([...previous, ...loreRevealExpandedIds(target.target.rootNode, props.routeAssetId)])])
  }, [props.routeResourceId, props.routeAssetId, revealKey, target.temporary, target.target, props.workspaceId, setExpandedIds])

  function handleSelectNode(id: string) {
    setAssetPane('resources', props.workspaceId, 'detail')
    if (target.temporary) {
      setTemporarySelection({
        resourceId: props.routeResourceId!, nodeId: id,
        routeAssetId: props.routeAssetId, requestId: props.searchMatch?.requestId,
      })
      const pathNodes = findContextAssetPath(target.target ? [target.target.rootNode] : workbenchNodes, id)
      if (pathNodes.length > 1) {
        const expanded = new Set(temporaryExpandedIds)
        for (const p of pathNodes.slice(0, -1)) expanded.add(p.id)
        setTemporaryExpansion({ key: revealKey, ids: [...expanded] })
      }
    } else {
      openAssetDetail('resources', props.workspaceId, id)
      const pathNodes = findContextAssetPath(workbenchNodes, id)
      if (pathNodes.length > 1) {
        const expanded = new Set(explorerView.expandedIds ?? [])
        let changed = false
        for (const pathNode of pathNodes.slice(0, -1)) {
          if (!expanded.has(pathNode.id)) {
            expanded.add(pathNode.id)
            changed = true
          }
        }
        if (changed) {
          setExpandedIds('resources', props.workspaceId, [...expanded])
        }
      }
    }
  }

  async function handleDeleteResource(resourceId: string, options?: { permanent?: boolean }) {
    await props.onDeleteResource(resourceId, options)
    setInternalSelectedResourceId(current => current === resourceId ? undefined : current)
  }

  function handleSelectResource(resourceId: string) {
    setInternalSelectedResourceId(resourceId)
    if (props.onSelectResource) {
      props.onSelectResource(resourceId, target.temporary)
      return
    }
    const resource = loreResources.find(r => r.id === resourceId)
    if (resource) {
      handleSelectNode(resource.rootNode.id)
    }
  }

  if (props.routeResourceId && (target.unavailable || (props.routeAssetId && !findContextAssetNode([routeTargetResource!.rootNode], props.routeAssetId)))) {
    return <ResourceUnavailable message={props.t('promptResource.referenceUnavailable')} />
  }

  return (
    <>
    <AssetWorkbenchLayout
      t={props.t}
      deferHiddenDetail
      explorerWidth={explorerLayout.explorerWidth}
      hasSelection={hasDetailSelection}
      mobilePane={mobilePane}
      onMobilePaneChange={pane => setAssetPane('resources', props.workspaceId, pane)}
      header={(
        <div className={styles.header}>
          <PanelTabs
            activeId={scopeFilter}
            ariaLabel={props.t('context.authoring.views')}
            items={[
              { id: 'current', label: props.t('context.scope.currentCharacter') },
              { id: 'global', label: props.t('context.scope.global') },
              { id: 'all', label: props.t('context.scope.all') },
            ]}
            onChange={id => {
              setBindingOpen(false)
              setOpenedAllResourceId(undefined)
              setScopeFilter(id as 'current' | 'global' | 'all')
            }}
          />
        </div>
      )}
      toolbar={(
        <PromptResourceToolbar
          leadingActions={(
            <HelpPopover
              align="start"
              contentClassName={styles.loreStatusPopover}
              label={`${props.t('context.loreStatus.label')} · ${loreStatusSummary}`}
              side="bottom"
              trigger={(
                <span className={styles.loreStatusIconTrigger} data-tone={loreStatusTone}>
                  <BookCopy aria-hidden="true" />
                </span>
              )}
            >
              <div className={styles.loreStatusSection}>
                {props.activePreset ? (
                  <div className={styles.loreStatusRow}>
                    <span className={styles.loreStatusRowLabel}>{props.t('context.loreStatus.presetLabel')}</span>
                    <span className={styles.loreStatusRowValue}>{props.activePreset.name}</span>
                  </div>
                ) : null}
                <div className={styles.loreStatusPoolBlock}>
                  <div className={styles.loreStatusRow}>
                    <span className={styles.loreStatusRowLabel}>{props.t('context.loreStatus.cardPool')}</span>
                    <span className={styles.loreStatusRowValue} data-disabled={useCardLore ? undefined : 'true'}>
                      {useCardLore
                        ? props.t('context.loreStatus.poolEnabled', { count: cardPoolResources.length })
                        : props.t('context.loreStatus.poolDisabled')}
                    </span>
                  </div>
                  {useCardLore ? (
                    cardPoolResources.length > 0 ? (
                      <div className={styles.loreStatusBookList}>
                        {cardPoolResources.map(book => {
                          const summary = summarizeLoreResource(book)
                          return (
                            <button
                              key={book.id}
                              type="button"
                              className={styles.loreStatusBookBtn}
                              onClick={() => {
                                setScopeFilter('current')
                                handleSelectResource(book.id)
                              }}
                            >
                              <span className={styles.loreStatusBookName}>{book.rootNode.label}</span>
                              <span className={styles.loreStatusBookCount}>{props.t('context.bindings.entryCount', { count: summary.entries })}</span>
                            </button>
                          )
                        })}
                      </div>
                    ) : <span className={styles.loreStatusPoolEmpty}>{props.t('context.loreStatus.poolEmpty')}</span>
                  ) : null}
                </div>
                <div className={styles.loreStatusPoolBlock}>
                  <div className={styles.loreStatusRow}>
                    <span className={styles.loreStatusRowLabel}>{props.t('context.loreStatus.globalPool')}</span>
                    <span className={styles.loreStatusRowValue} data-disabled={useGlobalLore ? undefined : 'true'}>
                      {useGlobalLore
                        ? props.t('context.loreStatus.poolEnabled', { count: globalPoolResources.length })
                        : props.t('context.loreStatus.poolDisabled')}
                    </span>
                  </div>
                  {useGlobalLore ? (
                    globalPoolResources.length > 0 ? (
                      <div className={styles.loreStatusBookList}>
                        {globalPoolResources.map(book => {
                          const summary = summarizeLoreResource(book)
                          return (
                            <button
                              key={book.id}
                              type="button"
                              className={styles.loreStatusBookBtn}
                              onClick={() => {
                                setScopeFilter('global')
                                handleSelectResource(book.id)
                              }}
                            >
                              <span className={styles.loreStatusBookName}>{book.rootNode.label}</span>
                              <span className={styles.loreStatusBookCount}>{props.t('context.bindings.entryCount', { count: summary.entries })}</span>
                            </button>
                          )
                        })}
                      </div>
                    ) : <span className={styles.loreStatusPoolEmpty}>{props.t('context.loreStatus.poolEmpty')}</span>
                  ) : null}
                </div>
                {props.activePreset && props.onOpenPreset ? (
                  <button
                    type="button"
                    className={styles.loreStatusPresetLink}
                    onClick={() => props.onOpenPreset!(props.activePreset!.id)}
                  >
                    {props.t('context.loreStatus.openPreset')}
                    <ArrowUpRight size={12} aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              <div className={styles.loreStatusDivider} aria-hidden="true" />
              <div className={styles.loreLegendTitle}>{props.t('context.loreStatus.legendTitle')}</div>
              <ul className={styles.loreLegendList}>
                <li className={styles.loreLegendItem}>
                  <span className={styles.loreLegendDot} data-tone="always" aria-hidden="true" />
                  <span>{props.t('context.loreStatus.legendAlways')}</span>
                </li>
                <li className={styles.loreLegendItem}>
                  <span className={styles.loreLegendDot} data-tone="conditional" aria-hidden="true" />
                  <span>{props.t('context.loreStatus.legendConditional')}</span>
                </li>
                <li className={styles.loreLegendItem}>
                  <span className={styles.loreLegendDot} data-tone="manual" aria-hidden="true" />
                  <span>{props.t('context.loreStatus.legendOnDemand')}</span>
                </li>
              </ul>
            </HelpPopover>
          )}
          tokenSnapshot={tokenSnapshot}
          resourceKind="lore"
          resources={showAllBooksCatalog ? loreResources : targetResources}
          selectedResourceId={selectedResourceId}
          t={props.t}
          bindResourcesLabel={props.t(scopeFilter === 'global' ? 'context.globalBindings.action' : 'context.cardBindings.action')}
          onBindResources={scopeFilter === 'all' ? undefined : (scopeFilter === 'global' || props.card ? () => setBindingOpen(true) : undefined)}
          onCreate={props.onCreateResource}
          draftResourceIds={props.draftResourceIds}
          onDiscardDraft={props.onDiscardDraft}
          onRetryDraft={props.onRetryDraft}
          onDelete={handleDeleteResource}
          onDuplicate={props.onDuplicateResource}
          onImport={props.onImportResource}
          onSelect={id => {
            if (scopeFilter === 'all') setOpenedAllResourceId(id)
            handleSelectResource(id)
          }}
        />
      )}
      onExplorerWidthChange={width => setExplorerWidth('resources', width)}
      resizeLabel={props.t('context.resizeExplorer')}
      viewMode={explorerView.viewMode}
      explorer={(
        <div className={styles.resourceExplorer}>
          {unavailableBoundIds.map(id => <p key={id} role="status">{props.t('context.bindings.unavailable', { id })}</p>)}
          {showAllBooksCatalog ? (
            <div className={styles.allBooksCatalog}>
              <SearchField
                aria-label={props.t('context.allBooks.searchPlaceholder')}
                clearLabel={props.t('context.search.clear')}
                placeholder={props.t('context.allBooks.searchPlaceholder')}
                value={allBooksQuery}
                onChange={event => setAllBooksQuery(event.target.value)}
                onClear={() => setAllBooksQuery('')}
              />
              <div className={styles.allBooksList}>
                {(() => {
                  const normalized = normalizeSearchText(allBooksQuery)
                  const filtered = loreResources.filter(resource =>
                    !normalized || normalizeSearchText(resource.rootNode.label).includes(normalized),
                  )
                  if (filtered.length === 0) {
                    return <span className={styles.bindingEmpty}>{props.t('context.allBooks.empty')}</span>
                  }
                  return filtered.map(resource => {
                    const summary = summarizeLoreResource(resource)
                    const isGlobal = globalMountIds.has(resource.id) || resource.origin?.kind === 'builtin'
                    const isCurrent = cardResourceIds.has(resource.id)
                    const scopeBadge = isGlobal && isCurrent
                      ? props.t('context.scope.globalAndCurrent')
                      : isGlobal
                        ? props.t('context.scope.globalDefault')
                        : isCurrent
                          ? props.t('context.scope.currentCard')
                          : undefined
                    return (
                      <button
                        key={resource.id}
                        type="button"
                        className={styles.allBooksItem}
                        onClick={() => {
                          setOpenedAllResourceId(resource.id)
                          handleSelectResource(resource.id)
                        }}
                      >
                        <span className={styles.allBooksItemMain}>
                          <strong className={styles.allBooksItemTitle}>{resource.rootNode.label}</strong>
                          {scopeBadge ? <small className={styles.allBooksItemMeta}>{scopeBadge}</small> : null}
                        </span>
                        <small className={styles.allBooksItemCount}>
                          {props.t('context.bindings.entryCount', { count: summary.entries })}
                        </small>
                      </button>
                    )
                  })
                })()}
              </div>
            </div>
          ) : (
            <>
              {scopeFilter === 'all' && openedAllResource ? (
                <div className={styles.allBooksBackBar}>
                  <button
                    type="button"
                    className={styles.allBooksBackBtn}
                    onClick={() => setOpenedAllResourceId(undefined)}
                  >
                    <ArrowLeft size={14} aria-hidden="true" />
                    <span>{props.t('context.allBooks.back')}</span>
                  </button>
                </div>
              ) : null}
              <ContextAssetExplorer
            highlightQuery={props.globalSearchQuery}
            tokenSnapshot={tokenSnapshot}
            formatMeta={readLoreTreeMeta}
            revealId={props.routeResourceId ? props.routeAssetId ?? target.target?.rootNode.id : undefined}
            renderLabelSuffix={node => target.temporary && node.id === target.target?.rootNode.id
              ? <span className={styles.temporaryIndicator} tabIndex={0} role="img" aria-label={props.t('promptResource.temporaryHint')}>
                  <ScanEye size={14} aria-hidden="true" />
                  <span className={styles.temporaryHint} aria-hidden="true">{props.t('promptResource.temporaryHint')}</span>
                </span> : null}
            key={target.temporary ? `temporary:${props.routeResourceId}` : 'collection'}
            displayNodes={displayNodes}
            expandedIds={target.temporary ? temporaryExpandedIds : explorerView.expandedIds}
            query={searchQuery}
            scrollKey={`resources:${props.workspaceId}:${target.temporary ? props.routeResourceId : scopeFilter}`}
            selectedId={selectedId}
            t={props.t}
            virtualized
            workspaceId={props.workspaceId}
            onAddNode={props.onAddNode}
            onAddFolderNode={props.onAddFolderNode}
            onDeleteNode={async (id, currentSelectedId) => {
              const resource = loreResources.find(item => item.rootNode.id === id)
              if (!resource) return props.onDeleteNode(id, currentSelectedId)
              setDeleteError(undefined)
              setPermanentDelete(false)
              setPendingDelete(resource)
              return currentSelectedId
            }}
            onBatchToggleEnabled={props.onBatchToggleEnabled}
            onDuplicateNode={props.onDuplicateNode}
            onCopyToResource={props.onCopyNodeToResource && loreResources.length > 1 ? id => {
              const source = loreResources.find(r => Boolean(findContextAssetNode([r.rootNode], id)))
              if (source) setTransferState({ mode: 'copy', nodeId: id, sourceResourceId: source.id })
            } : undefined}
            onMoveToResource={props.onMoveNodeToResource && loreResources.length > 1 ? id => {
              const source = loreResources.find(r => Boolean(findContextAssetNode([r.rootNode], id)))
              if (source) setTransferState({ mode: 'move', nodeId: id, sourceResourceId: source.id })
            } : undefined}
            onRenameNode={props.onRenameNode}
            onExpandedIdsChange={expandedIds => target.temporary ? setTemporaryExpansion({ key: revealKey, ids: expandedIds }) : setExpandedIds('resources', props.workspaceId, expandedIds)}
            onMoveNode={(draggedId, targetId, position) => {
              props.onMoveNode(draggedId, targetId, position)
            }}
            onQueryChange={props.onSearchQueryChange}
            onSelectId={id => {
              if (id) handleSelectNode(id)
              else setSelectedId('resources', props.workspaceId, undefined)
            }}
            onToggleEnabled={(id, enabled) => {
              props.onCommitNode(id, { enabled })
            }}
          />
            </>
          )}
          <ResourceBindingDialog
            boundIds={boundIds}
            cards={props.cards}
            readonlyIds={readonlyGlobalIds}
            extensionInstallations={props.extensionInstallations}
            description={props.t(scopeFilter === 'global' ? 'context.globalBindings.description' : 'context.cardBindings.description')}
            open={bindingOpen}
            resources={bindingResources}
            t={props.t}
            title={props.t(scopeFilter === 'global' ? 'context.globalBindings.title' : 'context.cardBindings.title')}
            onChange={resourceIds => scopeFilter === 'global'
              ? props.onReplaceLoreMounts({ kind: 'manual', id: 'global' }, resourceIds.filter(id => !readonlyGlobalIds.has(id)))
              : props.onReplaceCardResources(props.card!.id, resourceIds, props.card!.version)}
            onClose={() => setBindingOpen(false)}
          />
          <LoreTransferDialog
            mode={transferState?.mode ?? 'copy'}
            open={Boolean(transferState)}
            resources={loreResources}
            sourceResourceId={transferState?.sourceResourceId}
            t={props.t}
            onClose={() => setTransferState(undefined)}
            onSelectTarget={async targetResourceId => {
              if (!transferState) return
              if (transferState.mode === 'copy') {
                await props.onCopyNodeToResource?.(transferState.nodeId, targetResourceId)
              } else {
                await props.onMoveNodeToResource?.(transferState.nodeId, targetResourceId)
              }
              setTransferState(undefined)
            }}
          />
        </div>
      )}
    >
      <div
        className={styles.viewContent}
        id={`${viewId}-lore-content`}
        role="tabpanel"
        aria-labelledby={`${viewId}-lore`}
      >
        <ContextAssetEditor
          activationEditable={selectedNode?.category === 'lore'}
          presets={props.resources.filter(resource => resource.resourceKind === 'preset')}
          editorMode={textEditorMode}
          metadataOpen={metadataOpen}
          node={selectedNode}
          revealMatch={props.searchMatch?.resourceId === selectedNodeResource?.id && props.searchMatch?.nodeId === selectedNode?.id
            ? props.searchMatch : undefined}
          pathNodes={findContextAssetPath(workbenchNodes, selectedNode?.id)}
          t={props.t}
          onChangeNode={props.onChangeNode}
          onCommitNode={props.onCommitNode}
          onEditorModeChange={setTextEditorMode}
          onMetadataOpenChange={setMetadataOpen}
        />
      </div>
    </AssetWorkbenchLayout>
    <Dialog closeLabel={defaultDialogT('common.close')}
      open={Boolean(pendingDelete)}
      role="alertdialog"
      title={props.t('promptResource.deleteConfirmTitle')}
      description={props.t('promptResource.deleteConfirmBody', { name: pendingDelete?.rootNode.label ?? '' })}
      dismissible={!deleting}
      onClose={() => setPendingDelete(undefined)}
      actions={<>
        <button type="button" disabled={deleting} onClick={() => setPendingDelete(undefined)}>{props.t('promptResource.cancel')}</button>
        <button type="button" disabled={deleting} onClick={async () => {
          if (!pendingDelete) return
          setDeleting(true)
          setDeleteError(undefined)
          try {
            await handleDeleteResource(pendingDelete.id, { permanent: permanentDelete })
            setPendingDelete(undefined)
          } catch (error) {
            setDeleteError(error instanceof Error ? error.message : String(error))
          } finally {
            setDeleting(false)
          }
        }}>{props.t('promptResource.confirmDelete')}</button>
      </>}
    >
      <label style={{ display: 'flex', alignItems: 'center', gap: '8px', fontSize: 'var(--loom-font-size-xs)', color: 'var(--loom-color-text-secondary)', cursor: 'pointer', marginTop: '4px' }}>
        <input checked={permanentDelete} disabled={deleting} type="checkbox" onChange={event => setPermanentDelete(event.target.checked)} />
        <span>直接永久删除（跳过回收站，无法恢复）</span>
      </label>
      {deleteError ? <p role="alert">{deleteError}</p> : null}
    </Dialog>
    </>
  )
}

function ResourceBindingDialog(props: {
  boundIds: string[]
  cards?: CharacterCardSummary[]
  readonlyIds?: ReadonlySet<string>
  extensionInstallations?: import('../../entities/index.js').ListExtensionInstallationsResult['installations']
  description: string
  open: boolean
  resources: PromptResource[]
  t: Translator
  title: string
  onChange(resourceIds: string[]): Promise<void>
  onClose(): void
}) {
  const [pending, setPending] = useState(false)
  const [query, setQuery] = useState('')
  const [error, setError] = useState<string>()
  const ownersByResourceId = useMemo(() => {
    const map = new Map<string, string[]>()
    for (const card of props.cards ?? []) {
      for (const resourceId of card.promptResourceIds ?? []) {
        const list = map.get(resourceId) ?? []
        if (!list.includes(card.name)) list.push(card.name)
        map.set(resourceId, list)
      }
    }
    return map
  }, [props.cards])
  const bound = props.boundIds.map(id => {
    const resource = props.resources.find(candidate => candidate.id === id)
    return { id, resource }
  })
  const available = props.resources.filter(resource => {
    if (resource.resourceKind !== 'lore' || props.boundIds.includes(resource.id)) return false
    const owners = ownersByResourceId.get(resource.id)?.join(' ') ?? ''
    return normalizeSearchText(`${resource.rootNode.label} ${owners}`).includes(normalizeSearchText(query))
  })

  async function change(ids: string[]) {
    setPending(true)
    setError(undefined)
    try {
      await props.onChange(ids)
      setQuery('')
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog closeLabel={defaultDialogT('common.close')} closeOnBackdrop description={props.description} open={props.open} title={props.title} onClose={props.onClose}>
      <div className={styles.bindingEditor}>
        {error ? <p role="alert">{error}</p> : null}
        <div className={styles.globalLoreOptions}>
          {bound.map(({ id, resource }) => {
            const isReadonly = Boolean(props.readonlyIds?.has(id))
            const origin = resource?.origin
            const isBuiltin = origin?.kind === 'builtin'
            const isExtension = origin?.kind === 'extension-package'
            const installation = origin?.kind === 'extension-package'
              ? props.extensionInstallations?.find(inst => inst.id === origin.installationId && inst.packageId === origin.packageId)
              : undefined
            const originLabel = isBuiltin
              ? props.t('promptResource.official')
              : isExtension
                ? (installation?.packageId ?? origin.packageId ?? props.t('directory.extensionContribution'))
                : undefined

            if (isReadonly) {
              return (
                <span key={id} className={styles.globalLorePillReadonly} title={originLabel}>
                  <span>{resource?.rootNode.label ?? props.t('context.bindings.unavailable', { id })}</span>
                  {originLabel ? <small className={styles.pillBadge}>{originLabel}</small> : null}
                </span>
              )
            }

            return (
              <button
                aria-label={props.t('context.bindings.remove', { id })}
                className={styles.globalLorePill}
                disabled={pending}
                key={id}
                type="button"
                onClick={() => void change(props.boundIds.filter(candidate => candidate !== id))}
              >
                <span>{resource?.rootNode.label ?? props.t('context.bindings.unavailable', { id })}</span>
                <X aria-hidden="true" size={12} />
              </button>
            )
          })}
        </div>
        {bound.some(item => !item.resource && !props.readonlyIds?.has(item.id)) ? (
          <button
            className={styles.removeUnavailableButton}
            disabled={pending}
            type="button"
            onClick={() => void change(bound.filter(item => item.resource || props.readonlyIds?.has(item.id)).map(item => item.id))}
          >
            <Trash2 aria-hidden="true" size={14} />
            {props.t('context.bindings.removeUnavailable')}
          </button>
        ) : null}
        <SearchField
          autoFocus
          aria-label={props.t('context.bindings.search')}
          clearLabel={props.t('context.search.clear')}
          disabled={pending}
          placeholder={props.t('context.bindings.searchPlaceholder')}
          value={query}
          onChange={event => setQuery(event.target.value)}
          onClear={() => setQuery('')}
        />
        <div className={styles.bindingResults}>
          {available.length === 0 ? (
            <span className={styles.bindingEmpty}>{props.t('context.bindings.noResults')}</span>
          ) : (
            available.map(resource => {
              const origin = resource.origin
              const isBuiltin = origin?.kind === 'builtin'
              const isExtension = origin?.kind === 'extension-package'
              const badgeLabel = isBuiltin
                ? props.t('promptResource.official')
                : isExtension
                  ? origin.packageId
                  : undefined
              const owners = ownersByResourceId.get(resource.id)
              const summary = summarizeLoreResource(resource)
              const metaParts = [
                owners && owners.length > 0 ? owners.join(' / ') : undefined,
                props.t('context.bindings.entryCount', { count: summary.entries }),
                summary.estimatedTokens > 0
                  ? props.t('context.bindings.tokenEstimate', { count: formatNumber(summary.estimatedTokens) })
                  : undefined,
              ].filter(Boolean)

              return (
                <button
                  className={styles.bindingItem}
                  disabled={pending}
                  key={resource.id}
                  type="button"
                  onClick={() => void change([...props.boundIds, resource.id])}
                >
                  <span className={styles.bindingItemMain}>
                    <strong className={styles.bindingItemLabel}>{resource.rootNode.label}</strong>
                    {metaParts.length > 0 ? (
                      <small className={styles.bindingItemMeta}>{metaParts.join(' · ')}</small>
                    ) : null}
                  </span>
                  {badgeLabel ? <small className={styles.bindingItemBadge}>{badgeLabel}</small> : null}
                </button>
              )
            })
          )}
        </div>
      </div>
    </Dialog>
  )
}

function LoreTransferDialog(props: {
  mode: 'copy' | 'move'
  open: boolean
  resources: PromptResource[]
  sourceResourceId?: string
  t: Translator
  onSelectTarget(targetResourceId: string): Promise<void>
  onClose(): void
}) {
  const [query, setQuery] = useState('')
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<string>()

  useEffect(() => {
    if (props.open) {
      setQuery('')
      setError(undefined)
    }
  }, [props.open])

  const targets = props.resources.filter(resource =>
    resource.id !== props.sourceResourceId
    && normalizeSearchText(resource.rootNode.label).includes(normalizeSearchText(query)),
  )

  async function handleSelect(targetResourceId: string) {
    setPending(true)
    setError(undefined)
    try {
      await props.onSelectTarget(targetResourceId)
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : String(caught))
    } finally {
      setPending(false)
    }
  }

  return (
    <Dialog
      closeLabel={defaultDialogT('common.close')}
      closeOnBackdrop={!pending}
      description={props.t('context.transfer.description')}
      dismissible={!pending}
      open={props.open}
      title={props.t(props.mode === 'copy' ? 'context.transfer.copyTitle' : 'context.transfer.moveTitle')}
      onClose={props.onClose}
    >
      <div className={styles.bindingEditor}>
        {error ? <p role="alert">{error}</p> : null}
        <SearchField
          autoFocus
          aria-label={props.t('context.transfer.searchPlaceholder')}
          clearLabel={props.t('context.search.clear')}
          disabled={pending}
          placeholder={props.t('context.transfer.searchPlaceholder')}
          value={query}
          onChange={event => setQuery(event.target.value)}
          onClear={() => setQuery('')}
        />
        <div className={styles.bindingResults}>
          {targets.length === 0 ? (
            <span className={styles.bindingEmpty}>{props.t('context.transfer.empty')}</span>
          ) : (
            targets.map(resource => {
              const summary = summarizeLoreResource(resource)
              return (
                <button
                  className={styles.bindingItem}
                  disabled={pending}
                  key={resource.id}
                  type="button"
                  onClick={() => void handleSelect(resource.id)}
                >
                  <strong className={styles.bindingItemLabel}>{resource.rootNode.label}</strong>
                  <small className={styles.bindingItemBadge}>
                    {props.t('context.bindings.entryCount', { count: summary.entries })}
                  </small>
                </button>
              )
            })
          )}
        </div>
      </div>
    </Dialog>
  )
}
