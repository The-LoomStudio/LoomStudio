import type { JsonValue } from '@loom-studio/shared'
import type { AiProviderKind } from './types.js'

export type GatewayErrorCode =
  | 'auth_invalid'
  | 'quota_exceeded'
  | 'rate_limited'
  | 'context_overflow'
  | 'content_blocked'
  | 'protocol_mismatch'
  | 'upstream_unavailable'
  | 'network_error'
  | 'timeout'
  | 'unknown'

export type GatewayErrorSuggestedAction =
  | 'check_credential'
  | 'check_billing'
  | 'retry_later'
  | 'reduce_context'
  | 'check_model_or_params'
  | 'check_network'

export type NormalizedGatewayError = {
  code: GatewayErrorCode
  statusCode?: number
  retryable: boolean
  retryAfterMs?: number
  providerCode?: string
  detail?: string
  suggestedAction?: GatewayErrorSuggestedAction
}

export function normalizeGatewayError(
  error: unknown,
  _providerKind?: AiProviderKind | string,
): NormalizedGatewayError {
  const inspected = inspectErrorChain(error)
  const lowerDetail = (inspected.detail ?? '').toLowerCase()
  const lowerProviderCode = (inspected.providerCode ?? '').toLowerCase()

  // 1. Network & timeout failures (no HTTP status)
  if (inspected.causeCode) {
    if (inspected.causeCode === 'UND_ERR_CONNECT_TIMEOUT' || inspected.causeCode === 'ETIMEDOUT') {
      return {
        code: 'timeout',
        retryable: true,
        providerCode: inspected.causeCode,
        ...(inspected.detail ? { detail: inspected.detail } : {}),
        suggestedAction: 'check_network',
      }
    }
    if (
      inspected.causeCode === 'ENOTFOUND'
      || inspected.causeCode === 'EAI_AGAIN'
      || inspected.causeCode === 'ECONNREFUSED'
      || inspected.causeCode === 'ECONNRESET'
      || inspected.causeCode.startsWith('CERT_')
      || inspected.causeCode === 'UNABLE_TO_VERIFY_LEAF_SIGNATURE'
    ) {
      return {
        code: 'network_error',
        retryable: inspected.causeCode === 'ECONNRESET' || inspected.causeCode === 'EAI_AGAIN',
        providerCode: inspected.causeCode,
        ...(inspected.detail ? { detail: inspected.detail } : {}),
        suggestedAction: 'check_network',
      }
    }
  }
  if (inspected.isFetchNetworkError) {
    return {
      code: 'network_error',
      retryable: true,
      ...(inspected.detail ? { detail: inspected.detail } : {}),
      suggestedAction: 'check_network',
    }
  }

  // 2. HTTP status + semantic message/providerCode classification
  const status = inspected.statusCode
  const base = {
    ...(status !== undefined ? { statusCode: status } : {}),
    ...(inspected.retryAfterMs !== undefined ? { retryAfterMs: inspected.retryAfterMs } : {}),
    ...(inspected.providerCode ? { providerCode: inspected.providerCode } : {}),
    ...(inspected.detail ? { detail: inspected.detail } : {}),
  }

  if (status === 401 || status === 403) {
    if (lowerDetail.includes('quota') || lowerDetail.includes('credit') || lowerDetail.includes('balance') || lowerDetail.includes('billing')) {
      return { ...base, code: 'quota_exceeded', retryable: false, suggestedAction: 'check_billing' }
    }
    return { ...base, code: 'auth_invalid', retryable: false, suggestedAction: 'check_credential' }
  }

  if (status === 402) {
    return { ...base, code: 'quota_exceeded', retryable: false, suggestedAction: 'check_billing' }
  }

  if (status === 429) {
    if (lowerProviderCode.includes('insufficient_quota') || lowerDetail.includes('insufficient_quota') || lowerDetail.includes('exceeded your current quota')) {
      return { ...base, code: 'quota_exceeded', retryable: false, suggestedAction: 'check_billing' }
    }
    return { ...base, code: 'rate_limited', retryable: true, suggestedAction: 'retry_later' }
  }

  if (
    lowerProviderCode.includes('context_length')
    || lowerDetail.includes('context length')
    || lowerDetail.includes('maximum context')
    || lowerDetail.includes('too many tokens')
    || lowerDetail.includes('prompt is too long')
    || lowerDetail.includes('exceeds the maximum number of tokens')
  ) {
    return { ...base, code: 'context_overflow', retryable: false, suggestedAction: 'reduce_context' }
  }

  if (
    lowerProviderCode.includes('content_filter')
    || lowerProviderCode.includes('safety')
    || lowerDetail.includes('content_policy')
    || lowerDetail.includes('content filter')
    || lowerDetail.includes('safety policy')
    || lowerDetail.includes('blocked by safety')
  ) {
    return { ...base, code: 'content_blocked', retryable: false }
  }

  if (status === 400 || status === 404 || status === 422) {
    return { ...base, code: 'protocol_mismatch', retryable: false, suggestedAction: 'check_model_or_params' }
  }

  if (status !== undefined && status >= 500) {
    return { ...base, code: 'upstream_unavailable', retryable: true, suggestedAction: 'retry_later' }
  }

  return { ...base, code: 'unknown', retryable: false }
}

