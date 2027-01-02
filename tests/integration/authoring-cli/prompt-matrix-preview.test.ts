import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { officialFakeModelId } from '@loom-studio/ai-gateway'
import { createApplicationRuntime } from '@loom-studio/application-runtime'
import {
  createAgentStore,
  createNarrativeStore,
  createPromptResourceStore,
} from '@loom-studio/application-runtime/data'
import { createBlobStore } from '@loom-studio/kernel/asset-store'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import {
  parsePromptMatrixYaml,
  runPromptMatrix,
  type PromptMatrixBackend,
} from '@loom-studio/authoring-cli'
import { describe, expect, it, onTestFinished } from 'vitest'

function createRuntimeBackend() {
  let nextId = 0
  let nextTime = 0
  const createId = (prefix: string) => `${prefix}-${++nextId}`
  const now = () => `2026-12-20T01:00:${String(nextTime++).padStart(2, '0')}.000Z`
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now })
  const rootDirectory = mkdtempSync(join(tmpdir(), 'loom-wp04-matrix-'))
  const blobs = createBlobStore({ engine, rootDirectory, createId, now })
  onTestFinished(async () => {
    await engine.close()
    rmSync(rootDirectory, { recursive: true, force: true })
  })
  const documents = createSqliteDocumentStore({ engine })
  const agents = createAgentStore({ engine, createId, now })
  const narratives = createNarrativeStore({ engine, createId, now })
  const promptResources = createPromptResourceStore({ engine, createId, now })
  const runtime = createApplicationRuntime({
    blobs,
    agents,
    dataEngine: engine,
    documents,
    narratives,
    promptResources,
  })

  const backend: PromptMatrixBackend = {
    createNarrativeTimeline: input => runtime.createNarrativeTimeline(input),
    deleteNarrativeTimeline: input => runtime.deleteNarrativeTimeline(input),
    createAgentSession: input => runtime.createAgentSession(input),
    deleteAgentSession: input => runtime.deleteAgentSession(input),
    getStateSnapshot: input => runtime.getStateSnapshot(input),
    applyStateMutation: input => runtime.applyStateMutation(input),
    previewAgentTurn: input => runtime.previewAgentTurn(input),
  }

  return { engine, runtime, backend }
}

async function setupDynamicPromptWorld(runtime: ReturnType<typeof createRuntimeBackend>['runtime']) {
  await runtime.initialize()

  // Register dynamic macro provider #1: reads live timeline state & projects NPC detail vs overview
  runtime.extensionPorts.macroProviders.register({
    id: 'test.dynamic-rpg.npc_roster',
    name: 'npc_roster',
    sourceLabel: 'Dynamic RPG State Filter',
    resolve: context => {
      const npcs = (context.timeline?.npcs ?? {}) as Record<string, { present?: boolean; summary?: string; detail?: string }>
      const lines: string[] = []
      for (const [name, npc] of Object.entries(npcs)) {
        if (!npc) continue
        if (npc.present) {
          lines.push(`[在场详情] ${name}: ${npc.detail ?? ''}`)
        } else {
          lines.push(`[离场概览] ${name}: ${npc.summary ?? ''}`)
        }
      }
      return lines.length > 0 ? lines.join('\n') : '[在场详情] 当前无角色在场'
    },
  })

  // Register dynamic macro provider #2: unlocks secret clocktower plot prompt only when location+progress+kv flag all match
  runtime.extensionPorts.macroProviders.register({
    id: 'test.dynamic-rpg.clocktower_plot',
    name: 'clocktower_plot',
    sourceLabel: 'Dynamic RPG Plot Gate',
    resolve: context => {
      const location = context.timeline?.location
      const progress = typeof context.timeline?.progress === 'number' ? context.timeline.progress : 0
      const flags = (context.timeline?.flags ?? {}) as Record<string, unknown>
      if (location === 'clocktower' && progress >= 2 && flags.kv_clock_key === true) {
        return '[剧情解锁] 钟楼暗门开启：隐藏Boss现身。'
      }
      return ''
    },
  })

  const provider = await runtime.createProviderProfile({
    providerExtensionId: 'official.fake',
    displayName: 'Fake',
    config: {},
    enabledModelIds: [officialFakeModelId],
  })

  const presetRes = await runtime.createPromptResource({ resourceKind: 'preset', name: 'RPG Dynamic Preset' })
  const systemMsg = presetRes.resource.rootNode.children!.find(
    node => node.kind === 'message' && node.capabilities?.roleHint === 'system',
  )!
  await runtime.createPromptResourceAsset({
    resourceId: presetRes.resource.id,
    targetAssetId: systemMsg.id,
    position: 'inside',
    asset: {
      id: `${presetRes.resource.id}.status`,
      label: 'Dynamic Status & Plot Block',
      category: 'preset',
      kind: 'entry',
      body: '当前角色状态：\n{{npc_roster}}\n{{clocktower_plot}}',
    },
  })
  const latestPreset = await runtime.getPromptResource({ resourceId: presetRes.resource.id })
  const preset = (await runtime.updateAgentPreset({
    name: 'RPG Dynamic Preset',
    agentPresetId: presetRes.resource.id,
    expectedVersion: latestPreset.resource.version,
    model: { providerProfileId: provider.providerProfile.id, modelId: officialFakeModelId },
  })).agentPreset

  const card = (await runtime.createCard({
    name: 'Clocktower Mystery',
    opening: '夜幕降临。',
  })).card

  return { card, preset }
}

