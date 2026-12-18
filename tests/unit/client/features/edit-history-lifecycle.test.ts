import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useEditHistory } from '../../../../apps/studio-client/src/features/edit-history/model/use-edit-history.js'
import type { EditHistoryState, HistoryEntry } from '../../../../apps/studio-client/src/features/edit-history/model/history-model.js'

const hooks = vi.hoisted(() => ({
  state: undefined as EditHistoryState | undefined,
  onCommit: undefined as ((operations: Array<{ entityType: string; entityId: string; scope?: { store: string; entityType: string; entityId: string; cardId?: string } }>, meta?: { changesetId?: string }) => void) | undefined,
}))
vi.mock('../../../../apps/studio-client/src/shared/api/data-commit-events.js', () => ({
  subscribeDataCommits: (
    onCommit: NonNullable<typeof hooks.onCommit>,
    _onConnected: () => void,
  ) => {
    hooks.onCommit = onCommit
    return () => { hooks.onCommit = undefined }
  },
}))
vi.mock('react', async importOriginal => ({
  ...await importOriginal<typeof import('react')>(),
  useState: (initial: () => EditHistoryState) => {
    hooks.state = initial()
    return [hooks.state, (next: EditHistoryState) => { hooks.state = next }]
  },
  useRef: (current: unknown) => ({ current }),
  useCallback: (callback: unknown) => callback,
  useEffect: (effect: () => void | (() => void)) => { effect() },
}))
beforeEach(() => { hooks.state = undefined; hooks.onCommit = undefined })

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

  it('invalidates only entries for externally mutated documents and survives SSE racing ahead of record()', () => {
    vi.useFakeTimers()
    try {
      const a1 = makeEntry('chg-self-a1', 'A1', 'doc-a')
      const a2 = makeEntry('chg-self-a2', 'A2', 'doc-a')
      const b = makeEntry('chg-self-b', 'B', 'doc-b')
      const history = useEditHistory()
      history.record(a1)
      history.record(b)

      // Self-recorded commit arriving after record() must not invalidate
      hooks.onCommit?.([{ entityType: 'prompt-resource', entityId: 'doc-a' }], { changesetId: 'chg-self-a1' })
      vi.advanceTimersByTime(200)
      expect(hooks.state?.undoStack).toEqual([a1, b])

      // Local edit SSE racing ahead of mutation response -> record(a2) arrives before 150ms grace expires
      hooks.onCommit?.([{ entityType: 'prompt-resource', entityId: 'doc-a' }], { changesetId: 'chg-self-a2' })
      vi.advanceTimersByTime(20)
      history.record(a2)
      vi.advanceTimersByTime(200)
      expect(hooks.state?.undoStack).toEqual([a1, b, a2])

      // External (e.g. Agent) mutation on doc-a invalidates doc-a entries only after grace window
      hooks.onCommit?.([{ entityType: 'prompt-resource', entityId: 'doc-a' }], { changesetId: 'chg-agent-1' })
      vi.advanceTimersByTime(200)
      expect(hooks.state?.undoStack).toEqual([b])

      // Multi-commit entry (e.g. cross-resource move) registers all changesetIds so earlier step SSE won't self-invalidate
      const moveEntry: HistoryEntry = {
        ...makeEntry('chg-move-del', 'Move', 'doc-b'),
        changesetIds: ['chg-move-create', 'chg-move-del'],
      }
      hooks.onCommit?.([{ entityType: 'prompt-resource', entityId: 'doc-b' }], { changesetId: 'chg-move-create' })
      vi.advanceTimersByTime(20)
      history.record(moveEntry)
      hooks.onCommit?.([{ entityType: 'prompt-resource', entityId: 'doc-a' }], { changesetId: 'chg-move-del' })
      vi.advanceTimersByTime(200)
      expect(hooks.state?.undoStack).toEqual([b, moveEntry])
    } finally {
      vi.useRealTimers()
    }
  })
})
