import { describe, expect, it, vi } from 'vitest'
import { projectDebugPreview, reconcileTokenSegments } from '../../../../apps/studio-client/src/features/debug-inspector/model/project-prompt-tree.js'
import { computeStreamMatches } from '../../../../apps/studio-client/src/features/debug-inspector/model/use-stream-search.js'
import { parsePatchExpression, parsePatchValue } from '../../../../apps/studio-client/src/features/debug-inspector/model/use-debug-preview.js'
import {
  createLoomDebugConsoleApi,
  isLoopbackHostname,
} from '../../../../apps/studio-client/src/features/debug-inspector/model/use-loom-debug-console.js'
import {
  getMountedRendererDebugSnapshots,
  recordMountedRendererDiagnostic,
  registerMountedRendererDebug,
  unregisterMountedRendererDebug,
} from '../../../../apps/studio-client/src/features/loom-scripts/runtime/sandbox-renderer-debug-registry.js'

describe('debug-inspector model', () => {
  it('projects token segments, active prompt tree, 4-bucket missed lore, macro spans and anomalies', () => {
    const projection = projectDebugPreview({
      messages: [
        { role: 'system', content: '当前好感度: 35，地点: 雾港码头，状态: ' },
        { role: 'user', content: '我推开了雾港酒馆的大门。' },
      ],
      tokenEstimate: {
        baseTokens: 1200,
        estimatedTokens: 1200,
        messages: [400, 100],
        tools: [200],
        basis: { encoding: 'o200k_base', implementation: 'gpt-tokenizer', implementationVersion: '4.0.0', algorithm: 'literal-text-v1', multiplier: 1 },
        scope: 'canonical-content-v1',
        uncounted: [],
      },
      toolExposures: [
        { name: 'read_state', description: '读取状态变量', parameters: { type: 'object' } },
      ],
      build: {
        messages: [
          { role: 'system', content: '当前好感度: 35，地点: 雾港码头，状态: ' },
          { role: 'user', content: '我推开了雾港酒馆的大门。' },
        ],
        messageFragments: [['frag-1'], []],
        sources: [
          {
            id: 'preset-root',
            title: '系统设定',
            nodeKind: 'preset',
            active: true,
            reason: 'always',
            reasonCode: 'matched',
            original: '当前好感度: {{timeline.affection}}',
            rendered: '当前好感度: 35，地点: 雾港码头，状态: ',
            fragmentIds: ['frag-1'],
          },
          {
            id: 'lore-cond',
            title: '守门人旧往事',
            activationKind: 'conditional',
            active: false,
            reason: 'condition failed',
            reasonCode: 'condition_failed',
            evaluatedFacts: [
              { path: 'timeline.affection', operator: 'gte', expected: 60, actual: 35, passed: false },
            ],
            original: '旧往事正文',
          },
          {
            id: 'lore-budget',
            title: '港口历史志',
            activationKind: 'keyword',
            active: false,
            reason: 'budget trimmed',
            reasonCode: 'budget_trimmed',
            original: '很长的历史志',
          },
          {
            id: 'lore-disabled',
            title: '废案设定',
            activationKind: 'keyword',
            active: false,
            reason: 'disabled',
            reasonCode: 'disabled',
            original: '已禁用内容',
          },
        ],
        variables: [
          { name: 'timeline.affection', path: 'timeline.affection', value: 35, source: 'timeline', hostId: 'preset-root' },
        ],
        variableSpans: [
          {
            hostId: 'preset-root',
            start: 7,
            end: 9,
            rawToken: '{{timeline.affection}}',
            requestedPath: 'timeline.affection',
            resolvedPath: 'timeline.affection',
            source: 'timeline',
            value: 35,
            isEmpty: false,
          },
          {
            hostId: 'preset-root',
            start: 23,
            end: 23,
            rawToken: '{{timeline.char_mood}}',
            requestedPath: 'timeline.char_mood',
            resolvedPath: 'timeline.char_mood',
            source: 'unresolved',
            value: '',
            isEmpty: true,
          },
        ],
      },
    })

    expect(projection.totalTokens).toBe(1200)
    expect(projection.tokenSegments).toHaveLength(5)
    expect(projection.tokenSegments.find(s => s.id === 'tools')?.tokens).toBe(200)
    expect(projection.tokenSegments.reduce((sum, s) => sum + s.tokens, 0)).toBe(1200)
    expect(projection.toolNodes).toHaveLength(1)
    expect(projection.promptTree).toHaveLength(1)
    expect(projection.missedLoreCount).toBe(3)
    expect(projection.missedLoreBuckets.find(b => b.id === 'condition_failed')?.items).toHaveLength(1)
    expect(projection.missedLoreBuckets.find(b => b.id === 'budget_trimmed')?.items).toHaveLength(1)
    expect(projection.missedLoreBuckets.find(b => b.id === 'disabled')?.items).toHaveLength(1)

    expect(projection.anomalies.some(a => a.id === 'empty-macro:timeline.char_mood')).toBe(true)
    expect(projection.anomalies.some(a => a.id === 'lore:budget_trimmed')).toBe(true)

    const affectionMacro = projection.macroRefs.find(m => m.name === 'timeline.affection')
    expect(affectionMacro?.occurrenceCount).toBe(1)
    expect(affectionMacro?.conditionCount).toBe(1)
    expect(affectionMacro?.readSites).toHaveLength(2)

    expect(projection.streamMessages[0]?.spans.length).toBeGreaterThanOrEqual(2)

    const scaledUp = reconcileTokenSegments({ preset: 300, memory: 0, lore: 100, narrative: 0, tools: 200 }, 800)
    expect(scaledUp.reduce((sum, s) => sum + s.tokens, 0)).toBe(800)
    expect(scaledUp.find(s => s.id === 'narrative')?.tokens).toBe(0)
    expect(scaledUp.find(s => s.id === 'tools')?.tokens).toBe(200)

    const scaledDown = reconcileTokenSegments({ preset: 600, memory: 200, lore: 400, narrative: 0, tools: 200 }, 500)
    expect(scaledDown.reduce((sum, s) => sum + s.tokens, 0)).toBe(500)
    expect(scaledDown.find(s => s.id === 'tools')?.tokens).toBe(200)

  })

  it('computes normalized stream search matches and parses state patch values', () => {
    const matches = computeStreamMatches([
      { index: 0, role: 'system', text: '雾港码头位于雾港南侧', sourceLabels: [], sourceIds: [], spans: [], estimatedTokens: 10 },
      { index: 1, role: 'user', text: '前往雾港酒馆', sourceLabels: [], sourceIds: [], spans: [], estimatedTokens: 6 },
    ], '雾港')

    expect(matches).toHaveLength(3)
    expect(matches[0]?.messageIndex).toBe(0)
    expect(matches[2]?.messageIndex).toBe(1)
    expect(matches[0]!.trackPosition).toBeLessThan(matches[2]!.trackPosition)

    expect(parsePatchValue('80')).toBe(80)
    expect(parsePatchValue('true')).toBe(true)
    expect(parsePatchValue('hello')).toBe('hello')
    expect(parsePatchExpression('flags.boss_unlocked = true')).toEqual({
      path: 'flags.boss_unlocked',
      rawValue: 'true',
      parsedValue: true,
    })
  })

  it('tracks mounted sandbox renderer wireContext and diagnostics and exposes frozen __loomDebug facade', async () => {
    expect(isLoopbackHostname('localhost')).toBe(true)
    expect(isLoopbackHostname('127.0.0.1')).toBe(true)
    expect(isLoopbackHostname('::1')).toBe(true)
    expect(isLoopbackHostname('[::1]')).toBe(true)
    expect(isLoopbackHostname('lan-host')).toBe(false)

    registerMountedRendererDebug({
      instanceId: 'inst-1',
      scriptDocumentId: 'script-1',
      documentVersion: 1,
      contributionId: 'hud-card',
      grantedCapabilities: ['state.read'],
      wireContext: {
        scriptSettings: {},
        identity: { scriptDocumentId: 'script-1', documentVersion: 1, contributionId: 'hud-card' },
        surface: 'narrative.timeline.tail',
        scope: { kind: 'timeline', key: 'tl-1' },
        inputs: [],
        host: { locale: 'zh-CN' },
      } as never,
    })
    recordMountedRendererDiagnostic('inst-1', { code: 'capability.denied', message: 'ui.notify denied' })

    const mounted = getMountedRendererDebugSnapshots()
    expect(mounted).toHaveLength(1)
    expect(mounted[0]).toMatchObject({
      instanceId: 'inst-1',
      contributionId: 'hud-card',
      lastDiagnostic: { code: 'capability.denied', message: 'ui.notify denied' },
    })

    const previewSpy = vi.fn().mockResolvedValue({ buildId: 'b-1', messages: [] })
    const envSpy = vi.fn().mockResolvedValue({ capturedAt: '2026-12-24T00:00:00Z', files: [], scripts: [] })
    const logsSpy = vi.fn().mockResolvedValue({ entries: [] })
    const fakeDebugMock = { status: vi.fn(), listExecutions: vi.fn() }

    const consoleApi = createLoomDebugConsoleApi({
      api: {
        agentSessions: { preview: previewSpy },
        observations: { getEnvironmentSnapshot: envSpy },
        logs: { list: logsSpy },
        fakeDebug: fakeDebugMock,
      } as never,
      getContext: () => ({
        endpoint: 'local-studio',
        timelineId: 'tl-1',
        branchId: 'br-1',
        agentSessionId: 'sess-1',
        activePresetId: 'preset-1',
      }),
      getCurrentInput: () => 'hello',
      getMacroSelections: () => undefined,
    })

    expect(Object.isFrozen(consoleApi)).toBe(true)
    expect(consoleApi.context().agentSessionId).toBe('sess-1')

    const snap = await consoleApi.snapshot()
    expect(envSpy).toHaveBeenCalledWith({
      timelineId: 'tl-1',
      branchId: 'br-1',
      agentSessionId: 'sess-1',
      presetId: 'preset-1',
    })
    expect(snap.mountedRenderers).toHaveLength(1)

    await consoleApi.preview({ statePatch: { affection: 90 }, presetIdOverride: 'preset-2' })
    expect(previewSpy).toHaveBeenCalledWith(expect.objectContaining({
      agentSessionId: 'sess-1',
      input: 'hello',
      allowEmptyInput: true,
      includeDebugTrace: true,
      persistObservation: false,
      presetIdOverride: 'preset-2',
      statePatch: { affection: 90 },
    }))

    await consoleApi.logs({ limit: 20 })
    expect(logsSpy).toHaveBeenCalledWith({ limit: 20 })

    unregisterMountedRendererDebug('inst-1')
    expect(getMountedRendererDebugSnapshots()).toHaveLength(0)
  })

  it('classifies token buckets by explicit target anchor before fallback rules', () => {
    const projection = projectDebugPreview({
      activePresetId: 'preset-a',
      messages: [
        { role: 'system', content: 'sys' },
      ],
      toolExposures: [
        { name: 'read_state', description: 'read', parameters: { type: 'object' } },
      ],
      build: {
        messages: [{ role: 'system', content: 'sys' }],
        messageFragments: [[]],
        sources: [
          {
            id: 'preset-entry',
            title: '助手行为',
            nodeKind: 'entry',
            resourceId: 'preset-a',
            targetAnchorIds: ['@preset.system'],
            active: true,
            reason: 'always',
            rendered: 'A'.repeat(320),
          },
          {
            id: 'lore-entry',
            title: '世界观设定',
            nodeKind: 'entry',
            resourceId: 'lore-1',
            targetAnchorIds: ['@lore.stable'],
            active: true,
            reason: 'always',
            rendered: 'B'.repeat(320),
          },
          {
            id: 'tool-entry',
            title: 'CodeAct',
            nodeKind: 'entry',
            resourceId: 'preset-a',
            targetAnchorIds: ['@chat.tools'],
            active: true,
            reason: 'always',
            rendered: 'C'.repeat(320),
          },
          {
            id: 'narrative-entry',
            title: 'Session History',
            nodeKind: 'entry',
            resourceId: 'session-1',
            targetAnchorIds: ['@chat.session'],
            active: true,
            reason: 'always',
            rendered: 'D'.repeat(320),
          },
          {
            id: 'memory-entry',
            title: 'Shared Workspace Memory',
            nodeKind: 'entry',
            resourceId: 'mem-1',
            targetAnchorIds: ['@memory.shared'],
            active: true,
            reason: 'always',
            rendered: 'E'.repeat(320),
          },
        ],
      },
    })

    const byId = Object.fromEntries(projection.tokenSegments.map(seg => [seg.id, seg.tokens]))
    expect(byId.preset).toBeGreaterThan(0)
    expect(byId.lore).toBeGreaterThan(0)
    expect(byId.tools).toBeGreaterThan(0)
    expect(byId.narrative).toBeGreaterThan(0)
    expect(byId.memory).toBeGreaterThan(0)
    expect(projection.tokenSegments.reduce((sum, seg) => sum + seg.tokens, 0)).toBe(projection.totalTokens)
  })
})
