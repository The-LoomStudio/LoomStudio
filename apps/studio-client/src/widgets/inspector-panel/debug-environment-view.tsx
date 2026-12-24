import { useEffect, useMemo, useRef, useState } from 'react'
import { AlertTriangle, Copy, Folder, GitBranch, HardDrive, Info, Layers, MessageSquareText, RefreshCw, Scissors, Terminal } from 'lucide-react'
import { Button, SearchField } from '@loom-studio/ui'
import type { Translator } from '../../shared/i18n/index.js'
import type { StudioApi } from '../../shared/api/studio-api.js'
import type { EnvironmentSnapshotScript } from '../../entities/observation.js'
import { MasterDetailWorkbench } from '../../shared/ui/master-detail-workbench/master-detail-workbench.js'
import { notify } from '../../shared/notifications/index.js'
import type { EnvironmentSnapshotState } from '../../features/debug-inspector/model/use-environment-snapshot.js'
import {
  getMountedRendererDebugSnapshots,
  subscribeMountedRendererDebug,
  type MountedRendererDebugEntry,
} from '../../features/loom-scripts/runtime/sandbox-renderer-debug-registry.js'
import styles from './inspector-panel.module.scss'

type EnvCategory = 'overview' | 'timeline' | 'scripts' | 'files' | 'renderers'
type TransformFilter = 'all' | 'prompt' | 'display' | 'hit' | 'disabled'

type VfsFileContentState = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  content?: string
  sizeBytes?: number
  truncated?: boolean
  error?: string
}

type DebugEnvironmentViewProps = {
  api?: StudioApi
  state: EnvironmentSnapshotState
  focusedPath?: string
  presetLabel?: string
  activePresetId?: string
  timelineId?: string
  timelineTitle?: string
  branchId?: string
  branchLabel?: string
  agentSessionId?: string
  sessionLabel?: string
  t: Translator
}

function formatBytes(bytes?: number): string {
  if (bytes === undefined) return ''
  if (bytes < 1024) return `${bytes} B`
  return `${(bytes / 1024).toFixed(1)} KB`
}

function formatPhaseMeta(phase: 'prompt' | 'display' | 'both' | 'clean', enabled: boolean): { text: string; className: string } {
  if (!enabled) return { text: '已停用', className: styles.envBadge }
  if (phase === 'prompt') return { text: '仅提示词', className: styles.envPhasePrompt }
  if (phase === 'display') return { text: '仅显示层', className: styles.envPhaseDisplay }
  if (phase === 'clean') return { text: '提示词清理', className: styles.envPhaseClean }
  return { text: '双层', className: styles.envPhaseBoth }
}

function formatOwnerLabel(ownerKind?: string): string {
  if (ownerKind === 'card') return '角色卡'
  if (ownerKind === 'preset') return '预设'
  if (ownerKind === 'workspace') return '全局'
  if (ownerKind === 'extension') return '扩展'
  if (ownerKind === 'user-override') return '覆写'
  return '未知来源'
}

function formatRolesLabel(roles?: Array<'user' | 'assistant'>): string {
  if (!roles?.length) return '全部角色'
  if (roles.length === 1) return roles[0] === 'user' ? '仅玩家' : '仅 AI'
  return '玩家 + AI'
}

function formatDepthRange(minDepth?: number, maxDepth?: number, promptCleanDepth?: number): string {
  const parts: string[] = []
  if (minDepth !== undefined && maxDepth !== undefined) parts.push(`${minDepth}~${maxDepth}楼`)
  else if (minDepth !== undefined) parts.push(`${minDepth}+楼`)
  else if (maxDepth !== undefined) parts.push(`≤${maxDepth}楼`)
  if (promptCleanDepth !== undefined) parts.push(`≥${promptCleanDepth}删词`)
  return parts.length > 0 ? parts.join(' · ') : '全部'
}

function formatFloorsSummary(floors: number[]): string {
  if (floors.length === 0) return '无'
  if (floors.length <= 12) return floors.map(f => `${f}楼`).join('、')
  return `${floors.slice(0, 12).map(f => `${f}楼`).join('、')} 等 ${floors.length} 楼`
}

function scriptStatusMeta(script: EnvironmentSnapshotScript): { text: string; className: string; isIssue: boolean } {
  if (script.status === 'stale') return { text: '已过期', className: styles.envBadgeWarn, isIssue: true }
  if (script.status === 'error') return { text: '错误', className: styles.envBadgeError, isIssue: true }
  if (!script.enabled) return { text: '已停用', className: styles.envBadge, isIssue: false }
  if (script.status === 'unavailable') return { text: '不可用', className: styles.envBadgeWarn, isIssue: true }
  return { text: '已启用', className: styles.envBadgeOk, isIssue: false }
}

