import { UserInputEditor, type ReviseUserInput } from '../../features/attachments/user-input-editor.js'
import { MessageAttachments } from '../../features/attachments/message-attachments.js'
import type { AttachmentComposerProps } from '../../features/attachments/use-attachment-drafts.js'
import { type RenderItem } from '../../features/sessions/model/transcript-render-items.js'
import { buildRenderItems } from '../../features/sessions/model/transcript-render-items.js'
import { ToolCollapse, type RowExpansion } from '../../features/sessions/ui/agent-tool-blocks.js'
import { AgentToolGroupBlock } from '../../features/sessions/ui/agent-tool-blocks.js'
import { StreamingViewport } from '../../shared/ui/streaming-viewport/streaming-viewport.js'
import { UserIdentity, type UserIdentityView } from '../../shared/ui/user-identity/user-identity.js'
import { ContentErrorBoundary } from '../../shared/ui/content-error-boundary.js'
import { SelectionToolbar, appendQuote } from '../../shared/ui/selection-toolbar/selection-toolbar.js'
import { BookOpen, Check, History, MoreHorizontal, Pencil, ChevronDown, Copy, Plus, Trash2 } from 'lucide-react'
import { lazy, memo, Suspense, useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent, type ReactNode } from 'react'
import type { StudioApi } from '../../shared/api/studio-api.js'
import type { AgentTranscriptEntry as AgentTranscriptEntryEntity, AgentPreset, AgentSession, CardSummary, NarrativeTimeline, ProviderAccount } from '../../entities/index.js'
import type { Translator } from '../../shared/i18n/index.js'
import type { ActiveAgentRun } from '../../features/narrative-runtime/model/use-narrative-runtime.js'
import { useComposerDraftStore } from '../../features/narrative-runtime/model/composer-draft-store.js'
import { useCopyFeedback } from '../../shared/hooks/use-copy-feedback.js'
import { DisplayProjectionStatus } from '../../features/message-content/ui/display-projection-status.js'
import { messageCodeBlockLabels } from '../../features/message-content/ui/message-code-block-labels.js'
import { useConversationViewport } from '../../shared/ui/conversation-viewport/use-conversation-viewport.js'
import type { MarkdownCodeBlockLabels } from '../../shared/ui/markdown-content/markdown-code-block.js'
import { Button, DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger, SkeletonText } from '@loom-studio/ui'
import { confirm } from '../../shared/ui/confirm-dialog/index.js'
import { ConversationMessageAction, ConversationMessageChrome } from '../../shared/ui/conversation-message-chrome/conversation-message-chrome.js'
import { ChatComposer } from '../../features/attachments/chat-composer/chat-composer.js'
import { AgentMutationApprovalDialog } from './agent-mutation-approval-dialog.js'
import { AgentCheckpointDialog } from './agent-checkpoint-dialog.js'
import { RunRecoveryControls, type RunRecoveryControlsProps } from '../../features/narrative-runtime/ui/run-recovery-controls.js'
import type { ClientRendererHost } from '../../shared/extension-renderer-runtime/client-renderer-host.js'
import { RendererNodeMountHost } from '../../features/extension-renderers/ui/renderer-node-mount-host.js'
import styles from './agent-chat-panel.module.scss'
import { AgentSessionCreateDialog } from '../../features/sessions/ui/agent-session-create-dialog.js'
import { AgentSessionPicker } from './agent-session-picker.js'
import { AgentPresetPicker } from './agent-preset-picker.js'
import { displayText, isTransientAgentEntryId, type DisplayProjection } from '../../features/message-content/model/use-display-projection.js'

const ConversationMarkdown = lazy(async () => {
  const module = await import('../../features/message-content/ui/message-content.js')
  return { default: module.MessageContent }
})

