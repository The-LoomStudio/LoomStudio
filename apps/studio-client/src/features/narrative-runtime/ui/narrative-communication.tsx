import type { ClientRendererHost } from '../../../shared/extension-renderer-runtime/client-renderer-host.js'
import type { DisplayProjection } from '../../message-content/model/use-display-projection.js'
import { UserInputEditor, type ReviseUserInput } from '../../attachments/user-input-editor.js'
import { MessageAttachments } from '../../attachments/message-attachments.js'
import { ConversationMessageAction, ConversationMessageChrome } from '../../../shared/ui/conversation-message-chrome/conversation-message-chrome.js'
import { useCopyFeedback } from '../../../shared/hooks/use-copy-feedback.js'
import type { NarrativeSessionExecution } from '../model/narrative-execution-view.js'
import { useEffect, useLayoutEffect, useRef, useState, type SetStateAction } from 'react'
import { safeLocalStorage } from '../../../shared/browser/safe-local-storage.js'
import { Button, IconButton } from '@loom-studio/ui'
import { ArrowUp, CornerDownRight, Check, Copy, Pencil, RotateCcw } from 'lucide-react'
import { NarrativeExecutionFlow } from './narrative-execution-flow.js'
import { t as translate } from '../../../shared/i18n/index.js'

import styles from './narrative-communication.module.scss'


export function communicationMessageCount(candidate: { execution: NarrativeSessionExecution; discussions: NarrativeSessionExecution[] }): number {
  return candidate.execution.steps.filter(step => step.kind === 'reply').length + candidate.discussions.reduce((count, execution) => count + (execution.input ? 1 : 0) + execution.steps.filter(step => step.kind === 'reply').length, 0)
}

/** Expansion is user-owned; run progress and composer mode never change it. */
export function useCommunicationExpansion(_mode: 'roleplay' | 'discussion', keys: readonly string[], scope?: string) {
  const [expanded, setExpanded] = useState<Record<string, boolean>>({})
  const previousScope = useRef<string | undefined>(undefined)
  const storageKey = (key: string) => `loom:communication-expanded:v1:${JSON.stringify([scope, key])}`
  useLayoutEffect(() => {
    const changedScope = previousScope.current !== scope
    previousScope.current = scope
    setExpanded(previous => {
      const current = changedScope ? {} : previous
      const next = { ...current }
      for (const key of keys) {
        if (next[key] !== undefined || !scope) continue
        const stored = safeLocalStorage.getItem(storageKey(key))
        if (stored === 'true' || stored === 'false') next[key] = stored === 'true'
      }
      return Object.keys(next).length === Object.keys(current).length && Object.keys(next).every(key => next[key] === current[key]) ? current : next
    })
  }, [keys, scope])
  function update(action: SetStateAction<Record<string, boolean>>) {
    setExpanded(current => {
      const next = typeof action === 'function' ? action(current) : action
      if (scope) for (const [key, value] of Object.entries(next)) {
        if (current[key] !== value) safeLocalStorage.setItem(storageKey(key), String(value))
      }
      return next
    })
  }
  return [expanded, update] as const
}

