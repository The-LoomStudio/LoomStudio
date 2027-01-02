import { createAnthropic } from '@ai-sdk/anthropic'
import { createGoogleGenerativeAI } from '@ai-sdk/google'
import { createOpenAI } from '@ai-sdk/openai'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import type { ChatMessage, JsonObject, JsonValue, MessageCacheControl } from '@loom-studio/shared'
import { createId } from '@loom-studio/shared'
import {
  generateText,
  jsonSchema,
  streamText,
  tool,
  type ModelMessage,
  type ToolSet,
} from 'ai'
import {
  attachNormalizedGatewayError,
  normalizeGatewayError,
  type NormalizedGatewayError,
} from './error-normalizer.js'
import { GatewayEventStream } from './event-stream.js'
import { parseProviderOptions } from './provider-options.js'
import { createGatewayFetch, deepMergeJsonObjects } from './request-fetch.js'
import { normalizeGatewayUsage } from './usage-telemetry.js'
import type {
  AiGatewayRequest,
  AiGatewayRun,
  AiGatewayResult,
  AiProviderConfig,
  AiProviderKind,
} from './types.js'

export function createAiGateway() {
  return {
    createRun: (input: AiGatewayRequest): AiGatewayRun => createGatewayRun(input),
    invokeChat: async (input: AiGatewayRequest): Promise<AiGatewayResult> =>
      await createGatewayRun(input).result,
  }
}

function createGatewayRun(input: AiGatewayRequest): AiGatewayRun {
  const id = createId('gateway-run')
  const stream = new GatewayEventStream()
  const controller = new AbortController()
  let cancelReason: string | undefined
  let state: AiGatewayRun['getState'] extends () => infer T ? T : never = 'running'
  const cancel = (reason?: string) => {
    if (state !== 'running' || controller.signal.aborted) return
    cancelReason = reason
    controller.abort(reason)
  }
  const onExternalAbort = () => cancel(readAbortReason(input.abortSignal))
  input.abortSignal?.addEventListener('abort', onExternalAbort, { once: true })
  if (input.abortSignal?.aborted) onExternalAbort()

  const result = (async () => {
    stream.push({ type: 'started', runId: id })
    try {
      const value = input.delivery === 'stream'
        ? await executeStream(input, id, controller.signal, stream)
        : await executeComplete(input, controller.signal)
      if (value.usage) stream.push({ type: 'usage', runId: id, usage: value.usage })
      state = 'completed'
      stream.push({ type: 'completed', runId: id, result: value })
      stream.close()
      return value
    } catch (error) {
      if (controller.signal.aborted || isAbortError(error)) {
        state = 'cancelled'
        stream.push({ type: 'cancelled', runId: id, ...(cancelReason ? { reason: cancelReason } : {}) })
      } else {
        state = 'failed'
        const normalized = input.provider.normalizeError?.(error) ?? normalizeGatewayError(error, input.provider.kind)
        if (error instanceof Error) attachNormalizedGatewayError(error, normalized)
        stream.push({ type: 'failed', runId: id, error: toGatewayError(error, normalized) })
      }
      stream.close()
      throw error
    } finally {
      input.abortSignal?.removeEventListener('abort', onExternalAbort)
    }
  })()
  result.catch(() => undefined)
  return { id, events: stream, readEvents: cursor => stream.readEvents(cursor), result, getState: () => state, cancel }
}

async function executeComplete(input: AiGatewayRequest, abortSignal: AbortSignal): Promise<AiGatewayResult> {
  let rawResponse: JsonValue | undefined
  const prepared = prepareRequest(input, abortSignal, 'complete', body => { rawResponse = body })
  const result = await generateText(prepared)
  return buildGatewayResult(input, {
    text: result.text,
    reasoning: result.reasoningText,
    toolCalls: result.toolCalls,
    finishReason: result.finishReason,
    rawFinishReason: result.rawFinishReason,
    usage: result.usage,
    response: result.response,
    responseMessages: result.response.messages,
    raw: rawResponse ?? toJsonValue({ rawFinishReason: result.rawFinishReason, providerMetadata: result.providerMetadata, warnings: result.warnings }),
  })
}