export function attachNormalizedGatewayError<T extends Error>(
  error: T,
  normalized: NormalizedGatewayError,
): T & { gatewayError: NormalizedGatewayError } {
  return Object.assign(error, { gatewayError: normalized })
}

export function readNormalizedGatewayError(error: unknown): NormalizedGatewayError | undefined {
  let current = error
  for (let depth = 0; depth < 5 && current && typeof current === 'object'; depth += 1) {
    if ('gatewayError' in current) {
      const candidate = Reflect.get(current, 'gatewayError')
      if (candidate && typeof candidate === 'object' && 'code' in candidate && typeof (candidate as { code?: unknown }).code === 'string') {
        return candidate as NormalizedGatewayError
      }
    }
    current = 'cause' in current ? Reflect.get(current, 'cause') : undefined
  }
  return undefined
}

type InspectedError = {
  statusCode?: number
  retryAfterMs?: number
  providerCode?: string
  detail?: string
  causeCode?: string
  isFetchNetworkError: boolean
}

function inspectErrorChain(error: unknown): InspectedError {
  const result: InspectedError = { isFetchNetworkError: false }
  let current = error
  for (let depth = 0; depth < 6 && current && typeof current === 'object'; depth += 1) {
    if (result.statusCode === undefined && 'statusCode' in current) {
      const status = Reflect.get(current, 'statusCode')
      if (typeof status === 'number' && Number.isInteger(status)) result.statusCode = status
    }
    if (result.causeCode === undefined && 'code' in current) {
      const code = Reflect.get(current, 'code')
      if (typeof code === 'string' && code.trim()) result.causeCode = code
    }
    if (result.retryAfterMs === undefined && 'responseHeaders' in current) {
      const headers = Reflect.get(current, 'responseHeaders')
      if (headers && typeof headers === 'object') {
        const retryAfter = Reflect.get(headers, 'retry-after') ?? Reflect.get(headers, 'Retry-After')
        const parsed = parseRetryAfterMs(retryAfter)
        if (parsed !== undefined) result.retryAfterMs = parsed
      }
    }
    if ('responseBody' in current) {
      const responseBody = Reflect.get(current, 'responseBody')
      if (typeof responseBody === 'string' && responseBody.trim()) {
        const parsed = parseProviderErrorBody(responseBody)
        if (parsed.providerCode && !result.providerCode) result.providerCode = parsed.providerCode
        if (parsed.detail && !result.detail) result.detail = parsed.detail
      }
    }
    if (current instanceof TypeError) {
      const msg = current.message.toLowerCase()
      if (msg === 'fetch failed' || msg === 'failed to fetch' || msg.includes('networkerror') || msg.includes('network request failed')) {
        result.isFetchNetworkError = true
      }
    }
    if (!result.detail && current instanceof Error && current.message.trim()) {
      result.detail = current.message.trim()
    }
    current = 'cause' in current ? Reflect.get(current, 'cause') : undefined
  }
  return result
}

function parseProviderErrorBody(body: string): { providerCode?: string; detail?: string } {
  try {
    const parsed = JSON.parse(body) as JsonValue
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {}
    const inner = 'error' in parsed && parsed.error && typeof parsed.error === 'object' && !Array.isArray(parsed.error)
      ? parsed.error
      : parsed
    const providerCode = typeof inner.code === 'string'
      ? inner.code
      : typeof inner.type === 'string'
        ? inner.type
        : typeof inner.status === 'string'
          ? inner.status
          : undefined
    const detail = typeof inner.message === 'string' ? inner.message.trim() : undefined
    return {
      ...(providerCode ? { providerCode } : {}),
      ...(detail ? { detail } : {}),
    }
  } catch {
    return {}
  }
}

function parseRetryAfterMs(value: unknown): number | undefined {
  if (typeof value !== 'string' || !value.trim()) return undefined
  const seconds = Number(value.trim())
  if (Number.isFinite(seconds) && seconds >= 0) return Math.round(seconds * 1000)
  const timestamp = Date.parse(value)
  if (Number.isFinite(timestamp)) return Math.max(0, timestamp - Date.now())
  return undefined
}
