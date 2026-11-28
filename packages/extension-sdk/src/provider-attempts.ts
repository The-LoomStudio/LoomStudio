/**
 * A Server Module can inspect transparent provider-native reasoning for a
 * Provider Attempt. The Host owns cancellation, retries, persistence and the
 * next request; the guard only supplies a local decision.
 */
export type ExtensionProviderAttemptContext = {
  /** Stable identity for one concrete Provider request. */
  attemptId: string
  runId: string
  agentSessionId: string
  providerProfileId: string
  modelId: string
  providerStep: number
  /** One-based attempt number within the current Provider Step. */
  attempt: number
  delivery: 'stream' | 'complete'
  signal: AbortSignal
}

export type ExtensionProviderAttemptReasoningDelta = {
  type: 'reasoning-delta'
  reasoningId: string
  delta: string
}

/**
 * The guard owns retention, retry and error policy. `retainedReasoning` is the
 * only reasoning content persisted from a rejected attempt and is replayed as a
 * synthetic assistant message's reasoning_content in the next request. Omit
 * `retrySystemPrompt` to end the Agent Run without retrying; the guard can use
 * `context.attempt` to decide when to stop.
 */
export type ExtensionProviderAttemptRejection = {
  code: string
  message: string
  /** Rejected reasoning selected by the guard. Omit to persist no reasoning. */
  retainedReasoning?: string
  /**
   * Optional assistant content paired with retainedReasoning in the synthetic
   * replay message. Omit for an empty string. A sentinel can be used for
   * providers that reject assistant messages with empty content.
   */
  syntheticAssistantContent?: string
  /** Present to retry in the same Provider Step with this system message. */
  retrySystemPrompt?: string
}

export type ExtensionProviderAttemptDecision =
  | { action: 'continue' }
  | { action: 'accept' }
  | { action: 'reject'; rejection: ExtensionProviderAttemptRejection }

export type ExtensionProviderAttemptGuardSession = {
  /** Called for each provider-native reasoning delta while the attempt is streaming. */
  observe?(event: ExtensionProviderAttemptReasoningDelta): ExtensionProviderAttemptDecision | Promise<ExtensionProviderAttemptDecision>
  /**
   * Called after the provider attempt ends or when no further reasoning will be
   * observed. Returning `continue` here is treated as `accept`.
   */
  complete?(input: { reasoning: string }): ExtensionProviderAttemptDecision | Promise<ExtensionProviderAttemptDecision>
  dispose?(): void | Promise<void>
}

/**
 * A guard registration applies to every Agent Provider Attempt while the
 * module instance is active. Timeout, retry count, fallback and error policy
 * belong to the guard; the Host only executes the returned decisions.
 */
export type ExtensionProviderAttemptGuard = {
  id: string
  create(context: ExtensionProviderAttemptContext): ExtensionProviderAttemptGuardSession | Promise<ExtensionProviderAttemptGuardSession>
}
