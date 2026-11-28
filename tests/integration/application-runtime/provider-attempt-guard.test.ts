import { describe, expect, it, vi } from 'vitest'
import type { AgentRunEvent, GatewayInvokeChatInput } from '@loom-studio/application-runtime'
import { createApplicationRuntime } from '@loom-studio/application-runtime'
import { createAgentStore, createPromptResourceStore } from '@loom-studio/application-runtime/data'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createId, nowIso } from '@loom-studio/shared'

type InvokeChat = NonNullable<Parameters<typeof createApplicationRuntime>[0]['gateway']>['invokeChat']

async function createFixture(input: {
  delivery: 'stream' | 'complete'
  invokeChat: InvokeChat
}) {
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now: nowIso })
  const documents = createSqliteDocumentStore({ engine })
  const agents = createAgentStore({ engine })
  const promptResources = createPromptResourceStore({ engine })
  const runtime = createApplicationRuntime({
    dataEngine: engine,
    agents,
    documents,
    promptResources,
    gateway: { invokeChat: input.invokeChat },
  })
  const { agentPreset: preset } = await runtime.createAgentPreset({
    name: 'Guard test',
    delivery: input.delivery,
  })
  const { providerProfile } = await runtime.createProviderProfile({
    providerExtensionId: 'official.openai-compatible',
    displayName: 'Guard test provider',
    config: {},
    enabledModelIds: ['guard-model'],
  })
  const { agentPreset } = await runtime.updateAgentPreset({
    agentPresetId: preset.id,
    expectedVersion: preset.version,
    model: { providerProfileId: providerProfile.id, modelId: 'guard-model' },
  })
  const { session } = await runtime.createAgentSession({ agentPresetId: agentPreset.id })
  return { engine, runtime, session }
}

function registerGuard(runtime: Awaited<ReturnType<typeof createFixture>>['runtime']) {
  const guard = {
    id: 'test.cot-prefix/guard',
    create: (context: { attempt: number }) => ({
      observe(event: { delta: string }) {
        if (event.delta.includes('BAD')) {
          return {
            action: 'reject' as const,
            rejection: {
              code: 'cot.bad_prefix',
              message: 'The reasoning prefix is invalid.',
              ...(context.attempt < 2 ? { retrySystemPrompt: 'Retry and begin with a valid 思维链.' } : {}),
              retainedReasoning: '<思维链>BAD</思维链>',
              syntheticAssistantContent: '[previous reasoning terminated]',
            },
          }
        }
        return { action: 'continue' as const }
      },
      complete({ reasoning }: { reasoning: string }) {
        return reasoning.includes('BAD')
          ? {
              action: 'reject' as const,
              rejection: {
                code: 'cot.bad_prefix',
                message: 'The reasoning prefix is invalid.',
                ...(context.attempt < 2 ? { retrySystemPrompt: 'Retry and begin with a valid 思维链.' } : {}),
                retainedReasoning: '<思维链>BAD</思维链>',
              syntheticAssistantContent: '[previous reasoning terminated]',
              },
            }
          : { action: 'accept' as const }
      },
    }),
  }
  return runtime.extensionPorts.providerAttemptGuards.register(guard, {
    packageId: 'test.cot-prefix',
    moduleId: 'server',
    instanceId: 'guard-instance',
    target: { kind: 'global' },
  })
}

