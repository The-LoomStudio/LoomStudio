import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { officialFakeModelId } from '@loom-studio/ai-gateway'
import {
  createAgentToolRegistry,
  createApplicationRuntime,
  type ToolDefinition,
  type ToolRuntimeRegistration,
} from '@loom-studio/application-runtime'
import {
  createAgentStore,
  createNarrativeStore,
  createPromptResourceStore,
} from '@loom-studio/application-runtime/data'
import { createBlobStore } from '@loom-studio/kernel/asset-store'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createMemoryLogSink, createRootLogger } from '@loom-studio/logging'
import { describe, expect, it, onTestFinished } from 'vitest'

function createTestRuntime(agentTools = createAgentToolRegistry([])) {
  let nextId = 0
  let nextTime = 0
  const createId = (prefix: string) => `${prefix}-${++nextId}`
  const now = () => `2026-12-20T00:00:${String(nextTime++).padStart(2, '0')}.000Z`
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now })
  const rootDirectory = mkdtempSync(join(tmpdir(), 'loom-fake-debug-'))
  const blobs = createBlobStore({ engine, rootDirectory, createId, now })
  onTestFinished(async () => {
    await engine.close()
    rmSync(rootDirectory, { recursive: true, force: true })
  })
  const documents = createSqliteDocumentStore({ engine })
  const agents = createAgentStore({ engine, createId, now })
  const narratives = createNarrativeStore({ engine, createId, now })
  const promptResources = createPromptResourceStore({ engine, createId, now })
  const logs = createMemoryLogSink({ capacity: 200 })
  const logger = createRootLogger({ service: 'test', instanceId: 'test', sinks: [logs] })
  const runtime = createApplicationRuntime({
    blobs,
    agents,
    agentTools,
    dataEngine: engine,
    documents,
    narratives,
    promptResources,
    runtimeLogger: logger.child('runtime'),
    providerLogger: logger.child('provider'),
  })
  return { engine, documents, runtime, logs }
}

async function createFakeAgentSetup(
  runtime: ReturnType<typeof createTestRuntime>['runtime'],
  options?: { toolId?: string },
) {
  const provider = await runtime.createProviderProfile({
    providerExtensionId: 'official.fake',
    displayName: 'Official Fake',
    config: {},
    enabledModelIds: [officialFakeModelId],
  })
  const created = await runtime.createPromptResource({ resourceKind: 'preset', name: 'Debug Preset' })
  const systemMsg = created.resource.rootNode.children!.find(
    node => node.kind === 'message' && node.capabilities?.roleHint === 'system',
  )!
  await runtime.createPromptResourceAsset({
    resourceId: created.resource.id,
    targetAssetId: systemMsg.id,
    position: 'inside',
    asset: {
      id: `${created.resource.id}.instructions`,
      label: 'Instructions',
      category: 'preset',
      kind: 'entry',
      body: 'Follow instructions and call tools when needed.',
    },
  })
  if (options?.toolId) {
    await runtime.replacePresetToolMounts({
      presetId: created.resource.id,
      expectedMountIds: (await runtime.listPresetToolMounts({ presetId: created.resource.id })).mounts.map(m => m.id),
      mounts: [{ toolId: options.toolId, orderIndex: 0, defaultEnabled: true, provider: { order: 0 } }],
    })
  }
  const latest = await runtime.getPromptResource({ resourceId: created.resource.id })
  const profile = (await runtime.updateAgentPreset({
    name: 'Debug Preset',
    agentPresetId: created.resource.id,
    expectedVersion: latest.resource.version,
    model: { providerProfileId: provider.providerProfile.id, modelId: officialFakeModelId },
  })).agentPreset
  return { provider: provider.providerProfile, profile }
}

async function waitForCondition(predicate: () => boolean, timeoutMs = 2000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (!predicate()) {
    if (Date.now() > deadline) throw new Error('Timed out waiting for condition')
    await new Promise(resolve => setTimeout(resolve, 10))
  }
}