async function executeStream(input: AiGatewayRequest, runId: string, abortSignal: AbortSignal, events: GatewayEventStream): Promise<AiGatewayResult> {
  let rawResponse: JsonValue | undefined
  const prepared = prepareRequest(input, abortSignal, 'stream', body => { rawResponse = body })
  const result = streamText(prepared)
  const toolNames = new Map<string, string>()
  let finished = false
  for await (const part of result.fullStream) {
    if (part.type === 'reasoning-delta') events.push({ type: 'reasoning-delta', runId, reasoningId: part.id, delta: part.text })
    if (part.type === 'text-delta') events.push({ type: 'text-delta', runId, delta: part.text })
    if (part.type === 'tool-input-start') toolNames.set(part.id, part.toolName)
    if (part.type === 'tool-input-delta') {
      events.push({ type: 'tool-input-delta', runId, toolCallId: part.id, ...(toolNames.get(part.id) ? { toolName: toolNames.get(part.id) } : {}), delta: part.delta })
    }
    if (part.type === 'abort') throw createAbortError(part.reason)
    if (part.type === 'error') throw part.error
    if (part.type === 'finish') finished = true
  }
  if (!finished) throw new Error('Provider stream ended before completion')
  const response = await result.response
  return buildGatewayResult(input, {
    text: await result.text,
    reasoning: await result.reasoningText,
    toolCalls: await result.toolCalls,
    finishReason: await result.finishReason,
    rawFinishReason: await result.rawFinishReason,
    usage: await result.usage,
    response,
    responseMessages: response.messages,
    raw: rawResponse ?? toJsonValue({ rawFinishReason: await result.rawFinishReason, providerMetadata: await result.providerMetadata, warnings: await result.warnings }),
  })
}

function prepareRequest(input: AiGatewayRequest, abortSignal: AbortSignal, delivery: 'complete' | 'stream', capture?: (body: JsonValue) => void) {
  if (!input.modelId.trim()) throw new Error('Provider modelId cannot be empty')
  const tools = input.tools?.length ? createTools(input.tools) : undefined
  validateToolChoice(input.toolChoice, tools)
  const lastMessage = input.messages.at(-1)
  if (input.provider.kind === 'anthropic' && lastMessage?.role === 'assistant') {
    input.onDiagnostic?.({
      code: 'gateway.anthropic_trailing_assistant_prefill',
      key: 'messages[last]',
    })
  }
  const mergedCustomBody = mergeOptionalObjects(input.provider.customBody, input.modelConfig?.customBody)
  const mergedCustomHeaders = mergeOptionalHeaders(input.provider.customHeaders, input.modelConfig?.customHeaders)
  const forceCompleteFlag =
    input.provider.kind === 'openai-compatible'
    || input.provider.kind === 'deepseek'
    || input.provider.kind === 'openrouter'
  const provider: AiProviderConfig = {
    ...input.provider,
    fetch: createGatewayFetch({
      transport: input.provider.fetch ?? fetch,
      delivery,
      forceCompleteFlag,
      ...(mergedCustomBody ? { customBody: mergedCustomBody } : {}),
      ...(mergedCustomHeaders ? { customHeaders: mergedCustomHeaders } : {}),
      ...(input.onDiagnostic ? { onDiagnostic: input.onDiagnostic } : {}),
      ...(capture ? { onCapture: capture } : {}),
    }),
  }
  return {
    model: createModel(provider, input.modelId),
    messages: toModelMessages(
      input.messages,
      input.provider.kind,
      shouldReplayReasoningContent(input, tools),
    ),
    allowSystemInMessages: true as const,
    ...(tools ? { tools } : {}),
    ...(input.toolChoice ? { toolChoice: input.toolChoice } : {}),
    ...(input.providerOptions ? { providerOptions: parseProviderOptions(input.provider.kind, input.providerOptions) } : {}),
    ...(typeof input.modelConfig?.temperature === 'number' ? { temperature: input.modelConfig.temperature } : {}),
    ...(typeof input.modelConfig?.topP === 'number' ? { topP: input.modelConfig.topP } : {}),
    ...(typeof input.modelConfig?.maxOutputTokens === 'number' ? { maxOutputTokens: input.modelConfig.maxOutputTokens } : {}),
    abortSignal,
    maxRetries: 0 as const,
  }
}

