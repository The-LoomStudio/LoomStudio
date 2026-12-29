import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react'
import { Bot, ChevronDown, ChevronRight, ChevronsUpDown, Cog, MessagesSquare, UserRound, Wrench } from 'lucide-react'
import type { VariableRenderSpan } from '@loom-studio/shared'
import type { DebugPreviewDiff, DiffLine } from '../../features/debug-inspector/model/diff-preview.js'
import type { DebugStreamMessage, DebugStreamToolCall, DebugToolNode } from '../../features/debug-inspector/model/project-prompt-tree.js'
import type { StreamSearchMatch } from '../../features/debug-inspector/model/use-stream-search.js'
import styles from './inspector-panel.module.scss'

export type MacroOccurrenceMatch = {
  id: string
  messageIndex: number
  spanIndex: number
  span: VariableRenderSpan
  trackPosition: number
}

type DebugStreamViewProps = {
  toolNodes: DebugToolNode[]
  messages: DebugStreamMessage[]
  viewMode: 'full' | 'skeleton'
  showAnnotations: boolean
  highlightMacros: boolean
  onlySearchMatches: boolean
  showDiff: boolean
  onlyChanged: boolean
  previewDiff?: DebugPreviewDiff | null
  searchQuery: string
  matches: StreamSearchMatch[]
  activeMatch?: StreamSearchMatch
  macroMatches: MacroOccurrenceMatch[]
  activeMacroMatchId?: string
  onInspectSpan(span: VariableRenderSpan | null, messageIndex?: number, spanIndex?: number): void
  onSelectSourceNode(nodeId: string): void
  onSelectTool(toolId: string): void
}

const ROLE_APPEARANCE: Record<string, { color: string; Icon: typeof Bot }> = {
  system: { color: 'var(--loom-color-info)', Icon: Cog },
  developer: { color: 'var(--loom-color-accent-strong)', Icon: Cog },
  assistant: { color: 'var(--loom-color-success)', Icon: Bot },
  user: { color: 'var(--loom-color-warning)', Icon: UserRound },
  tool: { color: 'var(--loom-color-accent)', Icon: Wrench },
}
const FALLBACK_ROLE_APPEARANCE = { color: 'var(--loom-color-text-muted)', Icon: MessagesSquare }

function getRoleAppearance(role: string): { color: string; Icon: typeof Bot } {
  return ROLE_APPEARANCE[role] ?? FALLBACK_ROLE_APPEARANCE
}

function formatToolCallArgs(raw: string): { text: string; multiline: boolean } {
  const trimmed = raw.trim()
  if (!trimmed) return { text: '{}', multiline: false }
  try {
    const parsed = JSON.parse(trimmed)
    const compact = JSON.stringify(parsed)
    if (compact.length <= 120 && !compact.includes('\\n')) {
      return { text: compact, multiline: false }
    }
    return { text: JSON.stringify(parsed, null, 2), multiline: true }
  } catch {
    return { text: trimmed, multiline: trimmed.includes('\n') || trimmed.length > 120 }
  }
}

function renderStreamToolCalls(toolCalls: readonly DebugStreamToolCall[]): ReactNode {
  return (
    <div className={styles.streamToolCalls}>
      {toolCalls.map((tc, idx) => {
        const formatted = formatToolCallArgs(tc.arguments)
        return (
          <div key={tc.id || `${tc.name}:${idx}`} className={styles.streamToolCall}>
            <div className={styles.streamToolCallHeader}>
              <Wrench size={13} aria-hidden="true" />
              <span className={styles.streamToolCallName}>{tc.name}</span>
              {!formatted.multiline ? (
                <code className={styles.streamToolCallArgsInline}>{formatted.text}</code>
              ) : null}
            </div>
            {formatted.multiline ? (
              <pre className={styles.streamToolCallArgsBlock}>{formatted.text}</pre>
            ) : null}
          </div>
        )
      })}
    </div>
  )
}

function formatSignedDelta(delta: number): string {
  if (delta > 0) return `+${delta} tok`
  if (delta < 0) return `${delta} tok`
  return '±0 tok'
}

