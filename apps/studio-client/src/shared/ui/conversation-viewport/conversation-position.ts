import { useLayoutEffect, useRef, type RefObject } from 'react'
import type { Virtualizer } from '@tanstack/react-virtual'

type PositionScope = { view: 'timeline' | 'session'; scope: string }
export type ConversationPositionScope = PositionScope & { anchorId?: string }
export type ConversationPosition = {
  scope: string
  itemId: string
  itemOffset: number
  scrollOffset: number
  following: boolean
  anchorId?: string
}

const STORAGE_KEY = 'loom:conversation-position:v1'
const MAX_STORED_SCOPES = 50

const memoryStore = new Map<string, ConversationPosition>()
let hydrated = false

function makeStoreKey(key: PositionScope): string {
  return `${key.view}:${key.scope}`
}

function isValidPosition(value: unknown, expectedScope?: string): value is ConversationPosition {
  if (!value || typeof value !== 'object') return false
  const candidate = value as Partial<ConversationPosition>
  if (typeof candidate.scope !== 'string') return false
  if (expectedScope !== undefined && candidate.scope !== expectedScope) return false
  if (typeof candidate.itemId !== 'string') return false
  if (typeof candidate.itemOffset !== 'number' || !Number.isFinite(candidate.itemOffset)) return false
  if (typeof candidate.scrollOffset !== 'number' || !Number.isFinite(candidate.scrollOffset) || candidate.scrollOffset < 0) return false
  if (typeof candidate.following !== 'boolean') return false
  if (candidate.anchorId !== undefined && typeof candidate.anchorId !== 'string') return false
  return true
}

function hydrateStore(): void {
  if (hydrated || typeof window === 'undefined') return
  hydrated = true
  try {
    const raw = window.sessionStorage.getItem(STORAGE_KEY)
    if (!raw) return
    const parsed = JSON.parse(raw) as unknown
    if (!Array.isArray(parsed)) return
    for (const entry of parsed) {
      if (!Array.isArray(entry) || entry.length !== 2) continue
      const [key, value] = entry
      if (typeof key === 'string' && isValidPosition(value)) {
        memoryStore.set(key, value)
      }
    }
    trimStore()
  } catch {
    // Ignore storage read failures (e.g. private browsing or corrupt data).
  }
}

function trimStore(): void {
  while (memoryStore.size > MAX_STORED_SCOPES) {
    const oldest = memoryStore.keys().next().value
    if (oldest === undefined) break
    memoryStore.delete(oldest)
  }
}

function writeMemoryPosition(key: PositionScope, value: ConversationPosition): void {
  hydrateStore()
  const storeKey = makeStoreKey(key)
  memoryStore.delete(storeKey)
  memoryStore.set(storeKey, value)
  trimStore()
}

function persistStore(): void {
  if (typeof window === 'undefined') return
  try {
    window.sessionStorage.setItem(STORAGE_KEY, JSON.stringify(Array.from(memoryStore.entries())))
  } catch {
    // Ignore storage quota or security errors; memory store remains authoritative.
  }
}

/** Per-scope reading position stored in memory and mirrored to sessionStorage. */
export function readConversationPosition(key: PositionScope | undefined): ConversationPosition | undefined {
  if (!key || typeof window === 'undefined') return
  hydrateStore()
  const storeKey = makeStoreKey(key)
  const value = memoryStore.get(storeKey)
  if (!isValidPosition(value, key.scope)) return
  // Refresh LRU order on read.
  memoryStore.delete(storeKey)
  memoryStore.set(storeKey, value)
  return value
}

