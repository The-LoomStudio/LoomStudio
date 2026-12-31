import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { mkdtempSync, rmSync } from 'node:fs'
import { describe, expect, it, onTestFinished } from 'vitest'
import { createBlobStore } from '@loom-studio/kernel/asset-store'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createAgentStore, createNarrativeStore, createPromptResourceStore } from '@loom-studio/application-runtime/data'
import { createApplicationRuntime, createNarrativeContextRegistry, createOfficialAgentToolRegistry } from '@loom-studio/application-runtime'
import type { VfsMutationPreview } from '../../../packages/application-runtime/src/vfs/types.js'

async function createStateVfsFixture(code: string) {
  let sequence = 0
  const createId = (prefix: string) => `${prefix}-${++sequence}`
  const now = () => '2026-12-30T00:00:00.000Z'
  const engine = createSqliteDataEngine({ filename: ':memory:', createId, now })
  const blobDirectory = mkdtempSync(join(tmpdir(), 'loom-vfs-state-guardrails-'))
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

  // Register global state definition with pattern constraint
  await runtime.upsertStateDefinition({
    definitionId: 'global.sessionCode',
    definition: {
      kind: 'global',
      path: 'global.sessionCode',
      label: 'Session Code',
      schema: {
        type: 'string',
        title: '会话编号',
        description: '三位数字字符串',
        pattern: '^[0-9]{3}$',
        examples: ['001', '042'],
      },
      default: '001',
    },
  })

  // Create card with ECS State contribution
  const { card } = await runtime.createCard({
    name: 'RPGCard',
    opening: { content: 'Adventure begins.' },
  })
  await runtime.updateCard({
    cardId: card.id,
    stateEntityTypes: [
      { id: 'character', collectionPath: 'entities.characters', label: '角色' },
    ],
    timelineStateEntities: [
      { typeId: 'character', entityId: 'hero' },
    ],
    stateTemplates: [
      {
        id: 'character.vitals',
        templateVersion: 1,
        componentKey: 'vitals',
        targetEntityTypeIds: ['character'],
        schema: {
          type: 'object',
          title: '生命状态',
          description: '角色核心数值与状态码',
          properties: {
            hp: { type: 'integer', minimum: 0, maximum: 100, description: '当前生命值' },
            rankCode: { type: 'string', pattern: '^[A-S][0-9]$', description: '评级代码，如 A1、S0', examples: ['A1', 'S0'] },
            note: { type: 'string', maxLength: 20 },
          },
          required: ['hp', 'rankCode'],
          additionalProperties: { type: 'string' },
        },
        initial: { hp: 80, rankCode: 'A1' },
      },
    ],
    timelineComponentMounts: [
      {
        templateId: 'character.vitals',
        templateVersion: 1,
        componentKey: 'vitals',
        target: { kind: 'entity', entity: { typeId: 'character', entityId: 'hero' } },
      },
    ],
  })

  const { timeline, branch } = await runtime.createNarrativeTimeline({ cardId: card.id })
  const { resource: preset } = await runtime.createPromptResource({ resourceKind: 'preset', name: 'StatePreset' })
  await runtime.replacePresetToolMounts({
    expectedMountIds: (await runtime.listPresetToolMounts({ presetId: preset.id })).mounts.map(m => m.id),
    presetId: preset.id,
    mounts: [{ toolId: 'official/codeact_json', defaultEnabled: true, orderIndex: 0 }],
  })
  const { providerProfile } = await runtime.createProviderProfile({
    providerExtensionId: 'official.openai-compatible', displayName: 'Test', config: {}, enabledModelIds: ['test'],
  })
  const { agentPreset } = await runtime.updateAgentPreset({
    name: 'StatePreset',
    agentPresetId: preset.id,
    expectedVersion: (await runtime.getPromptResource({ resourceId: preset.id })).resource.version,
    model: { providerProfileId: providerProfile.id, modelId: 'test' },
  })
  const { session } = await runtime.createAgentSession({ agentPresetId: agentPreset.id })
  return { runtime, engine, agents, session, timeline, branch, card }
}

