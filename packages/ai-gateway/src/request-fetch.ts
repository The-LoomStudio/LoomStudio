import type { JsonObject, JsonValue } from '@loom-studio/shared'

export const PROTECTED_CUSTOM_BODY_KEYS = new Set<string>([
  'messages',
  'input',
  'contents',
  'system',
  'systemInstruction',
  'tools',
  'tool_choice',
  'toolConfig',
  'stream',
  'model',
])

const BLOCKED_CUSTOM_HEADER_KEYS = new Set<string>([
  'host',
  'content-length',
  'authorization',
  'x-api-key',
  'x-goog-api-key',
  'cookie',
  'transfer-encoding',
  'proxy-authorization',
])

const UNSAFE_JSON_OBJECT_KEYS = new Set<string>([
  '__proto__',
  'constructor',
  'prototype',
])

export type GatewayFetchDiagnostic = {
  code:
    | 'gateway.custom_body_protected_key_ignored'
    | 'gateway.custom_header_blocked'
    | 'gateway.anthropic_trailing_assistant_prefill'
  key: string
}

export type GatewayFetchOptions = {
  transport: typeof fetch
  delivery: 'complete' | 'stream'
  forceCompleteFlag: boolean
  customBody?: JsonObject
  customHeaders?: Record<string, string>
  onDiagnostic?: (diagnostic: GatewayFetchDiagnostic) => void
  onCapture?: (body: JsonValue) => void
}

export function createGatewayFetch(options: GatewayFetchOptions): typeof fetch {
  return (async (input, init) => {
    let requestInit: RequestInit | undefined = init
    const method = (init?.method ?? (input instanceof Request ? input.method : 'GET')).toUpperCase()

    // 1. Merge safe customHeaders (never clobbering host/content-length or injected auth headers)
    if (options.customHeaders && Object.keys(options.customHeaders).length > 0) {
      const headers = new Headers(requestInit?.headers)
      for (const [rawKey, rawValue] of Object.entries(options.customHeaders)) {
        const key = rawKey.trim()
        if (!key || typeof rawValue !== 'string') continue
        const lower = key.toLowerCase()
        if (BLOCKED_CUSTOM_HEADER_KEYS.has(lower)) {
          options.onDiagnostic?.({ code: 'gateway.custom_header_blocked', key })
          continue
        }
        headers.set(key, rawValue)
      }
      requestInit = { ...requestInit, headers }
    }

    // 2. Deep merge customBody + force stream:false only on JSON non-GET bodies
    if (method !== 'GET' && typeof requestInit?.body === 'string') {
      const needsCompleteFlag = options.delivery === 'complete' && options.forceCompleteFlag
      const hasCustomBody = Boolean(options.customBody && Object.keys(options.customBody).length > 0)
      if (needsCompleteFlag || hasCustomBody) {
        try {
          const parsed = JSON.parse(requestInit.body) as JsonValue
          if (isPlainJsonObject(parsed)) {
            let nextBody: JsonObject = parsed
            if (hasCustomBody && options.customBody) {
              const sanitized = stripProtectedKeys(options.customBody, options.onDiagnostic)
              nextBody = deepMergeJsonObjects(nextBody, sanitized)
            }
            if (needsCompleteFlag) {
              nextBody = { ...nextBody, stream: false }
            }
            requestInit = { ...requestInit, body: JSON.stringify(nextBody) }
          }
        } catch {
          // Non-JSON body (e.g., plain text or multipart): pass through untouched.
        }
      }
    }

    const response = await options.transport(input, requestInit)
    if (options.onCapture) {
      try {
        options.onCapture(await response.clone().json() as JsonValue)
      } catch {
        // Non-JSON / SSE body: provider adapter handles response parsing.
      }
    }
    return response
  }) as typeof fetch
}

export function stripProtectedKeys(
  customBody: JsonObject,
  onDiagnostic?: (diagnostic: GatewayFetchDiagnostic) => void,
): JsonObject {
  const result: JsonObject = {}
  for (const [key, value] of Object.entries(customBody)) {
    if (UNSAFE_JSON_OBJECT_KEYS.has(key) || PROTECTED_CUSTOM_BODY_KEYS.has(key)) {
      onDiagnostic?.({ code: 'gateway.custom_body_protected_key_ignored', key })
      continue
    }
    Object.defineProperty(result, key, {
      value,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  return result
}

export function deepMergeJsonObjects(base: JsonObject, patch: JsonObject): JsonObject {
  const output: JsonObject = {}
  for (const [key, baseValue] of Object.entries(base)) {
    if (UNSAFE_JSON_OBJECT_KEYS.has(key)) continue
    Object.defineProperty(output, key, {
      value: baseValue,
      enumerable: true,
      writable: true,
      configurable: true,
    })
  }
  for (const [key, patchValue] of Object.entries(patch)) {
    if (UNSAFE_JSON_OBJECT_KEYS.has(key)) continue
    const baseValue = Object.hasOwn(output, key) ? output[key] : undefined
    if (isPlainJsonObject(baseValue) && isPlainJsonObject(patchValue)) {
      Object.defineProperty(output, key, {
        value: deepMergeJsonObjects(baseValue, patchValue),
        enumerable: true,
        writable: true,
        configurable: true,
      })
    } else if (patchValue !== undefined) {
      Object.defineProperty(output, key, {
        value: structuredClone(patchValue),
        enumerable: true,
        writable: true,
        configurable: true,
      })
    }
  }
  return output
}

function isPlainJsonObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
