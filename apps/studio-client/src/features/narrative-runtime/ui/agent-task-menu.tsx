import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { Button, Dialog } from '@loom-studio/ui'
import { AlertCircle, ArrowUpRight, CircleX, LoaderCircle, Pause, Play, RefreshCw, Sparkles } from 'lucide-react'
import type { AgentSession, AgentTranscriptEntry, CardSummary, NarrativeTimeline } from '../../../entities/index.js'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import { subscribeExtensionEvents } from '../../../shared/api/extension-events.js'
import type { Translator } from '../../../shared/i18n/index.js'
import { cardMediaUrl, useCardMediaRevision } from '../../../shared/lib/card-media.js'
import { resolveAgentRuntimePhase } from '../model/agent-runtime-phase.js'
import type { ActiveAgentRun } from '../model/use-narrative-runtime.js'
import styles from './agent-task-menu.module.scss'

type Task = Awaited<ReturnType<StudioApi['agentSessions']['listRuns']>>['tasks'][number]

const ACTIVE_STATES = new Set<Task['state']>(['running', 'suspended', 'failed', 'interrupted'])

type EnrichedTask = {
  task: Task
  title: string
  roleLabel?: '主剧情' | '侧栏助手'
  isPrimaryNarrative: boolean
  isCurrent: boolean
  statusText: string
  tone: 'running' | 'alert' | 'muted'
  reason?: string
}

type CharacterTaskGroup = {
  key: string
  name: string
  avatarUrl?: string
  fallbackInitial: string
  isStandalone: boolean
  isCurrentCard: boolean
  priority: number
  tasks: EnrichedTask[]
}

function formatRelativeTime(iso: string, now: number): string {
  const timestamp = Date.parse(iso)
  if (Number.isNaN(timestamp)) return ''
  const diffSeconds = Math.max(0, Math.floor((now - timestamp) / 1000))
  if (diffSeconds < 60) return '刚刚'
  const mins = Math.floor(diffSeconds / 60)
  if (mins < 60) return `${mins} 分钟前`
  const hours = Math.floor(mins / 60)
  if (hours < 24) return `${hours} 小时前`
  const days = Math.floor(hours / 24)
  return `${days} 天前`
}

function isErrorSuspension(task: Task): boolean {
  return task.state === 'suspended' && Boolean(task.reason && task.reason !== 'user-pause')
}

function taskPriority(task: Task): number {
  if (task.state === 'running') return 0
  if (task.state === 'failed' || task.state === 'interrupted' || isErrorSuspension(task)) return 1
  return 2
}

