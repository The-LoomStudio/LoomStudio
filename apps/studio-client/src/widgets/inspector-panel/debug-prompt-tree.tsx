import { useCallback, useMemo, useState } from 'react'
import {
  Anchor,
  BookOpen,
  Bot,
  ChevronDown,
  ChevronRight,
  Code2,
  Cog,
  FileText,
  Folder,
  FolderOpen,
  MessagesSquare,
  UserRound,
  Wrench,
} from 'lucide-react'
import { SearchField, Tabs } from '@loom-studio/ui'
import type { AgentPreset, ProviderAccount } from '../../entities/index.js'
import { AgentPresetPicker } from '../agent-chat-panel/agent-preset-picker.js'
import { formatNumber, type Translator } from '../../shared/i18n/index.js'
import { FileTree, type FileTreeNode } from '../../shared/ui/file-tree/file-tree.js'
import type {
  DebugActivationTone,
  DebugPreviewProjection,
  DebugPromptNode,
  TokenBucketId,
} from '../../features/debug-inspector/model/project-prompt-tree.js'
import type { DebugPreviewDiff } from '../../features/debug-inspector/model/diff-preview.js'
import type { DebugSessionOption } from './debug-header-controls.js'
import type { DebugNodeSelection } from './debug-node-detail.js'
import styles from './inspector-panel.module.scss'

export type DebugPromptTreeProps = {
  projection: DebugPreviewProjection
  previewDiff: DebugPreviewDiff | null
  previewStatus: 'idle' | 'loading' | 'ready' | 'error'
  hasStateOverrides: boolean
  selection: DebugNodeSelection
  sessions?: DebugSessionOption[]
  effectiveSessionId?: string
  activeSessionOption?: DebugSessionOption
  presets?: AgentPreset[]
  providers?: ProviderAccount[]
  defaultPresetId?: string
  effectivePresetId?: string
  presetIdOverride?: string
  onSelect(selection: DebugNodeSelection): void
  onSelectSession(sessionId: string): void
  onPresetIdOverride(presetId: string | undefined): void
  onOpenResource?(resourceId: string, nodeId?: string): void
  t: Translator
}

function tokenSegmentClass(id: TokenBucketId): string {
  switch (id) {
    case 'preset': return styles.tokenSegPreset
    case 'memory': return styles.tokenSegMemory
    case 'lore': return styles.tokenSegLore
    case 'narrative': return styles.tokenSegNarrative
    case 'tools': return styles.tokenSegTools
  }
}

function activationLampClass(tone: DebugActivationTone): string {
  if (tone === 'always') return styles.lampAlways
  if (tone === 'conditional') return styles.lampConditional
  return styles.lampManual
}

function activationLampTitle(tone: DebugActivationTone): string {
  if (tone === 'always') return '常驻激活（蓝灯）'
  if (tone === 'conditional') return '条件 / 关键词命中（绿灯）'
  return '手动 / AI 检索（白灯）'
}

function renderPromptTreeIcon(node: DebugPromptNode, expanded: boolean) {
  if (node.nodeKind === 'module') return <Bot size={14} aria-hidden="true" />
  if (node.nodeKind === 'anchor-group') return <BookOpen size={14} aria-hidden="true" />
  if (node.nodeKind === 'folder') {
    return expanded ? <FolderOpen size={14} aria-hidden="true" /> : <Folder size={14} aria-hidden="true" />
  }
  if (node.nodeKind === 'virtual') {
    return <Anchor size={14} className={styles.treeAnchorIcon} aria-hidden="true" />
  }
  if (node.nodeKind === 'message') {
    if (node.role === 'system') return <Cog size={14} aria-hidden="true" />
    if (node.role === 'assistant') return <Bot size={14} aria-hidden="true" />
    if (node.role === 'user') return <UserRound size={14} aria-hidden="true" />
    return <MessagesSquare size={14} aria-hidden="true" />
  }
  const lampClass = activationLampClass(node.activationTone)
  const lampTitle = activationLampTitle(node.activationTone)
  if (node.nodeKind === 'script') {
    return (
      <span className={lampClass} title={lampTitle}>
        <Code2 size={14} aria-hidden="true" />
      </span>
    )
  }
  return (
    <span className={lampClass} title={lampTitle}>
      <FileText size={14} aria-hidden="true" />
    </span>
  )
}