function allowAllContext(approvals: VfsMutationPreview[] = []) {
  return {
    agentRun: {
      runId: 'vfs-state-guardrails-run',
      onEvent: () => {},
      onMutationApproval: async (preview: VfsMutationPreview) => {
        approvals.push(preview)
        return { decision: 'allow' as const }
      },
    },
  }
}

describe('State VFS Guardrails, @schema.yaml & ECS Usability', () => {
  it('exposes /state/@schema.yaml with ECS index, VFS paths, hard & soft constraints, plus dual-scope /state/global/', async () => {
    const f = await createStateVfsFixture(`
const rootLs = await ctx.ls('/state');
print('STATE_LS:' + rootLs);
const schemaYaml = await ctx.read('/state/@schema.yaml');
print('SCHEMA_YAML:' + schemaYaml);
const globalLs = await ctx.ls('/state/global');
print('GLOBAL_LS:' + globalLs);
const globalSchema = await ctx.read('/state/global/@schema.yaml');
print('GLOBAL_SCHEMA:' + globalSchema);
`)
    try {
      const approvals: VfsMutationPreview[] = []
      await f.runtime.invokeAgentTurn(
        {
          agentSessionId: f.session.id,
          input: 'Inspect state schema and global scope',
          narrativeTarget: { timelineId: f.timeline.id, branchId: f.branch.id },
        },
        allowAllContext(approvals),
      )
      const { entries } = await f.agents.getEntryPage({ agentSessionId: f.session.id, limit: 100 })
      const result = entries.find(e => e.entry.kind === 'tool-result')!.entry
      expect(result).toMatchObject({ status: 'completed' })
      const stdout = JSON.stringify(result)
      expect(stdout).toContain('@schema.yaml')
      expect(stdout).toContain('global/')
      expect(stdout).toContain('/state/data/entities/characters/hero/components/vitals/@value.yaml')
      expect(stdout).toContain('^[A-S][0-9]$')
      expect(stdout).toContain('评级代码')
      expect(stdout).toContain('global.sessionCode')
      expect(stdout).toContain('/state/global/data/sessionCode/@value.yaml')
      expect(stdout).toContain('^[0-9]{3}$')
      expect(stdout).toContain('scope: timeline')
      expect(stdout).toContain('entityTypes:')
      expect(stdout).toContain('componentSchemas:')
      expect(approvals).toHaveLength(0)
    } finally {
      f.engine.close()
    }
  })

  it('pre-validates State mutations before approval so invalid writes/creates/deletes fail fast with 0 approval prompts', async () => {
    const f = await createStateVfsFixture(`
const vitals = await ctx.readValue('/state/data/entities/characters/hero/components/vitals/@value.yaml');
const hp = await ctx.readValue('/state/data/entities/characters/hero/components/vitals/hp/@value.yaml');
const rankCode = await ctx.readValue('/state/data/entities/characters/hero/components/vitals/rankCode/@value.yaml');
print('INITIAL:' + JSON.stringify({ hp, rankCode, keys: Object.keys(vitals) }));

try {
  await ctx.write('/state/data/entities/characters/hero/components/vitals/hp/@value.yaml', 999);
} catch (err) {
  print('WRITE_MAX_ERR:' + err.code);
}

try {
  await ctx.write('/state/data/entities/characters/hero/components/vitals/rankCode/@value.yaml', 'INVALID');
} catch (err) {
  print('WRITE_PATTERN_ERR:' + err.code);
}

try {
  await ctx.create('/state/data/entities/characters/hero/components/vitals', { key: 'badExtra', value: 123 });
} catch (err) {
  print('CREATE_TYPE_ERR:' + err.code);
}

try {
  await ctx.delete('/state/data/entities/characters/hero/components/vitals/hp');
} catch (err) {
  print('DELETE_REQUIRED_ERR:' + err.code);
}
`)
    try {
      const approvals: VfsMutationPreview[] = []
      await f.runtime.invokeAgentTurn(
        {
          agentSessionId: f.session.id,
          input: 'Attempt invalid state mutations',
          narrativeTarget: { timelineId: f.timeline.id, branchId: f.branch.id },
        },
        allowAllContext(approvals),
      )
      const { entries } = await f.agents.getEntryPage({ agentSessionId: f.session.id, limit: 100 })
      const result = entries.find(e => e.entry.kind === 'tool-result')!.entry
      expect(result).toMatchObject({ status: 'completed' })
      const stdout = JSON.stringify(result)
      expect(stdout).toContain('WRITE_MAX_ERR:state.schema_maximum')
      expect(stdout).toContain('WRITE_PATTERN_ERR:state.schema_pattern')
      expect(stdout).toContain('CREATE_TYPE_ERR:state.schema_type')
      expect(stdout).toContain('DELETE_REQUIRED_ERR:state.schema_required')
      expect(approvals).toHaveLength(0)
    } finally {
      f.engine.close()
    }
  })

  it('supports single-key ctx.create and ctx.delete on State with baseline checks, duplicate guards, and dual-scope global writes', async () => {
    const f = await createStateVfsFixture(`
// 1. Create without reading parent fails
try {
  await ctx.create('/state/data/entities/characters/hero/components/vitals', { key: 'note', value: 'injured' });
} catch (err) {
  print('CREATE_NO_READ:' + err.code);
}

// 2. Read parent, reject duplicate key, then create new key
await ctx.readValue('/state/data/entities/characters/hero/components/vitals/@value.yaml');
try {
  await ctx.create('/state/data/entities/characters/hero/components/vitals', { key: 'hp', value: 50 });
} catch (err) {
  print('CREATE_DUP:' + err.code);
}
const created = await ctx.create('/state/data/entities/characters/hero/components/vitals', { key: 'note', value: 'injured' });
print('CREATED_PTR:' + created.pointer);

// 3. Read newly created key and delete it
const noteVal = await ctx.readValue('/state/data/entities/characters/hero/components/vitals/note/@value.yaml');
print('NOTE_VAL:' + noteVal);
const deleted = await ctx.delete('/state/data/entities/characters/hero/components/vitals/note');
print('DELETED_PTR:' + deleted.pointer);

// 4. Dual-scope: update global state via /state/global/data/...
const oldGlobal = await ctx.readValue('/state/global/data/sessionCode/@value.yaml');
print('GLOBAL_BEFORE:' + oldGlobal);
await ctx.write('/state/global/data/sessionCode/@value.yaml', '042');
const newGlobal = await ctx.readValue('/state/global/data/sessionCode/@value.yaml');
print('GLOBAL_AFTER:' + newGlobal);
`)
    try {
      const approvals: VfsMutationPreview[] = []
      await f.runtime.invokeAgentTurn(
        {
          agentSessionId: f.session.id,
          input: 'Create, delete timeline state key and update global state',
          narrativeTarget: { timelineId: f.timeline.id, branchId: f.branch.id },
        },
        allowAllContext(approvals),
      )
      const { entries } = await f.agents.getEntryPage({ agentSessionId: f.session.id, limit: 100 })
      const result = entries.find(e => e.entry.kind === 'tool-result')!.entry
      expect(result).toMatchObject({ status: 'completed' })
      const stdout = JSON.stringify(result)
      expect(stdout).toContain('CREATE_NO_READ:vfs.read_required')
      expect(stdout).toContain('CREATE_DUP:vfs.already_exists')
      expect(stdout).toContain('CREATED_PTR:/entities/characters/hero/components/vitals/note')
      expect(stdout).toContain('NOTE_VAL:injured')
      expect(stdout).toContain('DELETED_PTR:/entities/characters/hero/components/vitals/note')
      expect(stdout).toContain('GLOBAL_BEFORE:001')
      expect(stdout).toContain('GLOBAL_AFTER:042')

      expect(approvals.map(a => a.action)).toEqual(['create', 'delete', 'replace'])

      const finalTimelineState = await f.runtime.getStateSnapshot({ target: { scope: 'timeline', timelineId: f.timeline.id, branchId: f.branch.id } })
      const heroVitals = (finalTimelineState.snapshot.value as any).entities.characters.hero.components.vitals
      expect(heroVitals.note).toBeUndefined()
      expect(heroVitals.hp).toBe(80)

      const finalGlobalState = await f.runtime.getStateSnapshot({ target: { scope: 'global' } })
      expect((finalGlobalState.snapshot.value as any).sessionCode).toBe('042')
    } finally {
      f.engine.close()
    }
  })
})