function buildGatewayResult(input: AiGatewayRequest, result: {
  text: string
  reasoning?: string
  toolCalls: Array<{ toolCallId: string; toolName: string; input: unknown; invalid?: boolean; error?: unknown }>
  finishReason: string
  rawFinishReason?: string
  usage: {
    inputTokens?: number; outputTokens?: number; totalTokens?: number
    inputTokenDetails?: { cacheReadTokens?: number; cacheWriteTokens?: number; noCacheTokens?: number }
    outputTokenDetails?: { reasoningTokens?: number }
  }
  response: { id?: string; modelId?: string; headers?: Record<string, string> }
  responseMessages?: ModelMessage[]
  raw: JsonValue
}): AiGatewayResult {
  const normalizedTelemetry = normalizeGatewayUsage({
    sdkUsage: result.usage,
    raw: result.raw,
    providerKind: input.provider.kind,
    modelId: result.response.modelId ?? input.modelId,
    messages: input.messages as ChatMessage[],
    ...(input.tools ? { tools: input.tools } : {}),
    ...(input.contextWindowOverride ? { contextWindowOverride: input.contextWindowOverride } : {}),
    ...(input.provider.extractUsage ? { customExtract: input.provider.extractUsage } : {}),
  })
  const measuredUsage = normalizedTelemetry.usage?.source === 'provider'
    ? normalizedTelemetry.usage
    : undefined
  if (measuredUsage) {
    try { input.onUsage?.(measuredUsage) } catch { /* Metering must not change provider execution. */ }
  }
  const toolCalls = result.toolCalls.map(call => ({
    id: call.toolCallId,
    type: 'function' as const,
    function: { name: call.toolName, arguments: JSON.stringify(call.input) },
  }))
  const toolCallErrors = Object.fromEntries(result.toolCalls.filter(call => call.invalid).map(call => [call.toolCallId, {
    code: 'tool.invalid_input', message: call.error instanceof Error ? call.error.message : 'Provider returned an invalid tool call.',
  }]))
  const message = {
    role: 'assistant' as const,
    ...(result.text ? { content: result.text } : {}),
    ...(toolCalls.length ? { tool_calls: toolCalls } : {}),
    ...(result.reasoning ? { reasoning_content: result.reasoning } : {}),
  }
  if (!message.content && !message.tool_calls && !result.reasoning && result.finishReason !== 'length') {
    throw new Error('Provider assistant response did not include content or tool calls')
  }
  const providerReplay = extractProviderReplay(result.responseMessages, input.provider.kind)
  return {
    message,
    text: result.text,
    ...(result.reasoning ? { reasoning: result.reasoning } : {}),
    ...(providerReplay ? { providerReplay } : {}),
    ...(Object.keys(toolCallErrors).length ? { toolCallErrors } : {}),
    provider: input.provider.name ?? input.provider.kind,
    model: result.response.modelId ?? input.modelId,
    finishReason: normalizeFinishReason(result.finishReason),
    ...(result.rawFinishReason ? { rawFinishReason: result.rawFinishReason } : {}),
    ...(measuredUsage ? { usage: measuredUsage } : {}),
    ...(normalizedTelemetry.snapshot ? { usageSnapshot: normalizedTelemetry.snapshot } : {}),
    ...(result.response.id ? { providerCallId: result.response.id } : {}),
    ...(readRequestId(result.response.headers) ? { requestId: readRequestId(result.response.headers) } : {}),
    raw: result.raw,
  }
}