/** Candidate-bound communication stays in the reading flow beneath its prose. */
export function NarrativeCommunication({ rendererHost, agentSessionId, displayProjection, candidate, connecting, round, selected, onReply, onInspect, followWork, onRetryInput, onReviseInput, editRunning, onContinue, activeRunId, actionsDisabled, onSend, draftKey }: {
  rendererHost?: ClientRendererHost
  agentSessionId?: string
  displayProjection?: DisplayProjection
  candidate: { execution: NarrativeSessionExecution; discussions: NarrativeSessionExecution[] }
  connecting?: boolean
  round: number
  selected?: number
  followWork?: boolean
  onInspect?(): void
  onReply?(): void
  onSend?(content: string): Promise<boolean>
  onReturnCurrent?(): void
  onRetryInput?(entryId: string, content: string): Promise<boolean>
  onContinue?(): Promise<boolean>
  onReviseInput?: ReviseUserInput
  editRunning?: boolean
  activeRunId?: string
  actionsDisabled?: boolean
  draftKey?: string
}) {
  return <section className={styles.thread} data-communication-current={!!onReply} aria-label={round ? translate('narrative.communication.roundAria', { round, candidate: selected === undefined ? '' : translate('narrative.communication.candidate', { index: selected + 1 }) }) : translate('narrative.communication.preparationAria')}>
    <div className={styles.messages}>
      {[...(candidate.execution.steps.length ? [candidate.execution] : []), ...candidate.discussions]
        .sort((a, b) => (a.order ?? 0) - (b.order ?? 0))
        .map(execution => execution === candidate.execution ? <div key={execution.id} className={styles.assistant} data-communication-role="assistant">
          <NarrativeExecutionFlow rendererHost={rendererHost} agentSessionId={agentSessionId} displayProjection={displayProjection} execution={execution} reading={false} followWork={followWork} onInspect={onInspect} />
        </div> : <CommunicationExchange rendererHost={rendererHost} agentSessionId={agentSessionId} displayProjection={displayProjection} key={execution.id} execution={execution} connecting={connecting && execution === candidate.discussions.at(-1)} followWork={followWork} onInspect={onInspect}
          disabled={actionsDisabled} onReviseInput={onReviseInput} editRunning={editRunning} onRetryInput={onRetryInput} onContinue={execution.runId === activeRunId ? onContinue : undefined} />)}
      {communicationMessageCount(candidate) === 0 && candidate.execution.steps.length === 0 && <p className={styles.empty}>{translate('narrative.communication.empty')}</p>}
    </div>
    {onSend && <CommunicationInput onSend={onSend} disabled={actionsDisabled} draftKey={draftKey} />}
  </section>
}

