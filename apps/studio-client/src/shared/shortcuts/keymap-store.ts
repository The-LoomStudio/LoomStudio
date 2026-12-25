import { create } from 'zustand'
import { createJSONStorage, persist } from 'zustand/middleware'
import { isRecord } from '@loom-studio/shared'
import { safeLocalStorage } from '../browser/safe-local-storage.js'
import { COMMAND_BY_ID, COMMAND_DEFINITIONS } from './command-registry.js'
import type { CommandId, ConflictInfo, KeyBinding, ShortcutScope } from './types.js'

const STORAGE_KEY = 'loom-studio-shortcuts'
const STORAGE_VERSION = 1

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

export function normalizeBinding(binding: KeyBinding): KeyBinding {
  return {
    code: binding.code,
    ...(binding.mod ? { mod: true } : {}),
    ...(binding.ctrl ? { ctrl: true } : {}),
    ...(binding.alt ? { alt: true } : {}),
    ...(binding.shift ? { shift: true } : {}),
  }
}

export function areBindingsEqual(a: KeyBinding | null | undefined, b: KeyBinding | null | undefined): boolean {
  if (!a && !b) return true
  if (!a || !b) return false
  return (
    a.code === b.code &&
    Boolean(a.mod) === Boolean(b.mod) &&
    Boolean(a.ctrl) === Boolean(b.ctrl) &&
    Boolean(a.alt) === Boolean(b.alt) &&
    Boolean(a.shift) === Boolean(b.shift)
  )
}

export function resolveBinding(commandId: CommandId, overrides: KeymapOverrides): KeyBinding | null {
  if (Object.prototype.hasOwnProperty.call(overrides, commandId)) {
    return overrides[commandId] ?? null
  }
  return COMMAND_BY_ID[commandId].defaultBinding
}

export function isCommandCustomized(commandId: CommandId, overrides: KeymapOverrides): boolean {
  if (!Object.prototype.hasOwnProperty.call(overrides, commandId)) return false
  return !areBindingsEqual(overrides[commandId] ?? null, COMMAND_BY_ID[commandId].defaultBinding)
}

export function scopesCanConflict(a: ShortcutScope, b: ShortcutScope): boolean {
  if (a === b) return true
  if (a === 'global' || b === 'global') return true
  // Composer lives inside the narrative surface
  if ((a === 'composer' && b === 'narrative') || (a === 'narrative' && b === 'composer')) return true
  return false
}

export function findConflicts(
  binding: KeyBinding,
  targetCommandId: CommandId,
  overrides: KeymapOverrides,
): ConflictInfo[] {
  const targetDef = COMMAND_BY_ID[targetCommandId]
  const normalized = normalizeBinding(binding)
  const conflicts: ConflictInfo[] = []

  for (const def of COMMAND_DEFINITIONS) {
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
  for (const def of COMMAND_DEFINITIONS) {
    if (def.readonly) continue
    if (!Object.prototype.hasOwnProperty.call(value, def.id)) continue
    const parsed = sanitizeBinding(value[def.id])
    if (parsed === undefined) continue
    if (!areBindingsEqual(parsed, def.defaultBinding)) {
      next[def.id] = parsed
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
        const def = COMMAND_BY_ID[commandId]
        if (def.readonly) return state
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
        const def = COMMAND_BY_ID[commandId]
        if (def.readonly) return state
        const normalized = normalizeBinding(binding)
        const next = { ...state.overrides }
        for (const conflictId of conflictingIds) {
          if (COMMAND_BY_ID[conflictId].readonly) continue
          if (COMMAND_BY_ID[conflictId].defaultBinding === null) {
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
        const def = COMMAND_BY_ID[commandId]
        if (def.readonly) return state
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
