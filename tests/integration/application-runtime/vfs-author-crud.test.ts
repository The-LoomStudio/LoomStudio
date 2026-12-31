import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createBlobStore } from '@loom-studio/kernel/asset-store'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createAgentStore, createNarrativeStore, createPromptResourceStore } from '@loom-studio/application-runtime/data'
import { createApplicationRuntime, createNarrativeContextRegistry, createOfficialAgentToolRegistry } from '@loom-studio/application-runtime'
import { listVfs } from '../../../packages/application-runtime/src/vfs/read.js'
import { renderCodeActTutorial } from '../../../packages/application-runtime/src/agents/codeact/prompts.js'
import type { VfsMutationPreview } from '../../../packages/application-runtime/src/vfs/types.js'

async function createRuntimeFixture(code: string) {
  let sequence = 0
  const createId = (prefix: string) => `${prefix}-${++sequence}`
  const now = () => '2026-12-30T00:00:00.000Z'
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now })
  const blobDirectory = mkdtempSync(join(tmpdir(), 'loom-vfs-author-crud-'))
  onTestFinished(() => rmSync(blobDirectory, { recursive: true, force: true }))
  const blobs = createBlobStore({ engine, rootDirectory: blobDirectory, createId, now })
  const agents = createAgentStore({ engine, createId, now })
  const narratives = createNarrativeStore({ engine, createId, now })
  const narrativeContext = createNarrativeContextRegistry()
  let callCount = 0
  const runtime = createApplicationRuntime({
    blobs, dataEngine: engine, documents: createSqliteDocumentStore({ engine }),
    agents, narratives, narrativeContext,
    promptResources: createPromptResourceStore({ engine, createId, now }),
    agentTools: createOfficialAgentToolRegistry(),
    gateway: {
      invokeChat: async () => {
        callCount += 1
        if (callCount > 1) {
          return {
            provider: 'test', model: 'test',
            message: { role: 'assistant', content: 'DONE' }, text: 'DONE', finishReason: 'stop',
          }
        }
        return {
          provider: 'test', model: 'test', text: '', finishReason: 'tool_call',
          message: {
            role: 'assistant', content: '',
            tool_calls: [{
              id: 'call-1', type: 'function',
              function: { name: 'codeact_json', arguments: JSON.stringify({ code }) },
            }],
          },
        }
      },
    },
  })
  await runtime.initialize()
  const { resource: preset } = await runtime.createPromptResource({ resourceKind: 'preset', name: 'MainPreset' })
  await runtime.replacePresetToolMounts({
    expectedMountIds: (await runtime.listPresetToolMounts({ presetId: preset.id })).mounts.map(m => m.id),
    presetId: preset.id,
    mounts: [{ toolId: 'official/codeact_json', defaultEnabled: true, orderIndex: 0 }],
  })
  const { resource: mountedLore } = await runtime.createPromptResource({ resourceKind: 'lore', name: 'MountedLore' })
  await runtime.createPromptResourceAsset({
    resourceId: mountedLore.id, targetAssetId: mountedLore.rootNode.id, position: 'inside',
    asset: { id: 'lore-entry-1', kind: 'entry', label: 'HeroStyle', body: '冷峻克制', capabilities: { targetAnchorId: '@lore.stable' } },
  })
  await runtime.replaceLoreMounts({
    expectedMountIds: (await runtime.listLoreMounts({ source: { kind: 'preset', id: preset.id } })).mounts.map(m => m.id),
    source: { kind: 'preset', id: preset.id },
    loreResourceIds: [mountedLore.id],
  })
  const { providerProfile } = await runtime.createProviderProfile({
    providerExtensionId: 'official.openai-compatible', displayName: 'Test', config: {}, enabledModelIds: ['test'],
  })
  const { agentPreset } = await runtime.updateAgentPreset({
    name: 'MainPreset',
    agentPresetId: preset.id,
    expectedVersion: (await runtime.getPromptResource({ resourceId: preset.id })).resource.version,
    model: { providerProfileId: providerProfile.id, modelId: 'test' },
  })
  const { session } = await runtime.createAgentSession({ agentPresetId: agentPreset.id })
  return { runtime, engine, agents, session, preset, mountedLore }
}

