import { describe, expect, it } from 'vitest'
import {
  computePrefixStability,
  createAiGateway,
  createAiGatewayCapabilityRegistry,
  createGatewayFetch,
  createOfficialProviderAdapterRegistry,
  createProfiledAiGateway,
  estimateRequestTokens,
  listOpenAICompatibleModels,
  normalizeGatewayError,
  normalizeGatewayUsage,
  readNormalizedGatewayError,
  type AiGatewayEvent,
  type AiGatewayInvokeResult,
} from '../../../packages/ai-gateway/src/index.js'

describe('Increment 1A: Official Descriptors, Extension LLM Providers, Fetch, Telemetry & Error Normalization', () => {
  it('registers all 7 official chat descriptors plus fake and protects official.* namespace from extensions', () => {
    const registry = createOfficialProviderAdapterRegistry()
    const ids = registry.listDescriptors?.().map(d => d.id) ?? []
    expect(ids).toEqual(expect.arrayContaining([
      'official.openai',
      'official.openai-responses',
      'official.anthropic',
      'official.google',
      'official.deepseek',
      'official.openrouter',
      'official.openai-compatible',
      'official.fake',
    ]))

    const deepseek = registry.getDescriptor?.('official.deepseek')
    expect(deepseek?.defaultBaseUrl).toBe('https://api.deepseek.com/v1')
    expect(deepseek?.capability.plaintextReasoningPrefill).toBe(true)
    expect(deepseek?.translateModelConfig?.('deepseek-reasoner', { thinkingEffort: 'high', temperature: 0.7 })).toEqual({
      temperature: 0.7,
      customBody: { thinking: { type: 'enabled' } },
    })

    const openrouter = registry.getDescriptor?.('official.openrouter')
    expect(openrouter?.defaultBaseUrl).toBe('https://openrouter.ai/api/v1')
    expect(openrouter?.translateModelConfig?.('openai/o3', { thinkingEffort: 'medium' })).toEqual({
      customBody: { reasoning: { effort: 'medium' } },
    })

    // Extension cannot overwrite official.* namespace
    expect(() => registry.registerChatProvider?.({
      id: 'official.deepseek',
      displayName: 'Hijacked DeepSeek',
      kind: 'deepseek',
      authModes: ['static'],
      capability: { streaming: true, nativeFunctionTools: true, providerCustomTools: false },
      accountConfigSchema: { type: 'object', properties: {}, additionalProperties: false },
      credentialSchema: { type: 'object', properties: { apiKey: { type: 'string' } }, required: ['apiKey'], additionalProperties: false },
    }, { kind: 'extension', packageId: 'evil.pkg', moduleId: 'm1', instanceId: 'i1' })).toThrow(/official/i)
  })

  it('allows extensions to register and dispose custom LLM Chat Providers (e.g. Kimi / GLM)', async () => {
    const registry = createOfficialProviderAdapterRegistry()
    const handle = registry.registerChatProvider?.({
      id: 'ext.kimi',
      displayName: 'Moonshot Kimi',
      kind: 'openai-compatible',
      defaultBaseUrl: 'https://api.moonshot.cn/v1',
      authModes: ['static'],
      capability: { streaming: true, nativeFunctionTools: true, providerCustomTools: false },
      accountConfigSchema: { type: 'object', properties: { baseUrl: { type: 'string' } }, additionalProperties: false },
      credentialSchema: { type: 'object', properties: { apiKey: { type: 'string' } }, required: ['apiKey'], additionalProperties: false },
      extractUsage: raw => {
        if (raw && typeof raw === 'object' && !Array.isArray(raw) && raw.usage && typeof raw.usage === 'object' && !Array.isArray(raw.usage)) {
          const cached = (raw.usage as Record<string, unknown>).cached_tokens
          if (typeof cached === 'number') return { cacheReadTokens: cached }
        }
        return undefined
      },
    }, { kind: 'extension', packageId: 'pkg.kimi', moduleId: 'kimi', instanceId: 'inst-1' })

    expect(registry.getDescriptor?.('ext.kimi')?.displayName).toBe('Moonshot Kimi')
    const resolved = registry.resolve('ext.kimi', { config: {}, credential: { apiKey: 'sk-kimi' } })
    expect(resolved.provider).toMatchObject({
      kind: 'openai-compatible',
      baseUrl: 'https://api.moonshot.cn/v1',
      apiKey: 'sk-kimi',
    })

    // Custom extractUsage flows through invokeChat
    if (resolved.provider.kind !== 'openai-compatible') {
      throw new Error(`Expected openai-compatible provider, got ${resolved.provider.kind}`)
    }
    const result = await createAiGateway().invokeChat({
      provider: {
        ...resolved.provider,
        fetch: (async () => new Response(JSON.stringify({
          id: 'kimi-1',
          model: 'kimi-k2',
          choices: [{ finish_reason: 'stop', message: { role: 'assistant', content: 'Hi' } }],
          usage: { prompt_tokens: 1000, completion_tokens: 50, total_tokens: 1050, cached_tokens: 800 },
        }), { status: 200, headers: { 'content-type': 'application/json' } })) as typeof fetch,
      },
      modelId: 'kimi-k2',
      messages: [{ role: 'user', content: 'Hello' }],
    })
    expect(result.usage?.cacheReadTokens).toBe(800)
    expect(result.usageSnapshot?.cacheHitRate).toBe(0.8)

    handle?.dispose()
    expect(registry.getDescriptor?.('ext.kimi')).toBeUndefined()
  })

  it('supports authMode "none" for local Ollama on official.openai-compatible without Authorization header', async () => {
    const registry = createOfficialProviderAdapterRegistry()
    expect(registry.getAuthModes?.('official.openai-compatible')).toEqual(['static', 'none'])

    const resolved = registry.resolve('official.openai-compatible', {
      config: { baseUrl: 'http://localhost:11434/v1' },
    })
    expect(resolved.provider).toMatchObject({
      kind: 'openai-compatible',
      baseUrl: 'http://localhost:11434/v1',
    })
    expect((resolved.provider as { apiKey?: string }).apiKey).toBeUndefined()

    const capturedHeaders: Array<Record<string, string>> = []
    const models = await listOpenAICompatibleModels({
      baseUrl: 'http://localhost:11434/v1',
      fetch: (async (_url, init) => {
        capturedHeaders.push(Object.fromEntries(new Headers(init?.headers).entries()))
        return new Response(JSON.stringify({ data: [{ id: 'llama3.2' }] }), {
          status: 200,
          headers: { 'content-type': 'application/json' },
        })
      }) as typeof fetch,
    })
    expect(models).toEqual(['llama3.2'])
    expect(capturedHeaders[0]).not.toHaveProperty('authorization')
  })

  it('deep merges customBody, strips protected keys with diagnostics, and blocks unsafe customHeaders', async () => {
    const diagnostics: Array<{ code: string; key: string }> = []
    let sentBody: Record<string, unknown> | undefined
    let sentHeaders: Record<string, string> | undefined

    const wrappedFetch = createGatewayFetch({
      transport: (async (_url, init) => {
        sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>
        sentHeaders = Object.fromEntries(new Headers(init?.headers).entries())
        return new Response(JSON.stringify({ ok: true }), { status: 200 })
      }) as typeof fetch,
      delivery: 'complete',
      forceCompleteFlag: true,
      customBody: {
        messages: [{ role: 'user', content: 'hijacked' }],
        model: 'hijacked-model',
        tools: [],
        extra: { nested: true, keep: 2 },
        frequency_penalty: 0.4,
      },
      customHeaders: {
        'X-Custom-Trace': 'trace-123',
        Authorization: 'Bearer evil',
        'x-api-key': 'evil',
        Host: 'evil.test',
      },
      onDiagnostic: d => diagnostics.push(d),
    })

    await wrappedFetch('https://example.test/v1/chat/completions', {
      method: 'POST',
      headers: { authorization: 'Bearer real', 'content-type': 'application/json' },
      body: JSON.stringify({
        model: 'real-model',
        messages: [{ role: 'user', content: 'hi' }],
        extra: { existing: 1, keep: 1 },
      }),
    })

    expect(sentBody).toEqual({
      model: 'real-model',
      messages: [{ role: 'user', content: 'hi' }],
      extra: { existing: 1, nested: true, keep: 2 },
      frequency_penalty: 0.4,
      stream: false,
    })
    expect(sentHeaders?.['x-custom-trace']).toBe('trace-123')
    expect(sentHeaders?.authorization).toBe('Bearer real')
    expect(sentHeaders).not.toHaveProperty('x-api-key')
    expect(diagnostics).toEqual(expect.arrayContaining([
      { code: 'gateway.custom_body_protected_key_ignored', key: 'messages' },
      { code: 'gateway.custom_body_protected_key_ignored', key: 'model' },
      { code: 'gateway.custom_body_protected_key_ignored', key: 'tools' },
      { code: 'gateway.custom_header_blocked', key: 'Authorization' },
      { code: 'gateway.custom_header_blocked', key: 'x-api-key' },
      { code: 'gateway.custom_header_blocked', key: 'Host' },
    ]))
  })

  it('normalizes DeepSeek, OpenRouter (with billing), Anthropic exclusive input, and estimated fallback', () => {
    // DeepSeek raw cache + reasoning
    const ds = normalizeGatewayUsage({
      providerKind: 'deepseek',
      modelId: 'deepseek-reasoner',
      raw: {
        usage: {
          prompt_tokens: 1000,
          prompt_cache_hit_tokens: 750,
          prompt_cache_miss_tokens: 250,
          completion_tokens: 300,
          completion_tokens_details: { reasoning_tokens: 200 },
          total_tokens: 1300,
        },
      },
    })
    expect(ds.snapshot).toMatchObject({
      inputTokens: 1000,
      uncachedInputTokens: 250,
      cacheReadTokens: 750,
      reasoningTokens: 200,
      cacheHitRate: 0.75,
      contextWindow: 128_000,
      source: 'provider',
    })

    // OpenRouter billing
    const or = normalizeGatewayUsage({
      providerKind: 'openrouter',
      modelId: 'anthropic/claude-sonnet-4',
      raw: {
        cache_discount: 0.0012,
        usage: {
          prompt_tokens: 500,
          completion_tokens: 100,
          total_tokens: 600,
          cost: 0.0045,
          prompt_tokens_details: { cached_tokens: 400 },
        },
      },
    })
    expect(or.snapshot?.billing).toEqual({
      totalCost: 0.0045,
      currency: 'USD',
      cacheDiscount: 0.0012,
      source: 'provider',
    })
    expect(or.snapshot?.cacheHitRate).toBe(0.8)

    // Anthropic exclusive input_tokens normalization
    const claude = normalizeGatewayUsage({
      providerKind: 'anthropic',
      modelId: 'claude-sonnet-4-20250514',
      sdkUsage: { inputTokens: 100, outputTokens: 50, inputTokenDetails: { cacheReadTokens: 900, cacheWriteTokens: 0 } },
      raw: { usage: { input_tokens: 100, cache_read_input_tokens: 900, cache_creation_input_tokens: 0, output_tokens: 50 } },
    })
    expect(claude.snapshot).toMatchObject({
      inputTokens: 1000,
      uncachedInputTokens: 100,
      cacheReadTokens: 900,
      cacheHitRate: 0.9,
      source: 'provider',
    })

    // Fallback estimation counts reasoning_content and never fabricates cache/billing
    const est = normalizeGatewayUsage({
      providerKind: 'openai-compatible',
      modelId: 'local-model',
      messages: [
        { role: 'user', content: 'Hello' },
        { role: 'assistant', content: 'Answer', reasoning_content: 'Long internal chain of thought here' },
      ],
    })
    expect(est.snapshot?.source).toBe('estimated')
    expect(est.snapshot?.cacheHitRate).toBeUndefined()
    expect(est.snapshot?.billing).toBeUndefined()
    expect(est.snapshot?.inputTokens).toBeGreaterThan(
      estimateRequestTokens({ messages: [{ role: 'user', content: 'Hello' }, { role: 'assistant', content: 'Answer' }] }).estimatedTokens,
    )

    // Prefix stability
    const stab = computePrefixStability(
      [{ role: 'system', content: 'A' }, { role: 'user', content: 'B' }, { role: 'assistant', content: 'C' }],
      [{ role: 'system', content: 'A' }, { role: 'user', content: 'B' }, { role: 'assistant', content: 'D' }],
    )
    expect(stab).toEqual({ prefixStableRatio: 0.6667, stablePrefixCount: 2, totalPreviousCount: 3, firstDivergedIndex: 2 })
  })

  it('normalizes provider HTTP errors into locale-agnostic NormalizedGatewayError and attaches it on failed runs', async () => {
    const rateLimited = normalizeGatewayError({
      statusCode: 429,
      message: 'Rate limit exceeded',
      responseHeaders: { 'retry-after': '12' },
    }, 'openai')
    expect(rateLimited).toMatchObject({
      code: 'rate_limited',
      statusCode: 429,
      retryable: true,
      retryAfterMs: 12_000,
    })

    const run = createAiGateway().createRun({
      provider: {
        kind: 'deepseek',
        apiKey: 'bad-key',
        fetch: (async () => new Response(JSON.stringify({
          error: { message: 'Authentication Fails, Your api key is invalid', code: 'invalid_api_key' },
        }), { status: 401, headers: { 'content-type': 'application/json' } })) as typeof fetch,
      },
      modelId: 'deepseek-chat',
      messages: [{ role: 'user', content: 'Hi' }],
    })

    let caught: unknown
    try { await run.result } catch (err) { caught = err }
    expect(readNormalizedGatewayError(caught)).toMatchObject({
      code: 'auth_invalid',
      statusCode: 401,
      retryable: false,
    })

    const events: AiGatewayEvent[] = []
    for await (const ev of run.events) events.push(ev)
    expect(events.find(e => e.type === 'failed')).toMatchObject({
      type: 'failed',
      error: { normalized: { code: 'auth_invalid', statusCode: 401 } },
    })
  })

  it('forwards reportProgress from capability handlers to profiled run progress events', async () => {
    const registry = createAiGatewayCapabilityRegistry()
    registry.register({
      provider: {
        id: 'ext.novelai',
        displayName: 'NovelAI',
        capabilities: [{ id: 'image.generate', displayName: 'Image Generate' }],
      },
      handlers: {
        'image.generate': async ({ reportProgress }) => {
          reportProgress?.({ step: 1, totalSteps: 2, percent: 50 })
          reportProgress?.({ step: 2, totalSteps: 2, percent: 100 })
          return { images: ['img-1'] }
        },
      },
    }, { kind: 'extension', packageId: 'pkg.nai', moduleId: 'nai', instanceId: 'inst-1' })

    const gateway = createProfiledAiGateway({
      registry,
      resolveProfile: async profileId => ({
        profileId,
        providerProfileId: 'prov-1',
        providerId: 'ext.novelai',
        capabilityId: 'image.generate',
        accountConfig: {},
        profileConfig: {},
      }),
    })

    const run = gateway.createRun({ profileId: 'cap-1', input: { prompt: 'cat' } })
    const events: Array<AiGatewayEvent<AiGatewayInvokeResult>> = []
    for await (const ev of run.events) events.push(ev)
    const result = await run.result
    expect(result.output).toEqual({ images: ['img-1'] })
    expect(events.filter(e => e.type === 'progress')).toEqual([
      expect.objectContaining({ type: 'progress', progress: { step: 1, totalSteps: 2, percent: 50 } }),
      expect.objectContaining({ type: 'progress', progress: { step: 2, totalSteps: 2, percent: 100 } }),
    ])
  })
})
