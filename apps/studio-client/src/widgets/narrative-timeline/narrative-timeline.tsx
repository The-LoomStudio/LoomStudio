import { ToolCollapse } from '../../features/sessions/ui/agent-tool-blocks.js'
import type { ReviseUserInput } from '../../features/attachments/user-input-editor.js'
import { MessageAttachments } from '../../features/attachments/message-attachments.js'
import { communicationSummary, executionActivity } from '../../features/narrative-runtime/model/narrative-execution-view.js'
import { createPortal } from 'react-dom'
import { readConversationPosition } from '../../shared/ui/conversation-viewport/conversation-position.js'
import { NarrativeExecutionFlow } from '../../features/narrative-runtime/ui/narrative-execution-flow.js'
import type { TimelineSessionRound, TimelineSessionCommunication } from '../../features/narrative-runtime/model/timeline-execution-projection.js'
import type { AgentTranscriptEntry } from '../../entities/index.js'
import type { ActiveAgentRun } from '../../features/narrative-runtime/model/agent-run-observer.js'
import { NarrativeCommunication, useCommunicationExpansion } from '../../features/narrative-runtime/ui/narrative-communication.js'
import { UserIdentity, type UserIdentityView } from '../../shared/ui/user-identity/user-identity.js'
import { ContentErrorBoundary } from '../../shared/ui/content-error-boundary.js'
import { NarrativeInputSwipePicker } from '../../features/narrative-runtime/ui/narrative-input-swipe-picker.js'
import type { NarrativeSwipeView } from '../../features/narrative-runtime/model/use-narrative-runtime.js'
import { ConversationMarkdown as StaticMarkdown } from '../../shared/ui/conversation-markdown/conversation-markdown.js'
import { ArrowDown, ArrowUp, Check, ChevronDown, Copy, GitBranch, Link, Pencil, Play, Trash2, X } from 'lucide-react'
import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react'
import { useConversationViewport } from '../../shared/ui/conversation-viewport/use-conversation-viewport.js'
import type { Translator } from '../../shared/i18n/index.js'
import type { NarrativeNode } from '../../entities/index.js'
import { useCopyFeedback } from '../../shared/hooks/use-copy-feedback.js'
import { DisplayProjectionStatus } from '../../features/message-content/ui/display-projection-status.js'
import { messageCodeBlockLabels } from '../../features/message-content/ui/message-code-block-labels.js'
import {
  NarrativeTimelineNavigator,
  type NarrativeTimelineNavigatorItem,
} from './narrative-timeline-navigator.js'
import type { NarrativeTimelineMarker } from './narrative-timeline-navigator-model.js'
import { LongTextEditor } from '../../shared/ui/long-text-editor/long-text-editor.js'
import { Button, Dialog, LoadingText } from '@loom-studio/ui'
import { ConversationMessageAction, ConversationMessageChrome, formatConversationTimestamp } from '../../shared/ui/conversation-message-chrome/conversation-message-chrome.js'
import styles from './narrative-timeline.module.scss'
import type { ClientRendererHost } from '../../shared/extension-renderer-runtime/client-renderer-host.js'
import { RendererNodeMountHost } from '../../features/extension-renderers/ui/renderer-node-mount-host.js'
import { renderTemplateMacros, type MacroRenderContext } from '../../features/state-variables/model/macro-renderer.js'
import { useNarrativeAnchorNavigation } from './use-narrative-anchor-navigation.js'
import { useAppearanceStore } from '../../shared/studio-shell/appearance-store.js'
import { displayText, type DisplayProjection, type OpeningDisplayProjection } from '../../features/message-content/model/use-display-projection.js'
import { TextTokenSummary, TokenSummary } from '../../features/prompt-resources/ui/resource-token-summary.js'
import { useTokenCounts } from '../../shared/tokenizer/use-token-counts.js'
import { useTokenDisplaySettings } from '../../shared/tokenizer/settings.js'
import { applyTokenMultiplier } from '@loom-studio/shared/tokenizer/contracts'
import { useCommandHandler } from '../../shared/shortcuts/index.js'

const ConversationMarkdown = lazy(async () => {
  const module = await import('../../features/message-content/ui/message-content.js')
  return { default: module.MessageContent }
})

const MESSAGE_EDITOR_MIN_HEIGHT = 132

type NarrativeNodeView = NarrativeNode

