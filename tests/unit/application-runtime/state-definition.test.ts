import { compileSimpleStateToCardConfig } from '@loom-studio/shared'
import {
  createStateArtifact,
  materializeTimelineState,
  materializeStateContribution,
  parseStateArtifact,
  validateStateDefinitionDraft,
  validateStateValue,
} from '@loom-studio/application-runtime'
import type { StateContribution, TimelineStateBinding, TimelineStateTemplateDraft } from '@loom-studio/application-runtime'
import { describe, expect, it } from 'vitest'

describe('state definitions', () => {
  it('rejects unsupported schema constraints instead of silently ignoring them', () => {
    expect(() => validateStateDefinitionDraft({ kind: 'timeline-template', templateVersion: 1,
      schema: { type: 'object', properties: { name: { type: 'string', format: 'email' } } }, initial: { name: 'unsafe' },
    })).toThrowError(expect.objectContaining({ code: 'state.schema_unsupported' }))
    expect(() => validateStateDefinitionDraft({ kind: 'timeline-template', templateVersion: 1,
      schema: { type: 'object', properties: { name: { type: 'string', 'x-editor': 'text' } } }, initial: { name: 'value' },
    })).not.toThrow()
  })

  it('validates string pattern constraints and rejects invalid regex definitions', () => {
    const draft = {
      kind: 'timeline-template' as const,
      templateVersion: 1,
      schema: {
        type: 'object',
        properties: {
          code: { type: 'string', pattern: '^[0-9]{1,3}$', description: 'Numeric code stored as string' },
        },
        required: ['code'],
      },
      initial: { code: '42' },
    }
    expect(() => validateStateDefinitionDraft(draft)).not.toThrow()
    expect(() => validateStateValue({ code: '100' }, draft.schema)).not.toThrow()
    expect(() => validateStateValue({ code: 'abc' }, draft.schema)).toThrowError(
      expect.objectContaining({ code: 'state.schema_pattern' }),
    )
    expect(() => validateStateDefinitionDraft({
      ...draft,
      schema: { type: 'object', properties: { code: { type: 'string', pattern: '[unclosed' } } },
    })).toThrowError(expect.objectContaining({ code: 'state.schema_invalid' }))
    expect(() => validateStateDefinitionDraft({
      ...draft,
      schema: { type: 'object', properties: { code: { type: 'string', pattern: 123 as unknown as string } } },
    })).toThrowError(expect.objectContaining({ code: 'state.schema_invalid' }))
  })
  it('materializes timeline bindings from template defaults and card overrides', () => {
    const result = materializeTimelineState({
      bindings: [{ path: 'characters.alice', templateId: 'person', templateVersion: 1, initial: { gold: 3 } }],
      templates: new Map([['person', {
        kind: 'timeline-template',
        templateVersion: 1,
        schema: {
          type: 'object',
          properties: { name: { type: 'string' }, gold: { type: 'number', minimum: 0 } },
          required: ['name', 'gold'],
          additionalProperties: false,
        },
        initial: { name: 'Alice', gold: 0 },
      }]]),
    })

    expect(result).toEqual({ characters: { alice: { name: 'Alice', gold: 3 } } })
  })

  it('supports nullable Schema types without accepting invalid known values', () => {
    const draft = { kind: 'timeline-template' as const, templateVersion: 1,
      schema: { type: 'object', properties: { hour: { type: ['integer', 'null'], minimum: 0, maximum: 23 } } },
      initial: { hour: null },
    }
    expect(() => validateStateDefinitionDraft(draft)).not.toThrow()
    expect(() => validateStateValue({ hour: 0 }, draft.schema)).not.toThrow()
    expect(() => validateStateValue({ hour: '0' }, draft.schema)).toThrow('Expected')
    expect(() => validateStateValue({ hour: 24 }, draft.schema)).toThrow('maximum')
    expect(() => validateStateDefinitionDraft({ ...draft, schema: { type: [] } })).toThrow('unsupported')
  })

  it('rejects invalid paths, duplicate bindings, and schema violations', () => {
    expect(() => validateStateDefinitionDraft({
      kind: 'global', path: 'user.name', schema: { type: 'string' },
    })).toThrowError(expect.objectContaining({ code: 'state.definition_path_invalid' }))
    expect(() => validateStateValue(-1, { type: 'number', minimum: 0 })).toThrowError(
      expect.objectContaining({ code: 'state.schema_minimum' }),
    )
    expect(() => materializeTimelineState({
      bindings: [
        { path: 'alice', templateId: 'person', templateVersion: 1 },
        { path: 'alice', templateId: 'person', templateVersion: 1 },
      ],
      templates: new Map([['person', {
        kind: 'timeline-template', templateVersion: 1, schema: { type: 'object' }, initial: {},
      }]]),
    })).toThrowError(expect.objectContaining({ code: 'state.binding_path_conflict' }))
    expect(() => validateStateDefinitionDraft({
      kind: 'timeline-template', templateVersion: 1,
      schema: { type: 'object', properties: { gold: 'not-a-schema' } }, initial: {},
    })).toThrowError(expect.objectContaining({ code: 'state.schema_invalid' }))
  })

  it('treats prototype-like binding segments as ordinary own State keys', () => {
    const result = materializeTimelineState({
      bindings: [{ path: 'safe.__proto__.component', templateId: 'value', templateVersion: 1 }],
      templates: new Map([['value', {
        kind: 'timeline-template', templateVersion: 1, schema: { type: 'object' }, initial: { enabled: true },
      }]]),
    })

    expect(Object.hasOwn(result.safe as object, '__proto__')).toBe(true)
    expect(JSON.parse(JSON.stringify(result))).toEqual(JSON.parse('{"safe":{"__proto__":{"component":{"enabled":true}}}}'))
    expect(({} as Record<string, unknown>).component).toBeUndefined()
  })

  it('rejects a wildcard binding that expands onto an already mounted component', () => {
    expect(() => materializeStateContribution({
      id: 'composed',
      entityTypes: [{ id: 'person', collectionPath: 'people' }],
      entities: [{ typeId: 'person', entityId: 'alice' }],
      templates: ['card.stats', 'extension.stats'].map(id => ({
        id, templateVersion: 1, schema: { type: 'object' }, initial: { owner: id },
      })),
      componentMounts: [{
        templateId: 'card.stats', templateVersion: 1, componentKey: 'stats',
        target: { kind: 'entity', entity: { typeId: 'person', entityId: 'alice' } },
      }],
      bindings: [{ path: 'people.*.components.stats', templateId: 'extension.stats', templateVersion: 1 }],
    })).toThrowError(expect.objectContaining({ code: 'state.binding_path_conflict' }))
  })

  it('supports multi-component assembly on the same entity and wildcard injection', () => {
    const templates = new Map<string, TimelineStateTemplateDraft>([
      ['core_stats', {
        kind: 'timeline-template' as const,
        templateVersion: 1,
        schema: {
          type: 'object',
          properties: { hp: { type: 'number' }, mp: { type: 'number' } },
        },
        initial: { hp: 100, mp: 50 },
      }],
      ['inventory', {
        kind: 'timeline-template' as const,
        templateVersion: 1,
        schema: {
          type: 'object',
          properties: { items: { type: 'array' } },
        },
        initial: { items: ['新手小刀'] },
      }],
      ['anatomy', {
        kind: 'timeline-template' as const,
        templateVersion: 1,
        schema: {
          type: 'object',
          properties: { head: { type: 'object' }, torso: { type: 'object' } },
        },
        initial: { head: { hp: 30 }, torso: { hp: 80 } },
      }],
      ['weather', {
        kind: 'timeline-template' as const,
        templateVersion: 1,
        schema: {
          type: 'object',
          properties: { type: { type: 'string' }, temp: { type: 'number' } },
        },
        initial: { type: '暴风雪', temp: -5 },
      }],
    ])

    const bindings: TimelineStateBinding[] = [
      // 1. 世界级环境组件
      { path: 'world.weather', templateId: 'weather', templateVersion: 1 },
      // 2. 精确挂载创建 Alice / Bob Entity 的 core-stats 组件
      { path: 'entities.characters.alice.components.core_stats', templateId: 'core_stats', templateVersion: 1, initial: { hp: 120 } },
      { path: 'entities.characters.alice.components.inventory', templateId: 'inventory', templateVersion: 1, initial: { items: ['银之法杖'] } },
      { path: 'entities.characters.bob.components.core_stats', templateId: 'core_stats', templateVersion: 1, initial: { hp: 150, mp: 10 } },
      // 3. 生理 Mod 通过 wildcard 为所有已存在的 Character Entity 挂载 anatomy 组件
      { path: 'entities.characters.*.components.anatomy', templateId: 'anatomy', templateVersion: 1 },
    ]

    const result = materializeTimelineState({ bindings, templates })

    expect(result).toEqual({
      world: {
        weather: { type: '暴风雪', temp: -5 },
      },
      entities: {
        characters: {
          alice: {
            components: {
              core_stats: { hp: 120, mp: 50 },
              inventory: { items: ['银之法杖'] },
              anatomy: { head: { hp: 30 }, torso: { hp: 80 } },
            },
          },
          bob: {
            components: {
              core_stats: { hp: 150, mp: 10 },
              anatomy: { head: { hp: 30 }, torso: { hp: 80 } },
            },
          },
        },
      },
    })
  })

  it('materializes explicit entities, component mounts, and soft entity references from one contribution', () => {
    const contribution: StateContribution = {
      id: 'card:ec-example',
      entityTypes: [
        { id: 'character', collectionPath: 'entities.characters', label: '角色' },
        { id: 'item', collectionPath: 'entities.items', label: '物品' },
      ],
      templates: [
        {
          id: 'character.identity',
          templateVersion: 1,
          componentKey: 'identity',
          targetEntityTypeIds: ['character'],
          schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
          initial: { name: '未命名角色' },
        },
        {
          id: 'character.vitals',
          templateVersion: 1,
          componentKey: 'vitals',
          targetEntityTypeIds: ['character'],
          schema: { type: 'object', properties: { hp: { type: 'number', minimum: 0 } }, required: ['hp'] },
          initial: { hp: 100 },
        },
        {
          id: 'character.inventory',
          templateVersion: 1,
          componentKey: 'inventory',
          targetEntityTypeIds: ['character'],
          schema: {
            type: 'object',
            properties: {
              items: {
                type: 'array',
                items: {
                  type: 'object',
                  'x-loom-entity-ref': { allowedTypeIds: ['item'] },
                },
              },
            },
            required: ['items'],
          },
          initial: { items: [] },
        },
        {
          id: 'item.identity',
          templateVersion: 1,
          componentKey: 'identity',
          targetEntityTypeIds: ['item'],
          schema: { type: 'object', properties: { name: { type: 'string' } }, required: ['name'] },
          initial: { name: '未命名物品' },
        },
      ],
      entities: [
        { typeId: 'character', entityId: 'alice' },
        { typeId: 'item', entityId: 'silver-sword' },
      ],
      componentMounts: [
        {
          templateId: 'character.identity', templateVersion: 1, componentKey: 'identity',
          target: { kind: 'entity', entity: { typeId: 'character', entityId: 'alice' } },
          initial: { name: 'Alice' },
        },
        {
          templateId: 'character.inventory', templateVersion: 1, componentKey: 'inventory',
          target: { kind: 'entity', entity: { typeId: 'character', entityId: 'alice' } },
          initial: {
            items: [
              { typeId: 'item', entityId: 'silver-sword' },
              { typeId: 'item', entityId: 'missing-potion' },
            ],
          },
        },
        {
          templateId: 'character.vitals', templateVersion: 1, componentKey: 'vitals',
          target: { kind: 'entity-type', typeId: 'character' },
        },
        {
          templateId: 'item.identity', templateVersion: 1, componentKey: 'identity',
          target: { kind: 'entity', entity: { typeId: 'item', entityId: 'silver-sword' } },
          initial: { name: '银之剑' },
        },
      ],
      bindings: [],
    }

    const artifact = createStateArtifact(contribution)
    expect(parseStateArtifact(JSON.parse(JSON.stringify(artifact)))).toEqual(artifact)

    const result = materializeStateContribution(contribution)
    expect(result.snapshot).toEqual({
      entities: {
        characters: {
          alice: {
            components: {
              identity: { name: 'Alice' },
              inventory: {
                items: [
                  { typeId: 'item', entityId: 'silver-sword' },
                  { typeId: 'item', entityId: 'missing-potion' },
                ],
              },
              vitals: { hp: 100 },
            },
          },
        },
        items: {
          'silver-sword': { components: { identity: { name: '银之剑' } } },
        },
      },
    })
    expect(result.referenceDiagnostics).toEqual([{
      code: 'state.entity_ref_unresolved',
      path: 'entities.characters.alice.components.inventory.items.1',
      reference: { typeId: 'item', entityId: 'missing-potion' },
    }])
    expect(result.components.map(component => component.path)).toEqual([
      'entities.characters.alice.components.identity',
      'entities.characters.alice.components.inventory',
      'entities.items.silver-sword.components.identity',
      'entities.characters.alice.components.vitals',
    ])
  })

  it('rejects prototype pollution segments in compileSimpleStateToCardConfig', () => {
    expect(() =>
      compileSimpleStateToCardConfig({
        initial: { hp: 10 },
        rules: { '__proto__.polluted': 'boolean' },
      }),
    ).toThrow(/Unsafe state rule path segment/)

    expect(() =>
      compileSimpleStateToCardConfig({
        initial: { hp: 10 },
        rules: { 'hp.constructor.prototype.polluted': 'boolean' },
      }),
    ).toThrow(/Unsafe state rule path segment/)
  })
})