function CommunicationInput({ onSend, disabled, draftKey }: { onSend(content: string): Promise<boolean>; disabled?: boolean; draftKey?: string }) {
  const [value, setValue] = useState(() => (draftKey ? safeLocalStorage.getItem(draftKey) ?? '' : ''))
  const [sending, setSending] = useState(false)
  const [error, setError] = useState<string>()
  const pending = useRef(false)
  const draftKeyRef = useRef(draftKey)
  draftKeyRef.current = draftKey
  const valueRef = useRef(value)
  valueRef.current = value
  const pendingPersistRef = useRef<{ key: string; value: string; timer: ReturnType<typeof setTimeout> } | undefined>(undefined)

  function flushPendingPersist() {
    const queued = pendingPersistRef.current
    if (!queued) return
    clearTimeout(queued.timer)
    pendingPersistRef.current = undefined
    if (queued.value) safeLocalStorage.setItem(queued.key, queued.value)
    else safeLocalStorage.removeItem(queued.key)
  }

  function persistDraft(key: string | undefined, next: string, immediate = false) {
    if (!key) return
    const queued = pendingPersistRef.current
    if (queued && queued.key !== key) flushPendingPersist()
    else if (queued) {
      clearTimeout(queued.timer)
      pendingPersistRef.current = undefined
    }
    if (immediate || !next) {
      if (next) safeLocalStorage.setItem(key, next)
      else safeLocalStorage.removeItem(key)
      return
    }
    pendingPersistRef.current = {
      key,
      value: next,
      timer: setTimeout(() => {
        if (pendingPersistRef.current?.key !== key) return
        pendingPersistRef.current = undefined
        safeLocalStorage.setItem(key, next)
      }, 300),
    }
  }

  useEffect(() => {
    const onBeforeUnload = () => { flushPendingPersist() }
    if (typeof window !== 'undefined') window.addEventListener('beforeunload', onBeforeUnload)
    return () => {
      if (typeof window !== 'undefined') window.removeEventListener('beforeunload', onBeforeUnload)
      flushPendingPersist()
    }
  }, [])

  const previousDraftKeyRef = useRef(draftKey)
  useEffect(() => {
    if (previousDraftKeyRef.current === draftKey) return
    flushPendingPersist()
    previousDraftKeyRef.current = draftKey
    const restored = draftKey ? safeLocalStorage.getItem(draftKey) ?? '' : ''
    valueRef.current = restored
    setValue(restored)
  }, [draftKey])

  async function send() {
    const submittedValue = valueRef.current
    const submittedKey = draftKeyRef.current
    if (pending.current || disabled || !submittedValue.trim()) return
    pending.current = true
    setSending(true)
    setError(undefined)
    try {
      if (await onSend(submittedValue.trim())) {
        if (submittedKey) {
          if (pendingPersistRef.current?.key === submittedKey) {
            clearTimeout(pendingPersistRef.current.timer)
            pendingPersistRef.current = undefined
          }
          if (draftKeyRef.current !== submittedKey || valueRef.current === submittedValue) {
            safeLocalStorage.removeItem(submittedKey)
          }
        }
        if (draftKeyRef.current === submittedKey && valueRef.current === submittedValue) {
          valueRef.current = ''
          setValue('')
        }
      }
    } catch (cause) { setError(cause instanceof Error ? cause.message : String(cause)) }
    finally { pending.current = false; setSending(false) }
  }
  return <form className={styles.inlineReply} onSubmit={event => { event.preventDefault(); void send() }}>
    <CornerDownRight aria-hidden="true" />
    <textarea aria-label={translate('narrative.communication.continueAria')} placeholder={translate('narrative.communication.continuePlaceholder')} rows={1} value={value} disabled={sending}
      onChange={event => {
        const next = event.target.value
        valueRef.current = next
        setValue(next)
        persistDraft(draftKeyRef.current, next)
      }} onKeyDown={event => {
        if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) { event.preventDefault(); void send() }
      }} />
    <IconButton type="submit" aria-label={translate('narrative.communication.send')} title={translate('narrative.communication.send')} disabled={disabled || sending || !value.trim()}><ArrowUp aria-hidden="true" /></IconButton>
    {error && <p role="alert">{error}</p>}
  </form>
}

