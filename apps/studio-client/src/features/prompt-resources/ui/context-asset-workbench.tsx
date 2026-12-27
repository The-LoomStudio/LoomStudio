import { isPromptMessageSequence } from '@loom-studio/shared'
import { findContextAssetPath, flattenContextAssetNodes, readContextAssetDisabledAncestors } from '../model/context-asset-tree.js'
import { canMoveContextAssetNode } from '../model/tree-ops.js'
import { SearchHighlight } from '../../../shared/ui/search-highlight.js'
import type { SearchReveal } from '../../../shared/lib/search-match.js'
import { useContext, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { IconButton } from '@loom-studio/ui'
import { Ban, ChevronsDownUp, LocateFixed, ToggleLeft, ToggleRight } from 'lucide-react'
import type { ContextAssetNode, PromptResource } from '../../../entities/index.js'
import { useRestorableScroll } from '../../../shared/hooks/use-restorable-scroll.js'
import { formatNumber, type Translator } from '../../../shared/i18n/index.js'
import { FileTree } from '../../../shared/ui/file-tree/file-tree.js'
import type { LongTextEditorMode } from '../../../shared/ui/long-text-editor/long-text-editor-model.js'
import { ContextAssetDetail, isReadOnlyDetailNode } from './context-asset-detail/context-asset-detail.js'
import { ContextAssetDetailHeader } from './context-asset-detail-header/context-asset-detail-header.js'
import { ContextAssetSearch } from './context-asset-search/context-asset-search.js'
import {
  canToggleContextAssetEnabled,
  readContextAssetToggleLabel,
  isReadOnlyContextAssetTreeNode,
  readContextAssetTreeActions,
  renderContextAssetLifecycleIndicator,
  renderContextAssetTreeIcon,
  resolveVirtualDisplayName,
} from './context-asset-tree.js'
import { LoreAnchorDialog } from './lore-anchor-dialog.js'
import styles from './context-asset-workbench.module.scss'
import { StudioPanelActive } from '../../../shared/studio-shell/studio-panel-active.js'
import { ResourceTokenSummary, TextTokenSummary } from './resource-token-summary.js'
import type { ResourceTokenSnapshot } from '../model/use-resource-token-snapshot.js'

type MovePosition = 'before' | 'inside' | 'after'

function readAnchorId(node: ContextAssetNode): string | undefined {
  if (node.kind !== 'virtual') return undefined
  return node.capabilities?.targetAnchorId || (node.label.startsWith('@') ? node.label : undefined)
}

function readTreeLabel(node: ContextAssetNode): string {
  return readAnchorId(node) ?? resolveVirtualDisplayName(node.label, node.kind)
}

export function ContextAssetExplorer(props: {
  tokenSnapshot?: ResourceTokenSnapshot
  active?: boolean
  hideRootNode?: boolean
  highlightQuery?: string
  highlightMessages?: boolean
  formatMeta?: (node: ContextAssetNode) => string | undefined
  displayNodes: ContextAssetNode[]
  expandedIds?: string[]
  query: string
  selectedId?: string
  revealId?: string
  renderLabelSuffix?(node: ContextAssetNode): ReactNode
  t: Translator
  variant?: 'tree' | 'flat'
  virtualized?: boolean
  scrollKey: string
  workspaceId: string
  onAddNode(parentId: string): Promise<string | undefined>
  onAddFolderNode?(parentId: string): Promise<string | undefined>
  onAddAnchorNode?(parentId: string): Promise<string | undefined>
  onAddMessageSequenceNode?(parentId: string): Promise<string | undefined>
  onAddMessageBlockNode?(parentId: string, role?: 'system' | 'user' | 'assistant'): Promise<string | undefined>
  onDeleteNode(id: string, selectedId?: string): Promise<string | undefined>
  onDuplicateNode(id: string): Promise<string | undefined>
  onCopyToResource?(id: string): void
  onMoveToResource?(id: string): void
  onExpandedIdsChange(ids: string[]): void
  onMoveNode(draggedId: string, targetId: string, position: MovePosition): void
  onQueryChange(query: string): void
  onRenameNode?(id: string, newLabel: string): Promise<void>
  onSelectId(id?: string): void
  onToggleEnabled(id: string, enabled: boolean): void
  onBatchToggleEnabled?(ids: string[], enabled: boolean): Promise<{ failedIds: string[]; error?: string }>
  onChangeRole?(id: string, role: 'system' | 'user' | 'assistant'): void
}) {
  const panelActive = useContext(StudioPanelActive)
  const active = panelActive && props.active !== false
  const selectionContext = { workspaceId: props.workspaceId, scrollKey: props.scrollKey, selectedId: props.selectedId, revealId: props.revealId, active }
  // A return to the same node is a new visit, not permission for an older write to select it.
  const selectionRef = useRef(selectionContext)
  if (selectionRef.current.workspaceId !== selectionContext.workspaceId
    || selectionRef.current.scrollKey !== selectionContext.scrollKey
    || selectionRef.current.selectedId !== selectionContext.selectedId
    || selectionRef.current.revealId !== selectionContext.revealId
    || selectionRef.current.active !== selectionContext.active) selectionRef.current = selectionContext
  const disabledAncestors = readContextAssetDisabledAncestors(props.displayNodes)
  const [editingId, setEditingId] = useState<string>()
  const [anchorRootId, setAnchorRootId] = useState<string>()
  const anchorRoot = props.displayNodes.find(node => node.id === anchorRootId && node.category === 'lore-root')
  useEffect(() => {
    if (anchorRootId && !anchorRoot) setAnchorRootId(undefined)
  }, [anchorRootId, anchorRoot])
  const [error, setError] = useState<string>()
  const mountedRef = useRef(true)
  useEffect(() => {
    mountedRef.current = true
    return () => { mountedRef.current = false }
  }, [])
  const scroll = useRestorableScroll<HTMLDivElement>(props.scrollKey)
  const selectNode = (node: ContextAssetNode) => {
    selectionRef.current = { ...selectionRef.current }
    props.onSelectId(node.id)
  }
  const canSelectResult = (context: typeof selectionContext) => mountedRef.current && context.active && selectionRef.current === context
  const selectCreated = async (create: Promise<string | undefined>, parentId?: string) => {
    const context = selectionRef.current
    setError(undefined)
    const ensureExpanded = (targetParentId?: string) => {
      if (!targetParentId || !props.onExpandedIdsChange) return
      const path = findContextAssetPath(props.displayNodes, targetParentId)
      const currentExpanded = new Set(props.expandedIds ?? [])
      let changed = false
      for (const node of path) {
        if (!currentExpanded.has(node.id)) {
          currentExpanded.add(node.id)
          changed = true
        }
      }
      if (!currentExpanded.has(targetParentId)) {
        currentExpanded.add(targetParentId)
        changed = true
      }
      if (changed) {
        props.onExpandedIdsChange([...currentExpanded])
      }
    }
    try {
      ensureExpanded(parentId)
      const id = await create
      if (id && canSelectResult(context)) {
        ensureExpanded(parentId)
        props.onSelectId(id)
        setEditingId(id)
      }
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : String(caught))
    }
  }
  const deleteNode = async (id: string) => {
    const context = selectionRef.current
    setError(undefined)
    try {
      const selectedId = await props.onDeleteNode(id, props.selectedId)
      if (canSelectResult(context)) props.onSelectId(selectedId)
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : String(caught))
    }
  }
  const handleEditCommit = async (id: string, newLabel: string) => {
    setError(undefined)
    try {
      await props.onRenameNode?.(id, newLabel)
      if (mountedRef.current) setEditingId(current => current === id ? undefined : current)
    } catch (caught) {
      if (mountedRef.current) setError(caught instanceof Error ? caught.message : String(caught))
    }
  }
  const handleEditCancel = () => {
    setEditingId(undefined)
  }
  const [manualReveal, setManualReveal] = useState<{ id: string; token: number }>()
  useEffect(() => {
    setManualReveal(undefined)
  }, [props.revealId, props.workspaceId])

  const selectedPath = useMemo(
    () => (props.selectedId ? findContextAssetPath(props.displayNodes, props.selectedId) : []),
    [props.displayNodes, props.selectedId],
  )
  const collapsibleTarget = useMemo(() => {
    if (props.displayNodes.length === 1) {
      const root = props.displayNodes[0]!
      const innerExpandable = new Set(
        flattenContextAssetNodes(root.children ?? [])
          .filter(node => Boolean(node.children))
          .map(node => node.id),
      )
      return {
        canCollapse: (props.expandedIds ?? []).some(id => innerExpandable.has(id)),
        collapsedIds: root.children ? [root.id] : [],
      }
    }
    const allExpandable = new Set(
      flattenContextAssetNodes(props.displayNodes)
        .filter(node => Boolean(node.children))
        .map(node => node.id),
    )
    return {
      canCollapse: (props.expandedIds ?? []).some(id => allExpandable.has(id)),
      collapsedIds: [] as string[],
    }
  }, [props.displayNodes, props.expandedIds])

  const searching = props.query.trim().length > 0
  const handleRevealSelected = () => {
    if (!props.selectedId || selectedPath.length === 0) return
    if (searching) props.onQueryChange('')
    const nextExpanded = new Set(props.expandedIds ?? [])
    let changed = false
    for (const ancestor of selectedPath.slice(0, -1)) {
      if (!nextExpanded.has(ancestor.id)) {
        nextExpanded.add(ancestor.id)
        changed = true
      }
    }
    if (changed) props.onExpandedIdsChange([...nextExpanded])
    setManualReveal(current => ({ id: props.selectedId!, token: (current?.token ?? 0) + 1 }))
  }
  const handleCollapseAll = () => {
    if (!collapsibleTarget.canCollapse) return
    props.onExpandedIdsChange(collapsibleTarget.collapsedIds)
    scroll.ref.current?.scrollTo({ top: 0 })
  }
  const activeManualReveal = manualReveal?.id === props.selectedId ? manualReveal : undefined

  const treeNodes = useMemo(
    () => (props.hideRootNode && props.displayNodes.length === 1 ? (props.displayNodes[0]?.children ?? []) : props.displayNodes),
    [props.displayNodes, props.hideRootNode],
  )

  return (
    <ContextAssetSearch
      key={props.workspaceId}
      nodes={treeNodes}
      query={props.query}
      t={props.t}
      toolbarActions={(
        <>
          <IconButton
            size="small"
            disabled={selectedPath.length === 0}
            aria-label={props.t('context.tree.revealSelected')}
            onClick={handleRevealSelected}
          >
            <LocateFixed size={15} aria-hidden="true" />
          </IconButton>
          <IconButton
            size="small"
            disabled={searching || !collapsibleTarget.canCollapse}
            aria-label={props.t('context.tree.collapseAll')}
            onClick={handleCollapseAll}
          >
            <ChevronsDownUp size={15} aria-hidden="true" />
          </IconButton>
        </>
      )}
      onQueryChange={props.onQueryChange}
      onSelect={selectNode}
    >
      <div ref={scroll.attach} className={styles.explorerContent} onScroll={scroll.onScroll}>
        {error ? <p role="alert">{error}</p> : null}
        <FileTree canOpenFolderDetails={() => true}
          iconDomain="lore"
          key={props.workspaceId}
          active={active}
          canBatchSelect={item => !isReadOnlyContextAssetTreeNode(item as ContextAssetNode) && !['folder', 'module', 'slot'].includes(item.kind ?? '')}
          getBatchActions={selected => [
            ...(props.onBatchToggleEnabled ? ([true, false] as const).map(enabled => ({
              id: enabled ? 'enable' : 'disable', label: props.t(enabled ? 'common.batchEnable' : 'common.batchDisable'),
              disabled: !selected.every(node => canToggleContextAssetEnabled(node as ContextAssetNode)),
              run: (nodes: typeof selected) => props.onBatchToggleEnabled!(nodes.map(node => node.id), enabled),
            })) : []),
            { id: 'delete', label: props.t('common.batchDelete'), tone: 'danger', confirm: true, run: async nodes => {
              const context = selectionRef.current
              const failedIds: string[] = []
              const errors: string[] = []
              let selectedId = props.selectedId
              for (const node of nodes) {
                try { selectedId = await props.onDeleteNode(node.id, selectedId) }
                catch (cause) { failedIds.push(node.id); errors.push(`${node.label}: ${cause instanceof Error ? cause.message : String(cause)}`) }
              }
              if (canSelectResult(context)) props.onSelectId(selectedId)
              return { failedIds, error: errors.join('\n') }
            } },
          ]}
          highlightMessages={props.highlightMessages}
          renderLabel={node => (
            <span className={readAnchorId(node as ContextAssetNode) ? styles.treeAnchorId : undefined}>
              <SearchHighlight text={readTreeLabel(node as ContextAssetNode)} query={props.highlightQuery ?? ''} />
            </span>
          )}
          editingId={editingId}
          onEditCommit={handleEditCommit}
          onEditCancel={handleEditCancel}
          ariaLabel={props.t('context.explorerLabel')}
          expandedIds={props.expandedIds ?? []}
          getDisclosureLabel={(item, expanded) => props.t(expanded ? 'context.tree.collapse' : 'context.tree.expand', { label: item.label })}
          getDragLabel={item => props.t('context.tree.drag', { label: item.label })}
          getVirtualScrollElement={() => scroll.ref.current}
          getActions={item => {
            const path = findContextAssetPath(props.displayNodes, item.id)
            const inheritedCategory = [...path].reverse().find(node => node.category)?.category
            const category = inheritedCategory === 'preset-root' ? 'preset' : inheritedCategory
            const root = path[0]
            return readContextAssetTreeActions({ ...item, category, ...((item as ContextAssetNode).category === 'preset-root' ? { kind: 'module' } : {}) } as ContextAssetNode, {
              insideMessage: path.some(node => node.kind === 'message'),
              hasMessageSequence: root ? flattenContextAssetNodes([root]).some(isPromptMessageSequence) : false,
              onAddMessageSequence: props.onAddMessageSequenceNode ? async parentId => selectCreated(props.onAddMessageSequenceNode!(parentId), parentId) : undefined,
              onAdd: async parentId => selectCreated(props.onAddNode(parentId), parentId),
              onAddFolder: props.onAddFolderNode ? async parentId => selectCreated(props.onAddFolderNode!(parentId), parentId) : undefined,
              onAddAnchor: props.onAddAnchorNode ? async parentId => selectCreated(props.onAddAnchorNode!(parentId), parentId) : undefined,
              onAddMessageBlock: props.onAddMessageBlockNode ? async parentId => selectCreated(props.onAddMessageBlockNode!(parentId), parentId) : undefined,
              onDelete: deleteNode,
              onDuplicate: async id => {
                const path = findContextAssetPath(props.displayNodes, id)
                const parentId = path.length > 1 ? path.at(-2)?.id : undefined
                return selectCreated(props.onDuplicateNode(id), parentId)
              },
              onCopyToResource: props.onCopyToResource,
              onMoveToResource: props.onMoveToResource,
              onRename: id => setEditingId(id),
              onViewAnchors: root?.id === item.id ? setAnchorRootId : undefined,
              onChangeRole: props.onChangeRole,
              t: props.t,
            })
          }}
          hasActions={item => (item as ContextAssetNode).category === 'lore-root' || !isReadOnlyContextAssetTreeNode(item as ContextAssetNode)}
          isMuted={item => (item as ContextAssetNode).enabled === false || disabledAncestors.has(item.id)}
          formatLabel={node => readTreeLabel(node as ContextAssetNode)}
          formatMeta={node => {
            const meta = props.formatMeta?.(node as ContextAssetNode)
            const count = props.tokenSnapshot?.summary?.nodes.get(node.id)
            const countLabel = count && (node as ContextAssetNode).kind !== 'virtual'
              ? `${formatNumber(count.enabled)} tokens`
              : undefined
            return [meta, countLabel].filter(Boolean).join(' · ') || undefined
          }}
          moreActionsLabel={props.t('context.actionMore')}
          nodes={treeNodes}
          onExpandedIdsChange={props.onExpandedIdsChange}
          canDrop={(sourceId, targetId, position) => canMoveContextAssetNode(props.displayNodes, sourceId, targetId, position)}
          canDrag={node => node.kind !== 'module' && (node as ContextAssetNode).category !== 'preset-root' && !isReadOnlyContextAssetTreeNode(node as ContextAssetNode)}
          onMoveNode={props.onMoveNode}
          onPasteNode={(sourceId, targetNode) => {
            void (async () => {
              setError(undefined)
              try {
                const duplicatedId = await props.onDuplicateNode(sourceId)
                if (!duplicatedId) return
                if (targetNode.id !== sourceId) {
                  if (canMoveContextAssetNode(props.displayNodes, sourceId, targetNode.id, 'inside')) {
                    const currentExpanded = new Set(props.expandedIds ?? [])
                    if (!currentExpanded.has(targetNode.id)) {
                      currentExpanded.add(targetNode.id)
                      props.onExpandedIdsChange([...currentExpanded])
                    }
                    props.onMoveNode(duplicatedId, targetNode.id, 'inside')
                  } else if (canMoveContextAssetNode(props.displayNodes, sourceId, targetNode.id, 'after')) {
                    props.onMoveNode(duplicatedId, targetNode.id, 'after')
                  }
                }
                props.onSelectId(duplicatedId)
              } catch (caught) {
                if (mountedRef.current) setError(caught instanceof Error ? caught.message : String(caught))
              }
            })()
          }}
          onToggleEnabled={item => {
            const node = item as ContextAssetNode
            if (canToggleContextAssetEnabled(node)) {
              props.onToggleEnabled(node.id, node.enabled === false)
            }
          }}
          onSelect={item => selectNode(item as ContextAssetNode)}
          renderIcon={(item, expanded) => renderContextAssetTreeIcon(item as ContextAssetNode, expanded, props.t)}
          renderLabelSuffix={item => {
            const node = item as ContextAssetNode
            const anchorId = readAnchorId(node)
            const suffix = props.renderLabelSuffix?.(node)
            if (suffix) return suffix
            if (!anchorId || anchorId === node.label) return null
            return <span className={styles.treeAnchorBadge} title={node.label}><SearchHighlight text={node.label} query={props.highlightQuery ?? ''} /></span>
          }}
          renderMetaLeading={item => renderContextAssetLifecycleIndicator(item as ContextAssetNode, props.t)}
          renderTrailing={item => {
            const node = item as ContextAssetNode
            const ancestor = disabledAncestors.get(node.id)
            const inheritedReason = ancestor ? props.t('context.disabledByAncestor', { label: ancestor.label }) : undefined
            const toggleable = canToggleContextAssetEnabled(node)
            if (!toggleable && !inheritedReason) return null
            const enabled = node.enabled !== false
            const label = readContextAssetToggleLabel(node, props.t)
            const hint = [label, node.kind === 'folder' ? props.t('context.groupEnableHint') : undefined, inheritedReason].filter(Boolean).join(' · ')
            return <>
              {inheritedReason && <span className={styles.treeInheritedState} title={inheritedReason} role="img" aria-label={inheritedReason}><Ban size={14} aria-hidden="true" /></span>}
              {toggleable && <button type="button" className={styles.treeToggle} aria-label={`${label} ${node.label}`}
              aria-pressed={enabled} title={hint} onClick={event => {
                event.stopPropagation()
                props.onToggleEnabled(node.id, !enabled)
              }}>
              {enabled ? <ToggleRight aria-hidden="true" /> : <ToggleLeft aria-hidden="true" />}
            </button>}
            </>
          }}
          revealId={activeManualReveal ? activeManualReveal.id : props.revealId}
          revealToken={activeManualReveal?.token}
          selectedId={props.selectedId}
          variant={props.variant}
          virtualized={props.virtualized}
        />
      </div>
      {anchorRoot && <LoreAnchorDialog root={anchorRoot} t={props.t} onClose={() => setAnchorRootId(undefined)} />}
    </ContextAssetSearch>
  )
}


