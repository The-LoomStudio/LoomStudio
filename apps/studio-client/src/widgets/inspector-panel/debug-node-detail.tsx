import { useEffect, useMemo, useState } from 'react'
import { ChevronsUpDown, ExternalLink, FileText } from 'lucide-react'
import { Button, SearchField, Tabs } from '@loom-studio/ui'
import { formatNumber } from '../../shared/i18n/index.js'
import { notify } from '../../shared/notifications/index.js'
import type {
  DebugActivationTone,
  DebugMissedLoreBucket,
  DebugMissedLoreItem,
  DebugPromptNode,
  DebugToolNode,
  TokenBucketId,
} from '../../features/debug-inspector/model/project-prompt-tree.js'
import styles from './inspector-panel.module.scss'

export type DebugNodeSelection =
  | { kind: 'stream' }
  | { kind: 'node'; id: string }
  | { kind: 'missed-overview' }
  | { kind: 'missed'; id: string }
  | { kind: 'tool'; id: string }

export type DebugNodeDetailProps = {
  selectedNode?: DebugPromptNode
  selectedMissed?: DebugMissedLoreItem
  selectedTool?: DebugToolNode
  missedLoreBuckets?: DebugMissedLoreBucket[]
  isMissedOverview?: boolean
  isAnchorStreamNode: boolean
  onSelect(selection: DebugNodeSelection): void
  onAddStatePatch(path: string, rawValue: string): void
  onOpenResource?(resourceId: string, nodeId?: string): void
}

function sourceKindLabel(kind: TokenBucketId): string {
  switch (kind) {
    case 'preset': return '预设'
    case 'lore': return '世界书'
    case 'memory': return '记忆'
    case 'narrative': return '原文'
    case 'tools': return '工具'
  }
}

const MISSED_PAGE_SIZE = 100

function formatMissedReason(reason: string, reasonCode?: string): string {
  const raw = (reason || '').trim().toLowerCase()
  const code = (reasonCode || '').trim().toLowerCase()
  if (raw.includes('keyword not matched') || code === 'keyword_not_matched') return '关键词未命中'
  if (raw.includes('manual') || code === 'manual') return '手动 / AI 检索'
  if (raw.includes('condition') || code === 'condition_not_matched') return '条件未通过'
  if (raw.includes('disabled') || code === 'disabled') return '已禁用'
  if (raw.includes('budget') || raw.includes('trimmed') || code === 'budget_trimmed') return '预算裁剪'
  return reason || reasonCode || '未命中'
}

function formatActivationReason(reason?: string, reasonCode?: string): string {
  const raw = (reasonCode || reason || '').trim().toLowerCase()
  if (!raw || raw === 'always' || raw.includes('always')) return '常驻'
  if (raw === 'keyword_matched' || raw.includes('keyword')) return '关键词命中'
  if (raw === 'condition_matched' || raw.includes('condition')) return '条件命中'
  if (raw === 'manual') return '手动 / AI 检索'
  if (raw === 'matched' || raw === 'activated') return '已激活'
  return reason || reasonCode || '常驻'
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

function isLongEntryText(text: string | undefined): boolean {
  if (!text) return false
  if (text.length > 220) return true
  let lines = 1
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines += 1
      if (lines > 4) return true
    }
  }
  return false
}