export function useConversationPosition(input: {
  key?: ConversationPositionScope
  initial?: ConversationPosition
  active: boolean
  scrollRef: RefObject<HTMLDivElement | null>
  virtualizer: Virtualizer<HTMLDivElement, Element>
  items: readonly { id: string }[]
  followingRef: RefObject<boolean>
  interruptionRef: RefObject<number>
}) {
  const pending = useRef(input.initial?.following === false ? input.initial : undefined)
  const requestedAt = useRef(input.interruptionRef.current)
  const latest = useRef(input)
  latest.current = input
  useLayoutEffect(() => {
    pending.current = input.initial?.following === false ? input.initial : undefined
    requestedAt.current = input.interruptionRef.current
  }, [input.initial])

  // Wait for the target row's real measurement, including an asynchronously
  // sized HTML document, rather than treating the virtual estimate as final.
  useLayoutEffect(() => {
    const position = pending.current
    const element = input.scrollRef.current
    if (!position || !element || !input.active) return
    if (input.followingRef.current || input.interruptionRef.current !== requestedAt.current) { pending.current = undefined; return }
    const index = input.items.findIndex(item => item.id === position.itemId)
    if (index < 0) return
    const row = input.virtualizer.getVirtualItems().find(item => item.index === index)
    if (!row || !input.virtualizer.itemSizeCache.has(position.itemId)) {
      input.virtualizer.scrollToIndex(index, { align: 'start' })
      return
    }
    const offset = Math.max(0, row.start + position.itemOffset)
    if (position.itemOffset >= row.size || offset > element.scrollHeight - element.clientHeight + 1) return
    element.scrollTop = offset
    pending.current = undefined
  })

  useLayoutEffect(() => {
    const boundKey = input.key
    const element = input.scrollRef.current
    if (!boundKey || !input.active || !element) return
    let timer: ReturnType<typeof setTimeout> | undefined
    let dirty = false
    let savedFollowing: boolean | undefined

    const captureToMemory = (): boolean => {
      const current = latest.current
      if (!current.key || current.key.view !== boundKey.view || current.key.scope !== boundKey.scope) return false
      if (pending.current || !current.items.length) return false
      const top = element.scrollTop
      const rows = current.virtualizer.getVirtualItems()
      const row = rows.find(item => item.start <= top && item.end > top) ?? rows[0]
      if (!row || !current.items[row.index]) return false
      const value: ConversationPosition = {
        scope: boundKey.scope,
        itemId: current.items[row.index].id,
        itemOffset: top - row.start,
        scrollOffset: top,
        following: current.followingRef.current && element.scrollHeight - element.clientHeight - top <= 48,
        ...(current.key.anchorId ? { anchorId: current.key.anchorId } : {}),
      }
      writeMemoryPosition(boundKey, value)
      savedFollowing = current.followingRef.current
      dirty = true
      return true
    }

    const flushPersist = () => {
      if (timer) {
        clearTimeout(timer)
        timer = undefined
      }
      captureToMemory()
      if (dirty) {
        persistStore()
        dirty = false
      }
    }

    const schedule = () => {
      const prevFollowing = savedFollowing
      if (!captureToMemory()) return
      // Persist entering/leaving reading mode immediately; a refresh can start
      // before the debounced storage write has run.
      if (latest.current.followingRef.current !== prevFollowing) {
        if (timer) {
          clearTimeout(timer)
          timer = undefined
        }
        persistStore()
        dirty = false
        return
      }
      if (timer) clearTimeout(timer)
      timer = setTimeout(() => {
        timer = undefined
        if (dirty) {
          persistStore()
          dirty = false
        }
      }, 120)
    }

    // A real interaction cancels deferred restoration. Native scroll without
    // input events is handled by the main follow controller, not re-locked here.
    const cancelRestore = () => { pending.current = undefined }
    element.addEventListener('scroll', schedule, { passive: true })
    element.addEventListener('wheel', cancelRestore, { passive: true })
    element.addEventListener('touchstart', cancelRestore, { passive: true })
    element.addEventListener('pointerdown', cancelRestore)
    element.addEventListener('keydown', cancelRestore)
    window.addEventListener('beforeunload', flushPersist)
    window.addEventListener('pagehide', flushPersist)
    return () => {
      flushPersist()
      element.removeEventListener('scroll', schedule)
      element.removeEventListener('wheel', cancelRestore)
      element.removeEventListener('touchstart', cancelRestore)
      element.removeEventListener('pointerdown', cancelRestore)
      element.removeEventListener('keydown', cancelRestore)
      window.removeEventListener('beforeunload', flushPersist)
      window.removeEventListener('pagehide', flushPersist)
    }
  }, [input.key?.view, input.key?.scope, input.active, input.scrollRef])
}
