import type {
  ClientComposerSubmitSurface,
  ClientComposerSubmitTransform,
  ClientComposerSubmitTransformInput,
  ExtensionInstallationTarget,
  ExtensionRegistrationHandle,
} from '@loom-studio/extension-sdk'

// Keep extension-produced submissions within the same order of magnitude as a
// pasted composer value; invalid/hostile output must not become an unbounded RPC.
const MAX_COMPOSER_SUBMIT_TRANSFORM_LENGTH = 4_000_000

type ComposerSubmitTransformRegistration = {
  contributionId: string
  packageId: string
  moduleId: string
  instanceId: string
  target?: ExtensionInstallationTarget
  surfaces: readonly ClientComposerSubmitSurface[]
  suggestedOrder?: number
  transform: ClientComposerSubmitTransform
  signal: AbortSignal
  onFailure(error: Error): void
}

export type RegisteredComposerSubmitTransform = Readonly<Omit<
  ComposerSubmitTransformRegistration,
  'transform' | 'onFailure' | 'signal'
>>

export type ComposerSubmitTransformApplyInput = {
  surface: ClientComposerSubmitSurface
  mode?: 'roleplay' | 'discussion'
  content: string
  attachmentCount: number
}

export type ComposerSubmitTransformApplyResult = {
  content: string
  applied: readonly string[]
}

export type ComposerSubmitTransformRegistry = {
  register(input: ComposerSubmitTransformRegistration): ExtensionRegistrationHandle
  apply(input: ComposerSubmitTransformApplyInput): ComposerSubmitTransformApplyResult
  registrations(): readonly RegisteredComposerSubmitTransform[]
  dispose(): void
}

function registrationKey(input: Pick<ComposerSubmitTransformRegistration, 'packageId' | 'moduleId' | 'contributionId' | 'target'>): string {
  return JSON.stringify([input.packageId, input.moduleId, input.contributionId, input.target ?? null])
}

/**
 * Host-owned, synchronous pre-submit text pipeline. Extensions never receive
 * the DOM, the form event, attachments, or a composer setter.
 */
export function createComposerSubmitTransformRegistry(): ComposerSubmitTransformRegistry {
  const registrations = new Map<string, { input: ComposerSubmitTransformRegistration; handle: ExtensionRegistrationHandle }>()
  let disposed = false

  function remove(key: string): void {
    const registration = registrations.get(key)
    if (!registration) return
    registrations.delete(key)
    registration.input.signal.removeEventListener('abort', registration.handle.dispose as EventListener)
  }

  function dispose(): void {
    if (disposed) return
    disposed = true
    for (const registration of [...registrations.values()]) {
      registration.input.signal.removeEventListener('abort', registration.handle.dispose as EventListener)
    }
    registrations.clear()
  }

  return {
    register(input) {
      if (disposed) throw new Error('Composer submit transform registry is disposed')
      input.signal.throwIfAborted()
      const key = registrationKey(input)
      if (registrations.has(key)) throw new Error(`Composer submit transform is already registered: ${input.contributionId}`)
      let active = true
      const handle: ExtensionRegistrationHandle = {
        dispose: () => {
          if (!active) return
          active = false
          remove(key)
        },
      }
      registrations.set(key, { input, handle })
      input.signal.addEventListener('abort', handle.dispose, { once: true })
      return handle
    },
    apply(input) {
      if (disposed) return { content: input.content, applied: [] }
      let content = input.content
      const applied: string[] = []
      const ordered = [...registrations.values()]
        .map(entry => entry.input)
        .filter(entry => !entry.signal.aborted && entry.surfaces.includes(input.surface))
        .sort((left, right) => (left.suggestedOrder ?? 0) - (right.suggestedOrder ?? 0)
          || registrationKey(left).localeCompare(registrationKey(right)))
      for (const entry of ordered) {
        if (disposed || entry.signal.aborted) continue
        try {
          const context: ClientComposerSubmitTransformInput = Object.freeze({
            surface: input.surface,
            ...(input.mode ? { mode: input.mode } : {}),
            content,
            attachmentCount: input.attachmentCount,
          })
          const result = entry.transform(context)
          if (result === undefined) continue
          if (!result || typeof result !== 'object' || typeof result.content !== 'string') {
            throw new Error('Composer submit transform returned an invalid result')
          }
          if (result.content.length > MAX_COMPOSER_SUBMIT_TRANSFORM_LENGTH) {
            throw new Error(`Composer submit transform output exceeds ${MAX_COMPOSER_SUBMIT_TRANSFORM_LENGTH} characters`)
          }
          if (result.content !== content) applied.push(entry.contributionId)
          content = result.content
        } catch (error) {
          try { entry.onFailure(error instanceof Error ? error : new Error(String(error))) } catch { /* Failure reporting must not abort the submission. */ }
        }
      }
      return { content, applied }
    },
    registrations: () => [...registrations.values()]
      .map(entry => entry.input)
      .sort((left, right) => registrationKey(left).localeCompare(registrationKey(right)))
      .map(entry => Object.freeze({
        contributionId: entry.contributionId,
        packageId: entry.packageId,
        moduleId: entry.moduleId,
        instanceId: entry.instanceId,
        ...(entry.target ? { target: structuredClone(entry.target) } : {}),
        surfaces: [...entry.surfaces],
        ...(entry.suggestedOrder === undefined ? {} : { suggestedOrder: entry.suggestedOrder }),
      })),
    dispose,
  }
}
