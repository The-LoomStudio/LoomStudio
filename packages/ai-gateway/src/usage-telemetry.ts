import type { ChatMessage, JsonObject, JsonValue } from '@loom-studio/shared'
import type { TokenUsage, UsageBilling } from '@loom-studio/shared/tokenizer/contracts'
import { estimateRequestTokens } from './token-estimate.js'
import type { AiFunctionTool, AiProviderKind } from './types.js'

export type ContextUsageSnapshot = {
  inputTokens: number
  uncachedInputTokens: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  outputTokens: number
  reasoningTokens?: number
  totalTokens: number
  cacheHitRate?: number
  contextWindow?: number
  contextFillRatio?: number
  billing?: UsageBilling
  source: 'provider' | 'estimated'
  prefixStableRatio?: number
}

export type PrefixStabilityResult = {
  prefixStableRatio: number
  stablePrefixCount: number
  totalPreviousCount: number
  firstDivergedIndex?: number
}

export type SdkUsageInput = {
  inputTokens?: number
  outputTokens?: number
  totalTokens?: number
  inputTokenDetails?: {
    cacheReadTokens?: number
    cacheWriteTokens?: number
    noCacheTokens?: number
  }
  outputTokenDetails?: {
    reasoningTokens?: number
  }
}

const DEFAULT_CONTEXT_WINDOWS: Array<[RegExp, number]> = [
  [/claude-(opus|sonnet|haiku)-4/i, 200_000],
  [/claude-3/i, 200_000],
  [/gemini-2\.5|gemini-3|gemini-4/i, 1_048_576],
  [/gpt-5|gpt-4\.1/i, 1_000_000],
  [/gpt-4o|o1|o3|o4/i, 128_000],
  [/deepseek/i, 128_000],
  [/qwen/i, 128_000],
  [/kimi|moonshot/i, 128_000],
  [/glm-4|glm-5/i, 128_000],
]

export function resolveDefaultContextWindow(modelId: string): number | undefined {
  for (const [pattern, limit] of DEFAULT_CONTEXT_WINDOWS) {
    if (pattern.test(modelId)) return limit
  }
  return undefined
}

