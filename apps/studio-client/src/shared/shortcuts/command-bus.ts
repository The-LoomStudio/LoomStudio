import { useEffect, useRef } from 'react'
import { useKeymapStore } from './keymap-store.js'
import type { CommandId, ShortcutScope } from './types.js'

/**
 * Command handlers return `false` to explicitly decline handling and let the event fall through.
 * Returning `true` or `void` marks the command as handled (preventing default browser action).
 */
export type CommandHandler = (event: KeyboardEvent) => boolean | void

type HandlerEntry = {
  id: symbol
  handler: CommandHandler
  priority: number
}

const handlerRegistry = new Map<CommandId, HandlerEntry[]>()

export function registerCommandHandler(
  commandId: CommandId,
  handler: CommandHandler,
  priority = 0,
): () => void {
  const id = Symbol(commandId)
  const list = handlerRegistry.get(commandId) ?? []
  list.push({ id, handler, priority })
  handlerRegistry.set(commandId, list)
  return () => {
    const current = handlerRegistry.get(commandId)
    if (!current) return
    const next = current.filter(entry => entry.id !== id)
    if (next.length === 0) handlerRegistry.delete(commandId)
    else handlerRegistry.set(commandId, next)
  }
}

export function hasRegisteredHandler(commandId: CommandId): boolean {
  const list = handlerRegistry.get(commandId)
  return Boolean(list && list.length > 0)
}

export function dispatchCommand(commandId: CommandId, event: KeyboardEvent): boolean {
  const list = handlerRegistry.get(commandId)
  if (!list || list.length === 0) return false
  // Higher priority first; for equal priority, most recently registered (LIFO) runs first.
  const ranked = list
    .map((entry, index) => ({ entry, index }))
    .sort((a, b) => (b.entry.priority - a.entry.priority) || (b.index - a.index))

  for (const { entry } of ranked) {
    const result = entry.handler(event)
    if (result !== false) {
      return true
    }
  }
  return false
}

export function useCommandHandler(
  commandId: CommandId,
  handler: CommandHandler,
  options?: { enabled?: boolean; priority?: number },
): void {
  const enabled = options?.enabled ?? true
  const priority = options?.priority ?? 0
  const handlerRef = useRef(handler)
  handlerRef.current = handler

  useEffect(() => {
    if (!enabled) return
    return registerCommandHandler(commandId, event => handlerRef.current(event), priority)
  }, [commandId, enabled, priority])
}

export function useShortcutScope(scope: ShortcutScope, active = true): void {
  useEffect(() => {
    if (!active) return
    const store = useKeymapStore.getState()
    store.pushScope(scope)
    return () => {
      useKeymapStore.getState().popScope(scope)
    }
  }, [scope, active])
}
