import { useEffect, useRef } from 'react'
import type { JsonValue, MacroSelectionMap } from '@loom-studio/shared'
import type { LogQuery } from '@loom-studio/logging'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import { getMountedRendererDebugSnapshots } from '../../loom-scripts/runtime/sandbox-renderer-debug-registry.js'

export type LoomDebugContextSnapshot = {
  endpoint: string
  cardId?: string
  timelineId?: string
  branchId?: string
  agentSessionId?: string
  activePresetId?: string
  lastRunId?: string
  lastBuildId?: string
}

export type LoomDebugPreviewOptions = {
  input?: string
  agentSessionId?: string
  statePatch?: Record<string, JsonValue>
  presetIdOverride?: string
  macroSelections?: MacroSelectionMap
}

export type LoomDebugConsoleApi = {
  /** Read-only active workspace / session / timeline / preset coordinates. */
  context(): LoomDebugContextSnapshot
  /** Read-only environment snapshot (VFS metadata, script mounts, mounted sandbox renderers). */
  snapshot(): Promise<{
    context: LoomDebugContextSnapshot
    environment: Awaited<ReturnType<StudioApi['observations']['getEnvironmentSnapshot']>>
    mountedRenderers: ReturnType<typeof getMountedRendererDebugSnapshots>
  }>
  /** Pure in-memory prompt preview with optional What-If statePatch / presetIdOverride (never persists). */
  preview(options?: LoomDebugPreviewOptions): Promise<Awaited<ReturnType<StudioApi['agentSessions']['preview']>>>
  /** Read-only runtime log query (sanitized, never exposes credentials/cookies). */
  logs(filter?: Omit<LogQuery, 'limit'> & { limit?: number }): Promise<Awaited<ReturnType<StudioApi['logs']['list']>>>
  /** In-memory Fake Provider breakpoint controls (server-gated to LOOM_STUDIO_DEV=1 on loopback). */
  fakeDebug: StudioApi['fakeDebug']
}

declare global {
  interface Window {
    __loomDebug?: LoomDebugConsoleApi
  }
}

export function isLoopbackHostname(hostname: string): boolean {
  const normalized = hostname.trim().toLowerCase()
  return normalized === 'localhost'
    || normalized === '127.0.0.1'
    || normalized === '::1'
    || normalized === '[::1]'
}

export function createLoomDebugConsoleApi(input: {
  api: StudioApi
  getContext(): LoomDebugContextSnapshot
  getCurrentInput(): string
  getMacroSelections(): MacroSelectionMap | undefined
}): LoomDebugConsoleApi {
  const facade: LoomDebugConsoleApi = {
    context() {
      return { ...input.getContext() }
    },
    async snapshot() {
      const context = { ...input.getContext() }
      const environment = await input.api.observations.getEnvironmentSnapshot({
        ...(context.timelineId ? { timelineId: context.timelineId } : {}),
        ...(context.branchId ? { branchId: context.branchId } : {}),
        ...(context.agentSessionId ? { agentSessionId: context.agentSessionId } : {}),
        ...(context.activePresetId ? { presetId: context.activePresetId } : {}),
      })
      return {
        context,
        environment,
        mountedRenderers: getMountedRendererDebugSnapshots(),
      }
    },
    async preview(options: LoomDebugPreviewOptions = {}) {
      const context = input.getContext()
      const agentSessionId = options.agentSessionId ?? context.agentSessionId
      if (!agentSessionId) {
        throw new Error('No active agentSessionId available for preview')
      }
      const macroSelections = options.macroSelections ?? input.getMacroSelections()
      return input.api.agentSessions.preview({
        agentSessionId,
        input: options.input ?? input.getCurrentInput(),
        allowEmptyInput: true,
        includeDebugTrace: true,
        persistObservation: false,
        ...(context.timelineId
          ? { narrativeTarget: { timelineId: context.timelineId, ...(context.branchId ? { branchId: context.branchId } : {}) } }
          : {}),
        ...(options.presetIdOverride ? { presetIdOverride: options.presetIdOverride } : {}),
        ...(options.statePatch && Object.keys(options.statePatch).length > 0 ? { statePatch: options.statePatch } : {}),
        ...(macroSelections ? { macroSelections } : {}),
      })
    },
    logs(filter) {
      return input.api.logs.list(filter)
    },
    fakeDebug: Object.freeze({ ...input.api.fakeDebug }),
  }
  return Object.freeze(facade)
}

export function useLoomDebugConsole(input: {
  api: StudioApi
  context: LoomDebugContextSnapshot
  currentInput: string
  macroSelections?: MacroSelectionMap
}): void {
  const latestRef = useRef(input)
  latestRef.current = input

  useEffect(() => {
    if (typeof window === 'undefined') return
    if (!isLoopbackHostname(window.location.hostname)) {
      delete window.__loomDebug
      return
    }
    let cancelled = false

    const mount = () => {
      if (cancelled) return
      window.__loomDebug = createLoomDebugConsoleApi({
        api: latestRef.current.api,
        getContext: () => latestRef.current.context,
        getCurrentInput: () => latestRef.current.currentInput,
        getMacroSelections: () => latestRef.current.macroSelections,
      })
    }

    if (import.meta.env.DEV) {
      mount()
    } else {
      void latestRef.current.api.fakeDebug.status().then(
        status => {
          if (status.devEnv && status.loopback) {
            mount()
          } else {
            delete window.__loomDebug
          }
        },
        () => {
          delete window.__loomDebug
        },
      )
    }

    return () => {
      cancelled = true
      delete window.__loomDebug
    }
  }, [input.api])
}