export type AgentChatPanelProps = RunRecoveryControlsProps & AttachmentComposerProps & {
  checkpointsApi?: StudioApi['agentCheckpoints']
  onCheckpointRestored?(): Promise<void> | void
  onReviseInput?: ReviseUserInput
  userIdentity?: UserIdentityView
  active?: boolean
  scrollRestorationScope?: string
  onboardingHint?: ReactNode
  initialCreatePresetId?: string
  displayProjection?: DisplayProjection
  busy: boolean
  activeRun?: ActiveAgentRun
  input?: string
  messages: AgentTranscriptEntryEntity[]
  hasOlderMessages?: boolean
  onLoadOlderMessages?(): Promise<void> | void
  profiles: AgentPreset[]
  providerAccounts: ProviderAccount[]
  rendererHost?: ClientRendererHost
  selectedProfileId?: string
  session?: AgentSession
  sessions?: AgentSession[]
  cards?: CardSummary[]
  timelines?: NarrativeTimeline[]
  sessionReady?: boolean
  sessionTail?: ReactNode
  summaryCoverage?: { retiredThroughSequence: number; sourceThroughSequence: number; messages: { retired: number; source: number; total: number } }
  summaryRows?: { id: string; sourceThroughSequence: number; adopted: boolean; content: ReactNode }[]
  summaryControl?: { state: 'running' | 'suspended' | 'idle'; stop(): void; resume(): void }
  t: Translator
  onOpenMemory?(): void
  onChangeInput(value: string): void
  onSelectProfile(id: string): void
  onSavePresetModel?(presetId: string, model: import('../../entities/index.js').ProviderModelSelection | null): Promise<void> | void
  onOpenWorkbench?(presetId: string, nodeId?: string): void
  onSelectSession?(id: string): void
  onNewSession?(): void
  onCreateSession?(presetId: string): Promise<AgentSession | undefined>
  primarySessionId?: string
  onRenameSession?(id: string, title: string): Promise<AgentSession | undefined>
  onDeleteSession?(id: string): void
  onSubmit(event: FormEvent): void
  onCancelRun?(): void
  onPauseRun?(): void
  onResumeRun?(): void
  onApproveMutation?(allow: boolean, reason?: string): Promise<boolean>
}

