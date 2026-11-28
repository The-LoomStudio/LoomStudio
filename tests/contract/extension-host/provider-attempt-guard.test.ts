import { describe, expect, it, vi } from 'vitest'
import { createProviderAttemptGuardRegistry } from '@loom-studio/application-runtime'
import { createExtensionFixture, createExtensionHostHarness } from './helpers.js'

const source = `export function activate(ctx) {
  ctx.agentAttempts.registerGuard({
    id: 'example.attempt-guard/cot',
    create(context) {
      return {
        observe(event) {
          if (event.delta.includes('BAD')) return { action: 'reject', rejection: {
            code: 'cot.bad', message: 'bad prefix', retrySystemPrompt: 'retry', retainedReasoning: 'BAD',
          } }
          return { action: 'continue' }
        },
        complete() { return { action: 'accept' } },
      }
    },
  })
}`

function manifest(capability: boolean) {
  return {
    manifestVersion: 2,
    id: 'example.attempt-guard',
    version: '1.0.0',
    displayName: 'Attempt guard',
    engines: { studio: '^0.1.0' },
    modules: [{
      id: 'server',
      runtime: 'server',
      entry: './dist/index.js',
      capabilities: { 'agent.providerAttempts': capability },
    }],
  }
}

describe('Provider Attempt guard host capability', () => {
  it('registers a global guard and releases it with the module instance', async () => {
    const registry = createProviderAttemptGuardRegistry()
    const registerProviderAttemptGuard = vi.fn((guard, owner) => registry.register(guard, owner))
    const { extensionHost } = createExtensionHostHarness({ registerProviderAttemptGuard })
    await extensionHost.discover(createExtensionFixture('attempt-guard', { manifest: manifest(true), source }))
    await extensionHost.activate('example.attempt-guard', 'server')
    expect(registerProviderAttemptGuard).toHaveBeenCalledOnce()

    let aborted = false
    const hostController = new AbortController()
    const run = await registry.begin({
      attemptId: 'attempt-1', runId: 'run-1', agentSessionId: 'session-1',
      providerProfileId: 'provider-1', modelId: 'model-1', providerStep: 1, attempt: 1,
      delivery: 'stream', signal: hostController.signal,
      abortAttempt: () => { aborted = true },
    })
    expect(run).toBeDefined()
    run!.observe({ type: 'reasoning-delta', reasoningId: 'reasoning-1', delta: 'BAD' })
    await expect(run!.complete('BAD')).resolves.toMatchObject({
      guardId: 'example.attempt-guard/cot', code: 'cot.bad', retainedReasoning: 'BAD',
    })
    expect(aborted).toBe(true)
    await run!.dispose()
    await extensionHost.dispose('example.attempt-guard', 'server')

    await expect(registry.begin({
      attemptId: 'attempt-2', runId: 'run-2', agentSessionId: 'session-2',
      providerProfileId: 'provider-1', modelId: 'model-1', providerStep: 1, attempt: 1,
      delivery: 'complete', signal: hostController.signal, abortAttempt: () => {},
    })).resolves.toBeUndefined()
  })

  it('rejects activation without the agent.providerAttempts capability', async () => {
    const registry = createProviderAttemptGuardRegistry()
    const registerProviderAttemptGuard = vi.fn((guard, owner) => registry.register(guard, owner))
    const { extensionHost } = createExtensionHostHarness({ registerProviderAttemptGuard })
    await extensionHost.discover(createExtensionFixture('attempt-guard-denied', { manifest: manifest(false), source }))
    const result = await extensionHost.activate('example.attempt-guard', 'server')
    expect(result.instance?.state).toBe('activation_failed')
    expect(registerProviderAttemptGuard).not.toHaveBeenCalled()
  })
})
