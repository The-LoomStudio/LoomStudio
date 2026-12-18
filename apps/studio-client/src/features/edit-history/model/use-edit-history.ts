import { useCallback, useEffect, useRef, useState } from 'react'
import { subscribeDataCommits } from '../../../shared/api/data-commit-events.js'
import {
  completeRedo,
  completeUndo,
  createEditHistoryState,
  invalidateEditHistoryForDocuments,
  readRedoEntry,
  readUndoEntry,
  recordEdit,
  type HistoryEntry,
} from './history-model.js'

const SELF_REPLAY_GRACE_MS = 1000
const EXTERNAL_INVALIDATE_DELAY_MS = 150

export function useEditHistory() {
  const [state, setState] = useState(createEditHistoryState)
  const stateRef = useRef(state)
  const pendingRef = useRef(false)
  const pendingDocumentIdRef = useRef<string | undefined>(undefined)
  const generationRef = useRef(0)
  const knownChangesetIdsRef = useRef(new Set<string>())
  const recentReplayGuardRef = useRef(new Map<string, number>())
  const pendingInvalidationTimersRef = useRef(new Set<ReturnType<typeof setTimeout>>())

  const clearPendingInvalidations = useCallback(() => {
    for (const timer of pendingInvalidationTimersRef.current) clearTimeout(timer)
    pendingInvalidationTimersRef.current.clear()
  }, [])

  const updateState = useCallback((next: typeof state) => {
    stateRef.current = next
    setState(next)
  }, [])

  const record = useCallback((entry: HistoryEntry) => {
    const ids = entry.changesetIds ? [entry.id, ...entry.changesetIds] : [entry.id]
    for (const id of ids) {
      knownChangesetIdsRef.current.add(id)
    }
    while (knownChangesetIdsRef.current.size > 200) {
      const oldest = knownChangesetIdsRef.current.values().next().value
      if (!oldest) break
      knownChangesetIdsRef.current.delete(oldest)
    }
    updateState(recordEdit(stateRef.current, entry))
  }, [updateState])

  const clear = useCallback(() => {
    generationRef.current += 1
    clearPendingInvalidations()
    knownChangesetIdsRef.current.clear()
    recentReplayGuardRef.current.clear()
    updateState(createEditHistoryState())
  }, [clearPendingInvalidations, updateState])

  useEffect(() => {
    const unsubscribe = subscribeDataCommits((operations, meta) => {
      if (meta?.changesetId && knownChangesetIdsRef.current.has(meta.changesetId)) return
      const now = Date.now()
      const affected = new Set<string>()
      for (const op of operations) {
        for (const candidate of [op.entityId, op.scope?.entityId, op.scope?.cardId]) {
          if (!candidate) continue
          if (pendingRef.current && pendingDocumentIdRef.current === candidate) continue
          const guardUntil = recentReplayGuardRef.current.get(candidate)
          if (guardUntil !== undefined && now <= guardUntil) continue
          affected.add(candidate)
        }
      }
      if (affected.size === 0) return

      const generation = generationRef.current
      const changesetId = meta?.changesetId
      const timer = setTimeout(() => {
        pendingInvalidationTimersRef.current.delete(timer)
        if (generation !== generationRef.current) return
        if (changesetId && knownChangesetIdsRef.current.has(changesetId)) return
        const checkNow = Date.now()
        const remaining = new Set<string>()
        for (const docId of affected) {
          if (pendingRef.current && pendingDocumentIdRef.current === docId) continue
          const guardUntil = recentReplayGuardRef.current.get(docId)
          if (guardUntil !== undefined && checkNow <= guardUntil) continue
          remaining.add(docId)
        }
        if (remaining.size === 0) return
        const next = invalidateEditHistoryForDocuments(stateRef.current, remaining)
        if (next !== stateRef.current) {
          updateState(next)
        }
      }, EXTERNAL_INVALIDATE_DELAY_MS)
      pendingInvalidationTimersRef.current.add(timer)
    }, () => {})
    return () => {
      unsubscribe()
      clearPendingInvalidations()
    }
  }, [clearPendingInvalidations, updateState])

  const undo = useCallback(async (): Promise<HistoryEntry | undefined> => {
    if (pendingRef.current) return undefined
    const entry = readUndoEntry(stateRef.current)
    if (!entry) return undefined
    const generation = generationRef.current
    const docId = entry.anchor?.documentId
    pendingRef.current = true
    pendingDocumentIdRef.current = docId
    try {
      await entry.undo()
      if (docId) recentReplayGuardRef.current.set(docId, Date.now() + SELF_REPLAY_GRACE_MS)
      if (generation !== generationRef.current) return undefined
      updateState(completeUndo(stateRef.current, entry))
      return entry
    } finally {
      pendingRef.current = false
      pendingDocumentIdRef.current = undefined
    }
  }, [updateState])

  const redo = useCallback(async (): Promise<HistoryEntry | undefined> => {
    if (pendingRef.current) return undefined
    const entry = readRedoEntry(stateRef.current)
    if (!entry) return undefined
    const generation = generationRef.current
    const docId = entry.anchor?.documentId
    pendingRef.current = true
    pendingDocumentIdRef.current = docId
    try {
      await entry.redo()
      if (docId) recentReplayGuardRef.current.set(docId, Date.now() + SELF_REPLAY_GRACE_MS)
      if (generation !== generationRef.current) return undefined
      updateState(completeRedo(stateRef.current, entry))
      return entry
    } finally {
      pendingRef.current = false
      pendingDocumentIdRef.current = undefined
    }
  }, [updateState])

  return {
    canUndo: state.undoStack.length > 0,
    canRedo: state.redoStack.length > 0,
    clear,
    record,
    undo,
    redo,
  }
}