function CommunicationExchange({ rendererHost, agentSessionId, displayProjection, execution, connecting, followWork, onInspect, onRetryInput, onReviseInput, editRunning, onContinue, disabled }: {
  rendererHost?: ClientRendererHost
  agentSessionId?: string
  displayProjection?: DisplayProjection; execution: NarrativeSessionExecution
  onReviseInput?: ReviseUserInput
  editRunning?: boolean
  followWork?: boolean
  onInspect?(): void
  onRetryInput?(entryId: string, content: string): Promise<boolean>
  onContinue?(): Promise<boolean>
  disabled?: boolean
  connecting?: boolean
}) {
  const [draft, setDraft] = useState<{ content: string; width: number }>()
  const [busy, setBusy] = useState(false)
  const pending = useRef(false)
  const copy = useCopyFeedback()
  const [error, setError] = useState<string>()
  const editButton = useRef<HTMLButtonElement>(null)
  const bubble = useRef<HTMLParagraphElement>(null)
  const restoreFocus = useRef(false)
  useLayoutEffect(() => {
    if (draft === undefined && restoreFocus.current) { restoreFocus.current = false; editButton.current?.focus() }
  }, [draft])
  const canEdit = !!(execution.inputEntryId && execution.retryable && (onReviseInput || onRetryInput))
    && (!!onReviseInput || execution.state !== 'running' && !disabled)
  const cancel = () => { restoreFocus.current = true; setDraft(undefined); setError(undefined) }
  const retry = async (content: string, continuing = false) => {
    if (pending.current || disabled) return
    pending.current = true
    setBusy(true)
    setError(undefined)
    try {
      const accepted = continuing ? await onContinue?.() : await onRetryInput?.(execution.inputEntryId!, content)
      if (accepted) cancel()
    } catch (failure) { setError(failure instanceof Error ? failure.message : String(failure)) }
    finally { pending.current = false; setBusy(false) }
  }
  return <div className={styles.exchange}>
    {(execution.input || execution.inputAttachments?.length) && <div className={styles.user} data-communication-role="user" style={draft ? { width: onReviseInput ? '100%' : draft.width } : undefined}>
      <span className={styles.speaker}>{translate('narrative.communication.you')}{execution.interjectionStatus === 'discarded' ? ` · ${translate('misc.sessions.status.discarded')}` : execution.interjectionStatus === 'pending' ? ` · ${translate('misc.sessions.status.pending')}` : ''}</span>
      {draft !== undefined && onReviseInput ? <UserInputEditor entryId={execution.inputEntryId!} content={execution.input ?? ''} attachments={execution.inputAttachments}
        pending={execution.interjectionStatus === 'pending'} blocked={!execution.retryable || execution.interjectionStatus !== 'pending' && editRunning} onSave={onReviseInput} onClose={cancel} /> : draft === undefined ? <p ref={bubble} className={styles.bubble}>{execution.input}</p> : <form className={styles.editor} onSubmit={event => {
        event.preventDefault()
        if (draft.content.trim() && draft.content !== execution.input) void retry(draft.content)
      }}>
        <textarea aria-label={translate('narrative.communication.editInputAria')} autoFocus value={draft.content} disabled={busy} onChange={event => setDraft({ ...draft, content: event.target.value })} onKeyDown={event => {
          if (event.key === 'Escape' && !busy) { event.preventDefault(); cancel() }
        }} />
        <div className={styles.actions}><Button size="small" disabled={busy} onClick={cancel}>{translate('narrative.communication.cancel')}</Button>
          <Button size="small" type="submit" disabled={busy || disabled || !draft.content.trim() || draft.content === execution.input}>{translate('narrative.communication.saveAndRetry')}</Button></div>
      </form>}
      {draft === undefined && <MessageAttachments align="end" attachments={execution.inputAttachments} />}
      {draft === undefined && <ConversationMessageChrome actions={<>
        <ConversationMessageAction label={translate(copy.feedback?.status === 'copied' ? 'narrative.communication.copied' : copy.feedback?.status === 'failed' ? 'narrative.communication.copyFailedRetry' : 'narrative.communication.copyInput')} onClick={() => { void copy.copy(execution.input!) }}>
          {copy.feedback?.status === 'copied' ? <Check /> : <Copy />}
        </ConversationMessageAction>
        {canEdit && <button ref={editButton} className={styles.messageAction} type="button" aria-label={translate('narrative.communication.editInputAria')} title={translate('narrative.communication.editAndRetry')} disabled={busy} onClick={() => {
          onInspect?.()
          setDraft({ content: execution.input ?? '', width: bubble.current!.getBoundingClientRect().width })
        }}><Pencil /></button>}
      </>} />}
    </div>}
    <div className={styles.assistant} data-communication-role="assistant"><NarrativeExecutionFlow rendererHost={rendererHost} agentSessionId={agentSessionId} displayProjection={displayProjection} execution={execution} connecting={connecting} reading={false} followWork={followWork} onInspect={onInspect} actions={<>
      {execution.resumable && onContinue && <Button size="small" disabled={busy || disabled} onClick={() => { void retry('', true) }}>{translate('narrative.communication.continue')}</Button>}
      {canEdit && execution.state !== 'running' && !connecting && execution.interjectionStatus !== 'pending' && onRetryInput && <ConversationMessageAction label={translate('narrative.communication.retry')} disabled={busy || disabled} onClick={() => { void retry(execution.input!) }}><RotateCcw /></ConversationMessageAction>}
    </>} /></div>
    {error && <p role="alert">{error}</p>}
  </div>
}