export function normalizeGatewayUsage(input: {
  sdkUsage?: SdkUsageInput
  raw?: JsonValue
  providerKind: AiProviderKind | string
  modelId: string
  messages?: readonly ChatMessage[]
  tools?: readonly AiFunctionTool[]
  contextWindowOverride?: number
  /** Custom provider/extension extractor override, takes priority over built-in raw alias extraction. */
  customExtract?: (raw: JsonValue) => Partial<TokenUsage> | undefined
}): { usage?: TokenUsage; snapshot?: ContextUsageSnapshot } {
  const custom = input.raw !== undefined && input.customExtract ? input.customExtract(input.raw) : undefined
  const rawAliases = extractRawUsageAliases(input.raw, input.providerKind)

  const cacheReadTokens = pickNonNegInt(
    custom?.cacheReadTokens,
    input.sdkUsage?.inputTokenDetails?.cacheReadTokens,
    rawAliases.cacheReadTokens,
  )
  const cacheWriteTokens = pickNonNegInt(
    custom?.cacheWriteTokens,
    input.sdkUsage?.inputTokenDetails?.cacheWriteTokens,
    rawAliases.cacheWriteTokens,
  )
  const reasoningTokens = pickNonNegInt(
    custom?.reasoningTokens,
    input.sdkUsage?.outputTokenDetails?.reasoningTokens,
    rawAliases.reasoningTokens,
  )
  const outputTokens = pickNonNegInt(
    custom?.outputTokens,
    input.sdkUsage?.outputTokens,
    rawAliases.outputTokens,
  )

  let rawInputTokens = pickNonNegInt(
    custom?.inputTokens,
    input.sdkUsage?.inputTokens,
    rawAliases.inputTokens,
  )
  // Anthropic's raw input_tokens excludes cache_read_input_tokens and cache_creation_input_tokens.
  // AI SDK may already normalize inclusive inputTokens; only add when raw matches exclusive uncached count.
  if (
    input.providerKind === 'anthropic'
    && rawInputTokens !== undefined
    && (cacheReadTokens !== undefined || cacheWriteTokens !== undefined)
  ) {
    const cacheSum = (cacheReadTokens ?? 0) + (cacheWriteTokens ?? 0)
    if (rawAliases.rawAnthropicExclusiveInput !== undefined && rawInputTokens === rawAliases.rawAnthropicExclusiveInput) {
      rawInputTokens = rawInputTokens + cacheSum
    }
  }

  const totalTokens = pickNonNegInt(
    custom?.totalTokens,
    input.sdkUsage?.totalTokens,
    rawAliases.totalTokens,
    rawInputTokens !== undefined && outputTokens !== undefined ? rawInputTokens + outputTokens : undefined,
  )

  const billing = custom?.billing ?? rawAliases.billing

  const hasProviderUsage = rawInputTokens !== undefined || outputTokens !== undefined || totalTokens !== undefined
  const contextWindow = input.contextWindowOverride ?? resolveDefaultContextWindow(input.modelId)

  if (!hasProviderUsage) {
    if (!input.messages?.length) return {}
    const estimatedInput = estimateRequestTokens({
      messages: input.messages,
      ...(input.tools ? { tools: input.tools } : {}),
    }).estimatedTokens
    const usage: TokenUsage = {
      inputTokens: estimatedInput,
      uncachedInputTokens: estimatedInput,
      outputTokens: 0,
      totalTokens: estimatedInput,
      source: 'estimated',
    }
    const snapshot: ContextUsageSnapshot = {
      inputTokens: estimatedInput,
      uncachedInputTokens: estimatedInput,
      outputTokens: 0,
      totalTokens: estimatedInput,
      ...(contextWindow ? { contextWindow, contextFillRatio: roundRatio(estimatedInput / contextWindow) } : {}),
      source: 'estimated',
    }
    return { usage, snapshot }
  }

  const inputTokens = rawInputTokens ?? 0
  const uncachedInputTokens = pickNonNegInt(
    custom?.uncachedInputTokens,
    input.sdkUsage?.inputTokenDetails?.noCacheTokens,
    rawAliases.uncachedInputTokens,
  ) ?? Math.max(0, inputTokens - (cacheReadTokens ?? 0) - (cacheWriteTokens ?? 0))

  const usage: TokenUsage = {
    ...(rawInputTokens !== undefined ? { inputTokens: rawInputTokens } : {}),
    ...(rawInputTokens !== undefined ? { uncachedInputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(billing ? { billing } : {}),
    source: 'provider',
  }

  const snapshot: ContextUsageSnapshot = {
    inputTokens,
    uncachedInputTokens,
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    outputTokens: outputTokens ?? 0,
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    totalTokens: totalTokens ?? (inputTokens + (outputTokens ?? 0)),
    ...(cacheReadTokens !== undefined && inputTokens > 0
      ? { cacheHitRate: roundRatio(cacheReadTokens / inputTokens) }
      : {}),
    ...(contextWindow
      ? { contextWindow, contextFillRatio: roundRatio(inputTokens / contextWindow) }
      : {}),
    ...(billing ? { billing } : {}),
    source: 'provider',
  }

  return { usage, snapshot }
}

export function computePrefixStability(
  previousMessages: readonly ChatMessage[],
  currentMessages: readonly ChatMessage[],
): PrefixStabilityResult {
  if (previousMessages.length === 0) {
    return { prefixStableRatio: 1, stablePrefixCount: 0, totalPreviousCount: 0 }
  }
  const limit = Math.min(previousMessages.length, currentMessages.length)
  let stable = 0
  for (let i = 0; i < limit; i += 1) {
    if (canonicalMessageKey(previousMessages[i]!) === canonicalMessageKey(currentMessages[i]!)) {
      stable += 1
    } else {
      break
    }
  }
  return {
    prefixStableRatio: roundRatio(stable / previousMessages.length),
    stablePrefixCount: stable,
    totalPreviousCount: previousMessages.length,
    ...(stable < previousMessages.length ? { firstDivergedIndex: stable } : {}),
  }
}

function canonicalMessageKey(message: ChatMessage): string {
  return JSON.stringify({
    role: message.role,
    content: message.content ?? '',
    ...(message.role === 'assistant' && message.tool_calls ? { tool_calls: message.tool_calls } : {}),
    ...(message.role === 'assistant' && message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}),
    ...(message.role === 'tool' ? { tool_call_id: message.tool_call_id } : {}),
  })
}

type RawAliasExtract = {
  inputTokens?: number
  uncachedInputTokens?: number
  outputTokens?: number
  totalTokens?: number
  cacheReadTokens?: number
  cacheWriteTokens?: number
  reasoningTokens?: number
  rawAnthropicExclusiveInput?: number
  billing?: UsageBilling
}

function extractRawUsageAliases(raw: JsonValue | undefined, providerKind: AiProviderKind | string): RawAliasExtract {
  if (!isJsonObject(raw)) return {}
  const usageObj = isJsonObject(raw.usage)
    ? raw.usage
    : isJsonObject(raw.usageMetadata)
      ? raw.usageMetadata
      : undefined
  if (!usageObj) return {}

  const promptDetails = isJsonObject(usageObj.prompt_tokens_details)
    ? usageObj.prompt_tokens_details
    : isJsonObject(usageObj.input_tokens_details)
      ? usageObj.input_tokens_details
      : undefined
  const completionDetails = isJsonObject(usageObj.completion_tokens_details)
    ? usageObj.completion_tokens_details
    : isJsonObject(usageObj.output_tokens_details)
      ? usageObj.output_tokens_details
      : undefined

  const inputTokens = pickNonNegInt(
    usageObj.prompt_tokens,
    usageObj.input_tokens,
    usageObj.promptTokenCount,
  )
  const outputTokens = pickNonNegInt(
    usageObj.completion_tokens,
    usageObj.output_tokens,
    usageObj.candidatesTokenCount,
  )
  const totalTokens = pickNonNegInt(
    usageObj.total_tokens,
    usageObj.totalTokenCount,
  )
  const cacheReadTokens = pickNonNegInt(
    usageObj.prompt_cache_hit_tokens,
    usageObj.cache_read_input_tokens,
    usageObj.cachedContentTokenCount,
    promptDetails?.cached_tokens,
    promptDetails?.cache_read_tokens,
  )
  const uncachedInputTokens = pickNonNegInt(
    usageObj.prompt_cache_miss_tokens,
  )
  const cacheWriteTokens = pickNonNegInt(
    usageObj.cache_creation_input_tokens,
    promptDetails?.cache_write_tokens,
    usageObj.cache_write_tokens,
  )
  const reasoningTokens = pickNonNegInt(
    completionDetails?.reasoning_tokens,
    completionDetails?.thinking_tokens,
    usageObj.thoughtsTokenCount,
  )

  const rawAnthropicExclusiveInput = providerKind === 'anthropic'
    ? pickNonNegInt(usageObj.input_tokens)
    : undefined

  // Provider-reported billing (OpenRouter / proxies) — never fabricated.
  const totalCost = pickFiniteNumber(
    usageObj.cost,
    isJsonObject(usageObj.cost_details) ? usageObj.cost_details.upstream_inference_cost : undefined,
    raw.cost,
  )
  const cacheDiscount = pickFiniteNumber(
    raw.cache_discount,
    usageObj.cache_discount,
  )
  const billing: UsageBilling | undefined = (totalCost !== undefined || cacheDiscount !== undefined)
    ? {
        ...(totalCost !== undefined ? { totalCost } : {}),
        currency: 'USD',
        ...(cacheDiscount !== undefined ? { cacheDiscount } : {}),
        source: 'provider',
      }
    : undefined

  return {
    ...(inputTokens !== undefined ? { inputTokens } : {}),
    ...(uncachedInputTokens !== undefined ? { uncachedInputTokens } : {}),
    ...(outputTokens !== undefined ? { outputTokens } : {}),
    ...(totalTokens !== undefined ? { totalTokens } : {}),
    ...(cacheReadTokens !== undefined ? { cacheReadTokens } : {}),
    ...(cacheWriteTokens !== undefined ? { cacheWriteTokens } : {}),
    ...(reasoningTokens !== undefined ? { reasoningTokens } : {}),
    ...(rawAnthropicExclusiveInput !== undefined ? { rawAnthropicExclusiveInput } : {}),
    ...(billing ? { billing } : {}),
  }
}

function pickNonNegInt(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0) return value
  }
  return undefined
}

function pickFiniteNumber(...values: unknown[]): number | undefined {
  for (const value of values) {
    if (typeof value === 'number' && Number.isFinite(value)) return value
  }
  return undefined
}

function roundRatio(value: number): number {
  return Math.round(value * 10_000) / 10_000
}

function isJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