export function DebugEnvironmentView({
  api,
  state,
  focusedPath,
  presetLabel,
  activePresetId,
  timelineId,
  timelineTitle,
  branchId,
  branchLabel,
  agentSessionId,
  sessionLabel,
  t,
}: DebugEnvironmentViewProps) {
  const [category, setCategory] = useState<EnvCategory>('overview')
  const [mobilePane, setMobilePane] = useState<'master' | 'detail'>('master')
  const [transformFilter, setTransformFilter] = useState<TransformFilter>('all')
  const [scriptSearch, setScriptSearch] = useState('')
  const [expandedRuleIds, setExpandedRuleIds] = useState<Record<string, boolean>>({})
  const [selectedFileKey, setSelectedFileKey] = useState<string>()
  const [mountedRenderers, setMountedRenderers] = useState<MountedRendererDebugEntry[]>(() => getMountedRendererDebugSnapshots())
  const [vfsFileState, setVfsFileState] = useState<VfsFileContentState>({ status: 'idle' })
  const [vfsReloadTick, setVfsReloadTick] = useState(0)
  const vfsSeqRef = useRef(0)

  useEffect(() => {
    setMountedRenderers(getMountedRendererDebugSnapshots())
    return subscribeMountedRendererDebug(() => {
      setMountedRenderers(getMountedRendererDebugSnapshots())
    })
  }, [])

  useEffect(() => {
    if (!focusedPath || !state.snapshot) return
    const match = state.snapshot.files.find(file => file.path === focusedPath && file.source === 'extension')
    if (match) {
      setCategory('files')
      setSelectedFileKey(`${match.source}:${match.path}`)
      setMobilePane('detail')
    }
  }, [focusedPath, state.snapshot])

  const snapshot = state.snapshot
  const extensionFiles = useMemo(
    () => (snapshot?.files ?? []).filter(file => file.source === 'extension'),
    [snapshot?.files],
  )
  const extensionFileCount = useMemo(
    () => extensionFiles.filter(f => f.kind === 'file').length,
    [extensionFiles],
  )
  const workspaceFileCount = useMemo(
    () => (snapshot?.files ?? []).filter(file => file.source === 'workspace' && file.kind === 'file').length,
    [snapshot?.files],
  )
  const workspacePromptCount = useMemo(
    () => (snapshot?.files ?? []).filter(file => file.source === 'workspace' && file.inPrompt).length,
    [snapshot?.files],
  )

  const selectedFile = useMemo(
    () => extensionFiles.find(file => `${file.source}:${file.path}` === selectedFileKey),
    [extensionFiles, selectedFileKey],
  )

  useEffect(() => {
    if (!selectedFile || selectedFile.kind !== 'file' || !api) {
      setVfsFileState({ status: 'idle' })
      return
    }
    const seq = ++vfsSeqRef.current
    setVfsFileState({ status: 'loading' })
    void api.observations.readEnvironmentVfsFile({
      ...(timelineId ? { timelineId } : {}),
      ...(branchId ? { branchId } : {}),
      ...(agentSessionId ? { agentSessionId } : {}),
      path: selectedFile.path,
      source: selectedFile.source,
    }).then(
      result => {
        if (seq !== vfsSeqRef.current) return
        setVfsFileState({
          status: 'ready',
          content: result.content,
          sizeBytes: result.sizeBytes,
          truncated: result.truncated,
        })
      },
      err => {
        if (seq !== vfsSeqRef.current) return
        setVfsFileState({
          status: 'error',
          error: err instanceof Error ? err.message : String(err),
        })
      },
    )
  }, [api, selectedFile?.path, selectedFile?.source, selectedFile?.kind, timelineId, branchId, agentSessionId, vfsReloadTick])

  const transforms = snapshot?.transforms ?? []
  const hasTransforms = transforms.length > 0

  const transformStats = useMemo(() => {
    let enabledCount = 0
    let hitRuleCount = 0
    let disabledCount = 0
    let promptCount = 0
    let displayCount = 0
    for (const rule of transforms) {
      if (rule.enabled) enabledCount += 1
      else disabledCount += 1
      if (rule.hitCount > 0) hitRuleCount += 1
      if (rule.phase === 'prompt' || rule.phase === 'both' || rule.phase === 'clean') promptCount += 1
      if (rule.phase === 'display' || rule.phase === 'both' || rule.phase === 'clean') displayCount += 1
    }
    return { total: transforms.length, enabledCount, hitRuleCount, disabledCount, promptCount, displayCount }
  }, [transforms])

  const scriptStats = useMemo(() => {
    const scripts = snapshot?.scripts ?? []
    let enabledCount = 0
    let disabledCount = 0
    let issueCount = 0
    for (const s of scripts) {
      const meta = scriptStatusMeta(s)
      if (meta.isIssue) issueCount += 1
      else if (s.enabled) enabledCount += 1
      else disabledCount += 1
    }
    return { total: scripts.length, enabledCount, disabledCount, issueCount }
  }, [snapshot?.scripts])

  const filteredTransforms = useMemo(() => {
    const needle = scriptSearch.trim().toLowerCase()
    return transforms.filter(rule => {
      if (transformFilter === 'prompt' && rule.phase !== 'prompt' && rule.phase !== 'both' && rule.phase !== 'clean') return false
      if (transformFilter === 'display' && rule.phase !== 'display' && rule.phase !== 'both' && rule.phase !== 'clean') return false
      if (transformFilter === 'hit' && rule.hitCount <= 0) return false
      if (transformFilter === 'disabled' && rule.enabled) return false
      if (needle) {
        const hay = `${rule.name} ${rule.pattern ?? ''} ${rule.replacementSummary ?? ''} ${rule.effectKind ?? ''}`.toLowerCase()
        if (!hay.includes(needle)) return false
      }
      return true
    })
  }, [transforms, transformFilter, scriptSearch])

  const filteredScripts = useMemo(() => {
    const scripts = snapshot?.scripts ?? []
    const needle = scriptSearch.trim().toLowerCase()
    return scripts.filter(script => {
      if (!needle) return true
      const meta = scriptStatusMeta(script)
      return `${script.fileName} ${meta.text} ${script.unavailableReason ?? ''}`.toLowerCase().includes(needle)
    })
  }, [snapshot?.scripts, scriptSearch])

  if (state.status === 'loading' && !snapshot) {
    return <div className={styles.emptyState}>正在采集当前会话环境快照…</div>
  }

  if (state.status === 'error') {
    return (
      <div className={styles.emptyState}>
        <p>获取环境快照失败：{state.error}</p>
        <Button size="small" variant="ghost" className={styles.toolbarActionButton} onClick={state.refresh}>
          <RefreshCw size={13} aria-hidden="true" />
          重试
        </Button>
      </div>
    )
  }

  if (!snapshot) {
    return <div className={styles.emptyState}>当前没有可用的环境快照数据。</div>
  }

  const timelineInfo = snapshot.timeline
  const displayTimelineName = timelineInfo?.timelineTitle || timelineTitle || sessionLabel || '未关联时间线'
  const displayBranchName = timelineInfo?.branchTitle || branchLabel || (branchId ? '主分支' : '—')
  const displayForkLabel = timelineInfo?.parentBranchTitle
    ? `${timelineInfo.parentBranchTitle}${timelineInfo.forkedFromFloor !== undefined ? ` · 第 ${timelineInfo.forkedFromFloor} 楼` : ''}`
    : timelineInfo?.parentBranchId
      ? `上游分支${timelineInfo.forkedFromFloor !== undefined ? ` · 第 ${timelineInfo.forkedFromFloor} 楼` : ''}`
      : '无（主线）'

  const dumpSnapshotToConsole = () => {
    console.groupCollapsed('[LoomStudio Debug Inspector] Environment Snapshot')
    console.log('Context:', { presetLabel, activePresetId, timelineId, branchId, agentSessionId })
    console.log('Snapshot:', snapshot)
    console.log('Mounted Renderers:', mountedRenderers)
    console.groupEnd()
    notify.success('已将环境快照输出到浏览器 DevTools Console')
  }

  const dumpWireContextToConsole = (renderer: MountedRendererDebugEntry) => {
    console.groupCollapsed(`[LoomStudio Debug Inspector] wireContext · ${renderer.contributionId} (${renderer.surface})`)
    console.log('Instance:', {
      instanceId: renderer.instanceId,
      scriptDocumentId: renderer.scriptDocumentId,
      documentVersion: renderer.documentVersion,
      surface: renderer.surface,
      grantedCapabilities: renderer.grantedCapabilities,
      lastDiagnostic: renderer.lastDiagnostic,
      mountedAt: renderer.mountedAt,
      updatedAt: renderer.updatedAt,
    })
    console.log('wireContext:', renderer.wireContext)
    console.groupEnd()
    notify.success('已将 wireContext 输出到浏览器 DevTools Console')
  }

  const categoryTitle = category === 'overview'
    ? '环境概览'
    : category === 'timeline'
      ? '时间线与记忆状态'
      : category === 'scripts'
        ? '正则与文本变换'
        : category === 'files'
          ? '只读挂载（VFS）'
          : '渲染器与诊断'

  return (
    <MasterDetailWorkbench
      t={t}
      navigationScope="local"
      className={styles.workbench}
      defaultMasterWidth={228}
      masterMinWidth={188}
      backLabel="返回分类"
      mobilePane={mobilePane}
      onMobilePaneChange={setMobilePane}
      master={
        <aside className={styles.masterPane} aria-label="环境快照分类">
          <div className={styles.treeScroll}>
            <div className={styles.treeSectionHeader} role="heading" aria-level={3}>
              <span>快照维度</span>
            </div>
            <button
              type="button"
              className={styles.treeRow}
              data-selected={category === 'overview' ? 'true' : undefined}
              onClick={() => {
                setCategory('overview')
                setMobilePane('detail')
              }}
            >
              <Info size={14} aria-hidden="true" />
              <span className={styles.treeLabel}>概览</span>
              <span className={styles.treeMeta}>{new Date(snapshot.capturedAt).toLocaleTimeString()}</span>
            </button>
            <button
              type="button"
              className={styles.treeRow}
              data-selected={category === 'timeline' ? 'true' : undefined}
              onClick={() => {
                setCategory('timeline')
                setMobilePane('detail')
              }}
            >
              <GitBranch size={14} aria-hidden="true" />
              <span className={styles.treeLabel}>记忆与楼层</span>
              <span className={styles.treeMeta}>
                {timelineInfo ? `${timelineInfo.totalNodes}${timelineInfo.hasMoreNodes ? '+' : ''}` : '—'}
              </span>
            </button>
            <button
              type="button"
              className={styles.treeRow}
              data-selected={category === 'scripts' ? 'true' : undefined}
              onClick={() => {
                setCategory('scripts')
                setMobilePane('detail')
              }}
            >
              <Scissors size={14} aria-hidden="true" />
              <span className={styles.treeLabel}>正则与变换</span>
              <span className={styles.treeMeta}>
                {hasTransforms
                  ? `${transformStats.hitRuleCount}/${transformStats.enabledCount}`
                  : `${scriptStats.enabledCount}/${scriptStats.total}`}
              </span>
            </button>
            <button
              type="button"
              className={styles.treeRow}
              data-selected={category === 'files' ? 'true' : undefined}
              onClick={() => {
                setCategory('files')
                setMobilePane('detail')
              }}
            >
              <HardDrive size={14} aria-hidden="true" />
              <span className={styles.treeLabel}>只读挂载</span>
              <span className={styles.treeMeta}>{extensionFileCount}</span>
            </button>
            <button
              type="button"
              className={styles.treeRow}
              data-selected={category === 'renderers' ? 'true' : undefined}
              onClick={() => {
                setCategory('renderers')
                setMobilePane('detail')
              }}
            >
              <Layers size={14} aria-hidden="true" />
              <span className={styles.treeLabel}>渲染器与诊断</span>
              <span className={styles.treeMeta}>{mountedRenderers.length + scriptStats.issueCount}</span>
            </button>
          </div>
        </aside>
      }
    >
      <div className={styles.detailPane}>
        <div className={styles.detailToolbar}>
          <div className={styles.detailToolbarLeft}>
            <span className={styles.breadcrumbTitle}>{categoryTitle}</span>
          </div>
          <div className={styles.detailToolbarRight}>
            <Button size="small" variant="ghost" className={styles.toolbarActionButton} onClick={dumpSnapshotToConsole}>
              <Terminal size={13} aria-hidden="true" />
              输出快照到 Console
            </Button>
          </div>
        </div>

        {category === 'overview' ? (
          <div className={styles.nodeDetail}>
            <div className={styles.envHeroMetrics}>
              <div className={styles.envHeroMetric}>
                <span className={styles.envHeroMetricLabel}>
                  <Scissors size={14} aria-hidden="true" />
                  正则命中
                </span>
                <strong>
                  {hasTransforms
                    ? `${transformStats.hitRuleCount} / ${transformStats.enabledCount}`
                    : `${scriptStats.enabledCount} / ${scriptStats.total}`}
                </strong>
                <small>
                  {hasTransforms
                    ? `采样最近 ${timelineInfo?.sampledNodes ?? 0} 楼`
                    : `已停用 ${scriptStats.disabledCount} 条`}
                </small>
              </div>
              <div className={styles.envHeroMetric}>
                <span className={styles.envHeroMetricLabel}>
                  <MessageSquareText size={14} aria-hidden="true" />
                  楼层总数
                </span>
                <strong>
                  {timelineInfo ? `${timelineInfo.totalNodes}${timelineInfo.hasMoreNodes ? '+' : ''}` : '—'}
                </strong>
                <small>
                  {timelineInfo
                    ? `总结 ${timelineInfo.summaryEntryCount ?? 0} 条`
                    : '未关联时间线'}
                </small>
              </div>
              <div className={styles.envHeroMetric}>
                <span className={styles.envHeroMetricLabel}>
                  <HardDrive size={14} aria-hidden="true" />
                  工作区文件
                </span>
                <strong>{workspaceFileCount}</strong>
                <small>{`${workspacePromptCount} 个已注入提示词`}</small>
              </div>
              <div className={styles.envHeroMetric}>
                <span className={styles.envHeroMetricLabel}>
                  <Layers size={14} aria-hidden="true" />
                  活跃沙盒
                </span>
                <strong>{mountedRenderers.length}</strong>
                <small>{scriptStats.issueCount > 0 ? `异常挂载 ${scriptStats.issueCount}` : '无异常挂载'}</small>
              </div>
            </div>

            <div className={styles.envSectionBlock}>
              <h3 className={styles.envSectionHeading}>会话与分支</h3>
              <div className={styles.envKvRow}>
                <span className={styles.envKvLabel}>当前生效预设</span>
                <span className={styles.envKvValue}>{presetLabel ?? activePresetId ?? '未选择'}</span>
              </div>
              <div className={styles.envKvRow}>
                <span className={styles.envKvLabel}>时间线 / 分支</span>
                <span className={styles.envKvValue}>
                  {displayTimelineName}
                  <span className={styles.envKvSub}>{displayBranchName}</span>
                </span>
              </div>
              <div className={styles.envKvRow}>
                <span className={styles.envKvLabel}>Fork 来源</span>
                <span className={styles.envKvValue}>{displayForkLabel}</span>
              </div>
              <div className={styles.envKvRow}>
                <span className={styles.envKvLabel}>扩展只读挂载</span>
                <span className={styles.envKvValue}>
                  {extensionFileCount > 0 ? `${extensionFileCount} 个文件` : '无'}
                </span>
              </div>
            </div>

            <div className={styles.envNoticeLine}>
              共享工作区文件请在「记忆 → 共享工作区」管理；点击左侧「记忆与楼层」或「正则与变换」查看具体轨迹。
            </div>

            <details className={styles.envFoldSection}>
              <summary>查看原始快照 JSON</summary>
              <pre className={styles.codeBlock}>
                {JSON.stringify({
                  capturedAt: snapshot.capturedAt,
                  sessionId: agentSessionId,
                  timelineId,
                  branchId,
                  workspaceRevisionId: snapshot.workspaceRevisionId,
                  timeline: snapshot.timeline,
                  transformCount: transforms.length,
                  scriptStats,
                  mountedRendererCount: mountedRenderers.length,
                }, null, 2)}
              </pre>
            </details>
          </div>
        ) : category === 'timeline' ? (
          <div className={styles.nodeDetail}>
            {timelineInfo ? (
              <>
                <div className={styles.envHeroMetrics}>
                  <div className={styles.envHeroMetric}>
                    <span className={styles.envHeroMetricLabel}>
                      <MessageSquareText size={14} aria-hidden="true" />
                      节点总数
                    </span>
                    <strong>{`${timelineInfo.totalNodes}${timelineInfo.hasMoreNodes ? '+' : ''}`}</strong>
                    <small>
                      {timelineInfo.minFloor !== undefined && timelineInfo.maxFloor !== undefined
                        ? `第 ${timelineInfo.minFloor} ~ ${timelineInfo.maxFloor} 楼`
                        : '暂无楼层'}
                    </small>
                  </div>
                  <div className={styles.envHeroMetric}>
                    <span className={styles.envHeroMetricLabel}>玩家输入</span>
                    <strong>{timelineInfo.userNodeCount}</strong>
                    <small>user-input</small>
                  </div>
                  <div className={styles.envHeroMetric}>
                    <span className={styles.envHeroMetricLabel}>叙事输出</span>
                    <strong>{timelineInfo.narrativeNodeCount}</strong>
                    <small>narrative</small>
                  </div>
                  <div className={styles.envHeroMetric}>
                    <span className={styles.envHeroMetricLabel}>交接总结</span>
                    <strong>{timelineInfo.summaryEntryCount ?? 0}</strong>
                    <small>
                      {timelineInfo.retiredThroughSequence
                        ? `已归档至序号 ${timelineInfo.retiredThroughSequence}`
                        : '暂无归档'}
                    </small>
                  </div>
                </div>

                <div className={styles.envSectionBlock}>
                  <h3 className={styles.envSectionHeading}>时间线与分支谱系</h3>
                  <div className={styles.envKvRow}>
                    <span className={styles.envKvLabel}>时间线</span>
                    <span className={styles.envKvValue}>{displayTimelineName}</span>
                  </div>
                  <div className={styles.envKvRow}>
                    <span className={styles.envKvLabel}>当前分支</span>
                    <span className={styles.envKvValue}>{displayBranchName}</span>
                  </div>
                  <div className={styles.envKvRow}>
                    <span className={styles.envKvLabel}>Fork 来源</span>
                    <span className={styles.envKvValue}>{displayForkLabel}</span>
                  </div>
                  <div className={styles.envKvRow}>
                    <span className={styles.envKvLabel}>正则 Trace 采样</span>
                    <span className={styles.envKvValue}>{`最近 ${timelineInfo.sampledNodes} 条节点`}</span>
                  </div>
                </div>

                {timelineInfo.hasMoreNodes ? (
                  <div className={styles.envNoticeLine}>
                    当前分支历史超过 100 条节点，以上统计覆盖最近 100 条；正则命中 Trace 采样最近 {timelineInfo.sampledNodes} 条节点。
                  </div>
                ) : (
                  <div className={styles.envNoticeLine}>
                    正则命中 Trace 基于当前分支最近 {timelineInfo.sampledNodes} 条节点实时投影计算。
                  </div>
                )}
              </>
            ) : (
              <div className={styles.emptyState}>当前会话未关联剧情时间线。</div>
            )}
          </div>
        ) : category === 'scripts' ? (
          <div className={styles.nodeDetail}>
            {hasTransforms ? (
              <>
                <div className={styles.envHeroMetrics}>
                  <div className={styles.envHeroMetric}>
                    <span className={styles.envHeroMetricLabel}>
                      <Scissors size={14} aria-hidden="true" />
                      启用规则
                    </span>
                    <strong>{transformStats.enabledCount}</strong>
                    <small>{`已停用 ${transformStats.disabledCount}`}</small>
                  </div>
                  <div className={styles.envHeroMetric}>
                    <span className={styles.envHeroMetricLabel}>本轮命中</span>
                    <strong>{transformStats.hitRuleCount}</strong>
                    <small>{`采样最近 ${timelineInfo?.sampledNodes ?? 0} 楼`}</small>
                  </div>
                  <div className={styles.envHeroMetric}>
                    <span className={styles.envHeroMetricLabel}>提示词层</span>
                    <strong>{transformStats.promptCount}</strong>
                    <small>含提示词清理</small>
                  </div>
                  <div className={styles.envHeroMetric}>
                    <span className={styles.envHeroMetricLabel}>显示层</span>
                    <strong>{transformStats.displayCount}</strong>
                    <small>前端渲染美化</small>
                  </div>
                </div>

                <div className={styles.missedToolbar}>
                  <SearchField
                    containerClassName={styles.missedSearchField}
                    placeholder="筛选规则名 / 正则 / 替换摘要…"
                    aria-label="筛选正则规则"
                    clearLabel="清除筛选"
                    value={scriptSearch}
                    onChange={event => setScriptSearch(event.target.value)}
                    onClear={() => setScriptSearch('')}
                  />
                  <div className={styles.missedSourceChips} role="group" aria-label="正则筛选">
                    {([
                      ['all', `全部 (${transformStats.total})`],
                      ['hit', `仅命中 (${transformStats.hitRuleCount})`],
                      ['prompt', `提示词 (${transformStats.promptCount})`],
                      ['display', `显示层 (${transformStats.displayCount})`],
                      ['disabled', `已停用 (${transformStats.disabledCount})`],
                    ] as const).map(([id, label]) => (
                      <button
                        key={id}
                        type="button"
                        className={styles.missedSourceChip}
                        data-active={transformFilter === id ? 'true' : undefined}
                        onClick={() => setTransformFilter(id)}
                      >
                        {label}
                      </button>
                    ))}
                  </div>
                </div>

                {filteredTransforms.length > 0 ? (
                  <div className={styles.missedTable} role="table" aria-label="正则变换执行概览">
                    <div className={styles.envTransformHeaderRow} role="row">
                      <span role="columnheader">#</span>
                      <span role="columnheader">规则名称</span>
                      <span role="columnheader">作用层</span>
                      <span role="columnheader">深度 / 清理</span>
                      <span role="columnheader">提示词</span>
                      <span role="columnheader">显示层</span>
                      <span role="columnheader">详情</span>
                    </div>
                    {filteredTransforms.map((rule, idx) => {
                      const expanded = Boolean(expandedRuleIds[rule.ruleId])
                      const phaseMeta = formatPhaseMeta(rule.phase, rule.enabled)
                      const promptHits = rule.promptHitCount ?? 0
                      const displayHits = rule.displayHitCount ?? 0
                      const subtitleParts = [
                        formatOwnerLabel(rule.ownerKind),
                        rule.replacementSummary,
                      ].filter(Boolean)
                      return (
                        <div key={rule.ruleId} className={styles.envScriptZebra}>
                          <div className={styles.envTransformRow} role="row">
                            <span className={styles.missedRowIndex} role="cell">{idx + 1}</span>
                            <div className={styles.envTransformNameCell} role="cell">
                              <span className={styles.envTransformName} title={rule.name}>{rule.name}</span>
                              {subtitleParts.length > 0 ? (
                                <span className={styles.envTransformSub} title={subtitleParts.join(' · ')}>
                                  {subtitleParts.join(' · ')}
                                </span>
                              ) : null}
                            </div>
                            <span className={phaseMeta.className} role="cell">{phaseMeta.text}</span>
                            <span className={styles.missedRowReason} role="cell">
                              {formatDepthRange(rule.minDepth, rule.maxDepth, rule.promptCleanDepth)}
                            </span>
                            <span className={promptHits > 0 ? styles.envTransformHitStrong : styles.missedRowToken} role="cell">
                              {promptHits > 0 ? `${promptHits} 次` : '—'}
                            </span>
                            <span className={displayHits > 0 ? styles.envTransformHitStrong : styles.missedRowToken} role="cell">
                              {displayHits > 0 ? `${displayHits} 次` : '—'}
                            </span>
                            <span className={styles.missedRowActions} role="cell">
                              <button
                                type="button"
                                className={styles.headerInlineAction}
                                aria-expanded={expanded}
                                onClick={() => setExpandedRuleIds(prev => ({ ...prev, [rule.ruleId]: !prev[rule.ruleId] }))}
                              >
                                <span>{expanded ? '收起' : '明细'}</span>
                              </button>
                            </span>
                          </div>
                          {expanded ? (
                            <div className={styles.envTransformDetail}>
                              <div className={styles.metaGrid}>
                                <span>来源：{formatOwnerLabel(rule.ownerKind)}</span>
                                <span>角色：{formatRolesLabel(rule.roles)}</span>
                                {rule.matchedChars ? <span>命中字符：{rule.matchedChars} 字</span> : null}
                                <span>命中楼层：{formatFloorsSummary(rule.matchedFloors)}</span>
                                {rule.outOfDepth === 'hide' ? <span>超范围：隐藏</span> : null}
                              </div>
                              {rule.pattern ? (
                                <div className={styles.envTransformPattern}>
                                  {`/${rule.pattern}/${rule.flags ?? ''}`}
                                </div>
                              ) : null}
                              {rule.sampleMatch ? (
                                <div className={styles.envTransformSample}>
                                  {`命中片段${rule.sampleFloor !== undefined ? `（${rule.sampleFloor}楼）` : ''}：${rule.sampleMatch}`}
                                </div>
                              ) : null}
                              {rule.diagnostics?.length ? (
                                <div className={styles.envNoticeLine}>
                                  {rule.diagnostics.join('；')}
                                </div>
                              ) : null}
                            </div>
                          ) : null}
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className={styles.emptyState}>当前筛选下没有匹配的正则规则。</div>
                )}
              </>
            ) : (
              <>
                <div className={styles.envNoticeLine}>
                  当前视图暂无时间线节点可供正则 Trace 投影，以下展示脚本挂载状态。
                </div>
                {filteredScripts.length > 0 ? (
                  <div className={styles.missedTable} role="table" aria-label="脚本挂载列表">
                    <div className={styles.envScriptHeaderRow} role="row">
                      <span role="columnheader">#</span>
                      <span role="columnheader">规则 / 脚本名称</span>
                      <span role="columnheader">状态</span>
                      <span role="columnheader">沙盒</span>
                      <span role="columnheader">操作</span>
                    </div>
                    {filteredScripts.map((script, idx) => {
                      const badge = scriptStatusMeta(script)
                      return (
                        <div key={script.mountId} className={styles.envScriptZebra}>
                          <div className={styles.envScriptRow} role="row">
                            <span className={styles.missedRowIndex} role="cell">{idx + 1}</span>
                            <span className={styles.missedRowTitle} role="cell">{script.fileName}</span>
                            <span className={badge.className} role="cell">{badge.text}</span>
                            <span className={styles.missedRowToken} role="cell">—</span>
                            <span className={styles.missedRowActions} role="cell" />
                          </div>
                        </div>
                      )
                    })}
                  </div>
                ) : (
                  <div className={styles.emptyState}>暂无正则或脚本挂载。</div>
                )}
              </>
            )}
          </div>
        ) : category === 'files' ? (
          <div className={styles.nodeDetail}>
            <div className={styles.envNoticeLine}>
              共享工作区（{workspaceFileCount} 个文件，{workspacePromptCount} 个已注入提示词）已由「记忆 → 共享工作区」面板管理，这里仅展示暂无独立界面的扩展只读挂载文件。
            </div>
            {extensionFiles.length > 0 ? (
              <>
                <div className={styles.missedTable}>
                  {extensionFiles.map(file => {
                    const key = `${file.source}:${file.path}`
                    const isDir = file.kind === 'directory'
                    return (
                      <button
                        key={key}
                        type="button"
                        className={styles.envFileRowButton}
                        data-selected={selectedFileKey === key ? 'true' : undefined}
                        onClick={() => {
                          if (!isDir) setSelectedFileKey(key)
                        }}
                      >
                        <span className={styles.envFileRowLeft} title={file.path}>
                          {isDir ? <Folder size={13} aria-hidden="true" /> : null}
                          <span>{file.path}</span>
                        </span>
                        <span className={styles.missedRowToken}>
                          {isDir ? '目录' : formatBytes(file.sizeBytes)}
                        </span>
                      </button>
                    )
                  })}
                </div>
                {selectedFile && selectedFile.kind === 'file' ? (
                  <div className={styles.detailSection}>
                    <div className={styles.anchorDetailHeader}>
                      <h4>{selectedFile.path}</h4>
                      <div className={styles.missedRowActions}>
                        <Button size="small" variant="ghost" className={styles.toolbarActionButton} onClick={() => setVfsReloadTick(n => n + 1)}>
                          <RefreshCw size={12} aria-hidden="true" />
                          重新加载
                        </Button>
                        {vfsFileState.content ? (
                          <Button
                            size="small"
                            variant="ghost"
                            className={styles.toolbarActionButton}
                            onClick={() => {
                              void navigator.clipboard?.writeText(vfsFileState.content!)
                                .then(() => notify.success('已复制文件内容'))
                                .catch(() => notify.warning('无法访问剪贴板'))
                            }}
                          >
                            <Copy size={12} aria-hidden="true" />
                            复制
                          </Button>
                        ) : null}
                      </div>
                    </div>
                    {vfsFileState.status === 'loading' ? (
                      <div className={styles.emptyState}>正在读取只读文件内容…</div>
                    ) : vfsFileState.status === 'error' ? (
                      <div className={styles.emptyState}>读取失败：{vfsFileState.error}</div>
                    ) : (
                      <pre className={styles.codeBlock}>{vfsFileState.content ?? ''}</pre>
                    )}
                  </div>
                ) : null}
              </>
            ) : (
              <div className={styles.emptyState}>当前没有扩展只读挂载文件。</div>
            )}
          </div>
        ) : (
          <div className={styles.nodeDetail}>
            {scriptStats.issueCount > 0 ? (
              <div className={styles.detailSection}>
                <h4>异常挂载 ({scriptStats.issueCount})</h4>
                <div className={styles.missedTable}>
                  {(snapshot.scripts ?? []).filter(s => scriptStatusMeta(s).isIssue).map((script, idx) => {
                    const badge = scriptStatusMeta(script)
                    return (
                      <div key={script.mountId} className={styles.envScriptRow}>
                        <span className={styles.missedRowIndex}>{idx + 1}</span>
                        <span className={styles.missedRowTitle} title={script.fileName}>{script.fileName}</span>
                        <span className={badge.className}>{badge.text}</span>
                        <span className={styles.missedRowReason}>{script.unavailableReason ?? ''}</span>
                        <span />
                      </div>
                    )
                  })}
                </div>
              </div>
            ) : null}
            {mountedRenderers.length > 0 ? (
              <div className={styles.rendererList}>
                {mountedRenderers.map(renderer => (
                  <div key={renderer.instanceId} className={styles.rendererCard}>
                    <div className={styles.envSectionBlock}>
                      <div className={styles.envKvRow}>
                        <span className={styles.envKvLabel}>贡献 ID</span>
                        <span className={styles.envKvValue}>{renderer.contributionId}</span>
                      </div>
                      <div className={styles.envKvRow}>
                        <span className={styles.envKvLabel}>渲染表面</span>
                        <span className={styles.envKvValue}>{renderer.surface}</span>
                      </div>
                      <div className={styles.envKvRow}>
                        <span className={styles.envKvLabel}>权限能力</span>
                        <span className={styles.envKvValue}>{renderer.grantedCapabilities.join(', ') || '无'}</span>
                      </div>
                    </div>
                    {renderer.lastDiagnostic ? (
                      <div className={styles.rendererDiagRow}>
                        <AlertTriangle size={13} aria-hidden="true" />
                        <span>[{renderer.lastDiagnostic.code}] {renderer.lastDiagnostic.message}</span>
                      </div>
                    ) : null}
                    <div className={styles.rendererDiagRow}>
                      <Button size="small" variant="ghost" className={styles.toolbarActionButton} onClick={() => dumpWireContextToConsole(renderer)}>
                        <Terminal size={12} aria-hidden="true" />
                        输出 wireContext
                      </Button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <div className={styles.emptyState}>
                当前视图未挂载沙盒 iframe（切回剧情界面查看活跃实例，或当前未启用沙盒渲染器）。
              </div>
            )}
          </div>
        )}
      </div>
    </MasterDetailWorkbench>
  )
}
