import { describe, expect, it, onTestFinished } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createId, createVariableRenderContext, nowIso, renderVariableMacros } from '@loom-studio/shared'
import { createBlobStore } from '@loom-studio/kernel/asset-store'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import {
  createAgentToolRegistry,
  createApplicationRuntime,
  evaluatePromptActivation,
  type ObservationBuild,
} from '@loom-studio/application-runtime'
import {
  createAgentStore,
  createNarrativeStore,
  createPromptResourceStore,
} from '@loom-studio/application-runtime/data'
import { compilePromptDataModel } from '../../../packages/application-runtime/src/prompt/prompt-build-pipeline.js'

function createRuntimeFixture() {
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now: nowIso })
  const documents = createSqliteDocumentStore({ engine })
  const promptResources = createPromptResourceStore({ engine })
  const agents = createAgentStore({ engine })
  const narratives = createNarrativeStore({ engine })
  const rootDirectory = mkdtempSync(join(tmpdir(), 'loom-debug-inspector-'))
  const blobs = createBlobStore({ engine, rootDirectory, createId, now: nowIso })
  onTestFinished(() => rmSync(rootDirectory, { recursive: true, force: true }))
  const runtime = createApplicationRuntime({
    dataEngine: engine,
    documents,
    promptResources,
    blobs,
    agents,
    narratives,
    gateway: {
      invokeChat: async () => ({
        provider: 'test',
        model: 'test',
        text: 'ok',
        message: { role: 'assistant', content: 'ok' },
      }),
    },
  })
  return { engine, documents, promptResources, agents, narratives, runtime }
}

