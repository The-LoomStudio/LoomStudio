import { AlertTriangle, ChevronDown, FlaskConical, RefreshCw, Search, Terminal, X } from 'lucide-react'
import { Button, IconButton } from '@loom-studio/ui'
import { formatNumber } from '../../shared/i18n/index.js'
import type { DebugPreviewProjection } from '../../features/debug-inspector/model/project-prompt-tree.js'
import type { DebugPreviewState } from '../../features/debug-inspector/model/use-debug-preview.js'
import type { DebugJumpTarget } from './debug-quick-jump.js'
import styles from './inspector-panel.module.scss'

export type OpenPopoverKind = 'anomalies' | 'overrides' | 'macros' | null

export type DebugSessionOption = {
  id: string
  label: string
  kind: 'narrative' | 'agent'
  presetId?: string
  presetLabel?: string
}

export type DebugHeaderControlsProps = {
  projection: DebugPreviewProjection
  debugPreview: DebugPreviewState
  openPopover: OpenPopoverKind
  onTogglePopover(kind: Exclude<OpenPopoverKind, null>): void
  onClosePopover(): void
  onOpenQuickJump(): void
  onJump(target: DebugJumpTarget): void
  onRefresh(): void
  onDumpToConsole(): void
  patchDraft: string
  onPatchDraftChange(value: string): void
  onApplyPatchDraft(): void
}