function mergeOptionalObjects(base: JsonObject | undefined, patch: JsonObject | undefined): JsonObject | undefined {
  if (!base && !patch) return undefined
  if (!base) return patch
  if (!patch) return base
  return deepMergeJsonObjects(base, patch)
}

function mergeOptionalHeaders(
  base: Record<string, string> | undefined,
  patch: Record<string, string> | undefined,
): Record<string, string> | undefined {
  if (!base && !patch) return undefined
  return { ...base, ...patch }
}

function isAbortError(error: unknown): boolean {
  return error instanceof Error && error.name === 'AbortError'
}

function createAbortError(reason?: string): Error {
  const error = new Error(reason ?? 'Gateway run cancelled')
  error.name = 'AbortError'
  return error
}

function readAbortReason(signal: AbortSignal | undefined): string | undefined {
  if (typeof signal?.reason === 'string') return signal.reason
  return signal?.reason instanceof Error ? signal.reason.message : undefined
}

function toGatewayError(error: unknown, normalized?: NormalizedGatewayError): {
  name: string
  message: string
  normalized?: NormalizedGatewayError
} {
  const base = error instanceof Error
    ? { name: error.name, message: error.message }
    : { name: 'UnknownError', message: String(error) }
  return normalized ? { ...base, normalized } : base
}

export async function listOpenAICompatibleModels(options: {
  baseUrl?: string
  apiKey?: string
  fetch?: typeof fetch
}): Promise<string[]> {
  const headers: Record<string, string> = {}
  if (options.apiKey?.trim()) {
    headers.authorization = `Bearer ${options.apiKey.trim()}`
  }
  const response = await (options.fetch ?? fetch)(
    `${normalizeBaseUrl(options.baseUrl ?? 'https://api.openai.com/v1')}/models`,
    { headers },
  )
  const body = (await response.json()) as JsonValue
  if (!response.ok)
    throw new Error(readProviderErrorMessage(body, response.status))
  if (!isObject(body) || !Array.isArray(body.data))
    throw new Error('Provider model list response is invalid')
  return [
    ...new Set(
      body.data.flatMap((item) => {
        if (!isObject(item) || typeof item.id !== 'string') return []
        const id = item.id.trim()
        return id ? [id] : []
      }),
    ),
  ]
}

function createModel(provider: AiProviderConfig, modelId: string) {
  const settings = {
    apiKey: provider.apiKey ?? '',
    ...(provider.baseUrl
      ? { baseURL: normalizeBaseUrl(provider.baseUrl) }
      : {}),
    ...(provider.name ? { name: provider.name } : {}),
    ...(provider.fetch ? { fetch: provider.fetch } : {}),
  }
  if (provider.kind === 'openai') return createOpenAI(settings).chat(modelId)
  if (provider.kind === 'openai-responses') return createOpenAI(settings).responses(modelId)
  if (provider.kind === 'anthropic') return createAnthropic(settings)(modelId)
  if (provider.kind === 'google')
    return createGoogleGenerativeAI(settings)(modelId)
  if (provider.kind === 'deepseek') {
    return createOpenAICompatible({
      ...settings,
      baseURL: normalizeBaseUrl(provider.baseUrl ?? 'https://api.deepseek.com/v1'),
      name: provider.name ?? 'deepseek',
      includeUsage: true,
    })(modelId)
  }
  if (provider.kind === 'openrouter') {
    return createOpenAICompatible({
      ...settings,
      baseURL: normalizeBaseUrl(provider.baseUrl ?? 'https://openrouter.ai/api/v1'),
      name: provider.name ?? 'openrouter',
      includeUsage: true,
    })(modelId)
  }
  return createOpenAICompatible({
    ...settings,
    baseURL: normalizeBaseUrl(provider.baseUrl ?? 'https://api.openai.com/v1'),
    name: provider.name ?? 'openai-compatible',
    includeUsage: true,
  })(modelId)
}

