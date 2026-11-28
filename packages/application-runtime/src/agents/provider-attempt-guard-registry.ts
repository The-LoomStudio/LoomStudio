import type {
  ExtensionInstallationTarget,
  ExtensionProviderAttemptDecision,
  ExtensionProviderAttemptGuard,
  ExtensionProviderAttemptGuardSession,
  ExtensionProviderAttemptReasoningDelta,
  ExtensionProviderAttemptRejection,
} from '@loom-studio/extension-sdk'

export type ProviderAttemptGuardOwner = {
  packageId: string
  moduleId: string
  instanceId: string
  target: ExtensionInstallationTarget
}

export type ProviderAttemptGuardRejection = ExtensionProviderAttemptRejection & {
  guardId: string
}

export type ProviderAttemptGuardFailure = {
  guardId: string
  stage: 'create' | 'observe' | 'complete' | 'dispose'
  error: Error
}

export type ProviderAttemptGuardRun = {
  readonly attemptId: string
  readonly rejection?: ProviderAttemptGuardRejection
  readonly failure?: ProviderAttemptGuardFailure
  /** True once every registered guard has accepted this attempt. */
  isAccepted(): boolean
  observe(event: ExtensionProviderAttemptReasoningDelta): void
  complete(reasoning: string): Promise<ProviderAttemptGuardRejection | undefined>
  dispose(): Promise<void>
}

export type ProviderAttemptGuardRegistry = {
  register(guard: ExtensionProviderAttemptGuard, owner: ProviderAttemptGuardOwner): { dispose(): Promise<void> }
  hasRegistrations(): boolean
  begin(input: {
    attemptId: string
    runId: string
    agentSessionId: string
    providerProfileId: string
    modelId: string
    providerStep: number
    attempt: number
    delivery: 'stream' | 'complete'
    signal: AbortSignal
    abortAttempt(): void
    onAccepted?(): void
  }): Promise<ProviderAttemptGuardRun | undefined>
}

type Registration = {
  guard: ExtensionProviderAttemptGuard
  owner: ProviderAttemptGuardOwner
  controller: AbortController
  activeRuns: Set<ProviderAttemptGuardRun>
}

export function createProviderAttemptGuardRegistry(): ProviderAttemptGuardRegistry {
  const registrations = new Map<string, Registration>()

  const registrationKey = (guardId: string, target: ExtensionInstallationTarget) =>
    JSON.stringify([guardId, target.kind, target.kind === 'card' ? target.cardId : null])

  return {
    register(guard, owner) {
      if (!guard.id.trim() || typeof guard.create !== 'function')
        throw new Error('Provider attempt guard requires an ID and a session factory')
      const key = registrationKey(guard.id, owner.target)
      if (registrations.has(key)) throw new Error(`Provider attempt guard already registered: ${guard.id}`)
      const registration: Registration = {
        guard: { ...guard },
        owner: { ...owner, target: structuredClone(owner.target) },
        controller: new AbortController(),
        activeRuns: new Set(),
      }
      registrations.set(key, registration)
      let disposed = false
      return {
        async dispose() {
          if (disposed) return
          disposed = true
          if (registrations.get(key) === registration) registrations.delete(key)
          registration.controller.abort('provider-attempt-guard-disposed')
          await Promise.allSettled([...registration.activeRuns].map(run => run.dispose()))
        },
      }
    },

    hasRegistrations: () => registrations.size > 0,

    async begin(input) {
      const registrationsSnapshot = [...registrations.values()]
      if (!registrationsSnapshot.length) return undefined
      const sessions: Array<{
        registration: Registration
        session: ExtensionProviderAttemptGuardSession
        accepted: boolean
        disposed: boolean
      }> = []
      const allSessions = new Map<Registration, AbortController>()

      for (const registration of registrationsSnapshot) {
        const sessionController = new AbortController()
        allSessions.set(registration, sessionController)
        const signal = AbortSignal.any([input.signal, registration.controller.signal, sessionController.signal])
        try {
          signal.throwIfAborted()
          const session = await registration.guard.create({
            attemptId: input.attemptId,
            runId: input.runId,
            agentSessionId: input.agentSessionId,
            providerProfileId: input.providerProfileId,
            modelId: input.modelId,
            providerStep: input.providerStep,
            attempt: input.attempt,
            delivery: input.delivery,
            signal,
          })
          if (!session || typeof session !== 'object')
            throw new Error('Provider attempt guard must return a session object')
          signal.throwIfAborted()
          sessions.push({ registration, session, accepted: false, disposed: false })
        } catch (error) {
          sessionController.abort('provider-attempt-guard-create-failed')
          await Promise.allSettled(sessions.map(item => disposeSession(item)))
          throw guardError('create', registration.guard.id, error)
        }
      }

      let rejection: ProviderAttemptGuardRejection | undefined
      let failure: ProviderAttemptGuardFailure | undefined
      let queue = Promise.resolve()
      let acceptedNotified = false

      const notifyAccepted = () => {
        if (acceptedNotified || rejection || failure || !sessions.every(session => session.accepted)) return
        acceptedNotified = true
        input.onAccepted?.()
      }

      const accept = (session: (typeof sessions)[number]) => {
        session.accepted = true
        notifyAccepted()
      }

      const fail = (stage: ProviderAttemptGuardFailure['stage'], guardId: string, error: unknown) => {
        if (failure || rejection) return
        failure = { guardId, stage, error: toError(error) }
        for (const controller of allSessions.values()) controller.abort('provider-attempt-guard-failed')
        input.abortAttempt()
      }

      const reject = (guardId: string, decision: Extract<ExtensionProviderAttemptDecision, { action: 'reject' }>) => {
        if (failure || rejection) return
        const value = validateRejection(decision.rejection)
        rejection = { ...value, guardId }
        input.abortAttempt()
      }

      const applyDecision = (
        session: (typeof sessions)[number],
        decision: ExtensionProviderAttemptDecision,
        stage: 'observe' | 'complete',
      ) => {
        if (!decision || typeof decision !== 'object' || !('action' in decision))
          throw new Error(`Provider attempt guard returned an invalid decision: ${session.registration.guard.id}`)
        if (decision.action === 'continue') {
          if (stage === 'complete') accept(session)
          return
        }
        if (decision.action === 'accept') {
          accept(session)
          return
        }
        if (decision.action !== 'reject') throw new Error(`Provider attempt guard returned an unknown decision: ${session.registration.guard.id}`)
        reject(session.registration.guard.id, decision)
      }

      const run: ProviderAttemptGuardRun = {
        attemptId: input.attemptId,
        get rejection() { return rejection },
        get failure() { return failure },
        isAccepted: () => !rejection && !failure && sessions.every(session => session.accepted),
        observe(event) {
          queue = queue.then(async () => {
            if (rejection || failure) return
            input.signal.throwIfAborted()
            for (const item of sessions) {
              if (item.accepted || rejection || failure) continue
              try {
                const observer = item.session.observe
                if (!observer) continue
                const signal = allSessions.get(item.registration)!.signal
                signal.throwIfAborted()
                const decision = await observer.call(item.session, event)
                signal.throwIfAborted()
                applyDecision(item, decision, 'observe')
              } catch (error) {
                fail('observe', item.registration.guard.id, error)
                return
              }
            }
          }).catch(error => fail('observe', 'provider-attempt-guard', error))
        },
        async complete(reasoning) {
          await queue
          if (rejection) return rejection
          const terminalFailure = failure as ProviderAttemptGuardFailure | undefined
          if (terminalFailure) throw terminalFailure.error
          input.signal.throwIfAborted()
          for (const item of sessions) {
            if (item.accepted) continue
            try {
              const complete = item.session.complete
              if (!complete) {
                accept(item)
                continue
              }
              const signal = allSessions.get(item.registration)!.signal
              signal.throwIfAborted()
              const decision = await complete.call(item.session, { reasoning })
              signal.throwIfAborted()
              applyDecision(item, decision, 'complete')
              if (rejection) return rejection
            } catch (error) {
              fail('complete', item.registration.guard.id, error)
              throw toError(error)
            }
          }
          if (failure) throw failure.error
          notifyAccepted()
          return undefined
        },
        async dispose() {
          for (const controller of allSessions.values()) controller.abort('provider-attempt-guard-disposed')
          await Promise.allSettled(sessions.map(item => disposeSession(item)))
          for (const item of sessions) item.registration.activeRuns.delete(run)
        },
      }

      for (const item of sessions) item.registration.activeRuns.add(run)
      return run
    },
  }
}