export const AgentChatPanel = memo(function AgentChatPanel(props: AgentChatPanelProps) {
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const summaryControl = !props.busy && props.activeRun?.status !== 'running' && props.activeRun?.status !== 'suspended' ? props.summaryControl : undefined
  const recovery = props.runRecovery?.target === 'agent' ? props.runRecovery : undefined
  const disconnected = props.runRecovery?.status === 'disconnected'
  const storeAgentInput = useComposerDraftStore(s => s.agentInput)
  const currentInput = props.input ?? storeAgentInput
  const canSend = Boolean(currentInput.trim() || props.attachments?.length) && (props.attachments ?? []).every(item => item.attachment) && !disconnected && !props.runRecoveryBusy && props.sessionReady !== false && Boolean(props.selectedProfileId)
  const [createOpen, setCreateOpen] = useState(false)
  const [checkpointCounts, setCheckpointCounts] = useState<Record<string, number>>({})
  const [activeCheckpointRunId, setActiveCheckpointRunId] = useState<string>()
  const approval = props.activeRun?.approval
  const approvalKey = approval ? `${props.activeRun!.runId}:${approval.requestId}` : undefined
  const [hiddenApproval, setHiddenApproval] = useState<string>()
  const { feedback: copyState, copy: copyText } = useCopyFeedback()

  const sessionIdForCheckpoints = props.session?.id
  const activeRunStatus = props.activeRun?.status
  useEffect(() => {
    if (!props.active) return
    if (!props.checkpointsApi || !sessionIdForCheckpoints) {
      setCheckpointCounts({})
      return
    }
    if (activeRunStatus === 'running') return
    let cancelled = false
    void props.checkpointsApi.list({ sessionId: sessionIdForCheckpoints, limit: 50 }).then(
      result => {
        if (cancelled) return
        const counts: Record<string, number> = {}
        for (const run of result.runs) {
          if (run.entities.length > 0) counts[run.runId] = run.entities.length
        }
        setCheckpointCounts(counts)
      },
      () => {
        if (!cancelled) setCheckpointCounts({})
      },
    )
    return () => { cancelled = true }
  }, [props.active, props.checkpointsApi, sessionIdForCheckpoints, props.messages.length, activeRunStatus])

  const effectiveMessages = props.messages
  const renderItems = useMemo(() => {
    const rows = props.summaryRows ?? []
    const mergedSources = new Set<number>()
    const entries = effectiveMessages.filter(message => {
      if (message.entry.kind !== 'work-summary') return true
      const boundary = message.entry.boundary
      if (!boundary) return true
      const source = boundary.sourceThroughSequence
      if (mergedSources.has(source)) return true
      if (!rows.some(row => row.adopted && row.sourceThroughSequence === source)) return true
      mergedSources.add(source)
      return false
    })
    const base = buildRenderItems(entries, props.activeRun)
    const sequence = new Map(entries.map(entry => [entry.presentationId ?? entry.id, entry.sequence]))
    const result: (RenderItem | { kind: 'summary-activity'; id: string; content: ReactNode })[] = []
    const pending = [...rows]
    const coverage = props.summaryCoverage
    if (coverage && coverage.retiredThroughSequence > 0) {
      pending.push({ id: 'summary-retired-start', sourceThroughSequence: 0, adopted: false,
        content: <div className={styles.contextBoundary}><strong>{props.t('narrative.agentChat.summaryReplaced')}</strong><span>{props.t('narrative.agentChat.summaryMessages', { to: coverage.messages.retired })} {props.t('narrative.agentChat.summaryTools')}</span></div> })
      pending.push({ id: 'summary-retired-end', sourceThroughSequence: coverage.retiredThroughSequence, adopted: false,
        content: <div className={styles.contextBoundary}><strong>{coverage.sourceThroughSequence > coverage.retiredThroughSequence ? props.t('narrative.agentChat.sourceBuffer') : props.t('narrative.agentChat.keepSource')}</strong><span>{props.t('narrative.agentChat.continued')}</span></div> })
      if (coverage.sourceThroughSequence > coverage.retiredThroughSequence) pending.push({ id: 'summary-buffer-end', sourceThroughSequence: coverage.sourceThroughSequence, adopted: false,
        content: <div className={styles.contextBoundary}><strong>{props.t('narrative.agentChat.afterHandoff')}</strong><span>{props.t('narrative.agentChat.bufferHint')}</span></div> })
    }
    pending.sort((a, b) => a.sourceThroughSequence - b.sourceThroughSequence)
    for (const item of base) {
      const start = sequence.get(item.kind === 'tool-group' ? item.tools[0].id : item.id) ?? Infinity
      while (pending.length && pending[0].sourceThroughSequence < start) {
        const row = pending.shift()!
        result.push({ kind: 'summary-activity', id: row.id, content: row.content })
      }
      result.push(item)
    }
    for (const row of pending) result.push({ kind: 'summary-activity', id: row.id, content: row.content })
    return result
  }, [effectiveMessages, props.summaryRows, props.summaryCoverage, props.activeRun])

  const lastAssistantMessageIdByRun = useMemo(() => {
    const map = new Map<string, string>()
    for (const item of renderItems) {
      if (item.kind === 'message' && item.role === 'assistant' && item.message.runId) {
        map.set(item.message.runId, item.id)
      }
    }
    return map
  }, [renderItems])
  const { scrollRef: conversationRef, contentRef, listRef, headerRef, virtualizer, scrollMargin, onScroll, smooth } = useConversationViewport({
    items: renderItems,
    restoration: props.scrollRestorationScope ? { view: 'session', scope: props.scrollRestorationScope } : undefined,
    active: props.active,
    scopeId: props.session?.id,
    anchorReadingPosition: true,
  })
  const [loadingOlder, setLoadingOlder] = useState(false)
  const pendingPrependAnchorRef = useRef<{ prevCount: number; prevScrollHeight: number; prevScrollTop: number } | undefined>(undefined)
  const lastOlderTriggerCountRef = useRef<number>(-1)
  useLayoutEffect(() => {
    const anchor = pendingPrependAnchorRef.current
    const element = conversationRef.current
    if (!anchor || !element || renderItems.length <= anchor.prevCount) return
    pendingPrependAnchorRef.current = undefined
    const delta = element.scrollHeight - anchor.prevScrollHeight
    if (delta > 0) {
      element.scrollTop = anchor.prevScrollTop + delta
    }
  }, [renderItems.length, conversationRef])
  useEffect(() => {
    pendingPrependAnchorRef.current = undefined
    lastOlderTriggerCountRef.current = -1
  }, [props.session?.id])
  const triggerLoadOlder = (fromScroll = false) => {
    if (!props.hasOlderMessages || !props.onLoadOlderMessages || loadingOlder) return
    if (fromScroll && lastOlderTriggerCountRef.current === renderItems.length) return
    smooth.pause()
    const element = conversationRef.current
    if (element) {
      pendingPrependAnchorRef.current = {
        prevCount: renderItems.length,
        prevScrollHeight: element.scrollHeight,
        prevScrollTop: element.scrollTop,
      }
    }
    lastOlderTriggerCountRef.current = renderItems.length
    setLoadingOlder(true)
    void Promise.resolve(props.onLoadOlderMessages()).finally(() => setLoadingOlder(false))
  }
  const handleConversationScroll = () => {
    onScroll()
    const element = conversationRef.current
    if (!element) return
    if (element.scrollTop > 120) {
      lastOlderTriggerCountRef.current = -1
      return
    }
    if (element.scrollTop <= 80 && !smooth.followingRef.current) {
      triggerLoadOlder(true)
    }
  }
  const [expandedRows, setExpandedRows] = useState<Record<string, boolean>>({})
  const liveExpandedRows = useRef(new Set<string>())
  const expansionKey = (id: string) => JSON.stringify([props.session?.id, id])
  for (const item of renderItems) {
    if (item.kind === 'reasoning' && item.isStreaming) liveExpandedRows.current.add(expansionKey(item.id))
  }
  const initiallyOpen = (id: string) => liveExpandedRows.current.has(expansionKey(id))
  const expansion: RowExpansion = {
    isOpen: (id, initial = false) => expandedRows[expansionKey(id)] ?? initial,
    toggle: (id, initial = false) => setExpandedRows(previous => ({
      ...previous, [expansionKey(id)]: !(previous[expansionKey(id)] ?? initial),
    })),
  }

  async function copyMessage(message: AgentTranscriptEntryEntity, content: string) {
    await copyText(content, message.id)
  }

  const codeBlockLabels = messageCodeBlockLabels(props.t)

  return (
    <div data-smooth-follow className={styles.panel} data-loom-component="agent-chat-panel">
      <SelectionToolbar key={props.session?.id} containerRef={conversationRef} inputRef={inputRef} t={props.t}
        onQuote={text => props.onChangeInput(appendQuote(currentInput, text))} />
      <header className={styles.sessionBar}>
        <AgentSessionPicker session={props.session}
          sessions={props.sessions ?? (props.session ? [props.session] : [])}
          presets={props.profiles} cards={props.cards} timelines={props.timelines} t={props.t}
          disabled={props.busy}
          sessionReady={props.sessionReady} primarySessionId={props.primarySessionId}
          onRename={props.onRenameSession} />
        <div className={styles.sessionActions}>
          {props.onOpenMemory && <button className={styles.sessionAction} type="button" disabled={!props.session || props.sessionReady === false}
            title={props.t('narrative.agentChat.sessionMemory')} aria-label={props.t('narrative.agentChat.sessionMemory')} onClick={props.onOpenMemory}><BookOpen aria-hidden="true" /></button>}
          <button className={styles.sessionAction} type="button" disabled={props.busy || (!props.onCreateSession && !props.onNewSession)}
            title={props.t('agent.sessionNew')} aria-label={props.t('agent.sessionNew')}
            onClick={() => props.onCreateSession ? setCreateOpen(true) : props.onNewSession?.()}>
            <Plus aria-hidden="true" />
          </button>
          {props.onDeleteSession ? (
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <button
                  className={styles.sessionAction}
                  type="button"
                  disabled={!props.session || props.sessionReady === false}
                  title={props.t('narrative.agentChat.moreActions')}
                  aria-label={props.t('narrative.agentChat.moreActions')}
                >
                  <MoreHorizontal aria-hidden="true" />
                </button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" side="bottom">
                <DropdownMenuItem
                  tone="danger"
                  icon={<Trash2 aria-hidden="true" size={15} />}
                  disabled={props.busy || !props.session || props.sessionReady === false
                    || props.activeRun?.status === 'running' || props.activeRun?.status === 'suspended'}
                  onSelect={() => {
                    void (async () => {
                      if (props.session && await confirm({
                        title: props.t('narrative.agentChat.deleteSession'),
                        message: props.t('sessions.confirmDeleteSession', {
                          title: props.session.title ?? props.t('sessions.untitledAgentSession'),
                        }),
                        confirmText: props.t('common.confirmDelete'),
                        danger: true,
                      })) {
                        props.onDeleteSession?.(props.session.id)
                      }
                    })()
                  }}
                >
                  {`${props.t('sessions.delete')}…`}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          ) : null}
        </div>
      </header>
      {props.activeRun?.status === 'running' && props.activeRun.authorMode ? (
        <div className={styles.authorModeBar} role="status" data-testid="author-mode-bar">
          <div className={styles.authorModeBarInfo}>
            <span className={styles.authorModePill}>
              {props.activeRun.authorMode.scope === 'global' ? '作者模式 · 全局范围' : '作者模式 · 仅当前挂载'}
            </span>
            {props.activeRun.authorMode.summary ? (
              <span className={styles.authorModeMeta}>
                {props.activeRun.authorMode.scope === 'global'
                  ? `已挂载 ${props.activeRun.authorMode.summary.mountedCount} · 公共库 ${props.activeRun.authorMode.summary.libraryPresetCount} 预设 / ${props.activeRun.authorMode.summary.libraryLoreCount} 世界书 · ${props.activeRun.authorMode.summary.cardCount} 张角色卡`
                  : `已挂载 ${props.activeRun.authorMode.summary.mountedCount} 份资源 · 本轮结束后自动收回`}
              </span>
            ) : (
              <span className={styles.authorModeMeta}>本轮结束后自动收回</span>
            )}
          </div>
          {props.onPauseRun ? (
            <button type="button" className={styles.authorModeRevoke} onClick={props.onPauseRun}>
              暂停并收回
            </button>
          ) : null}
        </div>
      ) : null}
      {props.onboardingHint}
      {createOpen && props.onCreateSession ? <AgentSessionCreateDialog
        t={props.t}
        presets={props.profiles}
        initialPresetId={props.initialCreatePresetId ?? props.selectedProfileId}
        onCreate={props.onCreateSession}
        onCreated={session => props.onSelectSession?.(session.id)}
        onClose={() => setCreateOpen(false)}
      /> : null}

      {!smooth.following && <button type="button" className={styles.followLatest} onClick={smooth.resume}><ChevronDown aria-hidden="true" />{props.t('narrative.agentChat.backToLatest')}</button>}
      <div className={styles.conversation} ref={conversationRef} aria-busy={props.displayProjection?.refreshing}
        onScroll={handleConversationScroll}>
        <div className={styles.conversationContent} ref={contentRef}>
        <div ref={headerRef}>
        <DisplayProjectionStatus projection={props.displayProjection} retryLabel={props.t('textTransform.refresh')} />
          {props.hasOlderMessages && props.onLoadOlderMessages ? (
            <div style={{ display: 'flex', justifyContent: 'center', padding: '8px 0' }}>
              <Button type="button" size="small" variant="ghost" disabled={loadingOlder} onClick={() => triggerLoadOlder(false)}>
                {loadingOlder ? '…' : '↑'}
              </Button>
            </div>
          ) : null}
          {!props.busy && props.sessionReady === false ? (
            <p className={styles.empty} role="alert">{props.t('agent.sessionLoadFailed')}</p>
          ) : effectiveMessages.length === 0 && !props.busy ? (
            <p className={styles.empty}>{props.t('agent.sessionEmpty')}</p>
          ) : null}

        </div>
          <div ref={listRef} className={styles.virtualList} style={{ height: virtualizer.getTotalSize() }}>
          {virtualizer.getVirtualItems().map(row => {
            const item = renderItems[row.index]
            const entry = item.kind === 'message' ? item.message.entry : undefined
            const inputIdentity = entry?.kind === 'user-interjection' ? entry.requestId : entry?.kind === 'message' ? entry.interjectionRequestId : undefined
            const rowKey = inputIdentity ? `input:${inputIdentity}` : item.id
            let content: ReactNode
            if (item.kind === 'summary-activity') content = item.content
            if (item.kind === 'tool-group') {
              content = (
                <AgentToolGroupBlock
                  key={rowKey}
                  id={item.id}
                  expansion={expansion}
                  label={item.label}
                  tools={item.tools}
                  followWork
                  defaultOpen={initiallyOpen(item.id)}
                  isInitiallyOpen={initiallyOpen}
                  onInspect={smooth.pause}
                  t={props.t}
                />
              )
            }
            if (item.kind === 'timeline-notice') {
              content = (
                <div role="status" className={styles.timelineNotice}>
                  <span>{item.message}</span>
                </div>
              )
            }
            if (item.kind === 'summary') {
              content = <details style={{ margin: '10px 16px', fontSize: 'var(--loom-font-size-2)' }}>
                <summary>{item.label}</summary>
                <p style={{ whiteSpace: 'pre-wrap', overflowWrap: 'anywhere' }}>{item.content}</p>
                <button type="button" onClick={props.onOpenMemory}>{props.t('narrative.agentChat.viewActiveSummary')}</button>
              </details>
            }
            if (item.kind === 'reasoning') {
              content = (
                <AgentReasoningBlock
                  key={rowKey}
                  open={expansion.isOpen(item.id, initiallyOpen(item.id))}
                  followWork
                  t={props.t}
                  streaming={props.activeRun?.status === 'running'}
                  onInspect={smooth.pause}
                  onToggle={() => { smooth.pause(); expansion.toggle(item.id, initiallyOpen(item.id)) }}
                  content={item.content}
                  label={props.t('agent.reasoning')}
                />
              )
            }
            if (item.kind === 'message') {
              const runId = item.message.runId
              const checkpointCount = runId && lastAssistantMessageIdByRun.get(runId) === item.id ? checkpointCounts[runId] : undefined
              content = (
                <AgentTranscriptEntry
                  agentSessionId={props.session?.id}
                  checkpointCount={checkpointCount}
                  codeBlockLabels={codeBlockLabels}
                  onOpenCheckpoints={runId && checkpointCount ? () => setActiveCheckpointRunId(runId) : undefined}
                  onReviseInput={item.role === 'user' && item.interjectionStatus !== 'discarded' && item.id === renderItems.findLast(row => row.kind === 'message' && row.role === 'user')?.id ? props.onReviseInput : undefined}
                  editBlocked={item.interjectionStatus !== 'pending' && props.activeRun?.status === 'running'}
                  interjectionStatus={item.interjectionStatus}
                  content={item.content}
                  displayContent={displayText(props.displayProjection, item.id, item.content, item.isStreaming || isTransientAgentEntryId(item.id))}
                  displayProjectionError={Boolean(props.displayProjection?.error)}
                  displayProjectionPending={Boolean(props.displayProjection?.pending)}
                  copyState={copyState?.id === item.id ? copyState.status === 'copied' : undefined}
                  index={item.index}
                  key={rowKey}
                  message={item.message}
                  rendererHost={props.rendererHost}
                  role={item.role}
                  userIdentity={props.userIdentity}
                  showChrome={item.showChrome}
                  isStreaming={item.isStreaming}
                  t={props.t}
                  onCopy={() => void copyMessage(item.message, item.content)}
                />
              )
            }
            return <div key={rowKey} data-index={row.index} ref={virtualizer.measureElement}
              className={styles.virtualRow} style={{ transform: `translateY(${row.start - scrollMargin}px)` }}>
              <ContentErrorBoundary resetKey={item} fallback={error => <p role="alert">{error.message}</p>}><Suspense fallback={<div aria-busy="true"><SkeletonText lines={5} /></div>}>{content}</Suspense></ContentErrorBoundary>
            </div>
          })}
          </div>

          {props.sessionTail ? (
            <div data-loom-surface="agent.session.tail">{props.sessionTail}</div>
          ) : null}
        </div>
      </div>

      {approval && hiddenApproval !== approvalKey ? <AgentMutationApprovalDialog key={`${props.activeRun!.runId}:${approval.requestId}`}
        approval={approval} onApprove={props.onApproveMutation} onClose={() => setHiddenApproval(approvalKey)} t={props.t} /> : null}
      {props.checkpointsApi ? (
        <AgentCheckpointDialog
          open={Boolean(activeCheckpointRunId)}
          runId={activeCheckpointRunId}
          checkpointsApi={props.checkpointsApi}
          onClose={() => setActiveCheckpointRunId(undefined)}
          onRestored={props.onCheckpointRestored}
        />
      ) : null}

      <footer className={styles.footer}>
        {approval ? <button type="button" className={styles.pendingApproval} onClick={() => setHiddenApproval(undefined)}>
          {props.t('agent.approvalPending')} · {props.t('agent.approvalReview')}
        </button> : null}
        {recovery ? <div className={styles.floatingRecovery}><RunRecoveryControls {...props} runRecovery={recovery} /></div> : null}
        <ChatComposer
        t={props.t}
        attachmentNotice={props.attachmentNotice} onRetryAttachment={props.onRetryAttachment} attachments={props.attachments} onAddAttachments={props.onAddAttachments} onRemoveAttachment={props.onRemoveAttachment}
          inputRef={inputRef}
          canPreviewPrompt={false}
          canSend={canSend}
          input={currentInput}
          moreLabel={props.t('composer.more')}
          placeholder={props.t('agent.composerPlaceholder')}
          previewLabel={props.t('composer.preview')}
          retryLabel={props.t('composer.retry')}
          sendLabel={props.t('agent.send')}
          pauseLabel={summaryControl?.state === 'running' ? props.t('narrative.agentChat.terminateSummary') : props.t('agent.run.pause')}
          resumeLabel={summaryControl?.state === 'suspended' ? props.t('narrative.agentChat.continueSummary') : props.t('agent.run.resume')}
          runStatus={summaryControl && summaryControl.state !== 'idle' ? summaryControl.state : disconnected ? 'idle' : props.busy || props.activeRun?.status === 'running' ? 'running' : props.activeRun?.status === 'suspended' ? 'suspended' : 'idle'}
          stopAction={summaryControl?.state === 'running'}
          onPause={summaryControl?.state === 'running' ? summaryControl.stop : props.onPauseRun}
          onResume={summaryControl?.state === 'suspended' ? summaryControl.resume : props.onResumeRun}
          sendLeadingAction={(
            <AgentPresetPicker
              disabled={props.busy || props.sessionReady === false || props.activeRun?.status === 'suspended'}
              profiles={props.profiles}
              providers={props.providerAccounts}
              selectedId={props.selectedProfileId}
              t={props.t}
              onSelect={props.onSelectProfile}
              onSaveModel={props.onSavePresetModel}
              onOpenWorkbench={props.onOpenWorkbench}
            />
          )}
          textareaDisabled={!props.selectedProfileId}
          textareaLabel={props.t('agent.composerLabel')}
          onChangeInput={props.onChangeInput}
          onSubmit={event => {
            if (!canSend) { event.preventDefault(); return }
            props.onSubmit(event)
          }}
        />
      </footer>
    </div>
  )
}, (previous, next) => previous.active === false && next.active === false)

