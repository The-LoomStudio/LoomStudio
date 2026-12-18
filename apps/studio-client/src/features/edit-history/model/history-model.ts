type EditOperationAnchor = {
  documentId: string
  subjectId?: string
}

export type HistoryEntry = {
  id: string
  changesetIds?: string[]
  label: string
  anchor?: EditOperationAnchor
  undo(): Promise<void>
  redo(): Promise<void>
}

export type EditHistoryState = {
  undoStack: HistoryEntry[]
  redoStack: HistoryEntry[]
}

export const MAX_EDIT_HISTORY_DEPTH = 50

export function createEditHistoryState(): EditHistoryState {
  return { undoStack: [], redoStack: [] }
}

export function recordEdit(state: EditHistoryState, entry: HistoryEntry): EditHistoryState {
  const nextUndo = [...state.undoStack, entry]
  return {
    undoStack: nextUndo.length > MAX_EDIT_HISTORY_DEPTH
      ? nextUndo.slice(nextUndo.length - MAX_EDIT_HISTORY_DEPTH)
      : nextUndo,
    redoStack: [],
  }
}

export function readUndoEntry(state: EditHistoryState): HistoryEntry | undefined {
  return state.undoStack.at(-1)
}

export function readRedoEntry(state: EditHistoryState): HistoryEntry | undefined {
  return state.redoStack.at(-1)
}

export function completeUndo(state: EditHistoryState, entry: HistoryEntry): EditHistoryState {
  return {
    undoStack: state.undoStack.filter(item => item.id !== entry.id),
    redoStack: [...state.redoStack, entry],
  }
}

export function completeRedo(state: EditHistoryState, entry: HistoryEntry): EditHistoryState {
  return {
    undoStack: [...state.undoStack, entry],
    redoStack: state.redoStack.filter(item => item.id !== entry.id),
  }
}

export function invalidateEditHistoryForDocuments(
  state: EditHistoryState,
  documentIds: ReadonlySet<string>,
): EditHistoryState {
  if (documentIds.size === 0 || (state.undoStack.length === 0 && state.redoStack.length === 0)) {
    return state
  }
  const undoStack = state.undoStack.filter(item => !item.anchor?.documentId || !documentIds.has(item.anchor.documentId))
  const redoStack = state.redoStack.filter(item => !item.anchor?.documentId || !documentIds.has(item.anchor.documentId))
  if (undoStack.length === state.undoStack.length && redoStack.length === state.redoStack.length) {
    return state
  }
  return { undoStack, redoStack }
}