function createTools(tools: NonNullable<AiGatewayRequest['tools']>): ToolSet {
  const result: ToolSet = {}
  for (const definition of tools) {
    if (!definition.name.trim()) throw new Error('Tool name cannot be empty')
    if (definition.name in result)
      throw new Error(`Duplicate tool name: ${definition.name}`)
    result[definition.name] = tool({
      ...(definition.description
        ? { description: definition.description }
        : {}),
      inputSchema: jsonSchema(definition.inputSchema),
    })
  }
  return result
}

function validateToolChoice(
  choice: AiGatewayRequest['toolChoice'],
  tools: ToolSet | undefined,
): void {
  if (!choice || choice === 'auto' || choice === 'none') return
  if (!tools || Object.keys(tools).length === 0) {
    throw new Error('Tool choice requires at least one registered tool')
  }
  if (typeof choice === 'object' && !(choice.toolName in tools)) {
    throw new Error(
      `Tool choice references an unknown tool: ${choice.toolName}`,
    )
  }
}

function shouldReplayReasoningContent(
  input: AiGatewayRequest,
  tools: ToolSet | undefined,
): boolean {
  const isOpenAICompatFamily =
    input.provider.kind === 'deepseek'
    || input.provider.kind === 'openrouter'
    || input.provider.kind === 'openai-compatible'
  if (!isOpenAICompatFamily) return false
  const hasExplicitReasoning = input.messages.some(message =>
    message.role === 'assistant' && typeof message.reasoning_content === 'string')
  const modelId = input.modelId.toLowerCase()
  const baseUrl = input.provider.baseUrl?.toLowerCase() ?? ''
  const isDeepSeek = input.provider.kind === 'deepseek'
    || modelId.includes('deepseek')
    || baseUrl.includes('deepseek')
  if (isDeepSeek) {
    return Boolean(tools) || hasExplicitReasoning
  }
  if (!tools) return false
  return hasExplicitReasoning
}

function extractProviderReplay(
  messages: ModelMessage[] | undefined,
  providerKind: AiProviderKind,
): AiGatewayResult['providerReplay'] {
  if (!messages?.length) return undefined
  for (let index = messages.length - 1; index >= 0; index -= 1) {
    const message = messages[index]
    if (!message || message.role !== 'assistant' || !Array.isArray(message.content) || message.content.length === 0) continue
    const carriesProviderState = message.content.some(part => {
      if (!part || typeof part !== 'object') return false
      if (part.type === 'reasoning') return true
      return 'providerOptions' in part && Boolean(part.providerOptions)
    })
    if (!carriesProviderState) return undefined
    // Strip undefined keys rather than turning them into null so AI SDK schemas accept the replayed parts.
    const serialized = JSON.parse(JSON.stringify(message.content)) as JsonValue
    if (!Array.isArray(serialized) || serialized.length === 0) return undefined
    return { kind: providerKind, content: serialized }
  }
  return undefined
}

function normalizeToolCallId(
  rawId: string,
  idMap: Map<string, string>,
  usedIds: Set<string>,
): string {
  const existing = idMap.get(rawId)
  if (existing) return existing
  const isClean = /^[A-Za-z0-9_-]{1,40}$/.test(rawId)
  if (isClean && !usedIds.has(rawId)) {
    idMap.set(rawId, rawId)
    usedIds.add(rawId)
    return rawId
  }
  const sanitized = rawId.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32) || 'call'
  let candidate = sanitized
  let seq = 1
  while (usedIds.has(candidate)) {
    const suffix = `_${seq}`
    candidate = `${sanitized.slice(0, 40 - suffix.length)}${suffix}`
    seq += 1
  }
  idMap.set(rawId, candidate)
  usedIds.add(candidate)
  return candidate
}

function cacheControlProviderOptions(
  cacheControl: MessageCacheControl | undefined,
  providerKind: AiProviderKind,
): Record<string, JsonObject> | undefined {
  if (!cacheControl) return undefined
  const breakpoint: JsonObject = {
    type: cacheControl.scope,
    ...(cacheControl.ttl ? { ttl: cacheControl.ttl } : {}),
  }
  if (providerKind === 'anthropic') {
    return { anthropic: { cacheControl: breakpoint } }
  }
  if (providerKind === 'openrouter') {
    return { openaiCompatible: { cache_control: breakpoint } }
  }
  return undefined
}