function renderDiffLines(lines: readonly DiffLine[]): ReactNode {
  return (
    <div className={styles.diffBlock}>
      {lines.map((line, idx) => {
        if (line.kind === 'collapsed') {
          return (
            <div key={`c:${idx}`} className={styles.diffLineCollapsed}>
              ··· 省略 {line.omittedCount} 行未变动 ···
            </div>
          )
        }
        const cls = line.kind === 'added'
          ? styles.diffLineAdded
          : line.kind === 'removed'
            ? styles.diffLineRemoved
            : styles.diffLineContext
        const prefix = line.kind === 'added' ? '+' : line.kind === 'removed' ? '-' : ' '
        return (
          <div key={`${line.kind}:${idx}`} className={cls}>
            <span className={styles.diffPrefix} aria-hidden="true">{prefix}</span>
            <span className={styles.diffText}>{line.text || ' '}</span>
          </div>
        )
      })}
    </div>
  )
}

function isLongForSkeleton(text: string): boolean {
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

function renderTextWithSearch(
  text: string,
  baseOffset: number,
  messageMatches: StreamSearchMatch[],
  activeMatchId: string | undefined,
): ReactNode {
  if (messageMatches.length === 0) return text
  const parts: ReactNode[] = []
  let cursor = 0
  for (const m of messageMatches) {
    const localStart = Math.max(0, m.start - baseOffset)
    const localEnd = Math.min(text.length, m.end - baseOffset)
    if (localEnd <= localStart || localStart >= text.length || localEnd <= 0) continue
    if (localStart > cursor) parts.push(text.slice(cursor, localStart))
    const isActive = m.id === activeMatchId
    parts.push(
      <mark
        key={m.id}
        data-match-id={m.id}
        className={isActive ? styles.searchHitActive : styles.searchHit}
      >
        {text.slice(localStart, localEnd)}
      </mark>,
    )
    cursor = localEnd
  }
  if (cursor < text.length) parts.push(text.slice(cursor))
  return parts
}

function renderMessageContent(
  msg: DebugStreamMessage,
  highlightMacros: boolean,
  messageMatches: StreamSearchMatch[],
  activeMatchId: string | undefined,
  activeMacroMatchId: string | undefined,
  onInspectSpan: (span: VariableRenderSpan, messageIndex: number, spanIndex: number) => void,
): ReactNode {
  const { text, spans } = msg
  if (!highlightMacros || spans.length === 0) {
    return renderTextWithSearch(text, 0, messageMatches, activeMatchId)
  }

  const parts: ReactNode[] = []
  let cursor = 0

  for (let i = 0; i < spans.length; i += 1) {
    const span = spans[i]!
    // Never turn an overlapping non-empty span into a fake empty pill
    if (!span.isEmpty && span.start < cursor) continue
    const start = Math.max(cursor, Math.min(text.length, span.start))
    const end = Math.max(start, Math.min(text.length, span.end))

    if (start > cursor) {
      parts.push(renderTextWithSearch(text.slice(cursor, start), cursor, messageMatches, activeMatchId))
    }

    const label = span.resolvedPath || span.requestedPath
    const macroMatchId = `macro:${msg.index}:${i}`
    const isActiveMacro = macroMatchId === activeMacroMatchId

    if (span.isEmpty) {
      parts.push(
        <button
          key={`span:${i}:${start}`}
          type="button"
          data-macro-match-id={macroMatchId}
          data-active={isActiveMacro ? 'true' : undefined}
          className={styles.macroInlineEmpty}
          title={`空值展开: ${span.rawToken} (点击查看详情)`}
          onClick={() => onInspectSpan(span, msg.index, i)}
        >
          ∅ {label}
        </button>,
      )
    } else if (end > start) {
      parts.push(
        <button
          key={`span:${i}:${start}`}
          type="button"
          data-macro-match-id={macroMatchId}
          data-active={isActiveMacro ? 'true' : undefined}
          className={styles.macroInline}
          title={`${span.rawToken} · 来源: ${span.source} (点击查看详情)`}
          onClick={() => onInspectSpan(span, msg.index, i)}
        >
          {renderTextWithSearch(text.slice(start, end), start, messageMatches, activeMatchId)}
        </button>,
      )
    }
    cursor = end
  }

  if (cursor < text.length) {
    parts.push(renderTextWithSearch(text.slice(cursor), cursor, messageMatches, activeMatchId))
  }

  return parts
}

function scrollContainerToElement(container: HTMLElement | null, target: Element | null) {
  if (!container || !target) return
  const containerRect = container.getBoundingClientRect()
  const targetRect = target.getBoundingClientRect()
  const offsetTop = targetRect.top - containerRect.top + container.scrollTop
  const centeredTop = offsetTop - container.clientHeight / 2 + targetRect.height / 2
  if (typeof container.scrollTo === 'function') {
    container.scrollTo({ top: Math.max(0, centeredTop), behavior: 'smooth' })
  } else {
    container.scrollTop = Math.max(0, centeredTop)
  }
}

export function DebugStreamView({
  toolNodes,
  messages,
  viewMode,
  showAnnotations,
  highlightMacros,
  onlySearchMatches,
  showDiff,
  onlyChanged,
  previewDiff,
  searchQuery,
  matches,
  activeMatch,
  macroMatches,
  activeMacroMatchId,
  onInspectSpan,
  onSelectSourceNode,
  onSelectTool,
}: DebugStreamViewProps) {
  const [toolsExpanded, setToolsExpanded] = useState(false)
  const [expandedToolSchemas, setExpandedToolSchemas] = useState<Record<string, boolean>>({})
  const [expandedSources, setExpandedSources] = useState<Record<number, boolean>>({})
  const [expandedSkeletons, setExpandedSkeletons] = useState<Record<number, boolean>>({})
  const [rawOverrideIndices, setRawOverrideIndices] = useState<Record<number, boolean>>({})
  const scrollRef = useRef<HTMLDivElement>(null)

  // Scroll active search match inside .streamScroll ONLY (never scroll outer page/header)
  useEffect(() => {
    if (!activeMatch || !scrollRef.current) return
    const el = scrollRef.current.querySelector(`[data-match-id="${activeMatch.id}"]`)
    scrollContainerToElement(scrollRef.current, el)
  }, [activeMatch])

  // Scroll active macro occurrence inside .streamScroll ONLY (never scroll outer page/header)
  useEffect(() => {
    if (!activeMacroMatchId || !scrollRef.current) return
    const el = scrollRef.current.querySelector(`[data-macro-match-id="${activeMacroMatchId}"]`)
    scrollContainerToElement(scrollRef.current, el)
  }, [activeMacroMatchId])

  const visibleMessages = messages.filter(msg => {
    if (onlySearchMatches && searchQuery.trim()) {
      if (!matches.some(m => m.messageIndex === msg.index)) return false
    }
    if (onlyChanged && previewDiff) {
      const info = previewDiff.messageDiffByIndex.get(msg.index)
      if (!info || info.status === 'unchanged') return false
    }
    return true
  })
  const removedMessages = showDiff && previewDiff ? previewDiff.removedMessages : []

  const showSearchTicks = matches.length > 0
  const showMacroTicks = !showSearchTicks && macroMatches.length > 0

  return (
    <div className={styles.streamContainer}>
      <div ref={scrollRef} className={styles.streamScroll} data-view-mode={viewMode}>
        {toolNodes.length > 0 && !onlyChanged ? (
          <fieldset
            className={styles.messageCard}
            data-collapsed={!toolsExpanded ? 'true' : undefined}
            style={{ '--loom-debug-role-color': 'var(--loom-color-text-muted)' } as CSSProperties}
          >
            <legend className={styles.messageLegend}>
              <span className={styles.messageHeader}>
                <span className={styles.messageHeaderLeft}>
                  <span className={styles.roleBadge}>
                    <Wrench size={14} aria-hidden="true" />
                    <span>tools</span>
                  </span>
                  <span className={styles.messageIndex}>· {toolNodes.length} 个可用工具</span>
                </span>
                <span className={styles.messageFrameLine} aria-hidden="true" />
                <span className={styles.messageHeaderRight}>
                  <span className={styles.messageTokenMeta}>
                    ~{toolNodes.reduce((sum, t) => sum + t.estimatedTokens, 0)} tok
                  </span>
                  <button
                    type="button"
                    className={styles.headerInlineAction}
                    aria-expanded={toolsExpanded}
                    onClick={() => setToolsExpanded(prev => !prev)}
                  >
                    <ChevronsUpDown size={11} aria-hidden="true" />
                    <span>{toolsExpanded ? '收起' : '展开'}</span>
                  </button>
                </span>
              </span>
            </legend>
            {toolsExpanded ? (
              <div className={styles.toolList}>
                {toolNodes.map(tool => {
                  const openSchema = Boolean(expandedToolSchemas[tool.id])
                  return (
                    <div key={tool.id} className={styles.toolCard}>
                      <button
                        type="button"
                        className={styles.toolCardHead}
                        aria-expanded={openSchema}
                        onClick={() => setExpandedToolSchemas(prev => ({ ...prev, [tool.id]: !prev[tool.id] }))}
                      >
                        <span className={styles.toolName}>{tool.name}</span>
                        <span className={styles.toolDesc}>{tool.description}</span>
                        <span className={styles.toolCardHeadRight}>
                          <span className={styles.treeMeta}>~{tool.estimatedTokens} tok</span>
                          <span className={styles.toolRowToggle}>
                            <ChevronsUpDown size={11} aria-hidden="true" />
                            <span>{openSchema ? '收起' : '展开'}</span>
                          </span>
                        </span>
                      </button>
                      {openSchema ? (
                        <div className={styles.toolCardBody}>
                          <pre className={styles.toolSchemaPre}>
                            {tool.schema ? JSON.stringify(tool.schema, null, 2) : '无参数 Schema'}
                          </pre>
                          <button
                            type="button"
                            className={styles.headerInlineAction}
                            onClick={() => onSelectTool(tool.id)}
                          >
                            <span>查看工具完整定义</span>
                          </button>
                        </div>
                      ) : null}
                    </div>
                  )
                })}
              </div>
            ) : null}
          </fieldset>
        ) : null}

        {visibleMessages.length === 0 && removedMessages.length === 0 ? (
          <div className={styles.emptyState}>
            {messages.length === 0
              ? '当前没有可预览的发送消息。请先打开一个对话或点击右上角刷新试跑。'
              : onlyChanged
                ? '试跑覆写后未检测到消息内容变化。'
                : '当前筛选条件下没有匹配的消息。'}
          </div>
        ) : (
          <>
            {visibleMessages.map(msg => {
              const { color, Icon: RoleIcon } = getRoleAppearance(msg.role)
              const msgMatches = matches.filter(m => m.messageIndex === msg.index)
              const diffInfo = showDiff ? previewDiff?.messageDiffByIndex.get(msg.index) : undefined
              const isAdded = diffInfo?.status === 'added'
              const isModified = diffInfo?.status === 'modified'
              const hasLineDiff = isModified && Boolean(diffInfo?.lines && diffInfo.lines.length > 0)
              const renderAsDiff = hasLineDiff && !rawOverrideIndices[msg.index]
              const isSourcesExpanded = Boolean(expandedSources[msg.index])
              const sourceCount = msg.sourceLabels.length
              const isSkeletonExpanded = Boolean(expandedSkeletons[msg.index])
              const canToggleSkeleton = !renderAsDiff && viewMode === 'skeleton' && isLongForSkeleton(msg.text)
              const isEmptyText = msg.text.trim().length === 0
              const hasToolCalls = Boolean(msg.toolCalls && msg.toolCalls.length > 0)

              return (
                <fieldset
                  key={msg.index}
                  className={styles.messageCard}
                  style={{ '--loom-debug-role-color': color } as CSSProperties}
                >
                  <legend className={styles.messageLegend}>
                    <span className={styles.messageHeader}>
                      <span className={styles.messageHeaderLeft}>
                        <span className={styles.roleBadge}>
                          <RoleIcon size={14} aria-hidden="true" />
                          <span>{msg.role}</span>
                        </span>
                        <span className={styles.messageIndex}>#{msg.index + 1}</span>
                        {isAdded ? <span className={styles.diffBadgeAdded}>+ 新增</span> : null}
                        {isModified ? <span className={styles.diffBadgeModified}>~ 修改</span> : null}
                        {(isAdded || isModified) && diffInfo ? (
                          <span className={styles.diffTokenDelta}>{formatSignedDelta(diffInfo.tokenDelta)}</span>
                        ) : null}
                      </span>
                      <span className={styles.messageFrameLine} aria-hidden="true" />
                      <span className={styles.messageHeaderRight}>
                        {showAnnotations && sourceCount === 1 ? (
                          <>
                            <button
                              type="button"
                              className={styles.sourceInlineLink}
                              title={msg.sourceLabels[0]}
                              onClick={() => {
                                const id = msg.sourceIds[0]
                                if (id) onSelectSourceNode(id)
                              }}
                            >
                              {msg.sourceLabels[0]}
                            </button>
                            <span className={styles.metaSeparator} aria-hidden="true">·</span>
                          </>
                        ) : null}
                        {showAnnotations && sourceCount > 1 ? (
                          <>
                            <button
                              type="button"
                              className={styles.sourceInlineToggle}
                              aria-expanded={isSourcesExpanded}
                              onClick={() => setExpandedSources(prev => ({ ...prev, [msg.index]: !prev[msg.index] }))}
                            >
                              <span>{sourceCount} 个来源</span>
                              {isSourcesExpanded ? <ChevronDown size={11} aria-hidden="true" /> : <ChevronRight size={11} aria-hidden="true" />}
                            </button>
                            <span className={styles.metaSeparator} aria-hidden="true">·</span>
                          </>
                        ) : null}
                        <span className={styles.messageTokenMeta}>~{msg.estimatedTokens} tok</span>
                        {hasLineDiff ? (
                          <button
                            type="button"
                            className={styles.headerInlineAction}
                            onClick={() => setRawOverrideIndices(prev => ({ ...prev, [msg.index]: !prev[msg.index] }))}
                          >
                            <span>{renderAsDiff ? '完整正文' : '查看 Diff'}</span>
                          </button>
                        ) : null}
                        {canToggleSkeleton ? (
                          <button
                            type="button"
                            className={styles.headerInlineAction}
                            aria-expanded={isSkeletonExpanded}
                            onClick={() => setExpandedSkeletons(prev => ({ ...prev, [msg.index]: !prev[msg.index] }))}
                          >
                            <ChevronsUpDown size={11} aria-hidden="true" />
                            <span>{isSkeletonExpanded ? '收起' : '展开'}</span>
                          </button>
                        ) : null}
                      </span>
                    </span>
                  </legend>
                  {showAnnotations && sourceCount > 1 && isSourcesExpanded ? (
                    <div className={styles.sourceExpandedStrip}>
                      {msg.sourceLabels.map((label, i) => (
                        <button
                          key={`${msg.sourceIds[i] ?? label}:exp:${i}`}
                          type="button"
                          className={styles.sourceChip}
                          title={label}
                          onClick={() => {
                            const id = msg.sourceIds[i]
                            if (id) onSelectSourceNode(id)
                          }}
                        >
                          {label}
                        </button>
                      ))}
                    </div>
                  ) : null}
                  {renderAsDiff && diffInfo?.lines ? (
                    renderDiffLines(diffInfo.lines)
                  ) : isEmptyText && !hasToolCalls ? (
                    <p className={styles.messageEmptyBody}>（空内容）</p>
                  ) : (
                    <>
                      {!isEmptyText ? (
                        viewMode === 'skeleton' && !isSkeletonExpanded ? (
                          <pre className={styles.messageBodySkeleton}>
                            {renderMessageContent(
                              msg,
                              highlightMacros,
                              msgMatches,
                              activeMatch?.id,
                              activeMacroMatchId,
                              onInspectSpan,
                            )}
                          </pre>
                        ) : (
                          <pre className={styles.messageBody}>
                            {renderMessageContent(
                              msg,
                              highlightMacros,
                              msgMatches,
                              activeMatch?.id,
                              activeMacroMatchId,
                              onInspectSpan,
                            )}
                          </pre>
                        )
                      ) : null}
                      {hasToolCalls && msg.toolCalls ? renderStreamToolCalls(msg.toolCalls) : null}
                    </>
                  )}
                </fieldset>
              )
            })}
            {removedMessages.map(removed => {
              const { color, Icon: RoleIcon } = getRoleAppearance(removed.role)
              return (
                <fieldset
                  key={`removed:${removed.baselineIndex}`}
                  className={styles.messageCard}
                  style={{ '--loom-debug-role-color': color } as CSSProperties}
                >
                  <legend className={styles.messageLegend}>
                    <span className={styles.messageHeader}>
                      <span className={styles.messageHeaderLeft}>
                        <span className={styles.roleBadge}>
                          <RoleIcon size={14} aria-hidden="true" />
                          <span>{removed.role}</span>
                        </span>
                        <span className={styles.messageIndex}>#{removed.baselineIndex + 1}</span>
                        <span className={styles.diffBadgeRemoved}>- 已移除</span>
                        <span className={styles.diffTokenDelta}>-{removed.estimatedTokens} tok</span>
                      </span>
                      <span className={styles.messageFrameLine} aria-hidden="true" />
                    </span>
                  </legend>
                  <pre className={styles.messageBodySkeleton}>{removed.text || '（空内容）'}</pre>
                </fieldset>
              )
            })}
          </>
        )}
      </div>

      {showSearchTicks ? (
        <div className={styles.markerTrack} aria-hidden="true">
          {matches.map(m => (
            <span
              key={m.id}
              className={m.id === activeMatch?.id ? styles.markerTickActive : styles.markerTick}
              style={{ top: `${(m.trackPosition * 100).toFixed(2)}%` }}
            />
          ))}
        </div>
      ) : showMacroTicks ? (
        <div className={styles.markerTrack} aria-hidden="true">
          {macroMatches.map(m => (
            <span
              key={m.id}
              className={m.id === activeMacroMatchId ? styles.markerTickActive : styles.markerTick}
              style={{ top: `${(m.trackPosition * 100).toFixed(2)}%` }}
            />
          ))}
        </div>
      ) : null}
    </div>
  )
}
