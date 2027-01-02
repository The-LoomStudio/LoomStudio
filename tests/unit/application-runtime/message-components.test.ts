import { describe, expect, it } from 'vitest'
import {
  BUILTIN_COMPONENT_TYPES,
  createAgentToolRegistry,
  createMessageComponentRegistry,
} from '@loom-studio/application-runtime'
import { collectPromptInputs } from '../../../packages/application-runtime/src/cards/card-bundle-codec.js'
import { compilePromptDataModel, type PromptDataModel } from '../../../packages/application-runtime/src/prompt/prompt-build-pipeline.js'

describe('ECS Message Components & DeepSeek Turn-1 multi-step presets', () => {
  it('compiles a full DeepSeek Turn-1 multi-step preset with reasoning_content and atomic tool_exchange pairs', () => {
    const model: PromptDataModel = {
      sourceNodes: [
        {
          id: 'root',
          sourceId: 'preset-ds',
          parentId: null,
          displayName: 'DeepSeek Preset',
          orderIndex: 1,
          kind: 'module',
          enabled: true,
        },
        {
          id: 'msg-user-1',
          sourceId: 'preset-ds',
          parentId: 'root',
          displayName: 'User Turn 1',
          orderIndex: 1,
          kind: 'message',
          enabled: true,
          capabilities: { roleHint: 'user' },
        },
        {
          id: 'entry-user-1',
          sourceId: 'preset-ds',
          parentId: 'msg-user-1',
          displayName: 'Question 1',
          orderIndex: 1,
          kind: 'entry',
          enabled: true,
          body: '问题 1：初始化舞台状态',
        },
        {
          id: 'msg-step-1-1',
          sourceId: 'preset-ds',
          parentId: 'root',
          displayName: 'Assistant Step 1.1',
          orderIndex: 2,
          kind: 'message',
          enabled: true,
          capabilities: { roleHint: 'assistant' },
          metadata: {
            components: [
              {
                type: BUILTIN_COMPONENT_TYPES.reasoningContent,
                data: { text: '思维链 1.1：先调用 stage_init' },
              },
              {
                type: BUILTIN_COMPONENT_TYPES.toolExchange,
                data: {
                  toolName: 'stage_init',
                  callId: 'call_step_1_1',
                  arguments: { mode: 'narrative' },
                  resultContent: '{"ok":true,"stage":"ready"}',
                },
              },
            ],
          },
        },
        {
          id: 'msg-step-1-2',
          sourceId: 'preset-ds',
          parentId: 'root',
          displayName: 'Assistant Step 1.2',
          orderIndex: 3,
          kind: 'message',
          enabled: true,
          capabilities: { roleHint: 'assistant' },
          metadata: {
            components: [
              {
                type: BUILTIN_COMPONENT_TYPES.reasoningContent,
                data: { text: '思维链 1.2：再拉取角色规则' },
              },
              {
                type: BUILTIN_COMPONENT_TYPES.toolExchange,
                data: {
                  toolName: 'load_rules',
                  arguments: { scope: 'scene' },
                  resultContent: 'Rules loaded.',
                },
              },
            ],
          },
        },
        {
          id: 'msg-step-1-3',
          sourceId: 'preset-ds',
          parentId: 'root',
          displayName: 'Assistant Answer 1',
          orderIndex: 4,
          kind: 'message',
          enabled: true,
          capabilities: { roleHint: 'assistant' },
          metadata: {
            components: [
              {
                type: BUILTIN_COMPONENT_TYPES.reasoningContent,
                data: { text: '思维链 1.3：信息齐全，输出正式回应' },
              },
            ],
          },
        },
        {
          id: 'entry-step-1-3',
          sourceId: 'preset-ds',
          parentId: 'msg-step-1-3',
          displayName: 'Answer 1 Body',
          orderIndex: 1,
          kind: 'entry',
          enabled: true,
          body: '回答 1：舞台已就绪，请开始。',
        },
      ],
      contributions: [],
      targetCapabilities: {
        nativeFunctionTools: true,
        plaintextReasoningPrefill: true,
      },
    }

    const compiled = compilePromptDataModel(model)
    expect(compiled.messages).toHaveLength(6)

    // 0: User Question 1
    expect(compiled.messages[0]).toMatchObject({
      role: 'user',
      content: '问题 1：初始化舞台状态',
    })

    // 1: Assistant Step 1.1 (empty content string preserved, reasoning + tool_calls)
    expect(compiled.messages[1]).toMatchObject({
      role: 'assistant',
      content: '',
      reasoning_content: '思维链 1.1：先调用 stage_init',
      tool_calls: [
        {
          id: 'call_step_1_1',
          type: 'function',
          function: {
            name: 'stage_init',
            arguments: '{"mode":"narrative"}',
          },
        },
      ],
    })
    expect(typeof compiled.messages[1]!.content).toBe('string')

    // 2: Paired tool result 1.1
    expect(compiled.messages[2]).toMatchObject({
      role: 'tool',
      tool_call_id: 'call_step_1_1',
      content: '{"ok":true,"stage":"ready"}',
    })

    // 3: Assistant Step 1.2 (auto-generated deterministic callId)
    const step12 = compiled.messages[3]!
    expect(step12.role).toBe('assistant')
    expect(step12.content).toBe('')
    if (step12.role !== 'assistant') throw new Error('Expected assistant message')
    expect(step12.reasoning_content).toBe('思维链 1.2：再拉取角色规则')
    const callId12 = step12.tool_calls?.[0]?.id
    expect(callId12).toMatch(/^preset_call_msg-step-1-2_/)

    // 4: Paired tool result 1.2
    expect(compiled.messages[4]).toMatchObject({
      role: 'tool',
      tool_call_id: callId12,
      content: 'Rules loaded.',
    })

    // 5: Assistant Step 1.3 (reasoning + final answer text)
    expect(compiled.messages[5]).toMatchObject({
      role: 'assistant',
      content: '回答 1：舞台已就绪，请开始。',
      reasoning_content: '思维链 1.3：信息齐全，输出正式回应',
    })
  })

  it('gracefully degrades tool_exchange and reasoning_content when target provider lacks support', () => {
    const observation: Record<string, unknown> = {}
    const model: PromptDataModel = {
      sourceNodes: [
        {
          id: 'root',
          sourceId: 'preset-degrade',
          parentId: null,
          displayName: 'Preset',
          orderIndex: 1,
          kind: 'module',
          enabled: true,
        },
        {
          id: 'msg-tool-only',
          sourceId: 'preset-degrade',
          parentId: 'root',
          displayName: 'Tool-Only Assistant',
          orderIndex: 1,
          kind: 'message',
          enabled: true,
          capabilities: { roleHint: 'assistant' },
          metadata: {
            components: [
              {
                type: BUILTIN_COMPONENT_TYPES.reasoningContent,
                data: { text: 'Internal thought' },
              },
              {
                type: BUILTIN_COMPONENT_TYPES.toolExchange,
                data: {
                  toolName: 'stage_init',
                  arguments: {},
                  resultContent: 'ok',
                },
              },
            ],
          },
        },
        {
          id: 'msg-with-text',
          sourceId: 'preset-degrade',
          parentId: 'root',
          displayName: 'Text + Tool Assistant',
          orderIndex: 2,
          kind: 'message',
          enabled: true,
          capabilities: { roleHint: 'assistant' },
          metadata: {
            components: [
              {
                type: BUILTIN_COMPONENT_TYPES.toolExchange,
                data: {
                  toolName: 'stage_init',
                  arguments: {},
                  resultContent: 'ok',
                },
              },
            ],
          },
        },
        {
          id: 'entry-with-text',
          sourceId: 'preset-degrade',
          parentId: 'msg-with-text',
          displayName: 'Visible Text',
          orderIndex: 1,
          kind: 'entry',
          enabled: true,
          body: '保留的纯文本回答',
        },
      ],
      contributions: [],
      targetCapabilities: {
        nativeFunctionTools: false,
        plaintextReasoningPrefill: false,
      },
    }

    const compiled = compilePromptDataModel(model, observation as never)
    // Tool-only empty shell is omitted completely; text-bearing message keeps its text without tool_calls/tool result.
    expect(compiled.messages).toHaveLength(1)
    const withText = compiled.messages[0]!
    expect(withText).toMatchObject({
      role: 'assistant',
      content: '保留的纯文本回答',
    })
    if (withText.role !== 'assistant') throw new Error('Expected assistant message')
    expect(withText.tool_calls).toBeUndefined()
    expect(withText.reasoning_content).toBeUndefined()
    expect(Array.isArray(observation.diagnostics)).toBe(true)
    expect((observation.diagnostics as Array<{ code: string }>).some(d => d.code === 'prompt.component_degraded_tools_unsupported')).toBe(true)
  })

  it('supports loom.cache_control and open third-party MessageComponentRegistry with loom.* namespace protection', () => {
    const registry = createMessageComponentRegistry()
    expect(() => registry.register({
      type: 'loom.custom_override',
      displayName: 'Illegal',
      allowedRoles: ['system'],
      compile() {},
    })).toThrow(/reserved official/i)

    const handle = registry.register({
      type: 'ext.stage.tag',
      displayName: 'Stage Tag',
      allowedRoles: ['system'],
      compile(component, ctx) {
        const tag = typeof component.data.tag === 'string' ? component.data.tag : ''
        if (tag) ctx.message.content = `[${tag}]\n${ctx.message.content}`
      },
    })

    const compiled = compilePromptDataModel({
      sourceNodes: [
        {
          id: 'root',
          sourceId: 'preset-ext',
          parentId: null,
          displayName: 'Preset',
          orderIndex: 1,
          kind: 'module',
          enabled: true,
        },
        {
          id: 'sys-msg',
          sourceId: 'preset-ext',
          parentId: 'root',
          displayName: 'System',
          orderIndex: 1,
          kind: 'message',
          enabled: true,
          capabilities: { roleHint: 'system' },
          metadata: {
            components: [
              { type: 'ext.stage.tag', data: { tag: 'WORLD_RULES' } },
              { type: BUILTIN_COMPONENT_TYPES.cacheControl, data: { scope: 'ephemeral', ttl: '5m' } },
            ],
          },
        },
        {
          id: 'sys-entry',
          sourceId: 'preset-ext',
          parentId: 'sys-msg',
          displayName: 'Body',
          orderIndex: 1,
          kind: 'entry',
          enabled: true,
          body: 'Core rules',
        },
      ],
      contributions: [],
      messageComponents: registry,
    })

    expect(compiled.messages).toHaveLength(1)
    expect(compiled.messages[0]!.content).toBe('[WORLD_RULES]\nCore rules')
    expect((compiled.messages[0]! as { providerReplay?: unknown }).providerReplay).toEqual({
      cacheControl: { scope: 'ephemeral', ttl: '5m' },
    })

    handle.dispose()
    expect(registry.get('ext.stage.tag')).toBeUndefined()
  })

  it('validates ToolDefinition executionMode declaration-only', () => {
    const registry = createAgentToolRegistry([
      {
        id: 'preset/virtual_stage_init',
        owner: { namespace: 'preset' },
        name: 'stage_init',
        description: 'Declaration-only preset tool',
        executionMode: 'declaration-only',
        input: {
          kind: 'structured',
          schema: { type: 'object', properties: { mode: { type: 'string' } } },
        },
      },
    ])
    const resolved = registry.resolve(['preset/virtual_stage_init'])
    expect(resolved.diagnostics).toEqual([])
    expect(resolved.tools[0]?.executionMode).toBe('declaration-only')
  })

  it('recursively renders variable macros inside extra.components leaf strings during collectPromptInputs', () => {
    const sourceNodes: PromptDataModel['sourceNodes'] = []
    collectPromptInputs({
      contributions: [],
      inheritedCategory: 'preset',
      inheritedSourceId: 'preset-macro',
      variables: {
        snapshot: {
          global: {},
          computed: { char: { name: 'Aria' }, user: { name: 'Kael' } },
          aliases: { char: 'computed.char.name', user: 'computed.user.name' },
        },
        trace: { reads: [], diagnostics: [] },
      },
      nodes: [
        {
          id: 'msg-macro',
          label: 'Macro Assistant',
          kind: 'message',
          enabled: true,
          capabilities: { roleHint: 'assistant' },
          extra: {
            components: [
              {
                type: BUILTIN_COMPONENT_TYPES.reasoningContent,
                data: { text: 'Thinking about {{user}} as {{char}}' },
              },
              {
                type: BUILTIN_COMPONENT_TYPES.toolExchange,
                data: {
                  toolName: 'greet',
                  callId: 'call_macro_1',
                  arguments: { speaker: '{{char}}', listener: '{{user}}' },
                  resultContent: '{{char}} greeted {{user}}',
                },
              },
            ],
          },
        },
      ],
      parentActivationGates: [],
      parentEnabled: true,
      parentId: null,
      sourceNodes,
    })

    const compiled = compilePromptDataModel({
      sourceNodes,
      contributions: [],
      targetCapabilities: { nativeFunctionTools: true, plaintextReasoningPrefill: true },
    })

    expect(compiled.messages).toHaveLength(2)
    expect(compiled.messages[0]).toMatchObject({
      role: 'assistant',
      content: '',
      reasoning_content: 'Thinking about Kael as Aria',
      tool_calls: [
        {
          id: 'call_macro_1',
          type: 'function',
          function: {
            name: 'greet',
            arguments: '{"speaker":"Aria","listener":"Kael"}',
          },
        },
      ],
    })
    expect(compiled.messages[1]).toMatchObject({
      role: 'tool',
      tool_call_id: 'call_macro_1',
      content: 'Aria greeted Kael',
    })
  })
})