function toModelMessages(
  messages: AiGatewayRequest['messages'],
  providerKind: AiProviderKind,
  replayReasoningContent: boolean,
): ModelMessage[] {
  const toolNames = new Map<string, string>()
  const toolCallIdMap = new Map<string, string>()
  const usedToolCallIds = new Set<string>()
  return messages.flatMap((message, index): ModelMessage[] => {
    if (message.role === 'system' || message.role === 'developer') {
      assertMessageContent(message.content, index)
      const cacheOptions = cacheControlProviderOptions(message.cacheControl, providerKind)
      return [{ role: 'system', content: message.content, ...(cacheOptions ? { providerOptions: cacheOptions } : {}) }]
    }
    if (message.role === 'user') {
      const cacheOptions = cacheControlProviderOptions(message.cacheControl, providerKind)
      if (message.images?.length) {
        const parts: Array<
          | { type: 'text'; text: string; providerOptions?: Record<string, JsonObject> }
          | { type: 'file'; data: string; mediaType: string; providerOptions?: Record<string, JsonObject> }
        > = [
          ...(message.content ? [{ type: 'text' as const, text: message.content }] : []),
          ...message.images.map(image => ({ type: 'file' as const, data: image.data, mediaType: image.mediaType })),
        ]
        if (providerKind === 'openrouter' && cacheOptions && parts.length > 0) {
          const last = parts[parts.length - 1]!
          parts[parts.length - 1] = { ...last, providerOptions: cacheOptions }
        }
        return [{
          role: 'user',
          content: parts,
          ...(cacheOptions && providerKind !== 'openrouter' ? { providerOptions: cacheOptions } : {}),
        }]
      }
      assertMessageContent(message.content, index)
      if (providerKind === 'openrouter' && cacheOptions) {
        return [{
          role: 'user',
          content: [{ type: 'text' as const, text: message.content, providerOptions: cacheOptions }],
        }]
      }
      return [{ role: 'user', content: message.content, ...(cacheOptions ? { providerOptions: cacheOptions } : {}) }]
    }
    if (message.role === 'assistant') {
      if (!message.content && !message.tool_calls?.length && !message.reasoning_content && !message.providerReplay) {
        throw new Error(`Provider assistant message cannot be empty: messages[${index}]`)
      }
      const cacheOptions = cacheControlProviderOptions(message.cacheControl, providerKind)
      const replay = message.providerReplay
      if (replay?.kind === providerKind && Array.isArray(replay.content) && replay.content.length > 0) {
        for (const call of message.tool_calls ?? []) {
          if (call.type === 'function' && call.id.trim() && call.function.name.trim()) {
            toolNames.set(call.id, call.function.name)
            toolCallIdMap.set(call.id, call.id)
            usedToolCallIds.add(call.id)
          }
        }
        for (const part of replay.content) {
          if (isObject(part) && part.type === 'tool-call' && typeof part.toolCallId === 'string' && typeof part.toolName === 'string') {
            toolNames.set(part.toolCallId, part.toolName)
            toolCallIdMap.set(part.toolCallId, part.toolCallId)
            usedToolCallIds.add(part.toolCallId)
          }
        }
        return [{
          role: 'assistant',
          content: replay.content as Extract<ModelMessage, { role: 'assistant' }>['content'],
          ...(cacheOptions ? { providerOptions: cacheOptions } : {}),
        }]
      }
      const content: Array<
        | { type: 'text'; text: string }
        | { type: 'reasoning'; text: string }
        | {
            type: 'tool-call'
            toolCallId: string
            toolName: string
            input: unknown
            providerOptions?: { google: { thoughtSignature: string } }
          }
      > = []
      const reasoningContent = replayReasoningContent ? message.reasoning_content : undefined
      if (reasoningContent) content.push({ type: 'reasoning', text: reasoningContent })
      if (message.content) content.push({ type: 'text', text: message.content })
      for (const call of message.tool_calls ?? []) {
        if (call.type !== 'function' || !call.id.trim() || !call.function.name.trim() || typeof call.function.arguments !== 'string') {
          throw new Error(`Provider tool call is invalid: messages[${index}]`)
        }
        const normalizedId = normalizeToolCallId(call.id, toolCallIdMap, usedToolCallIds)
        toolNames.set(normalizedId, call.function.name)
        content.push({
          type: 'tool-call',
          toolCallId: normalizedId,
          toolName: call.function.name,
          input: parseToolInput(call.function.arguments, index),
          ...(providerKind === 'google'
            ? { providerOptions: { google: { thoughtSignature: 'skip_thought_signature_validator' } } }
            : {}),
        })
      }
      if (content.length === 0) return []
      const providerOptions: Record<string, JsonObject> = {
        ...(cacheOptions ?? {}),
        // The OpenAI-compatible adapter omits an empty reasoning part. Passing
        // the provider metadata keeps the required field present as "".
        ...(replayReasoningContent && !reasoningContent
          ? {
              openaiCompatible: {
                ...(cacheOptions?.openaiCompatible ?? {}),
                reasoning_content: '',
              },
            }
          : {}),
      }
      return [{
        role: 'assistant',
        content,
        ...(Object.keys(providerOptions).length > 0 ? { providerOptions } : {}),
      }]
    }
    if (message.role !== 'tool')
      throw new Error(`Unsupported message role: messages[${index}]`)
    if (typeof message.content !== 'string') {
      throw new Error(`Provider tool message content must be a string: messages[${index}]`)
    }
    if (!message.tool_call_id.trim()) throw new Error(`Provider tool_call_id cannot be empty: messages[${index}]`)
    const normalizedToolCallId = toolCallIdMap.get(message.tool_call_id) ?? message.tool_call_id
    const toolName = toolNames.get(normalizedToolCallId)
    if (!toolName)
      throw new Error(
        `Tool result has no matching assistant tool call: messages[${index}].tool_call_id`,
      )
    return [{
      role: 'tool',
      content: [
        {
          type: 'tool-result',
          toolCallId: normalizedToolCallId,
          toolName,
          output: { type: 'text', value: message.content },
        },
      ],
    }]
  })
}