export function DebugHeaderControls({
  projection,
  debugPreview,
  openPopover,
  onTogglePopover,
  onClosePopover,
  onOpenQuickJump,
  onJump,
  onRefresh,
  onDumpToConsole,
  patchDraft,
  onPatchDraftChange,
  onApplyPatchDraft,
}: DebugHeaderControlsProps) {
  const hasErrorAnomaly = projection.anomalies.some(a => a.severity === 'error')
  const patchCount = debugPreview.statePatches.length
  const isLoading = debugPreview.status === 'loading'

  return (
    <div className={styles.headerRight}>
      {/* Anomalies Popover */}
      <div className={styles.headerControl} data-debug-popover="true">
        <Button
          size="small"
          variant={hasErrorAnomaly ? 'danger' : 'ghost'}
          className={
            projection.anomalies.length === 0
              ? styles.headerActionButton
              : hasErrorAnomaly
                ? styles.headerActionButton
                : styles.anomalyButtonWarn
          }
          aria-expanded={openPopover === 'anomalies'}
          onClick={() => onTogglePopover('anomalies')}
        >
          <AlertTriangle size={13} aria-hidden="true" />
          <span>{projection.anomalies.length > 0 ? `${projection.anomalies.length} 项异常` : '无异常'}</span>
          <ChevronDown size={12} aria-hidden="true" />
        </Button>
        {openPopover === 'anomalies' ? (
          <div className={styles.popoverPanel} role="dialog" aria-label="异常诊断列表">
            <div className={styles.popoverHeader}>
              <span>异常诊断 ({projection.anomalies.length})</span>
              <IconButton size="small" onClick={onClosePopover} aria-label="关闭">
                <X size={13} aria-hidden="true" />
              </IconButton>
            </div>
            {projection.anomalies.length === 0 ? (
              <div className={styles.emptyState}>当前编排未发现异常或空值宏。</div>
            ) : (
              <div className={styles.popoverList}>
                {projection.anomalies.map(item => (
                  <button
                    key={item.id}
                    type="button"
                    className={styles.popoverRow}
                    onClick={() => {
                      if (item.targetType === 'macro' && item.targetId) {
                        onJump({ kind: 'macro', name: item.targetId })
                      } else if (item.targetType === 'node' && item.targetId) {
                        const isMissed = projection.missedLoreBuckets.some(b => b.items.some(m => m.id === item.targetId))
                        onJump({ kind: isMissed ? 'missed' : 'node', id: item.targetId })
                      } else {
                        onClosePopover()
                      }
                    }}
                  >
                    <span className={styles.popoverRowHead}>
                      <span>{item.title}</span>
                      <span className={item.severity === 'error' ? styles.envBadgeError : styles.envBadgeWarn}>
                        {item.severity === 'error' ? '错误' : '警告'}
                      </span>
                    </span>
                    <span className={styles.popoverRowSub}>{item.detail}</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        ) : null}
      </div>

      {/* What-If State Override Popover */}
      <div className={styles.headerControl} data-debug-popover="true">
        <Button
          size="small"
          variant={patchCount > 0 ? 'secondary' : 'ghost'}
          className={styles.headerActionButton}
          data-active={patchCount > 0 ? 'true' : undefined}
          aria-expanded={openPopover === 'overrides'}
          onClick={() => onTogglePopover('overrides')}
        >
          <FlaskConical size={13} aria-hidden="true" />
          <span>
            试跑覆写
            {patchCount > 0 ? ` (${patchCount})` : ''}
          </span>
          <ChevronDown size={12} aria-hidden="true" />
        </Button>
        {openPopover === 'overrides' ? (
          <div className={styles.popoverPanel} role="dialog" aria-label="状态试跑覆写设置">
            <div className={styles.popoverHeader}>
              <span>状态覆写</span>
              <span className={styles.popoverHint}>纯内存试跑 · 不落库</span>
            </div>

            <div className={styles.overrideField}>
              <span>临时覆盖状态值（每行一条 path=value）</span>
              <textarea
                rows={3}
                placeholder={'affection=80\nflags.boss=true'}
                value={patchDraft}
                onChange={event => onPatchDraftChange(event.target.value)}
                onKeyDown={event => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
                    event.preventDefault()
                    onApplyPatchDraft()
                  }
                }}
              />
              <div className={styles.patchEditorActions}>
                <span className={styles.patchEditorHint}>支持多行批量输入 · ⌘↵ 添加</span>
                <Button
                  size="small"
                  variant="default"
                  disabled={!patchDraft.trim()}
                  onClick={onApplyPatchDraft}
                >
                  添加
                </Button>
              </div>
            </div>

            {debugPreview.statePatches.length > 0 ? (
              <div className={styles.patchChips}>
                {debugPreview.statePatches.map(patch => (
                  <span key={patch.path} className={styles.patchChip}>
                    <span>{patch.path}={patch.rawValue}</span>
                    <button
                      type="button"
                      aria-label={`移除 ${patch.path}`}
                      onClick={() => debugPreview.removeStatePatch(patch.path)}
                    >
                      <X size={11} aria-hidden="true" />
                    </button>
                  </span>
                ))}
              </div>
            ) : null}

            {patchCount > 0 ? (
              <Button
                size="small"
                variant="ghost"
                onClick={() => {
                  for (const patch of debugPreview.statePatches) {
                    debugPreview.removeStatePatch(patch.path)
                  }
                }}
              >
                清空状态覆写
              </Button>
            ) : null}
          </div>
        ) : null}
      </div>

      {/* ⌘P Quick Jump */}
      <Button
        size="small"
        variant="ghost"
        className={styles.headerActionButton}
        onClick={onOpenQuickJump}
        title="全盘快速跳转 (⌘P / Ctrl+P)"
      >
        <Search size={13} aria-hidden="true" />
        <span>快速跳转</span>
        <span className={styles.kbdHint}>⌘P</span>
      </Button>

      <span className={styles.tokenBadge} title="本次请求预估 Token 总量">
        ~{formatNumber(projection.totalTokens)} tok
      </span>

      <IconButton
        size="small"
        aria-label="刷新预览"
        title="重新计算当前预览"
        disabled={isLoading}
        onClick={onRefresh}
      >
        <RefreshCw size={14} className={isLoading ? styles.spinIcon : undefined} aria-hidden="true" />
      </IconButton>

      <IconButton
        size="small"
        aria-label="输出到 Console"
        title="输出完整快照到 DevTools Console"
        onClick={onDumpToConsole}
      >
        <Terminal size={14} aria-hidden="true" />
      </IconButton>
    </div>
  )
}
