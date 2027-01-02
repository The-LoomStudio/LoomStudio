import { describe, expect, it } from 'vitest'
import { decodeToolResponse } from '../../../packages/application-runtime/src/agents/tool-response-protocol.js'

describe('tool response protocol', () => {
  it('skips content tool scanning when no content tools exist or no <loom_tool marker is present', async () => {
    const content = 'x'.repeat(80_000)
    const decoded = await decodeToolResponse({
      providerResult: {
        provider: 'test',
        model: 'test',
        text: content,
        message: { role: 'assistant', content },
        finishReason: 'stop',
      },
      sessionId: 's1',
      classificationRules: [],
      byExposedName: new Map(),
      contentTools: [],
      createInvocationId: () => 'inv-1',
    })
    expect(decoded.invocationPairs).toEqual([])
    expect(decoded.contentScan.text).toBe(content)
  })

  it('ignores malformed/unknown <loom_tool> inside <think> after reasoning promotion', async () => {
    const raw = '<think>mentioning <loom_tool name="bogus">unclosed</think>Hello world'
    const decoded = await decodeToolResponse({
      providerResult: {
        provider: 'test',
        model: 'test',
        text: raw,
        message: { role: 'assistant', content: raw },
        finishReason: 'stop',
      },
      sessionId: 's1',
      classificationRules: [
        {
          id: 'rule-think',
          version: 1,
          name: 'Think',
          owner: { kind: 'workspace' },
          enabled: true,
          orderIndex: 0,
          matcher: { kind: 'regex', pattern: '<think>([\\s\\S]*?)<\\/think>', flags: 'g' },
          effect: { kind: 'promote-reasoning', contentGroup: 1, visibility: 'collapsed', replay: 'omit' },
          targets: ['agent-session'],
          phases: ['classify'],
          createdAt: '',
          updatedAt: '',
        },
      ],
      byExposedName: new Map(),
      contentTools: [{
        definition: { id: 't/a', name: 'real_tool', input: { kind: 'freeform', mediaType: 'text/plain' } },
        transport: 'content',
      }],
      createInvocationId: () => 'inv-1',
    })
    expect(decoded.invocationPairs).toEqual([])
    expect(decoded.contentScan.text).toBe('Hello world')
    expect(decoded.classified.reasoning[0]?.content).toContain('<loom_tool name="bogus">unclosed')
  })

  it('extracts and strips optional intent from native-function arguments while preserving replay payload', async () => {
    const rawArgs = JSON.stringify({ intent: '  查询世界书中的角色设定 \n', query: 'Alice' })
    const byExposedName = new Map([
      ['search_worldbook', {
        definition: {
          id: 'official/search_worldbook',
          name: 'search_worldbook',
          input: {
            kind: 'structured' as const,
            schema: {
              type: 'object',
              additionalProperties: false,
              properties: { query: { type: 'string' } },
              required: ['query'],
            },
          },
        },
        transport: 'native-function' as const,
      }],
    ])
    const decoded = await decodeToolResponse({
      providerResult: {
        provider: 'test',
        model: 'test',
        text: '',
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'search_worldbook', arguments: rawArgs } }],
        },
        finishReason: 'tool_call',
      },
      sessionId: 's1',
      classificationRules: [],
      byExposedName,
      contentTools: [],
      createInvocationId: () => 'inv-1',
    })
    expect(decoded.invocationPairs).toHaveLength(1)
    expect(decoded.invocationPairs[0]?.invocation.intent).toBe('查询世界书中的角色设定')
    expect(decoded.invocationPairs[0]?.invocation.arguments).toEqual({ query: 'Alice' })
    expect(decoded.providerMessage.tool_calls?.[0]?.function.arguments).toBe(rawArgs)
  })

  it('keeps tool-declared intent property in arguments when schema defines its own intent field', async () => {
    const byExposedName = new Map([
      ['custom_tool', {
        definition: {
          id: 'ext/custom_tool',
          name: 'custom_tool',
          input: {
            kind: 'structured' as const,
            schema: {
              type: 'object',
              properties: { intent: { type: 'string' } },
              required: ['intent'],
            },
          },
        },
        transport: 'native-function' as const,
      }],
    ])
    const decoded = await decodeToolResponse({
      providerResult: {
        provider: 'test',
        model: 'test',
        text: '',
        message: {
          role: 'assistant',
          content: '',
          tool_calls: [{ id: 'call-1', type: 'function', function: { name: 'custom_tool', arguments: '{"intent":"domain-value"}' } }],
        },
        finishReason: 'tool_call',
      },
      sessionId: 's1',
      classificationRules: [],
      byExposedName,
      contentTools: [],
      createInvocationId: () => 'inv-1',
    })
    expect(decoded.invocationPairs[0]?.invocation.intent).toBeUndefined()
    expect(decoded.invocationPairs[0]?.invocation.arguments).toEqual({ intent: 'domain-value' })
  })

  it('extracts optional intent from freeform content tool metadata and leaves arguments undefined', async () => {
    const tool = {
      definition: { id: 'official/codeact', name: 'codeact', input: { kind: 'freeform' as const, mediaType: 'text/plain' } },
      transport: 'content' as const,
    }
    const content = '<loom_tool name="codeact"><metadata>{"intent": "读取角色卡背景与关系网"}</metadata><content>print(1)</content></loom_tool>'
    const decoded = await decodeToolResponse({
      providerResult: {
        provider: 'test',
        model: 'test',
        text: content,
        message: { role: 'assistant', content },
        finishReason: 'stop',
      },
      sessionId: 's1',
      classificationRules: [],
      byExposedName: new Map([['codeact', tool]]),
      contentTools: [tool],
      createInvocationId: () => 'inv-1',
    })
    expect(decoded.invocationPairs).toHaveLength(1)
    expect(decoded.invocationPairs[0]?.invocation.intent).toBe('读取角色卡背景与关系网')
    expect(decoded.invocationPairs[0]?.invocation.arguments).toBeUndefined()
    expect(decoded.invocationPairs[0]?.invocation.rawInput).toBe('print(1)')
  })

  it('injects optional intent into native object schemas without properties and into hybrid content metadata schemas', async () => {
    const { createNativeToolSpecs, createContentToolPromptRuntimeInputs } = await import('../../../packages/application-runtime/src/agents/tool-loop.js')
    const nativeTool = {
      exposure: {
        toolId: 'ext/ping',
        owner: { namespace: 'ext' as const, extensionId: 'ext' },
        name: 'ping',
        transport: 'native-function' as const,
        active: true as const,
        input: { kind: 'structured' as const, schema: { type: 'object', additionalProperties: false } },
        prompt: { description: 'Ping' },
        order: { requestedIndex: 0, effectiveIndex: 0 },
      },
      definition: {
        id: 'ext/ping',
        owner: { namespace: 'ext' as const, extensionId: 'ext' },
        name: 'ping',
        description: 'Ping',
        input: { kind: 'structured' as const, schema: { type: 'object', additionalProperties: false } },
      },
      mount: { id: 'm1', presetResourceId: 'p1', toolId: 'ext/ping', orderIndex: 0, defaultEnabled: true, origin: {}, createdAt: '' },
      transport: 'native-function' as const,
    }
    const hybridTool = {
      exposure: {
        toolId: 'ext/write_note',
        owner: { namespace: 'ext' as const, extensionId: 'ext' },
        name: 'write_note',
        transport: 'content' as const,
        active: true as const,
        input: {
          kind: 'hybrid' as const,
          mediaType: 'text/plain',
          rawField: 'content',
          metadataSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
        },
        prompt: { description: 'Write a note' },
        order: { requestedIndex: 1, effectiveIndex: 1 },
      },
      definition: {
        id: 'ext/write_note',
        owner: { namespace: 'ext' as const, extensionId: 'ext' },
        name: 'write_note',
        description: 'Write a note',
        input: {
          kind: 'hybrid' as const,
          mediaType: 'text/plain',
          rawField: 'content',
          metadataSchema: { type: 'object', properties: { title: { type: 'string' } }, required: ['title'], additionalProperties: false },
        },
      },
      mount: { id: 'm2', presetResourceId: 'p1', toolId: 'ext/write_note', orderIndex: 1, defaultEnabled: true, origin: {}, createdAt: '' },
      transport: 'content' as const,
    }
    const toolSet = {
      tools: [nativeTool, hybridTool],
      trace: { sourceCount: 2, activeCount: 2, requestedOrder: ['ext/ping', 'ext/write_note'], effectiveOrder: ['ext/ping', 'ext/write_note'], activations: [], orders: [] },
    }
    const nativeSpecs = createNativeToolSpecs(toolSet)
    expect(nativeSpecs[0]?.inputSchema).toMatchObject({
      type: 'object',
      properties: { intent: expect.objectContaining({ type: 'string', maxLength: 160 }) },
    })
    const contentInputs = createContentToolPromptRuntimeInputs(toolSet)
    const contentPrompt = contentInputs.contributions[0]?.content ?? ''
    expect(contentPrompt).toContain('optionally include "intent"')
    expect(contentPrompt).toContain('"intent":{"type":"string"')
  })

  it('preserves intent when projecting multi-turn session history for native and content tools', async () => {
    const { projectSessionHistory } = await import('../../../packages/application-runtime/src/agents/session-history.js')
    const blocks = projectSessionHistory([
      {
        id: 'e1', agentSessionId: 's1', sequence: 1, runId: 'r1', createdAt: '',
        entry: {
          kind: 'tool-invocation', invocationId: 'inv-1', toolId: 'official/read_state', exposedName: 'read_state',
          intent: '检查角色当前金币余额', transport: 'native-function', providerItemId: 'call-1', arguments: { properties: ['/gold'] }, status: 'proposed',
        },
      },
      {
        id: 'e2', agentSessionId: 's1', sequence: 2, runId: 'r1', createdAt: '',
        entry: { kind: 'tool-result', invocationId: 'inv-1', toolId: 'official/read_state', status: 'completed', content: [{ type: 'text', text: '10' }] },
      },
      {
        id: 'e3', agentSessionId: 's1', sequence: 3, runId: 'r2', createdAt: '',
        entry: {
          kind: 'tool-invocation', invocationId: 'inv-2', toolId: 'official/codeact', exposedName: 'codeact',
          intent: '检索近期剧情伏笔', transport: 'content', rawInput: 'print(1)', status: 'proposed',
        },
      },
      {
        id: 'e4', agentSessionId: 's1', sequence: 4, runId: 'r2', createdAt: '',
        entry: { kind: 'tool-result', invocationId: 'inv-2', toolId: 'official/codeact', status: 'completed', content: [{ type: 'text', text: '1' }] },
      },
    ], new Map())

    const nativeMsg = blocks[0]?.messages[0]
    expect(nativeMsg?.role).toBe('assistant')
    if (nativeMsg?.role === 'assistant') {
      expect(JSON.parse(nativeMsg.tool_calls?.[0]?.function.arguments ?? '{}')).toEqual({
        intent: '检查角色当前金币余额',
        properties: ['/gold'],
      })
    }
    const contentMsg = blocks[1]?.messages[0]
    expect(contentMsg?.role).toBe('assistant')
    if (contentMsg?.role === 'assistant') {
      expect(contentMsg.content).toContain('<metadata>{"intent":"检索近期剧情伏笔"}</metadata>')
    }
  })
})