function assertMessageContent(content: string, index: number): void {
  if (typeof content !== 'string' || content.length === 0) {
    throw new Error(`Provider message content cannot be empty: messages[${index}]`)
  }
}

function parseToolInput(input: string, messageIndex: number): unknown {
  try {
    return JSON.parse(input)
  } catch {
    throw new Error(
      `Assistant tool call arguments must be valid JSON: messages[${messageIndex}]`,
    )
  }
}

function normalizeFinishReason(
  reason: string,
): AiGatewayResult['finishReason'] {
  if (reason === 'stop') return 'stop'
  if (reason === 'length') return 'length'
  if (reason === 'tool-calls') return 'tool_call'
  if (reason === 'error') return 'error'
  return undefined
}

function readRequestId(
  headers: Record<string, string> | undefined,
): string | undefined {
  return headers?.['x-request-id'] ?? headers?.['request-id']
}

function normalizeBaseUrl(input: string): string {
  const trimmed = input.trim().replace(/\/+$/, '')
  if (trimmed === 'https://api.openai.com') return 'https://api.openai.com/v1'
  return trimmed
}

function readProviderErrorMessage(body: JsonValue, status: number): string {
  if (
    isObject(body) &&
    isObject(body.error) &&
    typeof body.error.message === 'string'
  ) {
    return `Provider request failed (${status}): ${body.error.message}`
  }
  return `Provider request failed (${status})`
}

function isObject(value: JsonValue): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function toJsonValue(value: unknown): JsonValue {
  return JSON.parse(
    JSON.stringify(value, (_key, item) => (item === undefined ? null : item)),
  ) as JsonValue
}
