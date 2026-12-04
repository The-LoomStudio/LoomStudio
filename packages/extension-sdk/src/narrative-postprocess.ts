import type { ExtensionTimelineTarget } from './timeline.js'

export type ExtensionNarrativePostprocessMode = 'automatic' | 'manual'

export type ExtensionNarrativePostprocessInput = {
  /** Automatic runs before final narrative adoption; manual runs against a committed node. */
  mode: ExtensionNarrativePostprocessMode
  text: string
  target: Readonly<ExtensionTimelineTarget>
  /** Present only for manual invocations against an already committed narrative node. */
  nodeId?: string
  signal: AbortSignal
}

export type ExtensionNarrativePostprocessResult = {
  text: string
  diagnostics?: Array<{ message: string }>
} | undefined

/** Transforms final assistant narrative prose. It never receives reasoning, tool input or tool results. */
export type ExtensionNarrativePostprocessor = {
  id: string
  label: string
  description?: string
  orderIndex?: number
  process(input: ExtensionNarrativePostprocessInput): Promise<ExtensionNarrativePostprocessResult>
}
