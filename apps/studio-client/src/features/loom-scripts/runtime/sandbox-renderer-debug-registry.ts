import type { LoomSandboxRendererWireContext } from '@loom-studio/extension-sdk'

export type MountedRendererDiagnostic = {
  code: string
  message: string
  at: string
}

export type MountedRendererDebugEntry = {
  instanceId: string
  scriptDocumentId: string
  documentVersion: number
  contributionId: string
  surface: string
  grantedCapabilities: readonly string[]
  wireContext: LoomSandboxRendererWireContext
  mountedAt: string
  updatedAt: string
  lastDiagnostic?: MountedRendererDiagnostic
}

const entries = new Map<string, MountedRendererDebugEntry>()
const listeners = new Set<() => void>()

function emitChange(): void {
  for (const listener of listeners) {
    try {
      listener()
    } catch {
      // Debug listener errors must never disrupt renderer lifecycle.
    }
  }
}

export function registerMountedRendererDebug(input: {
  instanceId: string
  scriptDocumentId: string
  documentVersion: number
  contributionId: string
  grantedCapabilities: readonly string[]
  wireContext: LoomSandboxRendererWireContext
}): void {
  const now = new Date().toISOString()
  entries.set(input.instanceId, {
    instanceId: input.instanceId,
    scriptDocumentId: input.scriptDocumentId,
    documentVersion: input.documentVersion,
    contributionId: input.contributionId,
    surface: input.wireContext.surface,
    grantedCapabilities: [...input.grantedCapabilities],
    wireContext: structuredClone(input.wireContext),
    mountedAt: now,
    updatedAt: now,
  })
  emitChange()
}

export function updateMountedRendererDebug(instanceId: string, wireContext: LoomSandboxRendererWireContext): void {
  const existing = entries.get(instanceId)
  if (!existing) return
  entries.set(instanceId, {
    ...existing,
    surface: wireContext.surface,
    wireContext: structuredClone(wireContext),
    updatedAt: new Date().toISOString(),
  })
  emitChange()
}

export function recordMountedRendererDiagnostic(instanceId: string, diagnostic: { code: string; message: string }): void {
  const existing = entries.get(instanceId)
  if (!existing) return
  entries.set(instanceId, {
    ...existing,
    lastDiagnostic: {
      code: diagnostic.code,
      message: diagnostic.message,
      at: new Date().toISOString(),
    },
    updatedAt: new Date().toISOString(),
  })
  emitChange()
}

export function unregisterMountedRendererDebug(instanceId: string): void {
  if (!entries.delete(instanceId)) return
  emitChange()
}

export function getMountedRendererDebugSnapshots(): MountedRendererDebugEntry[] {
  return [...entries.values()].map(entry => ({
    ...entry,
    grantedCapabilities: [...entry.grantedCapabilities],
    wireContext: structuredClone(entry.wireContext),
    ...(entry.lastDiagnostic ? { lastDiagnostic: { ...entry.lastDiagnostic } } : {}),
  }))
}

export function subscribeMountedRendererDebug(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}
