import { useCallback, useRef, useState } from 'react'
import {
  completeRedo,
  completeUndo,
  createEditHistoryState,
  readRedoEntry,
  readUndoEntry,
  recordEdit,
  type HistoryEntry,
} from './history-model.js'

export function useEditHistory() {
  const [state, setState] = useState(createEditHistoryState)
  const stateRef = useRef(state)
  const pendingRef = useRef(false)
  const generationRef = useRef(0)

  const updateState = useCallback((next: typeof state) => {
    stateRef.current = next
    setState(next)
  }, [])

  const record = useCallback((entry: HistoryEntry) => {
    updateState(recordEdit(stateRef.current, entry))
  }, [updateState])

  const clear = useCallback(() => {
    generationRef.current += 1
    updateState(createEditHistoryState())
  }, [updateState])

  const undo = useCallback(async (): Promise<HistoryEntry | undefined> => {
    if (pendingRef.current) return undefined
    const entry = readUndoEntry(stateRef.current)
    if (!entry) return undefined
    const generation = generationRef.current
    pendingRef.current = true
    try {
      await entry.undo()
      if (generation !== generationRef.current) return undefined
      updateState(completeUndo(stateRef.current, entry))
      return entry
    } finally {
      pendingRef.current = false
    }
  }, [updateState])

  const redo = useCallback(async (): Promise<HistoryEntry | undefined> => {
    if (pendingRef.current) return undefined
    const entry = readRedoEntry(stateRef.current)
    if (!entry) return undefined
    const generation = generationRef.current
    pendingRef.current = true
    try {
      await entry.redo()
      if (generation !== generationRef.current) return undefined
      updateState(completeRedo(stateRef.current, entry))
      return entry
    } finally {
      pendingRef.current = false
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
