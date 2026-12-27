import { useCallback, useEffect, useRef, useState } from 'react'
import type { JsonValue, MacroSelectionMap } from '@loom-studio/shared'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import type { ObservationEntry, PreviewAgentTurnResult } from '../../../entities/observation.js'

export type StatePatchEntry = {
  path: string
  rawValue: string
  parsedValue: JsonValue
}

export function parsePatchValue(raw: string): JsonValue {
  const trimmed = raw.trim()
  if (trimmed === 'true') return true
  if (trimmed === 'false') return false
  if (trimmed === 'null') return null
  if (trimmed !== '' && !Number.isNaN(Number(trimmed))) return Number(trimmed)
  if ((trimmed.startsWith('{') && trimmed.endsWith('}')) || (trimmed.startsWith('[') && trimmed.endsWith(']'))) {
    try {
      return JSON.parse(trimmed) as JsonValue
    } catch {
      return raw
    }
  }
  return raw
}

export function parsePatchExpression(expression: string): StatePatchEntry | null {
  const idx = expression.indexOf('=')
  if (idx <= 0) return null
  const path = expression.slice(0, idx).trim()
  const rawValue = expression.slice(idx + 1).trim()
  if (!path) return null
  return { path, rawValue, parsedValue: parsePatchValue(rawValue) }
}

export function parsePatchExpressions(multiline: string): StatePatchEntry[] {
  const entries: StatePatchEntry[] = []
  for (const rawLine of multiline.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line || line.startsWith('#') || line.startsWith('//')) continue
    const parsed = parsePatchExpression(line)
    if (parsed) entries.push(parsed)
  }
  return entries
}

export type UseDebugPreviewInput = {
  api?: StudioApi
  active: boolean
  agentSessionId?: string
  timelineId?: string
  branchId?: string
  currentInput?: string
  macroSelections?: MacroSelectionMap
  buildId?: string
  loadBuild?(buildId: string): Promise<ObservationEntry | null>
}

export type DebugPreviewState = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error?: string
  preview?: PreviewAgentTurnResult
  baselinePreview?: PreviewAgentTurnResult
  historicalEntry?: ObservationEntry | null
  presetIdOverride?: string
  statePatches: StatePatchEntry[]
  hasStateOverrides: boolean
  hasOverrides: boolean
  setPresetIdOverride(presetId: string | undefined): void
  addStatePatch(path: string, rawValue: string): void
  addStatePatches(entries: Array<{ path: string; rawValue: string }>): void
  removeStatePatch(path: string): void
  clearOverrides(): void
  refresh(): void
}

