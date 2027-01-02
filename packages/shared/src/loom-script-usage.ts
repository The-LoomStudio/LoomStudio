export type OutOfDepthBehavior = 'hide' | 'keep'

export type RendererUsage = {
  enabled?: boolean
  minDepth?: number | null
  maxDepth?: number | null
  outOfDepth?: OutOfDepthBehavior
}

export type RendererUsages = Record<string, RendererUsage>

export function applyRendererUsage(usage: RendererUsage = {}) {
  const minDepth = usage.minDepth === null ? undefined : usage.minDepth
  const maxDepth = usage.maxDepth === null ? undefined : usage.maxDepth
  if (maxDepth !== undefined && maxDepth < (minDepth ?? 0)) throw new Error('最大深度不能小于最小深度')
  return {
    enabled: usage.enabled ?? true,
    range: minDepth !== undefined || maxDepth !== undefined ? { minDepth, maxDepth } : undefined,
    outOfDepth: usage.outOfDepth ?? 'hide' as const,
  }
}
