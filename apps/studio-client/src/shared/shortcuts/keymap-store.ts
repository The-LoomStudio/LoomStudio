import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { isRecord } from '@loom-studio/shared'
import { safeLocalStorage } from '../browser/safe-local-storage.js'
import {
  areBindingsEqual,
  getAllCommandDefinitions,
  getCommandDefinition,
  normalizeBinding,
  scopesCanConflict,
} from './command-registry.js'
import type { CommandId, ConflictInfo, KeyBinding, ShortcutScope } from './types.js'

const STORAGE_KEY = 'loom-studio-shortcuts'
const STORAGE_VERSION = 1

export { areBindingsEqual, normalizeBinding, scopesCanConflict }

export type KeymapOverrides = Partial<Record<CommandId, KeyBinding | null>>

type KeymapStore = {
  overrides: KeymapOverrides
  recording: boolean
  scopeCounts: Partial<Record<ShortcutScope, number>>
  setRecording(recording: boolean): void
  pushScope(scope: ShortcutScope): void
  popScope(scope: ShortcutScope): void
  setBinding(commandId: CommandId, binding: KeyBinding): void
  replaceBinding(commandId: CommandId, binding: KeyBinding, conflictingIds: readonly CommandId[]): void
  clearBinding(commandId: CommandId): void
  resetCommand(commandId: CommandId): void
  resetAll(): void
}

export function resolveBinding(commandId: CommandId, overrides: KeymapOverrides): KeyBinding | null {
  if (Object.prototype.hasOwnProperty.call(overrides, commandId)) {
    return overrides[commandId] ?? null
  }
  return getCommandDefinition(commandId)?.defaultBinding ?? null
}

export function isCommandCustomized(commandId: CommandId, overrides: KeymapOverrides): boolean {
  if (!Object.prototype.hasOwnProperty.call(overrides, commandId)) return false
  const def = getCommandDefinition(commandId)
  if (!def) return true
  return !areBindingsEqual(overrides[commandId] ?? null, def.defaultBinding)
}

export function findConflicts(
  binding: KeyBinding,
  targetCommandId: CommandId,
  overrides: KeymapOverrides,
): ConflictInfo[] {
  const targetDef = getCommandDefinition(targetCommandId)
  if (!targetDef) return []
  const normalized = normalizeBinding(binding)
  const conflicts: ConflictInfo[] = []

  for (const def of getAllCommandDefinitions()) {
    if (def.id === targetCommandId) continue
    const current = resolveBinding(def.id, overrides)
    if (!current) continue
    if (!areBindingsEqual(current, normalized)) continue
    if (!scopesCanConflict(def.scope, targetDef.scope)) continue
    conflicts.push({ commandId: def.id, scope: def.scope, binding: current })
  }

  return conflicts
}

function sanitizeBinding(value: unknown): KeyBinding | null | undefined {
  if (value === null) return null
  if (!isRecord(value) || typeof value.code !== 'string' || !value.code) return undefined
  return normalizeBinding({
    code: value.code,
    mod: value.mod === true,
    ctrl: value.ctrl === true,
    alt: value.alt === true,
    shift: value.shift === true,
  })
}

function sanitizeOverrides(value: unknown): KeymapOverrides {
  if (!isRecord(value)) return {}
  const next: KeymapOverrides = {}
  for (const [id, raw] of Object.entries(value)) {
    const def = getCommandDefinition(id)
    if (def) {
      if (def.readonly) continue
      const parsed = sanitizeBinding(raw)
      if (parsed === undefined) continue
      if (!areBindingsEqual(parsed, def.defaultBinding)) {
        next[id] = parsed
      }
      continue
    }
    // Preserve persisted overrides for dynamically registered extension commands
    // that have not yet finished loading at initial store hydration.
    if (id.startsWith('ext:')) {
      const parsed = sanitizeBinding(raw)
      if (parsed !== undefined) {
        next[id] = parsed
      }
    }
  }
  return next
}

export const useKeymapStore = create<KeymapStore>()(
  persist(
    (set) => ({
      overrides: {},
      recording: false,
      scopeCounts: {},
      setRecording: recording => set({ recording }),
      pushScope: scope => set(state => ({
        scopeCounts: {
          ...state.scopeCounts,
          [scope]: (state.scopeCounts[scope] ?? 0) + 1,
        },
      })),
      popScope: scope => set(state => {
        const current = state.scopeCounts[scope] ?? 0
        if (current <= 1) {
          const next = { ...state.scopeCounts }
          delete next[scope]
          return { scopeCounts: next }
        }
        return {
          scopeCounts: {
            ...state.scopeCounts,
            [scope]: current - 1,
          },
        }
      }),
      setBinding: (commandId, binding) => set(state => {
        const def = getCommandDefinition(commandId)
        if (!def || def.readonly) return state
        const normalized = normalizeBinding(binding)
        const next = { ...state.overrides }
        if (areBindingsEqual(normalized, def.defaultBinding)) {
          delete next[commandId]
        } else {
          next[commandId] = normalized
        }
        return { overrides: next }
      }),
      replaceBinding: (commandId, binding, conflictingIds) => set(state => {
        const def = getCommandDefinition(commandId)
        if (!def || def.readonly) return state
        const normalized = normalizeBinding(binding)
        const next = { ...state.overrides }
        for (const conflictId of conflictingIds) {
          const conflictDef = getCommandDefinition(conflictId)
          if (!conflictDef || conflictDef.readonly) continue
          if (conflictDef.defaultBinding === null) {
            delete next[conflictId]
          } else {
            next[conflictId] = null
          }
        }
        if (areBindingsEqual(normalized, def.defaultBinding)) {
          delete next[commandId]
        } else {
          next[commandId] = normalized
        }
        return { overrides: next }
      }),
      clearBinding: commandId => set(state => {
        const def = getCommandDefinition(commandId)
        if (!def || def.readonly) return state
        const next = { ...state.overrides }
        if (def.defaultBinding === null) {
          delete next[commandId]
        } else {
          next[commandId] = null
        }
        return { overrides: next }
      }),
      resetCommand: commandId => set(state => {
        if (!Object.prototype.hasOwnProperty.call(state.overrides, commandId)) return state
        const next = { ...state.overrides }
        delete next[commandId]
        return { overrides: next }
      }),
      resetAll: () => set({ overrides: {} }),
    }),
    {
      name: STORAGE_KEY,
      version: STORAGE_VERSION,
      storage: createJSONStorage(() => safeLocalStorage),
      partialize: state => ({ overrides: state.overrides }),
      merge: (persisted, current) => ({
        ...current,
        overrides: isRecord(persisted) ? sanitizeOverrides(persisted.overrides) : {},
      }),
    },
  ),
)