async function disposeSession(item: { registration: Registration; session: ExtensionProviderAttemptGuardSession; disposed: boolean }) {
  if (item.disposed) return
  item.disposed = true
  try {
    await item.session.dispose?.()
  } catch (error) {
    throw guardError('dispose', item.registration.guard.id, error)
  }
}

function validateRejection(value: ExtensionProviderAttemptRejection): ExtensionProviderAttemptRejection {
  if (!value || typeof value !== 'object')
    throw new Error('Provider attempt guard rejection must be an object')
  if (typeof value.code !== 'string' || !value.code.trim())
    throw new Error('Provider attempt guard rejection code is invalid')
  if (typeof value.message !== 'string' || !value.message.trim())
    throw new Error('Provider attempt guard rejection message is invalid')
  if (value.retrySystemPrompt !== undefined
    && (typeof value.retrySystemPrompt !== 'string' || !value.retrySystemPrompt.trim()))
    throw new Error('Provider attempt guard retrySystemPrompt must be a non-empty string')
  if (value.retainedReasoning !== undefined && typeof value.retainedReasoning !== 'string')
    throw new Error('Provider attempt guard retainedReasoning must be a string')
  if (value.syntheticAssistantContent !== undefined && typeof value.syntheticAssistantContent !== 'string')
    throw new Error('Provider attempt guard syntheticAssistantContent must be a string')
  return {
    code: value.code,
    message: value.message,
    ...(value.retrySystemPrompt === undefined ? {} : { retrySystemPrompt: value.retrySystemPrompt }),
    ...(value.retainedReasoning === undefined ? {} : { retainedReasoning: value.retainedReasoning }),
    ...(value.syntheticAssistantContent === undefined ? {} : { syntheticAssistantContent: value.syntheticAssistantContent }),
  }
}

function guardError(stage: ProviderAttemptGuardFailure['stage'], guardId: string, error: unknown) {
  return Object.assign(new Error(`Provider attempt guard failed during ${stage}: ${guardId}`, { cause: error }), {
    code: 'agent.provider_attempt_guard_failed',
    guardId,
    stage,
  })
}

function toError(error: unknown): Error {
  return error instanceof Error ? error : new Error(String(error))
}