function filterPromptTree(nodes: DebugPromptNode[], needle: string): DebugPromptNode[] {
  const result: DebugPromptNode[] = []
  for (const node of nodes) {
    const filteredChildren = filterPromptTree(node.children, needle)
    const injectedHit = (node.injectedEntries ?? []).some(entry =>
      `${entry.label} ${entry.rendered ?? ''} ${entry.reason ?? ''}`.toLowerCase().includes(needle),
    )
    const haystack = `${node.label} ${node.anchorId ?? ''} ${node.rendered ?? ''} ${node.original ?? ''} ${node.reason ?? ''}`.toLowerCase()
    if (haystack.includes(needle) || injectedHit || filteredChildren.length > 0) {
      result.push({ ...node, children: filteredChildren })
    }
  }
  return result
}

function toFileTreeNodes(nodes: DebugPromptNode[], map: Map<string, DebugPromptNode>): FileTreeNode[] {
  return nodes.map(node => {
    map.set(node.id, node)
    const isContainer = node.children.length > 0
    const kind = node.nodeKind === 'message'
      ? 'message'
      : node.nodeKind === 'virtual'
        ? 'virtual'
        : node.nodeKind === 'folder' || node.nodeKind === 'module'
          ? 'folder'
          : 'entry'
    return {
      id: node.id,
      label: node.label,
      kind,
      container: isContainer,
      capabilities: node.role ? { roleHint: node.role } : undefined,
      children: isContainer ? toFileTreeNodes(node.children, map) : undefined,
    }
  })
}

function collectExpandableIds(nodes: DebugPromptNode[]): string[] {
  const ids: string[] = []
  for (const node of nodes) {
    if (node.children.length > 0) {
      ids.push(node.id)
      ids.push(...collectExpandableIds(node.children))
    }
  }
  return ids
}

