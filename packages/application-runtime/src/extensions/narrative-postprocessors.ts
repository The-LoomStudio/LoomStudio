import {
  installedExtensionContributionId,
  type ExtensionInstallationTarget,
  type ExtensionNarrativePostprocessInput,
  type ExtensionNarrativePostprocessProgress,
  type ExtensionNarrativePostprocessor,
  type ExtensionNarrativePostprocessResult,
  type ExtensionTimelineTarget,
} from '@loom-studio/extension-sdk'

export type NarrativePostprocessorView = {
  /** Stable installed contribution identity used by the manual apply API. */
  key: string
  id: string
  label: string
  description?: string
  orderIndex?: number
}

export type NarrativePostprocessRegistry = ReturnType<typeof createNarrativePostprocessRegistry>
type Availability = (target: ExtensionTimelineTarget) => Promise<boolean>

export function createNarrativePostprocessRegistry() {
  const registrations = new Map<string, {
    processor: ExtensionNarrativePostprocessor
    key: string
    target: ExtensionInstallationTarget
    controller: AbortController
    isAvailable?: Availability
  }>()

  return {
    register(processor: ExtensionNarrativePostprocessor, owner: {
      packageId: string
      target: ExtensionInstallationTarget
      isAvailable?: Availability
    }) {
      if (!processor.id.startsWith(`${owner.packageId}/`) || !processor.id.slice(owner.packageId.length + 1).trim())
        throw new Error('Narrative postprocessor must use its package namespace')
      if (!processor.label.trim()) throw new Error('Narrative postprocessor label is required')
      if (processor.description !== undefined && typeof processor.description !== 'string')
        throw new Error('Narrative postprocessor description must be a string')
      if (processor.orderIndex !== undefined && !Number.isSafeInteger(processor.orderIndex))
        throw new Error('Narrative postprocessor orderIndex must be a safe integer')
      if (typeof processor.process !== 'function') throw new Error('Narrative postprocessor process handler is required')
      const key = installedExtensionContributionId(owner.packageId, owner.target, processor.id)
      if (registrations.has(key)) throw new Error(`Narrative postprocessor already registered: ${processor.id}`)
      const registration = {
        processor: { ...processor },
        key,
        target: structuredClone(owner.target),
        controller: new AbortController(),
        isAvailable: owner.isAvailable,
      }
      registrations.set(key, registration)
      return { dispose() {
        if (registrations.get(key) !== registration) return
        registration.controller.abort()
        registrations.delete(key)
      } }
    },

    async list(target: ExtensionTimelineTarget): Promise<NarrativePostprocessorView[]> {
      const result: NarrativePostprocessorView[] = []
      for (const registration of registrations.values()) {
        if (registration.isAvailable && !await registration.isAvailable(target)) continue
        result.push(toView(registration.processor, registration.key))
      }
      return result.sort(compareProcessors)
    },

    async processAutomatic(input: {
      text: string
      target: ExtensionTimelineTarget
      signal: AbortSignal
    }): Promise<{ text: string; diagnostics: string[]; appliedKeys: string[] }> {
      const diagnostics: string[] = []
      const appliedKeys: string[] = []
      let text = input.text
      const active: Array<{
        processor: ExtensionNarrativePostprocessor
        key: string
        controller: AbortController
      }> = []
      for (const registration of registrations.values()) {
        if (registration.isAvailable && !await registration.isAvailable(input.target)) continue
        active.push(registration)
      }
      active.sort((left, right) => compareProcessors(left.processor, right.processor))
      for (const registration of active) {
        const signal = AbortSignal.any([input.signal, registration.controller.signal])
        signal.throwIfAborted()
        let result: ExtensionNarrativePostprocessResult
        try {
          result = await registration.processor.process({
            mode: 'automatic', text, target: Object.freeze({ ...input.target }), signal,
          })
        } catch (error) {
          if (signal.aborted || isAbortError(error)) throw error
          diagnostics.push(`${registration.processor.id}: ${errorMessage(error)}`)
          continue
        }
        signal.throwIfAborted()
        if (result === undefined) continue
        if (!result || typeof result.text !== 'string') {
          diagnostics.push(`${registration.processor.id}: postprocessor returned an invalid result`)
          continue
        }
        if (!result.text.trim()) {
          diagnostics.push(`${registration.processor.id}: postprocessor returned empty text; original text was kept`)
          continue
        }
        if (result.text !== text) {
          text = result.text
          appliedKeys.push(registration.key)
        }
        diagnostics.push(...(result.diagnostics ?? []).map(item => `${registration.processor.id}: ${item.message}`))
      }
      return { text, diagnostics, appliedKeys }
    },

    async processManual(input: {
      key: string
      text: string
      target: ExtensionTimelineTarget
      nodeId: string
      signal: AbortSignal
      onProgress?(progress: ExtensionNarrativePostprocessProgress): void
    }): Promise<NonNullable<ExtensionNarrativePostprocessResult>> {
      const registration = registrations.get(input.key)
      if (!registration) throw new Error('Narrative postprocessor is unavailable')
      if (registration.isAvailable && !await registration.isAvailable(input.target))
        throw new Error('Narrative postprocessor is not active for this Timeline')
      const signal = AbortSignal.any([input.signal, registration.controller.signal])
      signal.throwIfAborted()
      const result = await registration.processor.process({
        mode: 'manual', text: input.text, target: Object.freeze({ ...input.target }), nodeId: input.nodeId, signal,
        ...(input.onProgress ? { reportProgress: (progress: ExtensionNarrativePostprocessProgress) => {
          const normalized = normalizeProgress(progress)
          if (!normalized) return
          try {
            input.onProgress!(normalized)
          } catch {
            // Progress reporting is best effort and must never fail the rewrite.
          }
        } } : {}),
      })
      signal.throwIfAborted()
      if (!result || typeof result.text !== 'string') throw new Error('Narrative postprocessor returned no text')
      if (!result.text.trim()) throw new Error('Narrative postprocessor returned empty text')
      return result
    },
  }
}

function toView(processor: ExtensionNarrativePostprocessor, key: string): NarrativePostprocessorView {
  return {
    key,
    id: processor.id,
    label: processor.label,
    ...(processor.description === undefined ? {} : { description: processor.description }),
    ...(processor.orderIndex === undefined ? {} : { orderIndex: processor.orderIndex }),
  }
}

function compareProcessors(left: { id: string; orderIndex?: number },
  right: { id: string; orderIndex?: number }): number {
  return (left.orderIndex ?? 0) - (right.orderIndex ?? 0) || left.id.localeCompare(right.id)
}

function normalizeProgress(value: ExtensionNarrativePostprocessProgress | undefined): ExtensionNarrativePostprocessProgress | undefined {
  if (!value || typeof value !== 'object') return undefined
  const message = typeof value.message === 'string' ? value.message.trim().slice(0, 500) : ''
  if (!message) return undefined
  const current = Number.isSafeInteger(value.current) && value.current! >= 0 ? value.current : undefined
  const total = Number.isSafeInteger(value.total) && value.total! > 0 ? value.total : undefined
  return {
    message,
    ...(current !== undefined && total !== undefined && current <= total ? { current } : {}),
    ...(total !== undefined ? { total } : {}),
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

export type { ExtensionNarrativePostprocessInput }
