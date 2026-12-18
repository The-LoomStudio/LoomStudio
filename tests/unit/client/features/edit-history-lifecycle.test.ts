import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useEditHistory } from '../../../../apps/studio-client/src/features/edit-history/model/use-edit-history.js'
import type { EditHistoryState, HistoryEntry } from '../../../../apps/studio-client/src/features/edit-history/model/history-model.js'

const hooks = vi.hoisted(() => ({ state: undefined as EditHistoryState | undefined }))
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: () => EditHistoryState) => {
    hooks.state = initial()
    return [hooks.state, (next: EditHistoryState) => { hooks.state = next }]
  },
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
}))
beforeEach(() => { hooks.state = undefined })

function makeEntry(
  id: string,
  label: string,
  documentId: string,
  overrides: Partial<Pick<HistoryEntry, 'undo' | 'redo'>> = {},
): HistoryEntry {
  return {
    id,
    label,
    anchor: { documentId },
    undo: overrides.undo ?? vi.fn(async () => {}),
    redo: overrides.redo ?? vi.fn(async () => {}),
  }
}

describe('edit history completion identity', () => {
  it('moves only the requested undo entry when another edit is recorded in flight', async () => {
    const pending = Promise.withResolvers<void>()
    const undoA = vi.fn(() => pending.promise)
    const a = makeEntry('edit-a', 'A', 'a', { undo: undoA })
    const b = makeEntry('edit-b', 'B', 'b')
    const history = useEditHistory()
    history.record(a)
    const undo = history.undo()
    history.record(b)
    pending.resolve()
    expect(await undo).toEqual(a)
    expect(hooks.state).toEqual({
      undoStack: [b], redoStack: [a],
    })
    expect(undoA).toHaveBeenCalledTimes(1)
  })

  it('records the committed redo without consuming a newer edit', async () => {
    const pending = Promise.withResolvers<void>()
    const redoA = vi.fn(() => pending.promise)
    const a = makeEntry('edit-a', 'A', 'a', { redo: redoA })
    const b = makeEntry('edit-b', 'B', 'b')
    const history = useEditHistory()
    history.record(a)
    await history.undo()
    const redo = history.redo()
    history.record(b)
    pending.resolve()
    await redo
    expect(hooks.state).toEqual({
      undoStack: [b, a], redoStack: [],
    })
    expect(redoA).toHaveBeenCalledTimes(1)
  })

  it('does not issue another history operation while one is pending', async () => {
    const pending = Promise.withResolvers<void>()
    const undoA = vi.fn(() => pending.promise)
    const a = makeEntry('edit-a', 'A', 'a', { undo: undoA })
    const history = useEditHistory()
    history.record(a)
    const undo = history.undo()
    expect(await history.undo()).toBeUndefined()
    expect(await history.redo()).toBeUndefined()
    expect(undoA).toHaveBeenCalledTimes(1)
    pending.resolve()
    await undo
  })

  it('does not repopulate cleared history or return a stale navigation anchor', async () => {
    const pending = Promise.withResolvers<void>()
    const a = makeEntry('edit-a', 'A', 'a', { undo: () => pending.promise })
    const b = makeEntry('edit-b', 'B', 'b')
    const history = useEditHistory()
    history.record(a)
    const undo = history.undo()
    history.clear()
    history.record(b)
    pending.resolve()
    expect(await undo).toBeUndefined()
    expect(hooks.state).toEqual({ undoStack: [b], redoStack: [] })
  })

  it('preserves history on failure and releases the submission lock', async () => {
    const failure = new Error('Undo failed')
    const undoA = vi.fn().mockRejectedValueOnce(failure).mockResolvedValueOnce(undefined)
    const a = makeEntry('edit-a', 'A', 'a', { undo: undoA })
    const history = useEditHistory()
    history.record(a)
    await expect(history.undo()).rejects.toBe(failure)
    expect(hooks.state).toEqual({ undoStack: [a], redoStack: [] })
    await history.undo()
    expect(undoA).toHaveBeenCalledTimes(2)
    expect(hooks.state?.redoStack).toEqual([a])
  })
})