describe('Provider Attempt guard extension point', () => {
  it.each(['stream', 'complete'] as const)('retains rejected provider-native reasoning and retries in the same step (%s)', async delivery => {
    const requests: GatewayInvokeChatInput[] = []
    const events: AgentRunEvent[] = []
    let providerAborted = false
    const invokeChat = vi.fn<InvokeChat>(async request => {
      requests.push(request)
      if (requests.length === 1) {
        if (delivery === 'stream') {
          request.onEvent?.({ type: 'reasoning-delta', runId: 'provider-1', reasoningId: 'reasoning-1', delta: 'BAD' })
          request.onEvent?.({ type: 'text-delta', runId: 'provider-1', delta: 'REJECTED_TEXT' })
          await new Promise<void>((resolve, reject) => {
            const signal = request.abortSignal
            if (!signal || signal.aborted) {
              providerAborted = Boolean(signal?.aborted)
              resolve()
              return
            }
            const timer = setTimeout(resolve, 100)
            signal.addEventListener('abort', () => {
              clearTimeout(timer)
              providerAborted = true
              const error = new Error('Provider stream aborted')
              error.name = 'AbortError'
              reject(error)
            }, { once: true })
          })
        }
        return {
          provider: 'test', model: 'guard-model', text: 'REJECTED_TEXT', reasoning: 'BAD',
          message: { role: 'assistant', content: 'REJECTED_TEXT' }, finishReason: 'stop',
        }
      }
      if (delivery === 'stream') {
        request.onEvent?.({ type: 'reasoning-delta', runId: 'provider-2', reasoningId: 'reasoning-2', delta: 'GOOD' })
        request.onEvent?.({ type: 'text-delta', runId: 'provider-2', delta: 'ACCEPTED_TEXT' })
      }
      return {
        provider: 'test', model: 'guard-model', text: 'ACCEPTED_TEXT', reasoning: 'GOOD',
        message: { role: 'assistant', content: 'ACCEPTED_TEXT' }, finishReason: 'stop',
      }
    })
    const fixture = await createFixture({ delivery, invokeChat })
    const registration = registerGuard(fixture.runtime)
    try {
      const result = await fixture.runtime.invokeAgentTurn(
        { agentSessionId: fixture.session.id, input: 'Start the task.' },
        { agentRun: { runId: 'guard-run', onEvent: event => events.push(event) } },
      )
      expect(result.entries.assistant.entry).toMatchObject({ kind: 'message', role: 'assistant', content: 'ACCEPTED_TEXT' })
      expect(requests).toHaveLength(2)
      expect(requests[0]!.delivery).toBe(delivery)
      expect(requests[1]!.delivery).toBe(delivery)
      expect(requests[1]!.request.messages.filter(message => message.role === 'user')).toHaveLength(1)
      const retrySystem = requests[1]!.request.messages.find(message => message.role === 'system'
        && message.content.includes('Retry and begin with a valid 思维链.'))
      expect(retrySystem).toBeDefined()
      expect(requests[1]!.request.messages.find(message => message.role === 'assistant'
        && message.reasoning_content === '<思维链>BAD</思维链>'
        && message.content === '[previous reasoning terminated]')).toBeDefined()

      const page = await fixture.runtime.getAgentTranscriptPage({ agentSessionId: fixture.session.id })
      const rejected = page.entries.find(item => item.entry.kind === 'reasoning' && item.entry.attemptRejection)
      expect(rejected?.entry).toMatchObject({
        kind: 'reasoning',
        content: '<思维链>BAD</思维链>',
        providerAttempt: 1,
        attemptRejection: { guardId: 'test.cot-prefix/guard', code: 'cot.bad_prefix' },
        visibility: 'collapsed',
        replay: 'omit',
      })
      expect(page.entries.filter(item => item.entry.kind === 'message' && item.entry.role === 'user')).toHaveLength(1)
      expect(page.entries.some(item => item.entry.kind === 'message' && item.entry.content === 'REJECTED_TEXT')).toBe(false)
      expect(events.some(event => event.type === 'text-delta' && event.delta === 'REJECTED_TEXT')).toBe(false)
      if (delivery === 'stream') {
        expect(providerAborted).toBe(true)
        expect(events.some(event => event.type === 'text-delta' && event.delta === 'ACCEPTED_TEXT')).toBe(true)
      } else {
        expect(providerAborted).toBe(false)
        expect(events.some(event => event.type === 'text-delta')).toBe(false)
      }
    } finally {
      await registration.dispose()
      await fixture.engine.close()
    }
  })

  it('lets the guard decide when to stop retrying', async () => {
    const invokeChat = vi.fn<InvokeChat>(async () => ({
      provider: 'test', model: 'guard-model', text: 'ALWAYS_REJECTED', reasoning: 'BAD',
      message: { role: 'assistant', content: 'ALWAYS_REJECTED' }, finishReason: 'stop',
    }))
    const fixture = await createFixture({ delivery: 'complete', invokeChat })
    const registration = registerGuard(fixture.runtime)
    try {
      await expect(fixture.runtime.invokeAgentTurn({ agentSessionId: fixture.session.id, input: 'Start.' }))
        .rejects.toThrow('Provider attempt guard rejected attempt 2')
      expect(invokeChat).toHaveBeenCalledTimes(2)
      const page = await fixture.runtime.getAgentTranscriptPage({ agentSessionId: fixture.session.id })
      expect(page.entries.filter(item => item.entry.kind === 'reasoning' && item.entry.attemptRejection)).toHaveLength(2)
      expect(page.entries.some(item => item.entry.kind === 'message' && item.entry.content === 'ALWAYS_REJECTED')).toBe(false)
      expect(page.entries.at(-1)?.entry).toMatchObject({ kind: 'run-state', state: 'failed' })
    } finally {
      await registration.dispose()
      await fixture.engine.close()
    }
  })

  it('fails closed when the guard throws', async () => {
    const fixture = await createFixture({
      delivery: 'complete',
      invokeChat: async () => ({
        provider: 'test', model: 'guard-model', text: 'MUST_NOT_COMMIT', reasoning: 'BAD',
        message: { role: 'assistant', content: 'MUST_NOT_COMMIT' }, finishReason: 'stop',
      }),
    })
    const registration = fixture.runtime.extensionPorts.providerAttemptGuards.register({
      id: 'test.cot-prefix/throwing',
      create: () => ({
        complete() { throw new Error('guard bug') },
      }),
    }, {
      packageId: 'test.cot-prefix', moduleId: 'server', instanceId: 'throwing-guard', target: { kind: 'global' },
    })
    try {
      await expect(fixture.runtime.invokeAgentTurn({ agentSessionId: fixture.session.id, input: 'Start.' }))
        .rejects.toThrow('guard bug')
      const page = await fixture.runtime.getAgentTranscriptPage({ agentSessionId: fixture.session.id })
      expect(page.entries.some(item => item.entry.kind === 'message' && item.entry.content === 'MUST_NOT_COMMIT')).toBe(false)
      expect(page.entries.some(item => item.entry.kind === 'run-state' && item.entry.state === 'failed')).toBe(true)
    } finally {
      await registration.dispose()
      await fixture.engine.close()
    }
  })
})