export function AgentTaskMenu(props: {
  api: StudioApi
  endpoint: string
  cards: readonly CardSummary[]
  timelines: readonly NarrativeTimeline[]
  agentSessions?: readonly AgentSession[]
  currentCardId?: string
  currentTimelineId?: string
  narrativeSessionId?: string
  narrativeActiveRun?: ActiveAgentRun
  narrativeMessages?: AgentTranscriptEntry[]
  agentActiveRun?: ActiveAgentRun
  agentMessages?: AgentTranscriptEntry[]
  t: Translator
  onOpenTimeline(timelineId: string, sessionId: string, runId?: string): Promise<void>
  onOpenSession(sessionId: string, runId?: string): Promise<void>
  onResumed(sessionId: string, runId: string): void
  onAbandoned(sessionId: string): Promise<void>
}) {
  const { api, endpoint, t } = props
  const queryClient = useQueryClient()
  const mediaRevision = useCardMediaRevision()
  const rootRef = useRef<HTMLDivElement>(null)
  const contentId = useId()
  const [eventsConnected, setEventsConnected] = useState(false)
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<string>()
  const busyRef = useRef(false)
  const [error, setError] = useState<string>()
  const [abandon, setAbandon] = useState<Task>()
  const [now, setNow] = useState(() => Date.now())

  const tasksQuery = useQuery({
    queryKey: ['agent-tasks', endpoint, 'global'],
    queryFn: ({ signal }) => api.agentSessions.listRuns(undefined, signal),
    refetchInterval: query => {
      if (eventsConnected) return false
      const hasRunning = query.state.data?.tasks.some(task => task.state === 'running')
        || props.narrativeActiveRun?.status === 'running'
        || props.agentActiveRun?.status === 'running'
      return open || hasRunning ? 2500 : 12000
    },
    retry: false,
  })

  useEffect(() => {
    if (typeof EventSource === 'undefined') return
    const refresh = async () => {
      const filters = { queryKey: ['agent-tasks', endpoint] }
      await queryClient.cancelQueries(filters)
      await queryClient.invalidateQueries(filters, { cancelRefetch: false })
    }
    return subscribeExtensionEvents({
      onConnected: () => {
        setEventsConnected(true)
        void refresh()
      },
      onError: () => setEventsConnected(false),
      events: {
        'agent.run-list.changed': () => {
          void refresh()
        },
      },
    })
  }, [endpoint, queryClient])

  const activeTasks = useMemo(
    () => (tasksQuery.data?.tasks ?? []).filter(task => ACTIVE_STATES.has(task.state)),
    [tasksQuery.data?.tasks],
  )

  useEffect(() => {
    if (activeTasks.length === 0 && open) setOpen(false)
  }, [activeTasks.length, open])

  useEffect(() => {
    if (!open) return
    setNow(Date.now())
    const timer = window.setInterval(() => setNow(Date.now()), 30000)
    return () => window.clearInterval(timer)
  }, [open])

  useEffect(() => {
    if (!open) return
    const onPointerDown = (event: PointerEvent) => {
      if (abandon) return
      if (event.target instanceof Node && rootRef.current?.contains(event.target)) return
      setOpen(false)
    }
    const onKeyDown = (event: KeyboardEvent) => {
      if (abandon) return
      if (event.key === 'Escape') {
        event.stopPropagation()
        setOpen(false)
      }
    }
    document.addEventListener('pointerdown', onPointerDown)
    document.addEventListener('keydown', onKeyDown)
    return () => {
      document.removeEventListener('pointerdown', onPointerDown)
      document.removeEventListener('keydown', onKeyDown)
    }
  }, [open, abandon])

  const narrativePhase = useMemo(
    () => resolveAgentRuntimePhase(props.narrativeActiveRun, props.narrativeMessages, t),
    [props.narrativeActiveRun, props.narrativeMessages, t],
  )
  const agentPhase = useMemo(
    () => resolveAgentRuntimePhase(props.agentActiveRun, props.agentMessages, t),
    [props.agentActiveRun, props.agentMessages, t],
  )

  const groups = useMemo<CharacterTaskGroup[]>(() => {
    const cardMap = new Map(props.cards.map(card => [card.id, card]))
    const timelineMap = new Map(props.timelines.map(timeline => [timeline.id, timeline]))
    const sessionMap = new Map((props.agentSessions ?? []).map(session => [session.id, session]))
    const grouped = new Map<string, CharacterTaskGroup>()

    for (const task of activeTasks) {
      const timeline = task.timelineId ? timelineMap.get(task.timelineId) : undefined
      const session = sessionMap.get(task.agentSessionId)
      const cardId = timeline?.createdFrom?.cardId
      const card = cardId ? cardMap.get(cardId) : undefined
      const isSideAgent = session?.kind === 'agent'
      const isPrimaryNarrative = Boolean(task.timelineId) && !isSideAgent
      const isCurrent = Boolean(
        (props.currentTimelineId && task.timelineId === props.currentTimelineId && isPrimaryNarrative)
        || (props.narrativeSessionId && task.agentSessionId === props.narrativeSessionId),
      )

      let statusText: string
      let tone: EnrichedTask['tone']
      if (task.runId === props.narrativeActiveRun?.runId && narrativePhase.kind !== 'idle') {
        statusText = narrativePhase.text
        tone = narrativePhase.kind === 'approval' ? 'alert' : 'running'
      } else if (task.runId === props.agentActiveRun?.runId && agentPhase.kind !== 'idle') {
        statusText = agentPhase.text
        tone = agentPhase.kind === 'approval' ? 'alert' : 'running'
      } else if (task.state === 'running') {
        statusText = '运行中'
        tone = 'running'
      } else if (task.state === 'failed') {
        statusText = '运行失败'
        tone = 'alert'
      } else if (task.state === 'interrupted') {
        statusText = '已中断'
        tone = 'alert'
      } else if (isErrorSuspension(task)) {
        statusText = '运行异常'
        tone = 'alert'
      } else {
        statusText = '已暂停'
        tone = 'muted'
      }

      const rawReason = task.reason && task.reason !== 'user-pause'
        ? task.reason
        : task.runId === props.narrativeActiveRun?.runId && props.narrativeActiveRun?.error
          ? props.narrativeActiveRun.error
          : task.runId === props.agentActiveRun?.runId && props.agentActiveRun?.error
            ? props.agentActiveRun.error
            : undefined

      const title = isPrimaryNarrative
        ? (timeline?.title || task.title || '当前剧情')
        : (session?.title || task.title || '助手会话')
      const roleLabel: EnrichedTask['roleLabel'] = card
        ? (isPrimaryNarrative ? '主剧情' : '侧栏助手')
        : undefined

      const enriched: EnrichedTask = {
        task,
        title,
        roleLabel,
        isPrimaryNarrative,
        isCurrent,
        statusText,
        tone,
        reason: rawReason,
      }

      const groupKey = card ? `card:${card.id}` : 'standalone'
      let group = grouped.get(groupKey)
      if (!group) {
        const avatarUrl = card?.media?.avatarAssetId
          ? cardMediaUrl(card.id, 'avatar', card.media.avatarAssetId, mediaRevision, card.updatedAt)
          : undefined
        group = {
          key: groupKey,
          name: card?.name || '独立助手',
          avatarUrl,
          fallbackInitial: (card?.name || '助').slice(0, 1),
          isStandalone: !card,
          isCurrentCard: Boolean(card && props.currentCardId && card.id === props.currentCardId),
          priority: taskPriority(task),
          tasks: [],
        }
        grouped.set(groupKey, group)
      }
      group.priority = Math.min(group.priority, taskPriority(task))
      group.tasks.push(enriched)
    }

    const list = Array.from(grouped.values())
    for (const group of list) {
      group.tasks.sort((a, b) => {
        const p = taskPriority(a.task) - taskPriority(b.task)
        if (p !== 0) return p
        return Date.parse(b.task.updatedAt) - Date.parse(a.task.updatedAt)
      })
    }
    list.sort((a, b) => {
      if (a.isStandalone !== b.isStandalone) return a.isStandalone ? 1 : -1
      if (a.isCurrentCard !== b.isCurrentCard) return a.isCurrentCard ? -1 : 1
      if (a.priority !== b.priority) return a.priority - b.priority
      return a.name.localeCompare(b.name)
    })
    return list
  }, [
    activeTasks,
    props.cards,
    props.timelines,
    props.agentSessions,
    props.currentCardId,
    props.currentTimelineId,
    props.narrativeSessionId,
    props.narrativeActiveRun,
    props.agentActiveRun,
    narrativePhase,
    agentPhase,
    mediaRevision,
  ])

  if (activeTasks.length === 0) return null

  const runningCount = activeTasks.filter(task => task.state === 'running').length
  const alertCount = activeTasks.filter(task => task.state === 'failed' || task.state === 'interrupted' || isErrorSuspension(task)).length
  const triggerTone = alertCount > 0 ? 'alert' : runningCount > 0 ? 'running' : 'muted'
  const TriggerIcon = runningCount > 0 ? LoaderCircle : alertCount > 0 ? AlertCircle : Pause
  const triggerTitle = runningCount > 0
    ? `后台任务 · ${runningCount} 个运行中${activeTasks.length > runningCount ? `，共 ${activeTasks.length} 个` : ''}`
    : alertCount > 0
      ? `后台任务 · ${alertCount} 个需要注意`
      : `后台任务 · ${activeTasks.length} 个已暂停`

  async function act(item: EnrichedTask, action: 'pause' | 'resume' | 'abandon' | 'open') {
    const { task } = item
    if (busyRef.current) return
    busyRef.current = true
    setBusy(task.runId)
    setError(undefined)
    try {
      if (action === 'open') {
        const runId = task.state === 'running' ? task.runId : undefined
        if (item.isPrimaryNarrative && task.timelineId) {
          await props.onOpenTimeline(task.timelineId, task.agentSessionId, runId)
        } else {
          await props.onOpenSession(task.agentSessionId, runId)
        }
        setOpen(false)
      } else if (action === 'pause') {
        const result = await api.agentSessions.pauseRun(task.runId)
        if (!result.accepted) throw new Error('任务状态已更新，请刷新后重试')
      } else if (action === 'resume') {
        const result = await api.agentSessions.resumeRun({ runId: task.runId, agentSessionId: task.agentSessionId })
        if (!result.accepted) throw new Error('任务状态已更新，请刷新后重试')
        props.onResumed(task.agentSessionId, result.runId)
      } else {
        const result = await api.agentSessions.abandonRun(task.runId, task.agentSessionId)
        if (!result.accepted) throw new Error('任务状态已更新，请刷新后重试')
        setAbandon(undefined)
        await props.onAbandoned(task.agentSessionId)
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause))
    } finally {
      busyRef.current = false
      setBusy(undefined)
      if (!eventsConnected) {
        void tasksQuery.refetch()
      }
    }
  }

  return (
    <div ref={rootRef} className={styles.root}>
      <button
        type="button"
        className={`${styles.trigger} ${open ? styles.triggerOpen : ''}`}
        data-tone={triggerTone}
        aria-label={triggerTitle}
        aria-expanded={open}
        aria-controls={contentId}
        title={triggerTitle}
        onClick={() => setOpen(value => !value)}
      >
        <TriggerIcon className={runningCount > 0 ? styles.runningIcon : undefined} aria-hidden="true" />
        <span className={styles.count}>{activeTasks.length}</span>
      </button>

      {open ? (
        <section id={contentId} className={styles.popover} aria-label="后台任务">
          <div className={styles.header}>
            <div className={styles.headerTitle}>
              <span>后台任务</span>
              <span className={styles.headerCount}>{activeTasks.length}</span>
            </div>
            <button
              type="button"
              className={styles.iconAction}
              aria-label="刷新任务列表"
              title="刷新"
              disabled={tasksQuery.isFetching}
              onClick={() => { void tasksQuery.refetch() }}
            >
              <RefreshCw className={tasksQuery.isFetching ? styles.runningIcon : undefined} aria-hidden="true" />
            </button>
          </div>

          {error || tasksQuery.error ? (
            <p role="alert" className={styles.bannerError}>
              {error ?? tasksQuery.error?.message}
            </p>
          ) : null}

          <div className={styles.scrollBody}>
            {groups.map(group => (
              <div key={group.key} className={styles.group}>
                <div className={styles.groupHeading}>
                  <span className={styles.avatar} aria-hidden="true">
                    {group.avatarUrl ? (
                      <img src={group.avatarUrl} alt="" />
                    ) : group.isStandalone ? (
                      <Sparkles className={styles.avatarFallbackIcon} />
                    ) : (
                      <span>{group.fallbackInitial}</span>
                    )}
                  </span>
                  <span className={styles.groupName}>{group.name}</span>
                </div>

                <ul className={styles.list}>
                  {group.tasks.map(item => {
                    const { task } = item
                    const isBusy = busy === task.runId
                    const relativeTime = formatRelativeTime(task.updatedAt, now)
                    return (
                      <li key={task.runId} className={styles.row} aria-busy={isBusy || undefined}>
                        <button
                          type="button"
                          className={styles.identity}
                          disabled={Boolean(busy)}
                          onClick={() => { void act(item, 'open') }}
                        >
                          <span className={styles.titleLine}>
                            <strong className={styles.title}>{item.title}</strong>
                            {item.roleLabel ? <span className={styles.roleTag}>{item.roleLabel}</span> : null}
                            {item.isCurrent ? <span className={styles.currentTag}>当前</span> : null}
                          </span>
                          <span className={styles.meta} data-tone={item.tone}>
                            <span className={styles.statusDot} aria-hidden="true" />
                            <span>{item.statusText}</span>
                            {relativeTime ? <span className={styles.time}>· {relativeTime}</span> : null}
                          </span>
                          {item.reason ? (
                            <span className={styles.reason} title={item.reason}>{item.reason}</span>
                          ) : null}
                        </button>

                        <div className={styles.actions}>
                          {task.canPause ? (
                            <button
                              type="button"
                              className={styles.iconAction}
                              aria-label="暂停"
                              title="暂停"
                              disabled={Boolean(busy)}
                              onClick={() => { void act(item, 'pause') }}
                            >
                              <Pause aria-hidden="true" />
                            </button>
                          ) : null}
                          {(task.canResume || task.state === 'failed' || task.state === 'suspended') ? (
                            <button
                              type="button"
                              className={styles.iconAction}
                              aria-label="继续"
                              title="继续"
                              disabled={Boolean(busy)}
                              onClick={() => { void act(item, 'resume') }}
                            >
                              <Play aria-hidden="true" />
                            </button>
                          ) : null}
                          {(task.canAbandon || task.state === 'failed' || task.state === 'suspended') ? (
                            <button
                              type="button"
                              className={styles.iconAction}
                              data-danger="true"
                              aria-label="放弃任务"
                              title="放弃任务"
                              disabled={Boolean(busy)}
                              onClick={() => { setError(undefined); setAbandon(task) }}
                            >
                              <CircleX aria-hidden="true" />
                            </button>
                          ) : null}
                          <button
                            type="button"
                            className={styles.iconAction}
                            aria-label="前往查看"
                            title="前往查看"
                            disabled={Boolean(busy)}
                            onClick={() => { void act(item, 'open') }}
                          >
                            <ArrowUpRight aria-hidden="true" />
                          </button>
                        </div>
                      </li>
                    )
                  })}
                </ul>
              </div>
            ))}
          </div>
        </section>
      ) : null}

      <Dialog
        closeLabel="关闭"
        open={Boolean(abandon)}
        title="放弃当前任务"
        onClose={() => { if (!busy) setAbandon(undefined) }}
        actions={
          <>
            <Button disabled={Boolean(busy)} onClick={() => setAbandon(undefined)}>取消</Button>
            <Button
              disabled={Boolean(busy)}
              onClick={() => {
                if (!abandon) return
                const target = groups.flatMap(g => g.tasks).find(item => item.task.runId === abandon.runId)
                if (target) void act(target, 'abandon')
              }}
            >
              放弃任务
            </Button>
          </>
        }
      >
        <p>放弃后将终止这次未完成的运行，并解除会话占用。</p>
        {error ? <p role="alert">{error}</p> : null}
      </Dialog>
    </div>
  )
}