describe('WP-04 online dynamic prompt matrix preview & diff', () => {
  it('verifies NPC present detail/overview state macro filtering and cleans up debug timeline by default', async () => {
    const { runtime, backend } = createRuntimeBackend()
    const { card, preset } = await setupDynamicPromptWorld(runtime)

    const yamlText = [
      `card: ${card.id}`,
      `preset: ${preset.id}`,
      'cases:',
      '  - name: alice-present-bob-away',
      '    input: "环顾四周"',
      '    state:',
      '      npcs:',
      '        Alice: { present: true, summary: "酒馆老板娘", detail: "Alice正擦拭玻璃杯，袖口沾着机油。" }',
      '        Bob: { present: false, summary: "神秘钟表匠", detail: "Bob手里攥着黄铜钥匙。" }',
      '    expectContains:',
      '      - "[在场详情] Alice: Alice正擦拭玻璃杯"',
      '      - "[离场概览] Bob: 神秘钟表匠"',
      '    expectNotContains:',
      '      - "Bob手里攥着黄铜钥匙"',
      '    expectTokenUnder: 2000',
      '  - name: bob-enters-alice-leaves',
      '    input: "钟表匠走进来"',
      '    state:',
      '      npcs:',
      '        Alice: { present: false, summary: "酒馆老板娘", detail: "Alice正擦拭玻璃杯，袖口沾着机油。" }',
      '        Bob: { present: true, summary: "神秘钟表匠", detail: "Bob手里攥着黄铜钥匙。" }',
      '    expectContains:',
      '      - "[离场概览] Alice: 酒馆老板娘"',
      '      - "[在场详情] Bob: Bob手里攥着黄铜钥匙。"',
      '    expectNotContains:',
      '      - "Alice正擦拭玻璃杯"',
      '  - name: nobody-present-null-safe',
      '    input: "空无一人"',
      '    state:',
      '      npcs: {}',
      '    expectContains:',
      '      - "当前无角色在场"',
    ].join('\n')

    const spec = parsePromptMatrixYaml(yamlText)
    const result = await runPromptMatrix(backend, spec)

    expect(result.ok).toBe(true)
    expect(result.passedCases).toBe(3)
    expect(result.kept).toBe(false)
    expect(result.cases[1]?.diffFromPrevious?.addedLines.some(l => l.includes('Bob手里攥着黄铜钥匙'))).toBe(true)
    expect(result.cases[1]?.diffFromPrevious?.removedLines.some(l => l.includes('Alice正擦拭玻璃杯'))).toBe(true)

    // Debug timeline must be cleaned up automatically when --keep is false
    expect((await runtime.listNarrativeTimelines()).timelines).toHaveLength(0)
  })

  it('verifies 4-combination location x progress x flags.kv plot unlock truth table and supports --keep', async () => {
    const { runtime, backend } = createRuntimeBackend()
    const { card, preset } = await setupDynamicPromptWorld(runtime)

    const yamlText = [
      `card: ${card.id}`,
      `preset: ${preset.id}`,
      'cases:',
      '  - name: locked-wrong-location',
      '    input: "检查线索"',
      '    state:',
      '      location: tavern',
      '      progress: 2',
      '      flags: { kv_clock_key: true }',
      '    expectNotContains:',
      '      - "[剧情解锁] 钟楼暗门开启"',
      '  - name: locked-low-progress',
      '    input: "登上钟楼"',
      '    state:',
      '      location: clocktower',
      '      progress: 1',
      '      flags: { kv_clock_key: true }',
      '    expectNotContains:',
      '      - "[剧情解锁] 钟楼暗门开启"',
      '  - name: locked-missing-kv-flag',
      '    input: "摸索墙壁"',
      '    state:',
      '      location: clocktower',
      '      progress: 2',
      '      flags: { kv_clock_key: false }',
      '    expectNotContains:',
      '      - "[剧情解锁] 钟楼暗门开启"',
      '  - name: unlocked-all-conditions-met',
      '    input: "插入黄铜钥匙"',
      '    state:',
      '      location: clocktower',
      '      progress: 2',
      '      flags: { kv_clock_key: true }',
      '    expectContains:',
      '      - "[剧情解锁] 钟楼暗门开启：隐藏Boss现身。"',
    ].join('\n')

    const spec = parsePromptMatrixYaml(yamlText)
    const result = await runPromptMatrix(backend, spec, { keep: true })

    expect(result.ok).toBe(true)
    expect(result.passedCases).toBe(4)
    expect(result.kept).toBe(true)
    expect(result.timelineId).toBeTruthy()
    expect(result.cases[3]?.diffFromPrevious?.addedLines.some(l => l.includes('[剧情解锁] 钟楼暗门开启'))).toBe(true)

    // With --keep, debug timeline remains inspectable in runtime
    expect((await runtime.listNarrativeTimelines()).timelines.some(t => t.id === result.timelineId)).toBe(true)
  })
})