export function DebugPromptTree({
  projection,
  previewDiff,
  previewStatus,
  hasStateOverrides,
  selection,
  sessions,
  effectiveSessionId,
  activeSessionOption,
  presets,
  providers,
  defaultPresetId,
  effectivePresetId,
  presetIdOverride,
  onSelect,
  onSelectSession,
  onPresetIdOverride,
  onOpenResource,
  t,
}: DebugPromptTreeProps) {
  const [masterFilter, setMasterFilter] = useState('')
  const [toolsTreeOpen, setToolsTreeOpen] = useState(true)
  const [collapsedTreeIds, setCollapsedTreeIds] = useState<Set<string>>(() => new Set())

  const normalizedMasterFilter = masterFilter.trim().toLowerCase()
  const filteredPromptTree = useMemo(
    () => (normalizedMasterFilter ? filterPromptTree(projection.promptTree, normalizedMasterFilter) : projection.promptTree),
    [projection.promptTree, normalizedMasterFilter],
  )
  const { fileTreeNodes, promptNodeById, allExpandableIds } = useMemo(() => {
    const map = new Map<string, DebugPromptNode>()
    const nodes = toFileTreeNodes(filteredPromptTree, map)
    const expandable = collectExpandableIds(filteredPromptTree)
    return { fileTreeNodes: nodes, promptNodeById: map, allExpandableIds: expandable }
  }, [filteredPromptTree])

  const expandedTreeIds = useMemo(() => {
    if (normalizedMasterFilter) return allExpandableIds
    return allExpandableIds.filter(id => !collapsedTreeIds.has(id))
  }, [allExpandableIds, collapsedTreeIds, normalizedMasterFilter])

  const handleExpandedTreeIdsChange = useCallback((nextExpandedIds: string[]) => {
    const expandedSet = new Set(nextExpandedIds)
    setCollapsedTreeIds(new Set(allExpandableIds.filter(id => !expandedSet.has(id))))
  }, [allExpandableIds])

  const filteredToolNodes = useMemo(
    () => (normalizedMasterFilter
      ? projection.toolNodes.filter(tool => `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(normalizedMasterFilter))
      : projection.toolNodes),
    [projection.toolNodes, normalizedMasterFilter],
  )
  const filteredMissedBuckets = useMemo(() => {
    if (!normalizedMasterFilter) return projection.missedLoreBuckets
    return projection.missedLoreBuckets.map(bucket => ({
      ...bucket,
      items: bucket.items.filter(item =>
        `${item.label} ${item.reason} ${item.content ?? ''}`.toLowerCase().includes(normalizedMasterFilter),
      ),
    }))
  }, [projection.missedLoreBuckets, normalizedMasterFilter])
  const filteredMissedCount = useMemo(
    () => filteredMissedBuckets.reduce((sum, b) => sum + b.items.length, 0),
    [filteredMissedBuckets],
  )

  return (
              <aside className={styles.masterPane} aria-label="提示词编排树">
                {/* Active Session & Native AgentPresetPicker */}
                <div className={styles.presetContextSection}>
                  <div className={styles.presetContextHeader}>
                    {sessions && sessions.length > 1 ? (
                      <Tabs<string>
                        activeId={effectiveSessionId ?? sessions[0]!.id}
                        onChange={id => {
                          onSelectSession(id)
                          onPresetIdOverride(undefined)
                        }}
                        ariaLabel="预览目标会话"
                        size="compact"
                        items={sessions.map(session => ({
                          id: session.id,
                          label: session.kind === 'narrative' ? '剧情' : '助手',
                        }))}
                      />
                    ) : (
                      <span className={styles.presetContextLabel}>
                        {activeSessionOption?.kind === 'agent'
                          ? '助手预设'
                          : activeSessionOption?.kind === 'narrative'
                            ? '剧情预设'
                            : '当前预设'}
                      </span>
                    )}
                    {presetIdOverride ? (
                      <span className={styles.presetContextMeta}>
                        <span className={styles.presetOverrideTag}>临时试跑</span>
                        <button
                          type="button"
                          className={styles.presetResetButton}
                          onClick={() => onPresetIdOverride(undefined)}
                        >
                          恢复
                        </button>
                      </span>
                    ) : null}
                  </div>
                  <AgentPresetPicker
                    disabled={!presets?.length}
                    profiles={presets ?? []}
                    providers={providers ?? []}
                    selectedId={effectivePresetId}
                    t={t}
                    side="bottom"
                    triggerClassName={styles.presetPickerTrigger}
                    onSelect={presetId => {
                      const defaultId = activeSessionOption?.presetId ?? defaultPresetId
                      if (defaultId && presetId === defaultId) {
                        onPresetIdOverride(undefined)
                      } else {
                        onPresetIdOverride(presetId)
                      }
                    }}
                    onOpenWorkbench={onOpenResource}
                  />
                </div>

                {/* 5-Segment Token Breakdown */}
                <div className={styles.tokenSection}>
                  <div className={styles.tokenHeader}>
                    <span className={styles.tokenTitle}>Token 构成</span>
                    <span className={styles.tokenTotal}>~{formatNumber(projection.totalTokens)} tok</span>
                  </div>
                  <div className={styles.tokenTrack} role="img" aria-label="Token 构成比例条">
                    {projection.tokenSegments.map(seg => (
                      seg.tokens > 0 ? (
                        <span
                          key={seg.id}
                          className={tokenSegmentClass(seg.id)}
                          style={{ width: `${Math.max(2, seg.ratio * 100)}%` }}
                          title={`${seg.label}: ~${formatNumber(seg.tokens)} tok (${Math.round(seg.ratio * 100)}%)`}
                        />
                      ) : null
                    ))}
                  </div>
                  <div className={styles.tokenLegend}>
                    {projection.tokenSegments.map(seg => (
                      <span key={seg.id} className={styles.legendItem}>
                        <span className={styles.legendLabel}>
                          <span className={`${styles.legendDot} ${tokenSegmentClass(seg.id)}`} aria-hidden="true" />
                          <span>{seg.label}</span>
                        </span>
                        <span className={styles.legendValue}>{formatNumber(seg.tokens)}</span>
                      </span>
                    ))}
                  </div>
                </div>

                {/* Master Cross-Pool Filter */}
                <div className={styles.masterFilterWrap}>
                  <SearchField
                    containerClassName={styles.masterSearchField}
                    placeholder="筛选节点 / 世界书 / 工具…"
                    aria-label="筛选左侧目录"
                    clearLabel="清除目录筛选"
                    value={masterFilter}
                    onChange={event => setMasterFilter(event.target.value)}
                    onClear={() => setMasterFilter('')}
                  />
                </div>

                {/* Preset-Aligned Native Studio FileTree */}
                <div className={styles.treeScroll}>
                  <button
                    type="button"
                    className={styles.treeRow}
                    data-selected={selection.kind === 'stream' ? 'true' : undefined}
                    onClick={() => {
                      onSelect({ kind: 'stream' })
                    }}
                  >
                    <FileText size={14} aria-hidden="true" />
                    <span className={styles.treeLabel}>完整发送流</span>
                    <span className={styles.treeMeta}>{projection.streamMessages.length} 条</span>
                  </button>

                  {/* Tools Group */}
                  {filteredToolNodes.length > 0 ? (
                    <>
                      <button
                        type="button"
                        className={styles.treeSectionHeader}
                        onClick={() => setToolsTreeOpen(v => !v)}
                      >
                        <span className={styles.treeSectionLeft}>
                          {toolsTreeOpen ? <ChevronDown size={12} aria-hidden="true" /> : <ChevronRight size={12} aria-hidden="true" />}
                          <span>TOOLS ({filteredToolNodes.length})</span>
                        </span>
                      </button>
                      {toolsTreeOpen ? filteredToolNodes.map(tool => (
                        <button
                          key={tool.id}
                          type="button"
                          className={styles.treeRow}
                          data-selected={selection.kind === 'tool' && selection.id === tool.id ? 'true' : undefined}
                          onClick={() => {
                            onSelect({ kind: 'tool', id: tool.id })
                          }}
                        >
                          <Wrench size={13} aria-hidden="true" />
                          <span className={styles.treeLabel}>{tool.name}</span>
                          <span className={styles.treeMeta}>~{formatNumber(tool.estimatedTokens)}</span>
                        </button>
                      )) : null}
                    </>
                  ) : null}

                  {/* Active Prompt Skeleton Tree (Native FileTree) */}
                  <div className={styles.treeSectionHeader} role="heading" aria-level={3}>
                    <span>提示词骨架 ({projection.flatActiveNodes.filter(n => n.active && !['module', 'folder', 'message', 'virtual', 'anchor-group'].includes(n.nodeKind ?? '')).length})</span>
                  </div>
                  {fileTreeNodes.length > 0 ? (
                    <div className={styles.nativeTreeHost}>
                      <FileTree
                        ariaLabel="提示词骨架树"
                        iconDomain="lore"
                        highlightMessages
                        nodes={fileTreeNodes}
                        expandedIds={expandedTreeIds}
                        onExpandedIdsChange={handleExpandedTreeIdsChange}
                        selectedId={selection.kind === 'node' ? selection.id : undefined}
                        getDisclosureLabel={(item, expanded) => `${expanded ? '折叠' : '展开'} ${item.label}`}
                        getDragLabel={item => item.label}
                        moreActionsLabel="更多操作"
                        isMuted={item => {
                          const node = promptNodeById.get(item.id)
                          if (!node) return false
                          return node.nodeKind === 'virtual' && node.subtreeTokens === 0 && (node.injectedEntries?.length ?? 0) === 0
                        }}
                        renderIcon={(item, expanded) => {
                          const node = promptNodeById.get(item.id)
                          return node ? renderPromptTreeIcon(node, expanded) : null
                        }}
                        renderLabel={item => {
                          const node = promptNodeById.get(item.id)
                          const title = node?.anchorId ? `${node.label} (${node.anchorId})` : item.label
                          return <span title={title}>{item.label}</span>
                        }}
                        renderTrailing={item => {
                          const node = promptNodeById.get(item.id)
                          if (!node) return null
                          const diffStatus = hasStateOverrides ? previewDiff?.entryStatusById.get(node.id) : undefined
                          const tokens = node.subtreeTokens || node.estimatedTokens
                          const injectedCount = node.nodeKind === 'anchor-group' ? (node.injectedEntries?.length ?? 0) : 0
                          if (!diffStatus && tokens <= 0 && injectedCount === 0) return null
                          return (
                            <span className={styles.treeMeta}>
                              {diffStatus === 'activated' ? <span className={styles.treeDiffAdded} title="试跑覆写后新命中">+</span> : null}
                              {diffStatus === 'modified' ? <span className={styles.treeDiffModified} title="试跑覆写后内容有变">~</span> : null}
                              {tokens > 0 || injectedCount > 0 ? `${injectedCount > 0 ? `${injectedCount} · ` : ''}~${formatNumber(tokens)}` : null}
                            </span>
                          )
                        }}
                        onSelect={item => {
                          onSelect({ kind: 'node', id: item.id })
                        }}
                      />
                    </div>
                  ) : (
                    <div className={styles.emptyState}>
                      {previewStatus === 'loading'
                        ? '正在编排提示词…'
                        : normalizedMasterFilter
                          ? '无匹配的生效节点'
                          : '暂无节点详情'}
                    </div>
                  )}

                  {/* Missed Lore: compact summary entry by default; auto-surface matches when filtering */}
                  {normalizedMasterFilter ? (
                    filteredMissedCount > 0 ? (
                      <>
                        <div className={styles.treeSectionHeader} role="heading" aria-level={3}>
                          <span>未命中世界书匹配 ({filteredMissedCount})</span>
                        </div>
                        {filteredMissedBuckets.map(bucket => (
                          bucket.items.length > 0 ? (
                            <div key={bucket.id}>
                              <div className={styles.bucketSubHeader}>
                                <span>{bucket.label}</span>
                                <span>{bucket.items.length}</span>
                              </div>
                              {bucket.items.map(item => {
                                const isNewlyDeactivated = hasStateOverrides && previewDiff?.entryStatusById.get(item.id) === 'deactivated'
                                return (
                                  <button
                                    key={item.id}
                                    type="button"
                                    className={styles.treeRowMuted}
                                    data-selected={selection.kind === 'missed' && selection.id === item.id ? 'true' : undefined}
                                    onClick={() => {
                                      if (item.resourceId && onOpenResource) {
                                        onOpenResource(item.resourceId, item.id)
                                      } else {
                                        onSelect({ kind: 'missed', id: item.id })
                                      }
                                    }}
                                  >
                                    {isNewlyDeactivated ? <span className={styles.treeDiffRemoved} title="试跑覆写后失效">-</span> : null}
                                    <span className={styles.treeLabel} title={item.label}>{item.label}</span>
                                    {item.estimatedTokens > 0 ? (
                                      <span className={styles.treeMeta}>~{formatNumber(item.estimatedTokens)}</span>
                                    ) : null}
                                  </button>
                                )
                              })}
                            </div>
                          ) : null
                        ))}
                      </>
                    ) : null
                  ) : filteredMissedCount > 0 ? (
                    <>
                      <div className={styles.treeSectionHeader} role="heading" aria-level={3}>
                        <span>未命中</span>
                      </div>
                      <button
                        type="button"
                        className={styles.treeRowMuted}
                        data-selected={selection.kind === 'missed-overview' ? 'true' : undefined}
                        onClick={() => {
                          onSelect({ kind: 'missed-overview' })
                        }}
                      >
                        <BookOpen size={13} aria-hidden="true" />
                        <span className={styles.treeLabel}>未命中条目</span>
                        <span className={styles.treeMeta}>{filteredMissedCount}</span>
                      </button>
                    </>
                  ) : null}
                </div>
              </aside>
  )
}