type NarrativeTimelineProps = {
  actionsHost?: HTMLElement | null
  workEntries?: AgentTranscriptEntry[]
  connecting?: boolean
  activeRun?: ActiveAgentRun
  rounds: TimelineSessionRound[]
  inputMode?: 'roleplay' | 'discussion'
  onDiscuss?(): void
  onSendDiscussion?(content: string): Promise<boolean>
  onReviseDiscussionInput?: ReviseUserInput
  onRetryDiscussionInput?(entryId: string, content: string): Promise<boolean>
  onContinueRun?(): Promise<boolean>
  userIdentity?: UserIdentityView
  communicationDisplay?: DisplayProjection
  displayProjection?: DisplayProjection
  displayOnlyNodeId?: string
  anchorNodeId?: string
  busy: boolean
  emptyTimelineText: string
  openingDraft?: { content: string; isPlaceholder: boolean }
  openingControls?: ReactNode
  swipeControls?: { nodeId?: string; content: ReactNode }
  inputSwipe?: { swipe: NarrativeSwipeView; disabled: boolean; onSelect(candidateId: string): void; onGenerate(input: string): Promise<void> }
  openingDisplay?: OpeningDisplayProjection
  onStartStory?(): void
  getNodeLink: (nodeId: string) => string
  hasOlder: boolean
  macroContext?: MacroRenderContext
  onInspectNodeBranches?: (nodeId: string) => Promise<{ timelineId: string; nodeId: string; sharedBranchCount: number; branches: Array<{ id: string; title?: string }> } | undefined>
  onEditNode: (nodeId: string, content: string, editScope?: 'branch-only' | 'all-branches') => Promise<void>
  onDeleteNode?: (node: NarrativeNodeView) => void
  onForkNode: (node: NarrativeNodeView) => void
  onLoadOlder(): Promise<void>
  onNodeAnchorChange: (nodeId: string) => void
  renderMessageActions?: (node: NarrativeNodeView, role: 'user' | 'assistant') => ReactNode
  rendererHost?: ClientRendererHost
  tail?: ReactNode
  t: Translator
  timeline: NarrativeNodeView[]
  timelineId?: string
  scrollRestorationScope?: string
  overscan?: number
}