function allowAllContext(approvals: VfsMutationPreview[] = []) {
  return {
    agentRun: {
      runId: 'vfs-author-crud-run',
      onEvent: () => {},
      onMutationApproval: async (preview: VfsMutationPreview) => {
        approvals.push(preview)
        return { decision: 'allow' as const }
      },
    },
  }
}

describe('VFS Author Mode CRUD & Three-Bucket Architecture', () => {
  it('BI-1: isolates play view, emits compact live status headers, and sorts /context by unread priority', () => {
    const entries = [
      { path: '/', kind: 'directory' as const },
      { path: '/context', kind: 'directory' as const },
      { path: '/context/AlreadyInPrompt.md', kind: 'file' as const, state: 'injected' as const, content: 'A' },
      { path: '/context/AgentOnly.md', kind: 'file' as const, state: 'agent-only' as const, content: 'B' },
      { path: '/context/HiddenLore.md', kind: 'file' as const, state: 'not-triggered' as const, content: 'C' },
    ]
    const text = listVfs(entries, ['/context'], {
      text: 'injected=1, not-triggered=1, agent-only=1',
      data: { injected: 1, notTriggered: 1, agentOnly: 1 },
    }) as string
    const lines = text.split('\n')
    expect(lines[0]).toBe('/context  [injected=1, not-triggered=1, agent-only=1]')
    expect(lines[1]).toContain('HiddenLore.md [not-triggered]')
    expect(lines[2]).toContain('AgentOnly.md [agent-only]')
    expect(lines[3]).toContain('AlreadyInPrompt.md [injected]')

    const tutorial = renderCodeActTutorial({ writable: true, narrative: false })
    expect(tutorial).toContain('/resources/mounted/')
    expect(tutorial).toContain('/resources/library/')
    expect(tutorial).toContain('@resource.yaml')
    expect(tutorial).toContain('/session/macros.yaml')
    expect(tutorial).toContain('[injected]')
  })

  it('BI-2: exposes standalone library presets/lore and other cards in global author mode with structured approval summary', async () => {
    const f = await createRuntimeFixture(`
const playRes = await ctx.ls('/resources');
print('PLAY:' + playRes);
await ctx.setAuthorMode(true, 'global');
const globalRes = await ctx.ls('/resources');
print('GLOBAL:' + globalRes);
const libPresets = await ctx.ls('/resources/library/presets');
const libLore = await ctx.ls('/resources/library/lore');
const cards = await ctx.ls('/resources/cards');
print('LIB_PRESETS:' + libPresets);
print('LIB_LORE:' + libLore);
print('CARDS:' + cards);
`)
    try {
      await f.runtime.createPromptResource({ resourceKind: 'preset', name: 'StandalonePreset' })
      await f.runtime.createPromptResource({ resourceKind: 'lore', name: 'StandaloneLore' })
      const { card } = await f.runtime.createCard({ name: 'SideCard' })
      const { resource: cardLore } = await f.runtime.createPromptResource({ resourceKind: 'lore', name: 'SideCardLore' })
      await f.runtime.updateCardPromptResources({
        cardId: card.id,
        expectedVersion: (await f.runtime.getCard({ cardId: card.id })).card.version,
        promptResourceIds: [cardLore.id],
      })

      const approvals: VfsMutationPreview[] = []
      await f.runtime.invokeAgentTurn({ agentSessionId: f.session.id, input: 'Inspect global buckets' }, allowAllContext(approvals))
      const { entries } = await f.agents.getEntryPage({ agentSessionId: f.session.id, limit: 100 })
      const result = entries.find(e => e.entry.kind === 'tool-result')!.entry
      expect(result).toMatchObject({ status: 'completed' })
      const output = JSON.stringify(result)
      expect(output).toContain('mode=play')
      expect(output).not.toContain('PLAY:/resources  [mode=play, mounted=2]\\n  library/')
      expect(output).toContain('mode=author:global')
      expect(output).toContain('StandalonePreset/')
      expect(output).toContain('StandaloneLore/')
      expect(output).toContain('SideCard/')

      const authorApproval = approvals.find(a => a.action === 'author-mode')
      expect(authorApproval?.authorScope).toBe('global')
      expect(authorApproval?.authorSummary).toMatchObject({
        mountedCount: 2,
        libraryPresetCount: expect.any(Number),
        libraryLoreCount: expect.any(Number),
        cardCount: 1,
        cardResourceCount: 1,
      })
      expect(authorApproval!.authorSummary!.libraryPresetCount).toBeGreaterThanOrEqual(1)
      expect(authorApproval!.authorSummary!.libraryLoreCount).toBeGreaterThanOrEqual(1)
    } finally {
      f.engine.close()
    }
  })

  it('BI-3: reads and writes @resource.yaml, enforces read-only toolMounts, and updates /session/macros.yaml', async () => {
    const f = await createRuntimeFixture(`
await ctx.setAuthorMode(true);
const cfg = await ctx.read('/resources/mounted/MainPreset/@resource.yaml');
print('CFG_BEFORE:' + cfg);
try {
  await ctx.write('/resources/mounted/MainPreset/@resource.yaml', cfg.replace('official/codeact_json', 'official/hacked'));
} catch (err) {
  print('TOOL_MOUNT_ERR:' + err.code);
}
const updatedCfg = cfg
  .replace('useGlobalLore: true', 'useGlobalLore: false')
  .replace('writing.style: 语言自然流畅，贴合当前视角与人物性格，少用空泛总结和重复修辞。', 'writing.style: 冷峻克制');
await ctx.write('/resources/mounted/MainPreset/@resource.yaml', updatedCfg);
print('CFG_AFTER:' + await ctx.read('/resources/mounted/MainPreset/@resource.yaml'));
const sessionMacros = await ctx.read('/session/macros.yaml');
print('SESSION_MACROS_BEFORE:' + sessionMacros);
await ctx.write('/session/macros.yaml', 'preset:\\n  writing_style: 诗意舒缓\\ncard: {}\\n');
print('SESSION_MACROS_AFTER:' + await ctx.read('/session/macros.yaml'));
`)
    try {
      const { card } = await f.runtime.createCard({ name: 'NovelCard', opening: 'Start' })
      const { timeline } = await f.runtime.createNarrativeTimeline({ cardId: card.id })
      const approvals: VfsMutationPreview[] = []
      await f.runtime.invokeAgentTurn(
        { agentSessionId: f.session.id, input: 'Update resource config and session macros', narrativeTarget: { timelineId: timeline.id } },
        allowAllContext(approvals),
      )
      const { entries } = await f.agents.getEntryPage({ agentSessionId: f.session.id, limit: 100 })
      const result = entries.find(e => e.entry.kind === 'tool-result')!.entry
      expect(result).toMatchObject({ status: 'completed' })
      const text = JSON.stringify(result)
      expect(text).toContain('TOOL_MOUNT_ERR:vfs.readonly_field')
      expect(text).toContain('useGlobalLore: false')
      expect(text).toContain('writing.style: 冷峻克制')
      expect(text).toContain('sourceId: 诗意舒缓')
    } finally {
      f.engine.close()
    }
  })

  it('BI-4: creates empty library resources, copies/moves same-kind nodes across resources atomically, and blocks cross-kind transfer', async () => {
    const f = await createRuntimeFixture(`
await ctx.setAuthorMode(true, 'global');
const created = await ctx.create('/resources/library/lore', { label: 'TargetLore' });
print('CREATED_LORE:' + created.label);
await ctx.read('/resources/mounted/MountedLore/HeroStyle.md.meta.yaml');
await ctx.read('/resources/library/lore/TargetLore/@meta.yaml');
await ctx.read('/resources/mounted/MainPreset/@meta.yaml');

try {
  await ctx.copy('/resources/mounted/MountedLore/HeroStyle.md', '/resources/mounted/MainPreset');
} catch (err) {
  print('CROSS_KIND_COPY:' + err.code);
}
try {
  await ctx.move('/resources/mounted/MountedLore/HeroStyle.md', '/resources/mounted/MainPreset', 0);
} catch (err) {
  print('CROSS_KIND_MOVE:' + err.code);
}

const copied = await ctx.copy('/resources/mounted/MountedLore/HeroStyle.md', '/resources/library/lore/TargetLore', { name: 'CopiedStyle' });
print('COPIED:' + copied.modified);

await ctx.read('/resources/mounted/MountedLore/HeroStyle.md.meta.yaml');
await ctx.read('/resources/library/lore/TargetLore/@meta.yaml');
const moved = await ctx.move('/resources/mounted/MountedLore/HeroStyle.md', '/resources/library/lore/TargetLore', 0);
print('MOVED:' + moved.modified);
`)
    try {
      const approvals: VfsMutationPreview[] = []
      await f.runtime.invokeAgentTurn({ agentSessionId: f.session.id, input: 'Transfer lore entries' }, allowAllContext(approvals))
      const { entries } = await f.agents.getEntryPage({ agentSessionId: f.session.id, limit: 100 })
      const result = entries.find(e => e.entry.kind === 'tool-result')!.entry
      expect(result).toMatchObject({ status: 'completed' })
      const text = JSON.stringify(result)
      expect(text).toContain('CREATED_LORE:TargetLore')
      expect(text).toContain('CROSS_KIND_COPY:vfs.cross_resource_kind_mismatch')
      expect(text).toContain('CROSS_KIND_MOVE:vfs.cross_resource_kind_mismatch')
      expect(text).toContain('COPIED:true')
      expect(text).toContain('MOVED:true')

      const sourceAfter = (await f.runtime.getPromptResource({ resourceId: f.mountedLore.id })).resource
      expect(sourceAfter.rootNode.children ?? []).toHaveLength(0)

      const allLore = (await f.runtime.listPromptResources({ resourceKind: 'lore' })).resources
      const targetLore = allLore.find(r => r.rootNode.label === 'TargetLore')!
      const targetFull = (await f.runtime.getPromptResource({ resourceId: targetLore.id })).resource
      const labels = (targetFull.rootNode.children ?? []).map(n => n.label)
      expect(labels).toContain('CopiedStyle')
      expect(labels).toContain('HeroStyle')
    } finally {
      f.engine.close()
    }
  })

  it('BI-5: blocks deleting or disabling the last active @chat.input anchor in a Preset', async () => {
    const f = await createRuntimeFixture(`
await ctx.setAuthorMode(true);
async function findChatInput(dir) {
  const listing = await ctx.ls(dir, { format: 'json' });
  for (const item of listing.entries) {
    if (item.path.endsWith('.meta.yaml') || item.path.endsWith('/@meta.yaml')) {
      const content = await ctx.read(item.path);
      if (content.includes('@chat.input')) {
        return { metaPath: item.path, nodePath: item.path.endsWith('/@meta.yaml') ? item.path.slice(0, -'/@meta.yaml'.length) : item.path.slice(0, -'.meta.yaml'.length), content };
      }
    } else if (item.kind === 'directory') {
      const found = await findChatInput(item.path);
      if (found) return found;
    }
  }
  return null;
}
const target = await findChatInput('/resources/mounted/MainPreset');
print('FOUND:' + Boolean(target));
try {
  await ctx.delete(target.nodePath);
} catch (err) {
  print('DELETE_ERR:' + err.code);
}
try {
  await ctx.write(target.metaPath, target.content + '\\nenabled: false\\n');
} catch (err) {
  print('DISABLE_ERR:' + err.code);
}
`)
    try {
      const approvals: VfsMutationPreview[] = []
      await f.runtime.invokeAgentTurn({ agentSessionId: f.session.id, input: 'Attempt to break preset skeleton' }, allowAllContext(approvals))
      const { entries } = await f.agents.getEntryPage({ agentSessionId: f.session.id, limit: 100 })
      const result = entries.find(e => e.entry.kind === 'tool-result')!.entry
      expect(result).toMatchObject({ status: 'completed' })
      const text = JSON.stringify(result)
      expect(text).toContain('FOUND:true')
      expect(text).toContain('DELETE_ERR:vfs.preset_skeleton_invalid')
      expect(text).toContain('DISABLE_ERR:vfs.preset_skeleton_invalid')
    } finally {
      f.engine.close()
    }
  })
})