describe('Fake Provider debug controller & real runtime loop', () => {
  it('executes native tool_calls through the real Agent runtime, verifies turn-2 toolResultFor, and correlates observations and logs', async () => {
    const toolCallsObserved: Array<Record<string, unknown>> = []
    const tool: ToolDefinition = {
      id: 'debug/lookup_clue',
      owner: { namespace: 'debug' },
      name: 'lookup_clue',
      description: 'Look up a clue by topic.',
      input: {
        kind: 'structured',
        schema: {
          type: 'object',
          properties: { topic: { type: 'string' } },
          required: ['topic'],
        },
      },
      prompt: { provider: { order: 1 } },
    }
    const registration: ToolRuntimeRegistration = {
      toolId: tool.id,
      execute: ({ invocation }) => {
        toolCallsObserved.push(invocation.arguments as Record<string, unknown>)
        return {
          invocationId: invocation.id,
          toolId: invocation.toolId,
          status: 'completed',
          content: [{ type: 'text', text: 'CLUE_RESULT:key_in_clocktower' }],
        }
      },
    }

    const { runtime, logs } = createTestRuntime(createAgentToolRegistry([tool], [registration]))
    await runtime.initialize()
    const { profile } = await createFakeAgentSetup(runtime, { toolId: tool.id })
    const { session } = await runtime.createAgentSession({ agentPresetId: profile.id })

    const fakeDebug = runtime.extensionPorts.fakeDebug
    fakeDebug.registerScenario({
      id: 'tool-loop-scenario',
      version: 1,
      steps: [
        {
          id: 'step-call-tool',
          expect: {
            lastUserIncludes: 'clocktower',
            toolNamesInclude: ['lookup_clue'],
          },
          chunks: ['Checking ', 'clues...'],
          toolCalls: [
            { id: 'call-clue-1', name: 'lookup_clue', arguments: { topic: 'clocktower' } },
          ],
          finishReason: 'tool_call',
        },
        {
          id: 'step-final-reply',
          expect: {
            toolResultFor: {
              toolCallId: 'call-clue-1',
              toolName: 'lookup_clue',
              contentIncludes: 'CLUE_RESULT:key_in_clocktower',
            },
          },
          chunks: ['The key is ', 'hidden in the clocktower.'],
          finishReason: 'stop',
        },
      ],
    })

    const bound = fakeDebug.bindExecution({
      debugRunId: 'dbg-tool-loop',
      scenarioId: 'tool-loop-scenario',
      sessionId: session.id,
    })
    expect(bound.status).toBe('idle')

    const streamedEvents: Array<{ type: string; delta?: string; toolName?: string }> = []
    const result = await runtime.invokeAgentTurn(
      { agentSessionId: session.id, input: 'Investigate the clocktower.' },
      {
        agentRun: {
          runId: 'dbg-tool-loop-run',
          onEvent: event => {
            if (event.type === 'text-delta' || event.type === 'tool-input-delta') {
              streamedEvents.push(event as { type: string; delta?: string; toolName?: string })
            }
          },
        },
      },
    )

    expect(toolCallsObserved).toEqual([{ topic: 'clocktower' }])
    expect(result.entries.assistant.entry).toMatchObject({
      kind: 'message',
      role: 'assistant',
      content: 'The key is hidden in the clocktower.',
    })
    expect(streamedEvents.some(e => e.type === 'text-delta' && e.delta === 'The key is ')).toBe(true)
    expect(streamedEvents.some(e => e.type === 'tool-input-delta' && e.toolName === 'lookup_clue')).toBe(true)

    const execution = fakeDebug.getExecution('dbg-tool-loop')
    expect(execution).toMatchObject({
      debugRunId: 'dbg-tool-loop',
      scenarioId: 'tool-loop-scenario',
      status: 'completed',
      stepIndex: 2,
      totalSteps: 2,
    })

    const runObservations = (await runtime.listObservations({ kind: 'run', limit: 20 })).records
    expect(runObservations.length).toBeGreaterThanOrEqual(1)
    const runDetail = await runtime.getObservation({ id: runObservations[0]!.id })
    const debugObservations = (runDetail?.children ?? []).filter(item => item.debug?.debugRunId === 'dbg-tool-loop')
    expect(debugObservations).toHaveLength(2)
    expect(debugObservations.map(item => item.debug?.stepIndex).sort()).toEqual([0, 1])
    expect(debugObservations.every(item => item.debug?.simulated === true && item.debug?.scenarioId === 'tool-loop-scenario')).toBe(true)

    const completedLogs = logs.list().filter(entry => entry.event === 'provider.invoke.completed')
    expect(completedLogs.some(entry =>
      (entry.data?.debug as Record<string, unknown> | undefined)?.debugRunId === 'dbg-tool-loop'
      && (entry.data?.debug as Record<string, unknown> | undefined)?.simulated === true,
    )).toBe(true)
  })

  it('supports pauseBefore, pauseAfterChunk, step, and resume checkpoints', async () => {
    const { runtime } = createTestRuntime()
    await runtime.initialize()
    const { profile } = await createFakeAgentSetup(runtime)
    const { session } = await runtime.createAgentSession({ agentPresetId: profile.id })
    const fakeDebug = runtime.extensionPorts.fakeDebug

    fakeDebug.registerScenario({
      id: 'checkpoint-scenario',
      steps: [
        {
          pauseBefore: true,
          pauseAfterChunk: 0,
          chunks: ['part-1|', 'part-2'],
        },
        {
          chunks: ['turn-2-done'],
        },
      ],
    })
    fakeDebug.bindExecution({
      debugRunId: 'dbg-checkpoint',
      scenarioId: 'checkpoint-scenario',
      sessionId: session.id,
    })

    const receivedChunks: string[] = []
    const turn1 = runtime.invokeAgentTurn(
      { agentSessionId: session.id, input: 'Step 1' },
      {
        agentRun: {
          runId: 'dbg-checkpoint-run',
          onEvent: event => {
            if (event.type === 'text-delta') receivedChunks.push(event.delta)
          },
        },
      },
    )

    await waitForCondition(() => fakeDebug.getExecution('dbg-checkpoint')?.status === 'paused')
    expect(fakeDebug.getExecution('dbg-checkpoint')?.pauseReason).toBe('checkpoint-before')
    expect(receivedChunks).toEqual([])

    fakeDebug.step('dbg-checkpoint')
    await waitForCondition(() => fakeDebug.getExecution('dbg-checkpoint')?.pauseReason === 'checkpoint-mid-stream')
    expect(receivedChunks).toEqual(['part-1|'])

    fakeDebug.resume('dbg-checkpoint')
    const turn1Result = await turn1
    expect(turn1Result.entries.assistant.entry).toMatchObject({ content: 'part-1|part-2' })
    expect(receivedChunks).toEqual(['part-1|', 'part-2'])
    expect(fakeDebug.getExecution('dbg-checkpoint')?.status).toBe('idle')

    const turn2Result = await runtime.invokeAgentTurn({ agentSessionId: session.id, input: 'Step 2' })
    expect(turn2Result.entries.assistant.entry).toMatchObject({ content: 'turn-2-done' })
    expect(fakeDebug.getExecution('dbg-checkpoint')?.status).toBe('completed')
  })

  it('isolates concurrent executions sharing the same scenarioId across two sessions', async () => {
    const { runtime } = createTestRuntime()
    await runtime.initialize()
    const { profile } = await createFakeAgentSetup(runtime)
    const sessionA = (await runtime.createAgentSession({ agentPresetId: profile.id })).session
    const sessionB = (await runtime.createAgentSession({ agentPresetId: profile.id })).session
    const fakeDebug = runtime.extensionPorts.fakeDebug

    fakeDebug.registerScenario({
      id: 'shared-scenario',
      steps: [
        { delayMs: 25, text: 'reply-step-1' },
        { text: 'reply-step-2' },
      ],
    })
    fakeDebug.bindExecution({ debugRunId: 'dbg-a', scenarioId: 'shared-scenario', sessionId: sessionA.id })
    fakeDebug.bindExecution({ debugRunId: 'dbg-b', scenarioId: 'shared-scenario', sessionId: sessionB.id })

    const [resA1, resB1] = await Promise.all([
      runtime.invokeAgentTurn({ agentSessionId: sessionA.id, input: 'Hello A' }),
      runtime.invokeAgentTurn({ agentSessionId: sessionB.id, input: 'Hello B' }),
    ])
    expect(resA1.entries.assistant.entry).toMatchObject({ content: 'reply-step-1' })
    expect(resB1.entries.assistant.entry).toMatchObject({ content: 'reply-step-1' })
    expect(fakeDebug.getExecution('dbg-a')?.stepIndex).toBe(1)
    expect(fakeDebug.getExecution('dbg-b')?.stepIndex).toBe(1)

    const resA2 = await runtime.invokeAgentTurn({ agentSessionId: sessionA.id, input: 'Next A' })
    expect(resA2.entries.assistant.entry).toMatchObject({ content: 'reply-step-2' })
    expect(fakeDebug.getExecution('dbg-a')?.status).toBe('completed')
    expect(fakeDebug.getExecution('dbg-b')?.status).toBe('idle')
    expect(fakeDebug.getExecution('dbg-b')?.stepIndex).toBe(1)
  })

  it('aborts a paused execution cleanly and handles mid-stream injected errors', async () => {
    const { runtime } = createTestRuntime()
    await runtime.initialize()
    const { profile } = await createFakeAgentSetup(runtime)
    const sessionAbort = (await runtime.createAgentSession({ agentPresetId: profile.id })).session
    const sessionError = (await runtime.createAgentSession({ agentPresetId: profile.id })).session
    const fakeDebug = runtime.extensionPorts.fakeDebug

    fakeDebug.registerScenario({
      id: 'abort-scenario',
      steps: [{ pauseBefore: true, text: 'never-reached' }],
    })
    fakeDebug.bindExecution({
      debugRunId: 'dbg-abort',
      scenarioId: 'abort-scenario',
      sessionId: sessionAbort.id,
    })

    const abortedTurn = runtime.invokeAgentTurn({ agentSessionId: sessionAbort.id, input: 'Wait' })
    await waitForCondition(() => fakeDebug.getExecution('dbg-abort')?.status === 'paused')
    fakeDebug.abort('dbg-abort', 'Cancelled by debugger')
    await expect(abortedTurn).rejects.toThrow('Cancelled by debugger')
    expect(fakeDebug.getExecution('dbg-abort')?.status).toBe('aborted')

    fakeDebug.registerScenario({
      id: 'midstream-error-scenario',
      steps: [{
        chunks: ['partial-1', 'partial-2'],
        error: { message: 'Injected stream drop', code: 'E_FAKE_DROP', afterChunks: 1 },
      }],
    })
    fakeDebug.bindExecution({
      debugRunId: 'dbg-error',
      scenarioId: 'midstream-error-scenario',
      sessionId: sessionError.id,
    })

    const deltasBeforeError: string[] = []
    await expect(
      runtime.invokeAgentTurn(
        { agentSessionId: sessionError.id, input: 'Stream then drop' },
        {
          agentRun: {
            runId: 'dbg-error-run',
            onEvent: event => {
              if (event.type === 'text-delta') deltasBeforeError.push(event.delta)
            },
          },
        },
      ),
    ).rejects.toThrow('Injected stream drop')
    expect(deltasBeforeError).toEqual(['partial-1'])
    expect(fakeDebug.getExecution('dbg-error')).toMatchObject({
      status: 'failed',
      error: 'Injected stream drop',
    })
  })
})
