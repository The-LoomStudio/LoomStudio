import {
  completeRedo,
  completeUndo,
  createEditHistoryState,
  MAX_EDIT_HISTORY_DEPTH,
  readRedoEntry,
  readUndoEntry,
  recordEdit,
  type HistoryEntry,
} from '../../../../apps/studio-client/src/features/edit-history/model/history-model.js'
import { describe, expect, it } from 'vitest'

function entry(id: string, label: string, anchor?: HistoryEntry['anchor']): HistoryEntry {
  return { id, label, anchor, undo: async () => {}, redo: async () => {} }
}

describe('edit history model', () => {
  it('moves entries between undo and redo stacks', () => {
    const updateEntry = entry('edit-1', 'Update Card', { documentId: 'card-1' })
    const recorded = recordEdit(createEditHistoryState(), updateEntry)
    const undone = completeUndo(recorded, readUndoEntry(recorded)!)
    const redone = completeRedo(undone, readRedoEntry(undone)!)

    expect(readUndoEntry(recorded)?.id).toBe('edit-1')
    expect(readRedoEntry(undone)).toMatchObject({
      id: 'edit-1',
      label: 'Update Card',
      anchor: { documentId: 'card-1' },
    })
    expect(readUndoEntry(redone)?.id).toBe('edit-1')
    expect(redone.redoStack).toEqual([])
  })

  it('clears redo when a new edit is recorded after undo and bounds depth', () => {
    const first = recordEdit(createEditHistoryState(), entry('edit-1', 'First'))
    const undone = completeUndo(first, readUndoEntry(first)!)
    let state = recordEdit(undone, entry('edit-2', 'Second'))

    expect(state.undoStack.map(item => item.id)).toEqual(['edit-2'])
    expect(state.redoStack).toEqual([])

    for (let i = 3; i <= MAX_EDIT_HISTORY_DEPTH + 10; i++) {
      state = recordEdit(state, entry(`edit-${i}`, `Edit ${i}`))
    }
    expect(state.undoStack).toHaveLength(MAX_EDIT_HISTORY_DEPTH)
    expect(state.undoStack.at(-1)?.id).toBe(`edit-${MAX_EDIT_HISTORY_DEPTH + 10}`)
  })

  it('treats sorting as a first-class reversible entry', () => {
    const sortEntry = entry('edit-sort', 'Reorder Entries', { documentId: 'setting-1', subjectId: 'entry-b' })
    const sorted = recordEdit(createEditHistoryState(), sortEntry)
    const undone = completeUndo(sorted, readUndoEntry(sorted)!)

    expect(readRedoEntry(undone)).toEqual(sortEntry)
  })
})