export function ContextAssetEditor(props: {
  tokenNode?: ContextAssetNode
  tokenIncomplete?: boolean
  activationEditable: boolean
  allowTargetAnchor?: boolean
  compactVirtualNotes?: boolean
  editorMode: LongTextEditorMode
  revealMatch?: SearchReveal
  metadataOpen: boolean
  node?: ContextAssetNode
  presets?: PromptResource[]
  pathNodes?: ContextAssetNode[]
  t: Translator
  onChangeNode(id: string, partial: Partial<ContextAssetNode>): void
  onCommitNode(id: string, partial: Partial<ContextAssetNode>): void
  onEditorModeChange(mode: LongTextEditorMode): void
  onMetadataOpenChange(open: boolean): void
}) {
  const node = props.node
  const [committedBody, setCommittedBody] = useState(node?.body ?? '')
  useEffect(() => {
    setCommittedBody(node?.body ?? '')
  }, [node?.id])

  const handleCommitNode = (partial: Partial<ContextAssetNode>) => {
    if (partial.body !== undefined) {
      setCommittedBody(partial.body)
    }
    if (node) props.onCommitNode(node.id, partial)
  }

  const pathNodes = props.pathNodes ?? []
  const sourceTokenNode = props.tokenNode ?? node
  const tokenNode = sourceTokenNode?.kind === 'script' ? { ...sourceTokenNode, kind: 'entry' } : sourceTokenNode
  const countRoot = tokenNode ? pathNodes.filter(parent => parent.id !== node?.id)
    .reduceRight((child, parent) => ({ ...parent, children: [child] }), tokenNode) : undefined
  const tokenScope = `${node?.id}:${pathNodes.map(item => item.id).join('/')}`
  const tokenSummary = node?.kind === 'entry' || node?.kind === 'script'
    ? <TextTokenSummary text={committedBody} scope={tokenScope} t={props.t} />
    : countRoot ? <ResourceTokenSummary roots={[countRoot]}
      scope={tokenScope} t={props.t} incomplete={props.tokenIncomplete} /> : undefined

  return (
    <div className={styles.detailColumn} data-loom-component="context-detail-editor">
      <ContextAssetDetailHeader
        metadataOpen={props.metadataOpen}
        node={node}
        pathNodes={pathNodes}
        readOnly={node ? isReadOnlyDetailNode(node) : false}
        toggleEnabled={canToggleContextAssetEnabled(node)}
        t={props.t}
        onChangeLabel={label => {
          if (!node) return
          props.onChangeNode(node.id, { label })
        }}
        onCommitLabel={label => handleCommitNode({ label })}
        onEnabledChange={enabled => {
          if (!node) return
          props.onChangeNode(node.id, { enabled })
          handleCommitNode({ enabled })
        }}
        onMetadataOpenChange={props.onMetadataOpenChange}
      />
      {!node ? <div className={styles.emptyState}>{props.t('context.emptyBody')}</div> : (
        <ContextAssetDetail
          headerExtra={tokenSummary}
          inheritedDisabled={pathNodes.some(parent => parent.id !== node.id && parent.enabled === false)}
          activationEditable={props.activationEditable}
          allowTargetAnchor={props.allowTargetAnchor}
          compactVirtualNotes={props.compactVirtualNotes}
          metadataOpen={props.metadataOpen}
          editorMode={props.editorMode}
          revealMatch={props.revealMatch}
          node={node}
          presets={props.presets}
          onChangeNode={partial => props.onChangeNode(node.id, partial)}
          onCommitNode={handleCommitNode}
          onMetadataOpenChange={props.onMetadataOpenChange}
          onEditorModeChange={props.onEditorModeChange}
          t={props.t}
        />
      )}
    </div>
  )
}