function AgentReasoningBlock(props: {
  streaming?: boolean
  label: string
  content: string
  open: boolean
  onToggle(): void
  followWork?: boolean
  onInspect?(): void
  t: Translator
}) {
  const open = props.open

  const sentences = useMemo(() => {
    return props.content.split(/(?<=[。！？.!?\n])\s*/).filter(Boolean)
  }, [props.content])

  return (
    <div className={styles.reasoningBlock}>
      <button
        type="button"
        className={styles.reasoningHeader}
        onClick={props.onToggle}
        aria-expanded={open}
      >
        <span className={styles.reasoningLabel}>
          {props.label}
        </span>
        <ChevronDown
            className={styles.reasoningChevron}
            style={{ transform: open ? 'rotate(180deg)' : 'rotate(0deg)' }}
            aria-hidden="true"
          />
      </button>

      <ToolCollapse open={open} className={styles.reasoningCollapse}>
          {props.followWork ? <StreamingViewport label={props.t('narrative.agentChat.reasoningContent')} active={open} streaming={props.streaming} onInspect={props.onInspect}>
            {sentences.map((line, idx) => <p key={idx} className={styles.reasoningSentence}>{line}</p>)}
          </StreamingViewport> : <div className={styles.reasoningViewport}>
            {sentences.map((line, idx) => (
              <p key={idx} className={styles.reasoningSentence}>
                {line}
              </p>
            ))}
          </div>}
      </ToolCollapse>
    </div>
  )
}

