import { useCallback, useEffect, useRef, useState } from 'react'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import type { EnvironmentSnapshotResult } from '../../../entities/observation.js'

export type UseEnvironmentSnapshotInput = {
  api?: StudioApi
  active: boolean
  timelineId?: string
  branchId?: string
  agentSessionId?: string
  presetId?: string
}

export type EnvironmentSnapshotState = {
  status: 'idle' | 'loading' | 'ready' | 'error'
  error?: string
  snapshot?: EnvironmentSnapshotResult
  refresh(): void
}

export function useEnvironmentSnapshot(input: UseEnvironmentSnapshotInput): EnvironmentSnapshotState {
  const [status, setStatus] = useState<'idle' | 'loading' | 'ready' | 'error'>('idle')
  const [error, setError] = useState<string>()
  const [snapshot, setSnapshot] = useState<EnvironmentSnapshotResult>()
  const [tick, setTick] = useState(0)
  const seqRef = useRef(0)

  const refresh = useCallback(() => {
    setTick(n => n + 1)
  }, [])

  useEffect(() => {
    if (!input.active || !input.api) return
    const seq = ++seqRef.current
    setStatus('loading')
    setError(undefined)
    void input.api.observations.getEnvironmentSnapshot({
      ...(input.timelineId ? { timelineId: input.timelineId } : {}),
      ...(input.branchId ? { branchId: input.branchId } : {}),
      ...(input.agentSessionId ? { agentSessionId: input.agentSessionId } : {}),
      ...(input.presetId ? { presetId: input.presetId } : {}),
    }).then(
      result => {
        if (seq !== seqRef.current) return
        setSnapshot(result)
        setStatus('ready')
      },
      err => {
        if (seq !== seqRef.current) return
        setError(err instanceof Error ? err.message : String(err))
        setStatus('error')
      },
    )
  }, [input.active, input.api, input.timelineId, input.branchId, input.agentSessionId, input.presetId, tick])

  return { status, error, snapshot, refresh }
}