export function NarrativeTimeline(props: NarrativeTimelineProps) {
  const restoredPosition = useMemo(() => props.anchorNodeId || !props.scrollRestorationScope ? undefined
    : readConversationPosition({ view: 'timeline', scope: props.scrollRestorationScope }), [props.anchorNodeId, props.scrollRestorationScope])
  const { rounds } = props
  const communicationKeys = useMemo(() => rounds.flatMap(round => round.communications.filter(group => group.execution.steps.length > 0 || group.discussions.length > 0).map(group => `${round.candidateId ?? round.id}:${group.id}`)), [rounds])
  const [expandedCommunication, setExpandedCommunication] = useCommunicationExpansion(props.inputMode ?? 'roleplay', communicationKeys, props.scrollRestorationScope ?? props.timelineId)
  const resolvedUserName = renderTemplateMacros('{{user}}', props.macroContext).trim()
  const userName = props.userIdentity?.name ?? (resolvedUserName && resolvedUserName !== '{{user}}' ? resolvedUserName : props.t('timeline.role.user'))
  const tokenScope = props.timelineId ?? props.timeline[0]?.timelineId ?? ''
  const tokenMultiplier = useTokenDisplaySettings(state => state.multiplier)
  const nodeTokens = useTokenCounts(props.timeline.map(node => node.body.raw),
    JSON.stringify([tokenScope, ...props.timeline.map(node => node.id)]))
  const storedOverscan = useAppearanceStore(state => state.narrativeOverscan)
  const [editingId, setEditingId] = useState<string>()
  const [editingInputSwipe, setEditingInputSwipe] = useState(false)
  const [draft, setDraft] = useState('')
  const [editorMinHeight, setEditorMinHeight] = useState(0)
  const [messageMotion, setMessageMotion] = useState<{ id: string; direction: 'to-edit' | 'to-read' }>()
  const { feedback: copyState, copy: copyText } = useCopyFeedback()
  const { feedback: linkCopyState, copy: copyLink } = useCopyFeedback()
  const [activeEntryId, setActiveEntryId] = useState(props.anchorNodeId ? undefined : props.timeline[0]?.id)
  const [scrolledFromTop, setScrolledFromTop] = useState(false)
  const activeEntryFrameRef = useRef<number | undefined>(undefined)
  const pendingAnchorScrollRef = useRef<{ timelineId?: string; nodeId: string } | undefined>(undefined)
  const messageSurfaceRefs = useRef(new Map<string, HTMLDivElement>())
  const {
    scrollRef: timelineRef, contentRef, listRef, headerRef, scrollMargin, virtualizer, smooth,
    onScroll: updateViewportFollow,
  } = useConversationViewport({
    items: rounds,
    restoration: props.scrollRestorationScope ? { view: 'timeline', scope: props.scrollRestorationScope, anchorId: activeEntryId } : undefined,
    scopeId: props.timelineId,
    pinnedId: rounds.find(round => round.nodes.some(node => node.id === editingId))?.id,
    followInitially: !props.anchorNodeId,
    anchorReadingPosition: true,
    overscan: props.overscan ?? (Number.isInteger(storedOverscan) && storedOverscan >= 0 && storedOverscan <= 50 ? storedOverscan : 5),
  })
  const navigatorItems = useMemo<NarrativeTimelineNavigatorItem[]>(() => props.timeline.map((node, index) => ({
    id: node.id,
    meta: `#${node.floor} · ${formatConversationTimestamp(node.createdAt)}`,
    preview: node.body.raw,
    role: props.t(readNarrativeNodeRole(props.timeline, index) === 'user' ? 'timeline.role.user' : 'timeline.role.assistant'),
  })), [props.t, props.timeline])
  const navigatorMarkers: NarrativeTimelineMarker[] = []
  const { status: anchorStatus, cancel: cancelAnchorNavigation } = useNarrativeAnchorNavigation({
    timelineId: props.timelineId,
    nodeId: props.anchorNodeId ?? (restoredPosition?.following === false ? restoredPosition.anchorId : undefined),
    nodes: props.timeline,
    hasOlder: props.hasOlder,
    busy: props.busy,
    onLoadOlder: props.onLoadOlder,
    onLocate: nodeId => {
      if (!props.anchorNodeId) return
      smooth.pause()
      if (activeEntryFrameRef.current) cancelAnimationFrame(activeEntryFrameRef.current)
      activeEntryFrameRef.current = undefined
      setActiveEntryId(nodeId)
      pendingAnchorScrollRef.current = { timelineId: props.timelineId, nodeId }
      const index = rounds.findIndex(round => round.nodes.some(node => node.id === nodeId))
      virtualizer.scrollToIndex(index, { align: 'center' })
      const surface = messageSurfaceRefs.current.get(nodeId)
      if (surface) {
        surface.scrollIntoView({ block: 'center' })
        pendingAnchorScrollRef.current = undefined
      }
    },
  })

  useEffect(() => () => {
    if (activeEntryFrameRef.current) cancelAnimationFrame(activeEntryFrameRef.current)
  }, [])

  useEffect(() => {
    if (props.anchorNodeId && anchorStatus !== 'idle') {
      if (anchorStatus !== 'located') setActiveEntryId(undefined)
      return
    }
    if (activeEntryId && props.timeline.some(entry => entry.id === activeEntryId)) return
    setActiveEntryId(props.timeline[0]?.id)
  }, [activeEntryId, props.timeline, props.anchorNodeId, anchorStatus])

  useEffect(() => {
    savingRef.current = false
    setSaving(false)
    setSaveError(undefined)
    setEditingId(undefined)
    setEditingInputSwipe(false)
    setDraft('')
    setScrolledFromTop(false)
  }, [props.timelineId, props.scrollRestorationScope])

  function beginEdit(node: NarrativeNodeView, inputSwipe = false) {
    if (savingRef.current) return
    setEditingInputSwipe(inputSwipe)
    setSaveError(undefined)
    const messageBody = messageSurfaceRefs.current
      .get(node.id)
      ?.querySelector<HTMLElement>('[data-loom-component="markdown-content"]')
    setEditorMinHeight(Math.max(MESSAGE_EDITOR_MIN_HEIGHT, messageBody?.getBoundingClientRect().height ?? 0))
    setMessageMotion({ id: node.id, direction: 'to-edit' })
    setEditingId(node.id)
    setDraft(node.body.raw)
  }

  function cancelEdit() {
    if (savingRef.current) return
    if (editingId) setMessageMotion({ id: editingId, direction: 'to-read' })
    setEditingId(undefined)
    setEditingInputSwipe(false)
    setDraft('')
  }

  const savingRef = useRef(false)
  const [saving, setSaving] = useState(false)
  const [saveError, setSaveError] = useState<string>()
  const [pendingSharedEdit, setPendingSharedEdit] = useState<{
    nodeId: string
    rawValue: string
    sharedBranchCount: number
    branches: Array<{ id: string; title?: string }>
  }>()

  function saveEdit() {
    void saveValue(draft)
  }

  async function commitNodeEdit(nodeId: string, rawValue: string, editScope?: 'branch-only' | 'all-branches') {
    savingRef.current = true
    setSaving(true)
    setSaveError(undefined)
    try {
      await props.onEditNode(nodeId, rawValue, editScope)
      setPendingSharedEdit(undefined)
      savingRef.current = false
      cancelEdit()
    } catch (error) {
      setSaveError(error instanceof Error ? error.message : String(error))
    } finally {
      savingRef.current = false
      setSaving(false)
    }
  }

  async function saveValue(rawValue: string) {
    if (!editingId || !rawValue.trim() || savingRef.current) return
    if (editingInputSwipe && (!props.inputSwipe || props.inputSwipe.disabled || !props.inputSwipe.swipe.canGenerate
      || props.inputSwipe.swipe.active || props.inputSwipe.swipe.suspended || props.inputSwipe.swipe.inputNodeId !== editingId)) {
      setSaveError(props.t('swipe.inputUnavailable'))
      return
    }
    if (editingInputSwipe) {
      savingRef.current = true
      setSaving(true)
      setSaveError(undefined)
      try {
        await props.inputSwipe!.onGenerate(rawValue)
        savingRef.current = false
        cancelEdit()
      } catch (error) {
        setSaveError(error instanceof Error ? error.message : String(error))
      } finally {
        savingRef.current = false
        setSaving(false)
      }
      return
    }
    if (props.onInspectNodeBranches) {
      savingRef.current = true
      setSaving(true)
      setSaveError(undefined)
      try {
        const inspection = await props.onInspectNodeBranches(editingId)
        if (inspection && inspection.sharedBranchCount > 1) {
          setPendingSharedEdit({
            nodeId: editingId,
            rawValue,
            sharedBranchCount: inspection.sharedBranchCount,
            branches: inspection.branches,
          })
          return
        }
      } catch {
        // 分支检查失败时不阻塞常规保存，回退到默认编辑语义
      } finally {
        savingRef.current = false
        setSaving(false)
      }
    }
    await commitNodeEdit(editingId, rawValue)
  }

  async function copyEntry(node: NarrativeNodeView) {
    await copyText(node.body.raw, node.id)
  }

  async function copyEntryLink(node: NarrativeNodeView) {
    await copyLink(props.getNodeLink(node.id), node.id)
  }

  function scheduleActiveEntryUpdate() {
    if (props.anchorNodeId && anchorStatus !== 'located' && anchorStatus !== 'idle') return
    updateViewportFollow()
    if (activeEntryFrameRef.current) return
    activeEntryFrameRef.current = requestAnimationFrame(() => {
      activeEntryFrameRef.current = undefined
      const timelineElement = timelineRef.current
      if (!timelineElement) return
      const awayFromTop = timelineElement.scrollTop > 360
      setScrolledFromTop(current => current === awayFromTop ? current : awayFromTop)
      const viewport = timelineElement.getBoundingClientRect()
      const readingLine = viewport.top + viewport.height * 0.42
      let nearestEntryId = props.timeline[0]?.id
      let nearestDistance = Number.POSITIVE_INFINITY

      for (const item of virtualizer.getVirtualItems()) for (const entry of rounds[item.index].nodes) {
        const surface = messageSurfaceRefs.current.get(entry.id)
        if (!surface) continue
        const bounds = surface.getBoundingClientRect()
        const distance = Math.abs((bounds.top + bounds.bottom) / 2 - readingLine)
        if (distance < nearestDistance) {
          nearestDistance = distance
          nearestEntryId = entry.id
        }
      }
      setActiveEntryId(nearestEntryId)
    })
  }

  function navigateToEntry(entryId: string) {
    smooth.pause()
    setActiveEntryId(entryId)
    props.onNodeAnchorChange(entryId)
    const index = rounds.findIndex(round => round.nodes.some(node => node.id === entryId))
    if (index >= 0) virtualizer.scrollToIndex(index, { align: 'center' })
  }

  function pauseFollowing() {
    smooth.pause()
  }

  function scrollToTop() {
    cancelAnchorNavigation()
    pendingAnchorScrollRef.current = undefined
    smooth.pause()
    const element = timelineRef.current
    if (element) element.scrollTop = 0
  }

  function returnToLatest() {
    cancelAnchorNavigation()
    pendingAnchorScrollRef.current = undefined
    smooth.resume()
  }

  useCommandHandler('narrative.scrollToLatest', () => {
    if (smooth.following) return false
    returnToLatest()
    return true
  })

  useCommandHandler('composer.editLastMessage', event => {
    if (editingId || props.busy) return false
    if (!(event.target instanceof HTMLTextAreaElement)) return false
    if (event.target.value.trim().length > 0) return false
    for (let i = props.timeline.length - 1; i >= 0; i -= 1) {
      const node = props.timeline[i]!
      if (readNarrativeNodeRole(props.timeline, i) === 'user') {
        beginEdit(node)
        return true
      }
    }
    return false
  })

  function communicationKey(round: TimelineSessionRound, communication: TimelineSessionCommunication) {
    return `${round.candidateId ?? round.id}:${communication.id}`
  }

  function renderCommunication(round: TimelineSessionRound, communication: TimelineSessionCommunication, latest: boolean) {
    const key = communicationKey(round, communication)
    const roundWorking = round.execution.state === 'running' || round.execution.state === 'paused'
    const activeDiscussion = [...communication.discussions].reverse().find(execution => execution.runId === props.activeRun?.runId)
    const activeCommunicationExecution = communication.execution.steps.length > 0 && communication.execution.runId === props.activeRun?.runId
      ? communication.execution
      : undefined
    const activeExecution = activeDiscussion ?? activeCommunicationExecution
    const activity = latest && communication === round.communications.at(-1)
      ? props.connecting && !roundWorking
        ? props.t('narrative.timeline.connecting')
        : props.activeRun && activeExecution
          ? executionActivity(activeExecution)
          : undefined
      : undefined
    if (!communication.execution.steps.length && !communication.discussions.length && !activity) return null
    const expanded = expandedCommunication[key] ?? false
    const collapsedSummary = !expanded ? (activity ?? communicationSummary(communication, props.t)) : undefined
    const selected = latest ? props.inputSwipe?.swipe.candidates.findIndex(candidate => candidate.id === props.inputSwipe?.swipe.selectedCandidateId) : undefined
    return <section className={styles.communicationRecord}>
      <button className={styles.communicationToggle} type="button" aria-expanded={expanded} aria-controls={`communication-${key}`} onClick={() => {
        pauseFollowing()
        setExpandedCommunication(value => ({ ...value, [key]: !expanded }))
      }}>
        <span>{props.t('narrative.timeline.agentConversation')}</span>
        {collapsedSummary && <span className={styles.communicationActivity} role={activity ? 'status' : undefined}>{collapsedSummary}</span>}
        <ChevronDown className={styles.communicationChevron} data-expanded={expanded} aria-hidden="true" />
      </button>
      <ToolCollapse open={expanded} id={`communication-${key}`}>
      <div className={styles.communication}>
      <NarrativeCommunication rendererHost={props.rendererHost} agentSessionId={props.timelineId} displayProjection={props.communicationDisplay} followWork key={key} candidate={communication} round={round.number} selected={selected !== undefined && selected >= 0 ? selected : undefined}
        connecting={!!props.connecting && latest && communication === round.communications.at(-1)} activeRunId={props.activeRun?.runId} actionsDisabled={props.busy || props.activeRun?.status === 'running'}
        onSend={key === communicationKeys.at(-1) ? props.onSendDiscussion : undefined}
        draftKey={props.timelineId ? `loom:inline-reply-draft:v1:${JSON.stringify([props.scrollRestorationScope ?? props.timelineId, key])}` : undefined}
        editRunning={props.activeRun?.status === 'running'} onReviseInput={props.onReviseDiscussionInput}
        onRetryInput={props.onRetryDiscussionInput} onContinue={props.onContinueRun}
        onInspect={pauseFollowing} onReply={latest ? props.onDiscuss : undefined} onReturnCurrent={latest ? undefined : returnToLatest} />
      </div>
    </ToolCollapse></section>
  }

  function renderRoundNode(entry: NarrativeNodeView, round: TimelineSessionRound, latest: boolean, presentationKey?: string) {
    const communication = round.communications.find(group => group.anchorNodeId === entry.id)!
    return renderNode(entry, undefined, renderCommunication(round, communication, latest), presentationKey)
  }

  function renderNode(entry: NarrativeNodeView, communication?: ReactNode, communicationContent?: ReactNode, presentationKey?: string): ReactNode {
    const index = props.timeline.findIndex(node => node.id === entry.id)
    const role = readNarrativeNodeRole(props.timeline, index)
    const nodeKey = presentationKey ?? entry.id
    return (
      <ContentErrorBoundary key={nodeKey} resetKey={entry.body.raw} fallback={<pre role="alert">{entry.body.raw}</pre>}>
      <Suspense fallback={<div aria-busy="true" className={styles.messagePending} />}>
      <article
      inert={entry.id === props.displayOnlyNodeId || undefined}
      aria-busy={entry.id === props.displayOnlyNodeId || undefined}
      className={`${styles.message} ${styles[role]}`}
      data-loom-component="chat-message"
      data-loom-role="narrative"
      data-loom-motion={messageMotion?.id === entry.id ? messageMotion.direction : undefined}
      data-loom-state={editingId === entry.id ? 'editing' : 'settled'}
      data-loom-latest={index === props.timeline.length - 1 ? 'true' : undefined}
      id={`node-${encodeURIComponent(entry.id)}`}
      key={nodeKey}
    >
      <NarrativeMessageHeader role={role} userName={userName} avatarUrl={props.userIdentity?.avatarUrl} t={props.t} />
      <div
        className={styles.messageSurface}
        data-loom-slot="message-content"
        ref={element => {
          if (element) {
            messageSurfaceRefs.current.set(entry.id, element)
            const pending = pendingAnchorScrollRef.current
            if (pending?.timelineId === props.timelineId && pending?.nodeId === entry.id && props.anchorNodeId === entry.id) {
              element.scrollIntoView({ block: 'center' })
              pendingAnchorScrollRef.current = undefined
            }
          }
          else messageSurfaceRefs.current.delete(entry.id)
        }}
      >
        {entry.id === props.displayOnlyNodeId ? (
          <StaticMarkdown value={entry.body.raw} role={role} codeBlockLabels={messageCodeBlockLabels(props.t)} />
        ) : editingId === entry.id ? (
          <LongTextEditor
            autoFocus
            clearLabel={props.t('longTextEditor.clear')}
            clearedLabel={props.t('longTextEditor.cleared')}
            compact
            copiedLabel={props.t('longTextEditor.copied')}
            copyFailedLabel={props.t('longTextEditor.copyFailed')}
            copyLabel={props.t('longTextEditor.copy')}
            label={props.t(editingInputSwipe ? 'swipe.editInput' : 'timeline.editLocal')}
            headerExtra={<TextTokenSummary text={draft} scope={`${tokenScope}:${entry.id}`} t={props.t} />}
            disabled={saving}
            minHeight={editorMinHeight || undefined}
            mode="source"
            restoreInitialLabel={props.t('longTextEditor.restoreInitial')}
            showLineNumbers={false}
            sourceOnly
            spellCheck={false}
            undoEditLabel={props.t('longTextEditor.undoEdit')}
            undoLabel={props.t('longTextEditor.undoClear')}
            value={draft}
            onCancel={cancelEdit}
            onChange={value => { if (!savingRef.current) setDraft(value) }}
            onCommit={value => { if (!savingRef.current) setDraft(value) }}
            onSubmit={saveValue}
          />
        ) : (
          <NarrativeMessageBody
            displayProjection={props.displayProjection}
            entry={entry}
            macroContext={props.macroContext}
            rendererHost={props.rendererHost}
            role={role}
            t={props.t}
            timelineId={props.timelineId}
          />
        )}
      </div>
      <MessageAttachments align={role === 'user' ? 'end' : 'start'} t={props.t} attachments={props.workEntries?.flatMap(item => item.id === entry.entryId && item.entry.kind === 'message' ? item.entry.attachments ?? [] : [])} />
      <ConversationMessageChrome
        createdAt={entry.createdAt}
        index={index}
        trailing={<>
          {communication}
          {entry.id === props.inputSwipe?.swipe.inputNodeId && editingId !== entry.id
            ? <NarrativeInputSwipePicker swipe={props.inputSwipe.swipe} disabled={props.inputSwipe.disabled || saving}
                onEdit={() => beginEdit(entry, true)} onSelect={props.inputSwipe.onSelect} t={props.t} />
            : props.swipeControls?.nodeId === entry.id ? props.swipeControls.content
            : !entry.parentNodeId ? props.openingControls : undefined}
        </>}
        metadata={editingId !== entry.id
          ? <span> · <TokenSummary t={props.t} multiplier={tokenMultiplier} pending={nodeTokens.currentCounts[index] === undefined}
              error={nodeTokens.currentCounts[index] === undefined ? nodeTokens.error : undefined}
              textTokens={nodeTokens.currentCounts[index] !== undefined
                ? applyTokenMultiplier(nodeTokens.currentCounts[index]!, tokenMultiplier).estimatedTokens : undefined} /></span> : undefined}
        actions={entry.id === props.displayOnlyNodeId ? undefined : editingId === entry.id ? (
          <>
            {saveError ? <span role="alert">{saveError}</span> : null}
            <ConversationMessageAction disabled={saving} label={props.t('timeline.cancelEdit')} onClick={cancelEdit}><X aria-hidden="true" /></ConversationMessageAction>
            <ConversationMessageAction disabled={saving || !draft.trim() || (editingInputSwipe && props.inputSwipe?.disabled)}
              label={props.t(editingInputSwipe ? 'swipe.submitInput' : 'timeline.saveEdit')} onClick={saveEdit}><Check aria-hidden="true" /></ConversationMessageAction>
          </>
        ) : (
          <>
            <ConversationMessageAction
              label={props.t(copyState?.id === entry.id
                ? copyState.status === 'copied' ? 'timeline.copied' : 'timeline.copyFailed'
                : 'timeline.copy')}
              onClick={() => void copyEntry(entry)}
            >
              {copyState?.id === entry.id && copyState.status === 'copied' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
            </ConversationMessageAction>
            <ConversationMessageAction
              label={props.t(linkCopyState?.id === entry.id
                ? linkCopyState.status === 'copied' ? 'timeline.linkCopied' : 'timeline.linkCopyFailed'
                : 'timeline.copyLink')}
              onClick={() => void copyEntryLink(entry)}
            >
              {linkCopyState?.id === entry.id && linkCopyState.status === 'copied' ? <Check aria-hidden="true" /> : <Link aria-hidden="true" />}
            </ConversationMessageAction>
            <ConversationMessageAction label={props.t('timeline.editLocal')} onClick={() => beginEdit(entry)}><Pencil aria-hidden="true" /></ConversationMessageAction>
            <ConversationMessageAction disabled={props.busy} label={props.t('timeline.fork')} onClick={() => props.onForkNode(entry)}><GitBranch aria-hidden="true" /></ConversationMessageAction>
            {(() => {
              const isLatest = index === props.timeline.length - 1
              if (!isLatest || !props.onDeleteNode) return null
              const canDelete = !props.busy
              return (
                <ConversationMessageAction
                  disabled={!canDelete}
                  label={props.t('timeline.delete')}
                  onClick={canDelete ? () => void props.onDeleteNode?.(entry) : undefined}
                >
                  <Trash2 aria-hidden="true" />
                </ConversationMessageAction>
              )
            })()}
            {props.renderMessageActions?.(entry, role)}
          </>
        )}
      />
      </article>
      {communicationContent}
      </Suspense></ContentErrorBoundary>
    )
  }

  return (
    <section
      className={styles.timelinePane}
      data-loom-component="narrative-canvas"
      data-loom-object="narrative-timeline"
      aria-busy={props.displayProjection?.refreshing}
    >
      <div
        className={styles.timeline}
        data-loom-component="base-chat-canvas"
        ref={timelineRef}
        onScroll={scheduleActiveEntryUpdate}
      >
        <div className={styles.readingSurface} ref={contentRef}>
        <div ref={headerRef} className={styles.timelineHeader}>
          <DisplayProjectionStatus projection={props.displayProjection} retryLabel={props.t('textTransform.refresh')} />
          <DisplayProjectionStatus projection={props.communicationDisplay} retryLabel={props.t('textTransform.refresh')} />
          <DisplayProjectionStatus projection={props.timeline.length === 0 && props.openingDraft ? props.openingDisplay : undefined} retryLabel={props.t('textTransform.refresh')} />
          {anchorStatus === 'unavailable' ? <p role="status">{props.t('timeline.anchorUnavailable')}</p> : null}
          {anchorStatus === 'failed' ? <p role="alert">{props.t('timeline.anchorLoadFailed')}</p> : null}
          {props.hasOlder ? <button disabled={props.busy || anchorStatus === 'loading'} type="button" onClick={() => void props.onLoadOlder().catch(() => undefined)}>{props.t('timeline.loadOlder')}</button> : null}
        </div>
        {props.timeline.length === 0 ? (
          props.openingDraft ? (
            <ContentErrorBoundary resetKey={props.openingDraft.content} fallback={<pre role="alert">{props.openingDraft.content}</pre>}>
            <Suspense fallback={<div aria-busy="true" className={styles.renderingMessages} />}>
              <article
                className={`${styles.message} ${styles.assistant} ${styles.openingDraft}`}
                data-loom-component="chat-message"
                data-loom-role="narrative"
                data-loom-state="draft"
              >
                <NarrativeMessageHeader role="assistant" userName={userName} avatarUrl={props.userIdentity?.avatarUrl} t={props.t} />
                <div
                  className={styles.messageSurface}
                  data-loom-slot="message-content"
                >
                  {props.openingDisplay?.pending ? <div aria-busy="true" className={styles.displayPending} />
                    : <>
                  <ConversationMarkdown
                    className={`${styles.messageBody} ${props.openingDraft.isPlaceholder ? styles.placeholderBody : ''}`}
                    codeBlockLabels={messageCodeBlockLabels(props.t)}
                    role="assistant"
                          value={props.openingDisplay?.text ?? props.openingDraft.content}
                          macroContext={props.macroContext}
                  />
                  </>}
                </div>
                <ConversationMessageChrome index={0}
                  metadata={<> · {props.t('character.preview')} · <TextTokenSummary
                    text={props.openingDraft.isPlaceholder ? '' : props.openingDraft.content}
                    scope="opening-preview" t={props.t} /></>}
                  trailing={props.openingControls} />
              </article>
            </Suspense></ContentErrorBoundary>
          ) : props.busy ? (
            <div aria-busy="true" className={styles.timelineCenterLoading}>
              <LoadingText label={props.t('directory.loading')} />
            </div>
          ) : (
            <div className={`${styles.message} ${styles.assistant}`}>
              <div className={styles.empty}>{props.emptyTimelineText}</div>
              {props.openingControls ? <ConversationMessageChrome
                metadata={<TextTokenSummary text="" scope="opening-empty" t={props.t} />}
                trailing={props.openingControls} /> : null}
            </div>
          )
        ) : (
          <div ref={listRef} className={styles.virtualList} style={{ height: virtualizer.getTotalSize() }}>
            {virtualizer.getVirtualItems().map(item => {
              const round = rounds[item.index]
              const latest = item.index === rounds.length - 1
              return <div key={round.id} data-index={item.index} ref={virtualizer.measureElement}
                className={styles.virtualRow} style={{ top: `${item.start - scrollMargin}px` }}>
                <section aria-label={round.number ? props.t('narrative.timeline.round', { round: round.number }) : props.t('narrative.timeline.preparation')}>
                  {round.communications.filter(group => !group.anchorNodeId).map(group => <div key={group.id}>
                    {renderCommunication(round, group, latest)}
                  </div>)}
                  {round.inputNode && renderRoundNode(round.inputNode, round, latest)}
                  <NarrativeExecutionFlow key={round.execution.id} execution={round.execution} reading={false} hideReplies followWork onInspect={pauseFollowing}
                    renderNarrative={step => {
                      const node = round.nodes.find(node => node.id === step.id)
                      const stepKey = step.presentationKey ?? step.id
                      return node ? renderRoundNode(node, round, latest, stepKey) : <ContentErrorBoundary key={stepKey} resetKey={step.content} fallback={<pre role="alert">{step.content}</pre>}>
                        <Suspense fallback={<div aria-busy="true" className={styles.messagePending} />}>
                        <article
                          key={stepKey}
                          className={`${styles.message} ${styles.assistant}`}
                          data-loom-component="chat-message" data-loom-role="narrative"
                          data-loom-state="streaming" aria-busy={step.state === 'running'}>
                          <NarrativeMessageHeader role="assistant" userName={userName} t={props.t} />
                          <div className={styles.messageSurface} data-loom-slot="message-content">
                            <ConversationMarkdown className={styles.messageBody}
                              role="assistant" value={displayText(props.displayProjection, step.id, step.content, true) ?? step.content} streaming={step.state === 'running'}
                              macroContext={props.macroContext} codeBlockLabels={messageCodeBlockLabels(props.t)} />
                          </div>
                        </article>
                        </Suspense>
                      </ContentErrorBoundary>
                    }} />
                </section>
              </div>
            })}
          </div>
        )}
        {!props.timelineId && props.onStartStory ? <button className={styles.startStory} type="button"
          disabled={props.busy} onClick={props.onStartStory}>
          <Play size={16} aria-hidden="true" />{props.t('timeline.startStory')}
        </button> : null}
        {props.timeline.length === 0 && rounds.map(round => <div className={styles.preparation} key={round.id}>
          <NarrativeExecutionFlow execution={round.execution} reading={false} hideReplies followWork onInspect={pauseFollowing} />
          {round.communications.map(group => <div key={group.id}>
            {renderCommunication(round, group, true)}
          </div>)}
        </div>)}
        {props.tail ? <div className={styles.tail} data-loom-surface="narrative.timeline.tail">{props.tail}</div> : null}
        </div>
      </div>
      {props.actionsHost ? (scrolledFromTop && props.timeline.length > 0 || !smooth.following) ? createPortal(<>
        {scrolledFromTop && props.timeline.length > 0 ? (
          <button type="button" data-loom-composer-bar-item="" className={styles.scrollActionButton} aria-label="回到顶部" title="回到顶部" onClick={scrollToTop}>
            <ArrowUp aria-hidden="true" /><span>回到顶部</span>
          </button>
        ) : null}
        {!smooth.following ? (
          <button type="button" data-loom-composer-bar-item="" data-primary="true" className={styles.returnLatestButton} aria-label={props.t('narrative.timeline.backToLatest')} title={props.t('narrative.timeline.backToLatest')} onClick={returnToLatest}>
            <ArrowDown aria-hidden="true" /><span>{props.t('narrative.timeline.backToLatest')}</span>
          </button>
        ) : null}
      </>, props.actionsHost) : null : !smooth.following ? (
        <div className={styles.returnLatest}>
          <button type="button" className={styles.returnLatestButton} aria-label={props.t('narrative.timeline.backToLatestProgress')} title={props.t('narrative.timeline.backToLatestProgress')} onClick={returnToLatest}>
            <ArrowDown aria-hidden="true" /><span>{props.t('narrative.timeline.backToLatestProgress')}</span>
          </button>
        </div>
      ) : null}
      <NarrativeTimelineNavigator
        activeId={activeEntryId}
        items={navigatorItems}
        renderPreview={text => renderTemplateMacros(text, props.macroContext)}
        label={props.t('timeline.navigator')}
        markers={navigatorMarkers}
        onNavigate={navigateToEntry}
      />
      <Dialog
        closeLabel="关闭"
        open={Boolean(pendingSharedEdit)}
        title="编辑多分支共享节点"
        description={pendingSharedEdit ? `该消息正被 ${pendingSharedEdit.sharedBranchCount} 条分支共同引用，请选择本次修改的作用范围：` : undefined}
        closeOnBackdrop
        dismissible={!saving}
        onClose={() => { if (!saving) setPendingSharedEdit(undefined) }}
        actions={(
          <>
            <Button disabled={saving} onClick={() => setPendingSharedEdit(undefined)}>取消</Button>
            <Button
              disabled={saving}
              onClick={() => { if (pendingSharedEdit) void commitNodeEdit(pendingSharedEdit.nodeId, pendingSharedEdit.rawValue, 'all-branches') }}
            >
              同步修改所有分支
            </Button>
            <Button
              disabled={saving}
              variant="default"
              onClick={() => { if (pendingSharedEdit) void commitNodeEdit(pendingSharedEdit.nodeId, pendingSharedEdit.rawValue, 'branch-only') }}
            >
              仅修改当前分支
            </Button>
          </>
        )}
      >
        {pendingSharedEdit ? (
          <div className={styles.sharedEditBody}>
            <div className={styles.sharedEditList}>
              {pendingSharedEdit.branches.slice(0, 8).map(branch => (
                <div key={branch.id} className={styles.sharedEditRow}>
                  <GitBranch aria-hidden="true" size={13} />
                  <span>{branch.title || branch.id.slice(0, 8)}</span>
                </div>
              ))}
              {pendingSharedEdit.branches.length > 8 ? (
                <div className={styles.sharedEditMore}>
                  以及其余 {pendingSharedEdit.branches.length - 8} 条分支
                </div>
              ) : null}
            </div>
            <p className={styles.sharedEditHint}>
              「仅修改当前分支」会自动为此节点写时复制（Copy-on-Write），不影响其他分支的历史内容。
            </p>
          </div>
        ) : null}
      </Dialog>
    </section>
  )
}

function NarrativeMessageBody(props: {
  displayProjection?: DisplayProjection
  entry: NarrativeNodeView
  macroContext?: MacroRenderContext
  rendererHost?: ClientRendererHost
  role: 'user' | 'assistant'
  t: Translator
  timelineId?: string
}) {
  const lastDisplay = useRef<{ raw: string; text: string } | undefined>(undefined)
  const projected = displayText(props.displayProjection, props.entry.id, props.entry.body.raw)
  if (projected !== undefined) lastDisplay.current = { raw: props.entry.body.raw, text: projected }
  const text = resolveNarrativeDisplayText(projected, props.entry.body.raw, lastDisplay.current, props.displayProjection)
  const content = (
    <ConversationMarkdown
      className={styles.messageBody}
      codeBlockLabels={messageCodeBlockLabels(props.t)}
      role={props.role}
      macroContext={props.macroContext}
      value={text}
    />
  )
  return props.rendererHost && props.timelineId ? (
    <RendererNodeMountHost
      host={props.rendererHost}
      nodeId={props.entry.id}
      rawText={props.entry.body.raw}
      displayText={text}
      surface="narrative"
      timelineId={props.timelineId}
    >
      {content}
    </RendererNodeMountHost>
  ) : content
}

function NarrativeMessageHeader(props: { role: 'user' | 'assistant'; userName: string; avatarUrl?: string; t: Translator }) {
  return <header className={styles.messageHeader}>
    {props.role === 'user' ? <UserIdentity name={props.userName} avatarUrl={props.avatarUrl} /> : <span>{props.t('timeline.role.assistant')}</span>}
  </header>
}

export function readNarrativeNodeRole(nodes: NarrativeNode[], index: number): 'user' | 'assistant' {
  return nodes[index].kind === 'user-input' ? 'user' : 'assistant'
}

export function resolveNarrativeDisplayText(
  projected: string | undefined,
  raw: string,
  lastDisplay?: { raw: string; text: string },
  projectionState?: { error?: string; pending?: boolean },
): string {
  return projected ?? (
    lastDisplay?.raw === raw
      ? lastDisplay.text
      : projectionState?.error
        ? raw
        : projectionState?.pending
          ? ''
          : raw
  )
}