export function useDebugPreview(input: UseDebugPreviewInput): DebugPreviewState {
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [error, setError] = useState<string>()
  const [preview, setPreview] = useState<PreviewAgentTurnResult>()
  const [baselinePreview, setBaselinePreview] = useState<PreviewAgentTurnResult>()
  const [historicalEntry, setHistoricalEntry] = useState<ObservationEntry | null>(null)
  const [presetIdOverride, setPresetIdOverrideState] = useState<string | undefined>(undefined)
  const [statePatches, setStatePatches] = useState<StatePatchEntry[]>([])
  const [refreshTick, setRefreshTick] = useState(0)
  const requestSeqRef = useRef(0)
  const loadBuildRef = useRef(input.loadBuild)
  loadBuildRef.current = input.loadBuild
  const macroSelectionsRef = useRef(input.macroSelections)
  macroSelectionsRef.current = input.macroSelections
  const macroSelectionsKey = input.macroSelections ? JSON.stringify(input.macroSelections) : ''
  const statePatchesKey = statePatches.length > 0 ? JSON.stringify(statePatches) : ''

  const hasStateOverrides = statePatches.length > 0
  const hasOverrides = Boolean(presetIdOverride) || hasStateOverrides

  const setPresetIdOverride = useCallback((nextId: string | undefined) => {
    setPresetIdOverrideState(prev => {
      if (prev !== nextId) {
        setBaselinePreview(undefined)
      }
      return nextId
    })
  }, [])

  const addStatePatch = useCallback((path: string, rawValue: string) => {
    const cleanPath = path.trim()
    if (!cleanPath) return
    const parsedValue = parsePatchValue(rawValue)
    setStatePatches(prev => [
      ...prev.filter(item => item.path !== cleanPath),
      { path: cleanPath, rawValue, parsedValue },
    ])
  }, [])

  const addStatePatches = useCallback((entries: Array<{ path: string; rawValue: string }>) => {
    if (entries.length === 0) return
    setStatePatches(prev => {
      const next = [...prev]
      for (const entry of entries) {
        const cleanPath = entry.path.trim()
        if (!cleanPath) continue
        const parsedValue = parsePatchValue(entry.rawValue)
        const existingIndex = next.findIndex(item => item.path === cleanPath)
        const nextItem: StatePatchEntry = { path: cleanPath, rawValue: entry.rawValue, parsedValue }
        if (existingIndex >= 0) next[existingIndex] = nextItem
        else next.push(nextItem)
      }
      return next
    })
  }, [])

  const removeStatePatch = useCallback((path: string) => {
    setStatePatches(prev => prev.filter(item => item.path !== path))
  }, [])

  const clearOverrides = useCallback(() => {
    setPresetIdOverride(undefined)
    setStatePatches([])
  }, [])

  const refresh = useCallback(() => {
    setRefreshTick(n => n + 1)
  }, [])

  useEffect(() => {
    if (!input.active) return
    const seq = ++requestSeqRef.current
    let cancelled = false

    if (input.api && input.agentSessionId) {
      const statePatchRecord: Record<string, JsonValue> = {}
      for (const patch of statePatches) {
        statePatchRecord[patch.path] = patch.parsedValue
      }
      const timer = window.setTimeout(() => {
        if (cancelled) return
        setStatus('loading')
        setError(undefined)
        const currentMacroSelections = macroSelectionsRef.current
        void input.api!.agentSessions.preview({
          agentSessionId: input.agentSessionId!,
          input: input.currentInput ?? '',
          allowEmptyInput: true,
          includeDebugTrace: true,
          persistObservation: false,
          ...(presetIdOverride ? { presetIdOverride } : {}),
          ...(statePatches.length > 0 ? { statePatch: statePatchRecord } : {}),
          ...(input.timelineId ? {
            narrativeTarget: {
              timelineId: input.timelineId,
              ...(input.branchId ? { branchId: input.branchId } : {}),
            },
          } : {}),
          ...(currentMacroSelections ? { macroSelections: currentMacroSelections } : {}),
        }).then(
          result => {
            if (cancelled || seq !== requestSeqRef.current) return
            setPreview(result)
            if (!hasStateOverrides) {
              setBaselinePreview(result)
            }
            setStatus('ready')
          },
          err => {
            if (cancelled || seq !== requestSeqRef.current) return
            setError(err instanceof Error ? err.message : String(err))
            setStatus('error')
          },
        )
      }, hasStateOverrides ? 150 : 0)
      return () => {
        cancelled = true
        window.clearTimeout(timer)
      }
    }

    if (input.buildId && loadBuildRef.current) {
      setStatus('loading')
      setError(undefined)
      void loadBuildRef.current(input.buildId).then(
        entry => {
          if (cancelled || seq !== requestSeqRef.current) return
          setHistoricalEntry(entry)
          setStatus('ready')
        },
        err => {
          if (cancelled || seq !== requestSeqRef.current) return
          setError(err instanceof Error ? err.message : String(err))
          setStatus('error')
        },
      )
      return () => {
        cancelled = true
      }
    }

    setStatus('idle')
    return () => {
      cancelled = true
    }
  }, [
    input.active,
    input.api,
    input.agentSessionId,
    input.timelineId,
    input.branchId,
    input.currentInput,
    input.buildId,
    macroSelectionsKey,
    presetIdOverride,
    statePatchesKey,
    hasStateOverrides,
    refreshTick,
  ])

  return {
    status,
    error,
    preview,
    baselinePreview,
    historicalEntry,
    presetIdOverride,
    statePatches,
    hasStateOverrides,
    hasOverrides,
    setPresetIdOverride,
    addStatePatch,
    addStatePatches,
    removeStatePatch,
    clearOverrides,
    refresh,
  }
}