/**
 * 单个工具操作条目
 * 展开后严格符合图 3：单层深色全宽卡片，无套娃，纯净等宽代码输出，右下角成功/失败状态
 */
function AgentTranscriptEntry(props: {
  checkpointCount?: number
  onOpenCheckpoints?(): void
  onReviseInput?: ReviseUserInput
  editBlocked?: boolean
  userIdentity?: UserIdentityView
  agentSessionId?: string
  codeBlockLabels: MarkdownCodeBlockLabels
  content: string
  displayContent?: string
  displayProjectionError?: boolean
  displayProjectionPending?: boolean
  copyState?: boolean
  index: number
  isStreaming?: boolean
  message: AgentTranscriptEntryEntity
  rendererHost?: ClientRendererHost
  role: 'user' | 'assistant'
  showChrome?: boolean
  interjectionStatus?: 'pending' | 'applied' | 'discarded'
  t: Translator
  onCopy(): void
}) {
  const [editing, setEditing] = useState(false)
  const editCallback = useRef(props.onReviseInput)
  if (props.onReviseInput) editCallback.current = props.onReviseInput
  const lastDisplay = useRef<{ raw: string; text: string } | undefined>(undefined)
  if (props.displayContent !== undefined) {
    lastDisplay.current = { raw: props.content, text: props.displayContent }
  }
  const displayContent = props.displayContent ?? (
    lastDisplay.current?.raw === props.content
      ? lastDisplay.current.text
      : props.displayProjectionError
        ? props.content
        : props.displayProjectionPending
          ? ''
          : props.content
  )
  const body = <ConversationMarkdown
    className={styles.messageBody}
    codeBlockLabels={props.codeBlockLabels}
    role={props.role}
    value={displayContent}
    streaming={props.isStreaming}
  />

  const attachments = props.message.entry.kind === 'message' || props.message.entry.kind === 'user-interjection' ? props.message.entry.attachments : undefined
  if (editing && editCallback.current) return <UserInputEditor entryId={props.message.id} content={props.content} attachments={attachments}
    pending={props.interjectionStatus === 'pending'} blocked={props.editBlocked || !props.onReviseInput} onSave={editCallback.current} onClose={() => setEditing(false)} />
  return (
    <article aria-busy={props.displayContent === undefined && props.displayProjectionPending} className={`${styles.message} ${styles[props.role]}`}>
      {props.role === 'user' && props.userIdentity ? <header className={styles.userIdentity}><UserIdentity {...props.userIdentity} /></header> : null}
      {props.interjectionStatus ? <small role="status">{props.interjectionStatus === 'discarded' ? props.t('misc.sessions.status.discarded') : props.interjectionStatus === 'pending' ? props.t('misc.sessions.status.pending') : props.t('misc.sessions.status.applied')}</small> : null}
      <div className={styles.messageSurface}>
        {props.rendererHost && props.agentSessionId ? (
          <RendererNodeMountHost
            agentSessionId={props.agentSessionId}
            host={props.rendererHost}
            messageId={props.message.id}
            rawText={props.content}
            displayText={displayContent}
            surface="agent-message"
          >
            {body}
          </RendererNodeMountHost>
        ) : (
          body
        )}
      </div>
      <MessageAttachments align={props.role === 'user' ? 'end' : 'start'} t={props.t} attachments={props.message.entry.kind === 'message' || props.message.entry.kind === 'user-interjection' ? props.message.entry.attachments : undefined} />
      {props.onReviseInput ? <ConversationMessageAction label={props.t('narrative.agentChat.editUserInput')} onClick={() => setEditing(true)}><Pencil aria-hidden="true" /></ConversationMessageAction> : null}
      {props.showChrome !== false && (
        <ConversationMessageChrome
          actions={(
            <>
              {props.checkpointCount && props.onOpenCheckpoints ? (
                <ConversationMessageAction
                  label={`查看本轮改动与还原（${props.checkpointCount} 项资产）`}
                  onClick={props.onOpenCheckpoints}
                >
                  <History aria-hidden="true" />
                </ConversationMessageAction>
              ) : null}
              <ConversationMessageAction
                label={props.t(
                  props.copyState === undefined
                    ? 'timeline.copy'
                    : props.copyState
                      ? 'timeline.copied'
                      : 'timeline.copyFailed',
                )}
                onClick={props.onCopy}
              >
                {props.copyState ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
              </ConversationMessageAction>
            </>
          )}
          createdAt={props.message.createdAt}
          index={props.index}
        />
      )}
    </article>
  )
}

export { AgentPresetPicker } from './agent-preset-picker.js'