describe('Debug Inspector Phase 1 backend contracts', () => {
  it('collects exact variable macro spans only when collectSpans is enabled', () => {
    const hotCtx = createVariableRenderContext({
      timeline: { affection: 35, char_mood: '' },
      computed: { user: { name: 'Lin' } },
    })
    const hotOut = renderVariableMacros('Hi {{user}}, aff={{timeline.affection}}, mood={{timeline.char_mood}}.', hotCtx, {
      hostId: 'node-1',
      stage: 'render',
    })
    expect(hotOut).toBe('Hi Lin, aff=35, mood=.')
    expect(hotCtx.trace.spans).toBeUndefined()

    const debugCtx = createVariableRenderContext({
      timeline: { affection: 35, char_mood: '' },
      computed: { user: { name: 'Lin' } },
    })
    debugCtx.collectSpans = true
    const debugOut = renderVariableMacros(
      'Hi {{user}}, aff={{timeline.affection}}, mood={{timeline.char_mood}}, fb={{missing_key ?? "fallback"}}, bad={{unknown_var}}.',
      debugCtx,
      { hostId: 'node-1', stage: 'render' },
    )
    expect(debugOut).toBe('Hi Lin, aff=35, mood=, fb=fallback, bad={{unknown_var}}.')
    const spans = debugCtx.trace.spans ?? []
    expect(spans).toHaveLength(5)

    expect(debugOut.slice(spans[0]!.start, spans[0]!.end)).toBe('Lin')
    expect(spans[0]).toMatchObject({ hostId: 'node-1', requestedPath: 'user', resolvedPath: 'computed.user.name', isEmpty: false })

    expect(debugOut.slice(spans[1]!.start, spans[1]!.end)).toBe('35')
    expect(spans[1]).toMatchObject({ requestedPath: 'timeline.affection', source: 'timeline', value: 35, isEmpty: false })

    expect(debugOut.slice(spans[2]!.start, spans[2]!.end)).toBe('')
    expect(spans[2]).toMatchObject({ requestedPath: 'timeline.char_mood', isEmpty: true })

    expect(debugOut.slice(spans[3]!.start, spans[3]!.end)).toBe('fallback')
    expect(spans[3]).toMatchObject({ requestedPath: 'missing_key', fallbackUsed: true, isEmpty: false })

    expect(debugOut.slice(spans[4]!.start, spans[4]!.end)).toBe('{{unknown_var}}')
    expect(spans[4]).toMatchObject({ requestedPath: 'unknown_var', source: 'unresolved', diagnosticCode: 'variable.path_missing' })
  })

  it('collects structured activation reasonCode and evaluatedFacts only when collectDetail is enabled', () => {
    const conditionActivation = {
      kind: 'condition' as const,
      conditions: [
        { fact: 'affection', gte: 60 },
        { fact: 'flags.boss_unlocked', equals: true },
      ],
    }

    const fast = evaluatePromptActivation({
      activation: conditionActivation,
      facts: { affection: 35, flags: { boss_unlocked: false } },
    })
    expect(fast.active).toBe(false)
    expect(fast.reasonCode).toBeUndefined()
    expect(fast.evaluatedFacts).toBeUndefined()

    const detailed = evaluatePromptActivation({
      activation: conditionActivation,
      facts: { affection: 35, flags: { boss_unlocked: false } },
      collectDetail: true,
    })
    expect(detailed.active).toBe(false)
    expect(detailed.reasonCode).toBe('condition_failed')
    expect(detailed.evaluatedFacts).toEqual([
      { path: 'affection', operator: 'gte', expected: 60, actual: 35, passed: false },
      { path: 'flags.boss_unlocked', operator: 'equals', expected: true, actual: false, passed: false },
    ])

    const keywordMissed = evaluatePromptActivation({
      activation: { kind: 'keyword', keywords: ['酒馆'] },
      currentInput: '雾港码头',
      collectDetail: true,
    })
    expect(keywordMissed.active).toBe(false)
    expect(keywordMissed.reasonCode).toBe('keyword_missed')

    const manual = evaluatePromptActivation({
      activation: { kind: 'manual' },
      collectDetail: true,
    })
    expect(manual.active).toBe(false)
    expect(manual.reasonCode).toBe('manual')
  })

  it('propagates activation detail into ObservationSource during compilePromptDataModel', () => {
    const observation: ObservationBuild = {}
    compilePromptDataModel({
      sourceNodes: [
        { id: 'root', sourceId: 'preset-1', parentId: null, displayName: 'Root', orderIndex: 0, kind: 'folder' },
        { id: 'slot', sourceId: 'preset-1', parentId: 'root', displayName: 'Lore', orderIndex: 0, kind: 'virtual', capabilities: { targetAnchorId: '@lore' } },
        { id: 'disabled-entry', sourceId: 'preset-1', parentId: 'root', displayName: 'Disabled', orderIndex: 1, kind: 'entry', enabled: false, body: 'nope' },
      ],
      contributions: [
        {
          id: 'lore-cond',
          sourceRef: { kind: 'lore', sourceId: 'lore-1', sourceNodeId: 'lore-cond' },
          content: 'Secret lore',
          capabilities: {
            targetAnchorId: '@lore',
            activation: { kind: 'condition', conditions: [{ fact: 'affection', gte: 60 }] },
          },
        },
      ],
      activationFacts: { affection: 35 },
      collectActivationDetail: true,
    }, observation)

    const condSource = observation.sources?.find(s => s.id === 'lore-cond')
    expect(condSource?.active).toBe(false)
    expect(condSource?.reasonCode).toBe('condition_failed')
    expect(condSource?.evaluatedFacts).toEqual([
      { path: 'affection', operator: 'gte', expected: 60, actual: 35, passed: false },
    ])

    const disabledSource = observation.sources?.find(s => s.id === 'disabled-entry')
    expect(disabledSource?.active).toBe(false)
    expect(disabledSource?.reasonCode).toBe('disabled')
  })

  it('previews an unbound Agent Preset without failing, emits preset.model_unbound diagnostic, and honors persistObservation: false', async () => {
    const { engine, runtime } = createRuntimeFixture()
    try {
      const { agentPreset } = await runtime.createAgentPreset({
        name: 'Unbound Preset',
      })
      expect(agentPreset.model).toBeUndefined()

      const { session } = await runtime.createAgentSession({ agentPresetId: agentPreset.id })
      const preview = await runtime.previewAgentTurn({
        agentSessionId: session.id,
        input: '',
        allowEmptyInput: true,
        includeDebugTrace: true,
        persistObservation: false,
      })

      expect(preview.messages.length).toBeGreaterThan(0)
      expect(preview.providerPayloadPreview).toBeUndefined()
      expect(preview.debugObservation).toBeDefined()
      expect(preview.promptBuildTrace.diagnostics).toContainEqual(
        expect.objectContaining({ code: 'preset.model_unbound' }),
      )

      // persistObservation: false must not leave a persisted build
      const persistedBuild = await runtime.getObservationBuild({ id: preview.buildId })
      expect(persistedBuild).toBeNull()
    } finally {
      await engine.close()
    }
  })

  it('supports what-if presetIdOverride and statePatch in memory without persisting state mutations', async () => {
    const { engine, promptResources, runtime } = createRuntimeFixture()
    try {
      const { agentPreset: primaryPreset } = await runtime.createAgentPreset({ name: 'Primary Preset' })
      const { agentPreset: altPreset } = await runtime.createAgentPreset({ name: 'Alt Preset' })

      const altResource = (await promptResources.getResource(altPreset.id))!
      await promptResources.mutateResource({
        actor: { kind: 'system', id: 'test' },
        reason: 'add-alt-entry',
        resourceId: altPreset.id,
        expectedVersion: altResource.version,
        mutations: [{
          kind: 'tree.replace',
          rootNode: {
            ...altResource.rootNode,
            children: [
              ...(altResource.rootNode.children ?? []),
              {
                id: 'alt-system-entry',
                kind: 'entry',
                label: 'Alt System',
                body: 'ALT_PRESET_MARKER affection={{timeline.affection}}',
              },
            ],
          },
        }],
      })

      const { card } = await runtime.createCard({ name: 'Hero' })
      const { timeline, branch } = await runtime.createNarrativeTimeline({ cardId: card.id, openingContent: 'Hello' })
      await runtime.applyStateMutation({
        target: { scope: 'timeline', timelineId: timeline.id, branchId: branch.id },
        operations: [{ op: 'set', path: '/affection', value: 35 }],
      })

      const { session } = await runtime.createAgentSession({
        agentPresetId: primaryPreset.id,
        timelineId: timeline.id,
      })

      const preview = await runtime.previewAgentTurn({
        agentSessionId: session.id,
        input: '',
        allowEmptyInput: true,
        presetIdOverride: altPreset.id,
        statePatch: { 'timeline.affection': 88 },
        includeDebugTrace: true,
        persistObservation: false,
      })

      const joined = preview.messages.map(m => (typeof m.content === 'string' ? m.content : '')).join('\n')
      expect(joined).toContain('ALT_PRESET_MARKER')
      expect(joined).toContain('affection=88')
      expect(preview.effectivePreset).toMatchObject({ id: altPreset.id, label: 'Alt Preset' })
      expect(preview.debugObservation?.variableSpans?.some(s => s.requestedPath === 'timeline.affection' && s.value === 88)).toBe(true)

      // Persisted state must remain untouched (35)
      const persisted = await runtime.getStateSnapshot({
        target: { scope: 'timeline', timelineId: timeline.id, branchId: branch.id },
      })
      expect((persisted.snapshot.value as Record<string, unknown>).affection).toBe(35)
    } finally {
      await engine.close()
    }
  })

  it('previews a preset with a mounted tool whose runtime handler is unregistered, retaining its schema and emitting tool.handler_unregistered warning', async () => {
    const engine = createSqliteDataEngine({ filename: ':memory:', createId, now: nowIso })
    const documents = createSqliteDocumentStore({ engine })
    const promptResources = createPromptResourceStore({ engine })
    const agents = createAgentStore({ engine })
    const narratives = createNarrativeStore({ engine })
    const rootDirectory = mkdtempSync(join(tmpdir(), 'loom-debug-inspector-tool-'))
    const blobs = createBlobStore({ engine, rootDirectory, createId, now: nowIso })
    onTestFinished(() => rmSync(rootDirectory, { recursive: true, force: true }))
    try {
      const toolId = 'official.the-world/read-world-state'
      const agentTools = createAgentToolRegistry([
        {
          id: toolId,
          owner: { namespace: 'official.the-world' },
          name: 'read_world_state',
          description: 'Read current world state for preview test',
          input: {
            kind: 'structured',
            schema: {
              type: 'object',
              properties: { key: { type: 'string' } },
              additionalProperties: false,
            },
          },
        },
      ])

      const runtime = createApplicationRuntime({
        dataEngine: engine,
        documents,
        promptResources,
        blobs,
        agents,
        narratives,
        agentTools,
        gateway: {
          invokeChat: async () => ({
            provider: 'test',
            model: 'test',
            text: 'ok',
            message: { role: 'assistant', content: 'ok' },
          }),
        },
      })

      const { agentPreset } = await runtime.createAgentPreset({ name: 'World Tool Preset' })
      const existingMounts = await promptResources.listPresetToolMounts({ presetResourceId: agentPreset.id })
      await promptResources.replacePresetToolMounts({
        actor: { kind: 'system', id: 'test' },
        reason: 'mount-unregistered-tool',
        presetResourceId: agentPreset.id,
        expectedMountIds: existingMounts.map(m => m.id),
        mounts: [
          {
            toolId,
            orderIndex: 0,
            defaultEnabled: true,
          },
        ],
      })

      const { session } = await runtime.createAgentSession({ agentPresetId: agentPreset.id })
      const preview = await runtime.previewAgentTurn({
        agentSessionId: session.id,
        input: '',
        allowEmptyInput: true,
        includeDebugTrace: true,
        persistObservation: false,
      })

      expect(preview.toolExposures.some(t => t.toolId === toolId && t.name === 'read_world_state')).toBe(true)
      expect(preview.promptBuildTrace.diagnostics).toContainEqual(
        expect.objectContaining({
          severity: 'warning',
          code: 'tool.handler_unregistered',
          toolId,
        }),
      )
    } finally {
      await engine.close()
    }
  })

  it('reads workspace and extension readonly VFS files on demand with truncation support', async () => {
    const { engine, runtime } = createRuntimeFixture()
    try {
      const { card } = await runtime.createCard({ name: 'VfsHero' })
      const { timeline, branch } = await runtime.createNarrativeTimeline({ cardId: card.id, openingContent: 'Start' })

      const readonlyRegistration = runtime.registerReadonlyFiles(
        {
          id: 'test-readonly-provider',
          root: '/test-ext',
          resolve: async () => [
            {
              path: '/test-ext/guide.md',
              kind: 'file',
              content: 'Extension Guide Content '.repeat(100),
            },
          ],
        },
        {
          target: { kind: 'global' },
          isAvailable: () => true,
        },
      )

      try {
        const snapshot = await runtime.getEnvironmentSnapshot({ timelineId: timeline.id, branchId: branch.id })
        expect(snapshot.files.some(f => f.path === '/workspace/MEMORY.md' && f.source === 'workspace')).toBe(true)
        expect(snapshot.files.some(f => f.path === '/test-ext/guide.md' && f.source === 'extension')).toBe(true)

        const memoryFile = await runtime.readEnvironmentVfsFile({
          timelineId: timeline.id,
          branchId: branch.id,
          path: '/workspace/MEMORY.md',
          source: 'workspace',
        })
        expect(memoryFile.path).toBe('/workspace/MEMORY.md')
        expect(memoryFile.source).toBe('workspace')
        expect(memoryFile.truncated).toBe(false)
        expect(typeof memoryFile.content).toBe('string')

        const extFile = await runtime.readEnvironmentVfsFile({
          timelineId: timeline.id,
          branchId: branch.id,
          path: '/test-ext/guide.md',
          source: 'extension',
          maxBytes: 1024,
        })
        expect(extFile.path).toBe('/test-ext/guide.md')
        expect(extFile.source).toBe('extension')
        expect(extFile.truncated).toBe(true)
        expect(Buffer.byteLength(extFile.content, 'utf8')).toBeLessThanOrEqual(1024)
      } finally {
        readonlyRegistration.dispose()
      }
    } finally {
      await engine.close()
    }
  })

  it('enforces loopback address check for fakeDebug gate', async () => {
    const { isLoopbackRemoteAddress } = await import('../../../apps/studio-server/src/rpc/trpc/services.js')
    expect(isLoopbackRemoteAddress('127.0.0.1')).toBe(true)
    expect(isLoopbackRemoteAddress('::1')).toBe(true)
    expect(isLoopbackRemoteAddress('::ffff:127.0.0.1')).toBe(true)
    expect(isLoopbackRemoteAddress('localhost')).toBe(true)
    expect(isLoopbackRemoteAddress('192.168.1.50')).toBe(false)
    expect(isLoopbackRemoteAddress('10.0.0.1')).toBe(false)
    expect(isLoopbackRemoteAddress(undefined)).toBe(false)
    expect(isLoopbackRemoteAddress('')).toBe(false)
  })
})