export function DebugNodeDetail({
  selectedNode,
  selectedMissed,
  selectedTool,
  missedLoreBuckets = [],
  isMissedOverview = false,
  isAnchorStreamNode,
  onSelect,
  onAddStatePatch,
  onOpenResource,
}: DebugNodeDetailProps) {
  const [anchorDetailTab, setAnchorDetailTab] = useState<'injected' | 'missed'>('injected')
  const [missedBucketTab, setMissedBucketTab] = useState<string>('all')
  const [missedSourceFilter, setMissedSourceFilter] = useState<string>('all')
  const [missedSearchQuery, setMissedSearchQuery] = useState('')
  const [missedVisibleLimit, setMissedVisibleLimit] = useState(MISSED_PAGE_SIZE)
  const [expandedInjectionIds, setExpandedInjectionIds] = useState<Record<string, boolean>>({})
  const [expandedMissedFactIds, setExpandedMissedFactIds] = useState<Record<string, boolean>>({})

  useEffect(() => {
    setMissedVisibleLimit(MISSED_PAGE_SIZE)
  }, [missedBucketTab, missedSourceFilter, missedSearchQuery])

  const nonEmptyMissedBuckets = useMemo(
    () => missedLoreBuckets.filter(b => b.items.length > 0),
    [missedLoreBuckets],
  )
  const totalMissedCount = useMemo(
    () => nonEmptyMissedBuckets.reduce((sum, b) => sum + b.items.length, 0),
    [nonEmptyMissedBuckets],
  )

  const bucketFilteredItems = useMemo(() => {
    const sourceBuckets = missedBucketTab === 'all'
      ? nonEmptyMissedBuckets
      : nonEmptyMissedBuckets.filter(b => b.id === missedBucketTab)
    const list: Array<{ bucketLabel: string; item: DebugMissedLoreItem; displayReason: string; sourceLabel: string }> = []
    for (const bucket of sourceBuckets) {
      for (const item of bucket.items) {
        list.push({
          bucketLabel: bucket.label,
          item,
          displayReason: formatMissedReason(item.reason, item.reasonCode),
          sourceLabel: item.sourceResourceLabel || '未归类来源',
        })
      }
    }
    return list
  }, [nonEmptyMissedBuckets, missedBucketTab])

  const missedSourceOptions = useMemo(() => {
    const counts = new Map<string, number>()
    for (const row of bucketFilteredItems) {
      counts.set(row.sourceLabel, (counts.get(row.sourceLabel) ?? 0) + 1)
    }
    return [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
  }, [bucketFilteredItems])

  useEffect(() => {
    if (missedSourceFilter !== 'all' && !missedSourceOptions.some(([label]) => label === missedSourceFilter)) {
      setMissedSourceFilter('all')
    }
  }, [missedSourceFilter, missedSourceOptions])

  const filteredMissedRows = useMemo(() => {
    const needle = missedSearchQuery.trim().toLowerCase()
    return bucketFilteredItems.filter(row => {
      if (missedSourceFilter !== 'all' && row.sourceLabel !== missedSourceFilter) return false
      if (!needle) return true
      const hay = `${row.item.label} ${row.displayReason} ${row.item.reason} ${row.bucketLabel} ${row.sourceLabel}`.toLowerCase()
      return hay.includes(needle)
    })
  }, [bucketFilteredItems, missedSourceFilter, missedSearchQuery])

  const visibleMissedRows = useMemo(
    () => filteredMissedRows.slice(0, missedVisibleLimit),
    [filteredMissedRows, missedVisibleLimit],
  )
  const groupedVisibleMissedRows = useMemo(() => {
    const groups = new Map<string, typeof visibleMissedRows>()
    for (const row of visibleMissedRows) {
      const list = groups.get(row.sourceLabel)
      if (list) list.push(row)
      else groups.set(row.sourceLabel, [row])
    }
    return [...groups.entries()]
  }, [visibleMissedRows])
  const remainingMissedCount = filteredMissedRows.length - visibleMissedRows.length

  useEffect(() => {
    setAnchorDetailTab('injected')
    setExpandedInjectionIds({})
  }, [selectedNode?.id ?? ''])

  return (
    selectedNode && isAnchorStreamNode ? (
                <div className={styles.nodeDetail}>
                  <div className={styles.anchorDetailHeader}>
                    <div className={styles.metaGrid}>
                      {selectedNode.anchorId ? <span>锚点：<code>{selectedNode.anchorId}</code></span> : null}
                      <span>已注入：{(selectedNode.injectedEntries ?? []).length} 条</span>
                      <span>预估 Token：~{formatNumber(selectedNode.subtreeTokens || selectedNode.estimatedTokens)}</span>
                    </div>
                    {(selectedNode.missedEntries?.length ?? 0) > 0 ? (
                      <Tabs<'injected' | 'missed'>
                        activeId={anchorDetailTab}
                        onChange={setAnchorDetailTab}
                        ariaLabel="锚点条目筛选"
                        size="compact"
                        items={[
                          { id: 'injected', label: `已注入 (${(selectedNode.injectedEntries ?? []).length})` },
                          { id: 'missed', label: `未命中 (${selectedNode.missedEntries?.length ?? 0})` },
                        ]}
                      />
                    ) : null}
                  </div>

                  {anchorDetailTab === 'injected' ? (
                    (selectedNode.injectedEntries?.length ?? 0) > 0 ? (
                      <div className={styles.injectionStream}>
                        {(selectedNode.injectedEntries ?? []).map((entry, idx) => {
                          const body = entry.rendered ?? entry.original ?? ''
                          const isExpanded = Boolean(expandedInjectionIds[entry.id])
                          const canToggle = isLongEntryText(body)
                          const normalizedReason = (entry.reason ?? '').trim().toLowerCase()
                          const shortReason = !normalizedReason || normalizedReason.includes('always')
                            ? undefined
                            : normalizedReason.includes('keyword')
                              ? '关键词命中'
                              : normalizedReason.includes('condition')
                                ? '条件命中'
                                : entry.reason
                          return (
                            <article key={`${entry.id}:${idx}`} className={styles.messageCard}>
                              <header className={styles.messageHeader}>
                                <div className={styles.messageHeaderLeft}>
                                  <span className={styles.injectionIndex}>#{idx + 1}</span>
                                  <span className={activationLampClass(entry.activationTone)} title={activationLampTitle(entry.activationTone)}>
                                    <FileText size={13} aria-hidden="true" />
                                  </span>
                                  <button
                                    type="button"
                                    className={styles.injectionTitleButton}
                                    onClick={() => onSelect({ kind: 'node', id: entry.id })}
                                  >
                                    {entry.label}
                                  </button>
                                </div>
                                <div className={styles.messageHeaderRight}>
                                  {shortReason ? (
                                    <span className={styles.injectionReason} title={shortReason}>{shortReason}</span>
                                  ) : null}
                                  <span className={styles.messageTokenMeta}>~{formatNumber(entry.estimatedTokens)} tok</span>
                                  {canToggle ? (
                                    <button
                                      type="button"
                                      className={styles.headerInlineAction}
                                      aria-expanded={isExpanded}
                                      onClick={() => setExpandedInjectionIds(prev => ({ ...prev, [entry.id]: !prev[entry.id] }))}
                                    >
                                      <ChevronsUpDown size={11} aria-hidden="true" />
                                      <span>{isExpanded ? '收起' : '展开'}</span>
                                    </button>
                                  ) : null}
                                  {entry.resourceId && onOpenResource ? (
                                    <button
                                      type="button"
                                      className={styles.headerInlineAction}
                                      onClick={() => onOpenResource!(entry.resourceId!, entry.id)}
                                    >
                                      <ExternalLink size={11} aria-hidden="true" />
                                      <span>打开</span>
                                    </button>
                                  ) : null}
                                </div>
                              </header>
                              {body.trim() ? (
                                <pre className={canToggle && !isExpanded ? styles.messageBodySkeleton : styles.messageBody}>
                                  {body}
                                </pre>
                              ) : (
                                <p className={styles.messageEmptyBody}>（空内容）</p>
                              )}
                            </article>
                          )
                        })}
                      </div>
                    ) : (
                      <div className={styles.emptyState}>
                        本轮无内容注入此锚点
                        {(selectedNode.missedEntries?.length ?? 0) > 0
                          ? `（有 ${selectedNode.missedEntries?.length} 条挂载至此锚点的世界书未命中，可切换上方「未命中」查看）`
                          : '。'}
                      </div>
                    )
                  ) : (
                    <div className={styles.injectionStream}>
                      {(selectedNode.missedEntries ?? []).map((item, idx) => (
                        <article key={`${item.id}:${idx}`} className={styles.messageCard}>
                          <header className={styles.messageHeader}>
                            <div className={styles.messageHeaderLeft}>
                              <span className={styles.injectionIndex}>#{idx + 1}</span>
                              <button
                                type="button"
                                className={styles.injectionTitleButton}
                                onClick={() => {
                                  if (item.resourceId && onOpenResource) {
                                    onOpenResource(item.resourceId, item.id)
                                  } else if (item.evaluatedFacts.length > 0) {
                                    onSelect({ kind: 'missed', id: item.id })
                                  }
                                }}
                              >
                                {item.label}
                              </button>
                            </div>
                            <div className={styles.messageHeaderRight}>
                              <span className={styles.envBadgeWarn}>{formatMissedReason(item.reason, item.reasonCode)}</span>
                              {item.estimatedTokens > 0 ? (
                                <span className={styles.messageTokenMeta}>~{formatNumber(item.estimatedTokens)} tok</span>
                              ) : null}
                              {item.evaluatedFacts.length > 0 ? (
                                <button
                                  type="button"
                                  className={styles.headerInlineAction}
                                  onClick={() => onSelect({ kind: 'missed', id: item.id })}
                                >
                                  <span>判定</span>
                                </button>
                              ) : null}
                              {item.resourceId && onOpenResource ? (
                                <button
                                  type="button"
                                  className={styles.headerInlineAction}
                                  onClick={() => onOpenResource(item.resourceId!, item.id)}
                                >
                                  <ExternalLink size={11} aria-hidden="true" />
                                  <span>打开</span>
                                </button>
                              ) : null}
                            </div>
                          </header>
                          {item.content?.trim() ? (
                            <pre className={styles.messageBodySkeleton}>{item.content}</pre>
                          ) : null}
                        </article>
                      ))}
                    </div>
                  )}
                </div>
              ) : selectedNode ? (
                <div className={styles.nodeDetail}>
                  <div className={styles.metaGrid}>
                    <span>类别：{sourceKindLabel(selectedNode.sourceKind)}</span>
                    {selectedNode.sourceResourceLabel ? <span>来源：{selectedNode.sourceResourceLabel}</span> : null}
                    {selectedNode.anchorId ? <span>目标锚点：<code>{selectedNode.anchorId}</code></span> : null}
                    <span>激活方式：{formatActivationReason(selectedNode.reason, selectedNode.reasonCode)}</span>
                    <span>预估 Token：~{formatNumber(selectedNode.subtreeTokens || selectedNode.estimatedTokens)}</span>
                    {selectedNode.resourceId && onOpenResource ? (
                      <Button
                        size="small"
                        variant="ghost"
                        className={styles.toolbarActionButton}
                        onClick={() => onOpenResource!(selectedNode.resourceId!, selectedNode.id)}
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                        在编辑器中打开
                      </Button>
                    ) : null}
                  </div>
                  {selectedNode.evaluatedFacts.length > 0 ? (
                    <div className={styles.detailSection}>
                      <h4>条件求值明细</h4>
                      <table className={styles.factsTable}>
                        <thead>
                          <tr>
                            <th>路径</th>
                            <th>运算符</th>
                            <th>期望值</th>
                            <th>当前值</th>
                            <th>结果</th>
                            <th>试跑操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedNode.evaluatedFacts.map((fact, idx) => (
                            <tr key={`${fact.path}:${idx}`}>
                              <td><code>{fact.path}</code></td>
                              <td><code>{fact.operator}</code></td>
                              <td><code>{JSON.stringify(fact.expected)}</code></td>
                              <td><code>{JSON.stringify(fact.actual)}</code></td>
                              <td className={fact.passed ? styles.factPassed : styles.factFailed}>
                                {fact.passed ? '通过' : '未通过'}
                              </td>
                              <td>
                                <Button
                                  size="small"
                                  variant="secondary"
                                  onClick={() => {
                                    onAddStatePatch(fact.path, typeof fact.expected === 'string' ? fact.expected : JSON.stringify(fact.expected))
                                    notify.info(`已添加试跑覆写 ${fact.path}`)
                                  }}
                                >
                                  试跑覆写此值
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                  <div className={styles.detailSection}>
                    <h4>最终展开文本</h4>
                    <pre className={styles.codeBlock}>{selectedNode.rendered ?? selectedNode.original ?? '（空内容）'}</pre>
                  </div>
                  {selectedNode.original && selectedNode.rendered && selectedNode.original !== selectedNode.rendered ? (
                    <div className={styles.detailSection}>
                      <h4>原始模板</h4>
                      <pre className={styles.codeBlock}>{selectedNode.original}</pre>
                    </div>
                  ) : null}
                </div>
              ) : isMissedOverview ? (
                <div className={styles.nodeDetail}>
                  <div className={styles.anchorDetailHeader}>
                    <div className={styles.metaGrid}>
                      <span>未命中总数：{totalMissedCount} 条</span>
                      {nonEmptyMissedBuckets.map(bucket => (
                        <span key={bucket.id}>{bucket.label}：{bucket.items.length}</span>
                      ))}
                    </div>
                    {nonEmptyMissedBuckets.length > 1 ? (
                      <Tabs<string>
                        activeId={missedBucketTab}
                        onChange={setMissedBucketTab}
                        ariaLabel="未命中条目分组筛选"
                        size="compact"
                        items={[
                          { id: 'all', label: `全部 (${totalMissedCount})` },
                          ...nonEmptyMissedBuckets.map(bucket => ({
                            id: bucket.id,
                            label: `${bucket.label} (${bucket.items.length})`,
                          })),
                        ]}
                      />
                    ) : null}
                  </div>
                  <div className={styles.missedToolbar}>
                    <SearchField
                      containerClassName={styles.missedSearchField}
                      placeholder="筛选条目名 / 来源 / 未命中原因…"
                      aria-label="筛选未命中条目"
                      clearLabel="清除筛选"
                      value={missedSearchQuery}
                      onChange={event => setMissedSearchQuery(event.target.value)}
                      onClear={() => setMissedSearchQuery('')}
                    />
                    <span className={styles.missedRowReason}>
                      {missedSearchQuery.trim() || missedSourceFilter !== 'all'
                        ? `匹配 ${filteredMissedRows.length} / ${totalMissedCount} 条`
                        : `共 ${filteredMissedRows.length} 条`}
                    </span>
                  </div>
                  {missedSourceOptions.length > 1 ? (
                    <div className={styles.missedSourceChips} role="group" aria-label="按来源筛选">
                      <button
                        type="button"
                        className={styles.missedSourceChip}
                        data-active={missedSourceFilter === 'all' ? 'true' : undefined}
                        onClick={() => setMissedSourceFilter('all')}
                      >
                        全部来源 ({bucketFilteredItems.length})
                      </button>
                      {missedSourceOptions.map(([label, count]) => (
                        <button
                          key={label}
                          type="button"
                          className={styles.missedSourceChip}
                          data-active={missedSourceFilter === label ? 'true' : undefined}
                          onClick={() => setMissedSourceFilter(label)}
                          title={label}
                        >
                          {label} ({count})
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {visibleMissedRows.length > 0 ? (
                    <div className={styles.missedTable} role="table" aria-label="未命中条目列表">
                      <div className={styles.missedHeaderRow} role="row">
                        <span role="columnheader">#</span>
                        <span role="columnheader">条目</span>
                        <span role="columnheader">原因</span>
                        <span role="columnheader">操作</span>
                      </div>
                      {groupedVisibleMissedRows.map(([sourceLabel, groupRows]) => (
                        <div key={sourceLabel} role="rowgroup">
                          {groupedVisibleMissedRows.length > 1 || missedSourceOptions.length > 1 ? (
                            <div className={styles.missedSourceGroupHeader} role="row">
                              <span>{sourceLabel}</span>
                              <span>{groupRows.length}</span>
                            </div>
                          ) : null}
                          {groupRows.map(({ bucketLabel, item, displayReason }, idx) => {
                            const hasFacts = item.evaluatedFacts.length > 0
                            const factsExpanded = Boolean(expandedMissedFactIds[item.id])
                            const canOpen = Boolean(item.resourceId && onOpenResource)
                            return (
                              <div key={`${bucketLabel}:${item.id}:${idx}`}>
                                <div className={styles.missedRow} role="row">
                                  <span className={styles.missedRowIndex} role="cell">{idx + 1}</span>
                                  <button
                                    type="button"
                                    className={styles.missedRowTitle}
                                    role="cell"
                                    title={canOpen ? `${item.label}（点击在编辑器中打开）` : item.label}
                                    onClick={() => {
                                      if (canOpen) {
                                        onOpenResource!(item.resourceId!, item.id)
                                      } else if (hasFacts) {
                                        setExpandedMissedFactIds(prev => ({ ...prev, [item.id]: !prev[item.id] }))
                                      }
                                    }}
                                  >
                                    {item.label}
                                  </button>
                                  <span className={styles.missedRowReason} role="cell" title={item.reason}>
                                    {displayReason}
                                  </span>
                                  <span className={styles.missedRowActions} role="cell">
                                    {hasFacts ? (
                                      <button
                                        type="button"
                                        className={styles.headerInlineAction}
                                        aria-expanded={factsExpanded}
                                        onClick={() => setExpandedMissedFactIds(prev => ({ ...prev, [item.id]: !prev[item.id] }))}
                                      >
                                        <span>{factsExpanded ? '收起判定' : '判定'}</span>
                                      </button>
                                    ) : null}
                                    {canOpen ? (
                                      <button
                                        type="button"
                                        className={styles.headerInlineAction}
                                        onClick={() => onOpenResource!(item.resourceId!, item.id)}
                                      >
                                        <ExternalLink size={11} aria-hidden="true" />
                                        <span>打开</span>
                                      </button>
                                    ) : null}
                                  </span>
                                </div>
                                {hasFacts && factsExpanded ? (
                                  <div className={styles.missedInlineFacts}>
                                    <table className={styles.factsTable}>
                                      <thead>
                                        <tr>
                                          <th>状态路径</th>
                                          <th>运算符</th>
                                          <th>期望值</th>
                                          <th>当前实际值</th>
                                          <th>结果</th>
                                          <th>试跑操作</th>
                                        </tr>
                                      </thead>
                                      <tbody>
                                        {item.evaluatedFacts.map((fact, fIdx) => (
                                          <tr key={`${fact.path}:${fIdx}`}>
                                            <td><code>{fact.path}</code></td>
                                            <td><code>{fact.operator}</code></td>
                                            <td><code>{JSON.stringify(fact.expected)}</code></td>
                                            <td><code>{JSON.stringify(fact.actual)}</code></td>
                                            <td className={fact.passed ? styles.factPassed : styles.factFailed}>
                                              {fact.passed ? '通过' : '未通过'}
                                            </td>
                                            <td>
                                              <Button
                                                size="small"
                                                variant="secondary"
                                                onClick={() => {
                                                  onAddStatePatch(fact.path, typeof fact.expected === 'string' ? fact.expected : JSON.stringify(fact.expected))
                                                  notify.info(`已临时覆写 ${fact.path}，正在重新试跑…`)
                                                }}
                                              >
                                                试跑覆写此值
                                              </Button>
                                            </td>
                                          </tr>
                                        ))}
                                      </tbody>
                                    </table>
                                  </div>
                                ) : null}
                              </div>
                            )
                          })}
                        </div>
                      ))}
                      {remainingMissedCount > 0 ? (
                        <div className={styles.missedLoadMoreBar}>
                          <span>已显示 {visibleMissedRows.length} / {filteredMissedRows.length} 条</span>
                          <div className={styles.missedLoadMoreActions}>
                            <Button
                              size="small"
                              variant="secondary"
                              onClick={() => setMissedVisibleLimit(prev => prev + MISSED_PAGE_SIZE)}
                            >
                              再显示 {Math.min(MISSED_PAGE_SIZE, remainingMissedCount)} 条
                            </Button>
                            <Button
                              size="small"
                              variant="ghost"
                              onClick={() => setMissedVisibleLimit(filteredMissedRows.length)}
                            >
                              显示全部
                            </Button>
                          </div>
                        </div>
                      ) : null}
                    </div>
                  ) : (
                    <div className={styles.emptyState}>
                      {missedSearchQuery.trim() ? '没有匹配的未命中条目。' : '当前没有未命中条目。'}
                    </div>
                  )}
                </div>
              ) : selectedMissed ? (
                <div className={styles.nodeDetail}>
                  <div className={styles.metaGrid}>
                    {selectedMissed.sourceResourceLabel ? <span>来源：{selectedMissed.sourceResourceLabel}</span> : null}
                    <span>未命中原因：{formatMissedReason(selectedMissed.reason, selectedMissed.reasonCode)}</span>
                    <span>说明：{selectedMissed.reason}</span>
                    {selectedMissed.estimatedTokens > 0 ? (
                      <span>若命中约占：~{formatNumber(selectedMissed.estimatedTokens)} tok</span>
                    ) : null}
                    {selectedMissed.resourceId && onOpenResource ? (
                      <Button
                        size="small"
                        variant="ghost"
                        className={styles.toolbarActionButton}
                        onClick={() => onOpenResource!(selectedMissed.resourceId!, selectedMissed.id)}
                      >
                        <ExternalLink size={12} aria-hidden="true" />
                        在设定书编辑器中打开
                      </Button>
                    ) : null}
                  </div>
                  {selectedMissed.evaluatedFacts.length > 0 ? (
                    <div className={styles.detailSection}>
                      <h4>触发条件判定失败明细</h4>
                      <table className={styles.factsTable}>
                        <thead>
                          <tr>
                            <th>状态路径</th>
                            <th>运算符</th>
                            <th>期望值</th>
                            <th>当前实际值</th>
                            <th>结果</th>
                            <th>试跑操作</th>
                          </tr>
                        </thead>
                        <tbody>
                          {selectedMissed.evaluatedFacts.map((fact, idx) => (
                            <tr key={`${fact.path}:${idx}`}>
                              <td><code>{fact.path}</code></td>
                              <td><code>{fact.operator}</code></td>
                              <td><code>{JSON.stringify(fact.expected)}</code></td>
                              <td><code>{JSON.stringify(fact.actual)}</code></td>
                              <td className={fact.passed ? styles.factPassed : styles.factFailed}>
                                {fact.passed ? '通过' : '未通过'}
                              </td>
                              <td>
                                <Button
                                  size="small"
                                  variant="secondary"
                                  onClick={() => {
                                    onAddStatePatch(fact.path, typeof fact.expected === 'string' ? fact.expected : JSON.stringify(fact.expected))
                                    notify.info(`已临时覆写 ${fact.path}，正在重新试跑…`)
                                  }}
                                >
                                  试跑覆写此值
                                </Button>
                              </td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  ) : null}
                  {selectedMissed.content?.trim() ? (
                    <div className={styles.detailSection}>
                      <h4>条目正文预览</h4>
                      <pre className={styles.codeBlock}>{selectedMissed.content}</pre>
                    </div>
                  ) : null}
                </div>
              ) : selectedTool ? (
                <div className={styles.nodeDetail}>
                  <div className={styles.metaGrid}>
                    <span>工具名称：<code>{selectedTool.name}</code></span>
                    {selectedTool.toolId && selectedTool.toolId !== selectedTool.name ? (
                      <span>工具 ID：<code>{selectedTool.toolId}</code></span>
                    ) : null}
                    {selectedTool.transport ? (
                      <span>
                        传输方式：
                        {selectedTool.transport === 'native-function'
                          ? '原生 Function Calling'
                          : selectedTool.transport === 'content'
                            ? '文本协议 (<loom_tool>)'
                            : selectedTool.transport}
                      </span>
                    ) : null}
                    <span>预估 Schema Token：~{formatNumber(selectedTool.estimatedTokens)}</span>
                    {selectedTool.source ? <span>来源：{selectedTool.source}</span> : null}
                  </div>
                  {selectedTool.description ? (
                    <div className={styles.detailSection}>
                      <h4>工具描述</h4>
                      <pre className={styles.codeBlock}>{selectedTool.description}</pre>
                    </div>
                  ) : null}
                  {selectedTool.guidance ? (
                    <div className={styles.detailSection}>
                      <h4>使用指引</h4>
                      <pre className={styles.codeBlock}>{selectedTool.guidance}</pre>
                    </div>
                  ) : null}
                  <div className={styles.detailSection}>
                    <h4>参数 JSON Schema</h4>
                    <pre className={styles.codeBlock}>
                      {selectedTool.schema ? JSON.stringify(selectedTool.schema, null, 2) : '无参数定义'}
                    </pre>
                  </div>
                </div>
              ) : (
                <div className={styles.emptyState}>请选择左侧节点或返回完整发送流。</div>
              )
  )
}
