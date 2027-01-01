import type { ChatMessage, ChatToolCall, JsonObject } from '@loom-studio/shared'
import type { CompiledMessage, PromptProviderRole } from './prompt-builder.js'

export type MessageComponentInstance = {
  id?: string
  type: string
  enabled?: boolean
  data: JsonObject
}

export type MessageComponentTargetCapabilities = {
  nativeFunctionTools?: boolean
  plaintextReasoningPrefill?: boolean
  explicitCacheControl?: boolean
}

export type MessageComponentDiagnostic = {
  severity: 'warning' | 'error'
  code: string
  componentType: string
  message: string
}

export type MessageComponentCompileContext = {
  nodeId: string
  fragmentId: string
  role: PromptProviderRole
  capabilities?: MessageComponentTargetCapabilities
  componentIndex: number
  /** Current assistant/user/system message being assembled; mutable by the component compiler. */
  message: CompiledMessage
  /** Additional messages emitted immediately after `message` (e.g. paired `role: 'tool'` result). */
  trailingMessages: CompiledMessage[]
  diagnostics: MessageComponentDiagnostic[]
  /** When set to true by a degrading component (e.g. dropMessageIfUnsupported), drops the whole assistant message. */
  dropMessage?: boolean
}

export type MessageComponentDescriptor = {
  type: string
  displayName: string
  allowedRoles: readonly PromptProviderRole[]
  description?: string
  compile(component: MessageComponentInstance, ctx: MessageComponentCompileContext): void
}

export type MessageComponentRegistry = {
  register(descriptor: MessageComponentDescriptor): { dispose(): void }
  get(type: string): MessageComponentDescriptor | undefined
  list(): MessageComponentDescriptor[]
}

export const BUILTIN_COMPONENT_TYPES = {
  reasoningContent: 'loom.reasoning_content',
  toolExchange: 'loom.tool_exchange',
  cacheControl: 'loom.cache_control',
} as const

export type ReasoningContentComponentData = {
  text: string
}

export type ToolExchangeComponentData = {
  toolId?: string
  toolName: string
  callId?: string
  arguments: JsonObject | string
  resultContent: string
  isError?: boolean
}

export type CacheControlComponentData = {
  scope: 'ephemeral'
  ttl?: '5m' | '1h'
}

function createBuiltinDescriptors(): MessageComponentDescriptor[] {
  return [
    {
      type: BUILTIN_COMPONENT_TYPES.reasoningContent,
      displayName: 'Reasoning Content',
      allowedRoles: ['assistant'],
      description: 'Prefills assistant reasoning_content (e.g., DeepSeek Turn-1 thinking chain).',
      compile(component, ctx) {
        const text = typeof component.data.text === 'string' ? component.data.text : ''
        if (!text.trim()) return
        if (ctx.capabilities?.plaintextReasoningPrefill === false) {
          ctx.diagnostics.push({
            severity: 'warning',
            code: 'prompt.component_degraded_reasoning_unsupported',
            componentType: component.type,
            message: 'Target provider does not support plaintext reasoning_content prefill; component omitted.',
          })
          return
        }
        if (ctx.message.role !== 'assistant') return
        ctx.message.reasoning_content = ctx.message.reasoning_content
          ? `${ctx.message.reasoning_content}\n\n${text}`
          : text
      },
    },
    {
      type: BUILTIN_COMPONENT_TYPES.toolExchange,
      displayName: 'Tool Exchange',
      allowedRoles: ['assistant'],
      description: 'Atomically emits an assistant tool_call paired with its role:tool result.',
      compile(component, ctx) {
        const toolName = typeof component.data.toolName === 'string' ? component.data.toolName.trim() : ''
        if (!toolName) {
          ctx.diagnostics.push({
            severity: 'warning',
            code: 'prompt.component_invalid_tool_exchange',
            componentType: component.type,
            message: 'loom.tool_exchange component is missing a valid toolName; skipped.',
          })
          return
        }
        if (ctx.capabilities?.nativeFunctionTools === false) {
          if (component.data.dropMessageIfUnsupported === true) {
            ctx.dropMessage = true
          }
          ctx.diagnostics.push({
            severity: 'warning',
            code: 'prompt.component_degraded_tools_unsupported',
            componentType: component.type,
            message: component.data.dropMessageIfUnsupported === true
              ? `Target provider does not support native function tools; dropped assistant message for ${toolName}.`
              : `Target provider does not support native function tools; omitted tool exchange for ${toolName}.`,
          })
          return
        }
        const rawCallId = typeof component.data.callId === 'string' ? component.data.callId.trim() : ''
        const callId = rawCallId || `preset_call_${sanitizeCallIdSegment(ctx.nodeId)}_${ctx.componentIndex + 1}`
        const rawArgs = component.data.arguments
        const serializedArgs = typeof rawArgs === 'string'
          ? rawArgs
          : rawArgs && typeof rawArgs === 'object'
            ? JSON.stringify(rawArgs)
            : '{}'
        const resultContent = typeof component.data.resultContent === 'string'
          ? component.data.resultContent
          : component.data.resultContent !== undefined
            ? JSON.stringify(component.data.resultContent)
            : ''

        const toolCall: ChatToolCall = {
          id: callId,
          type: 'function',
          function: {
            name: toolName,
            arguments: serializedArgs,
          },
        }
        if (ctx.message.role !== 'assistant') return
        ctx.message.tool_calls = [...(ctx.message.tool_calls ?? []), toolCall]
        ctx.trailingMessages.push({
          role: 'tool',
          tool_call_id: callId,
          content: resultContent,
          fragmentIds: [ctx.fragmentId],
        })
      },
    },
    {
      type: BUILTIN_COMPONENT_TYPES.cacheControl,
      displayName: 'Cache Control',
      allowedRoles: ['system', 'user', 'assistant'],
      description: 'Marks an explicit prompt caching breakpoint for providers that support it.',
      compile(component, ctx) {
        if (ctx.capabilities?.explicitCacheControl === false) {
          ctx.diagnostics.push({
            severity: 'warning',
            code: 'prompt.component_degraded_cache_control_unsupported',
            componentType: component.type,
            message: 'Target provider does not support explicit cache_control breakpoints; ignored.',
          })
          return
        }
        const scope = component.data.scope === 'ephemeral' ? 'ephemeral' : 'ephemeral'
        const ttl = component.data.ttl === '5m' || component.data.ttl === '1h' ? component.data.ttl : undefined
        const target = ctx.message as CompiledMessage & { providerReplay?: JsonObject }
        const existingReplay = target.providerReplay && typeof target.providerReplay === 'object'
          ? target.providerReplay
          : {}
        target.providerReplay = {
          ...existingReplay,
          cacheControl: {
            scope,
            ...(ttl ? { ttl } : {}),
          },
        }
      },
    },
  ]
}

const defaultMessageComponentRegistry = createMessageComponentRegistry()

export function getDefaultMessageComponentRegistry(): MessageComponentRegistry {
  return defaultMessageComponentRegistry
}

export function createMessageComponentRegistry(): MessageComponentRegistry {
  const descriptors = new Map<string, MessageComponentDescriptor>()
  for (const descriptor of createBuiltinDescriptors()) {
    descriptors.set(descriptor.type, descriptor)
  }

  return {
    register(descriptor) {
      const type = descriptor.type?.trim()
      if (!type) throw new Error('Message component type cannot be empty')
      if (type.startsWith('loom.')) {
        throw new Error(`Extension cannot override reserved official message component type: ${type}`)
      }
      if (descriptors.has(type)) {
        throw new Error(`Message component type is already registered: ${type}`)
      }
      descriptors.set(type, descriptor)
      return {
        dispose() {
          if (descriptors.get(type) === descriptor) descriptors.delete(type)
        },
      }
    },
    get(type) {
      return descriptors.get(type)
    },
    list() {
      return [...descriptors.values()]
    },
  }
}

export function readNodeMessageComponents(metadata: JsonObject | undefined): MessageComponentInstance[] {
  const raw = metadata?.components
  if (!Array.isArray(raw)) return []
  const result: MessageComponentInstance[] = []
  for (const item of raw) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) continue
    const record = item as Record<string, unknown>
    if (typeof record.type !== 'string' || !record.type.trim()) continue
    if (record.enabled === false) continue
    const data = record.data && typeof record.data === 'object' && !Array.isArray(record.data)
      ? structuredClone(record.data as JsonObject)
      : {}
    result.push({
      ...(typeof record.id === 'string' && record.id.trim() ? { id: record.id.trim() } : {}),
      type: record.type.trim(),
      enabled: true,
      data,
    })
  }
  return result
}

export function compileFragmentMessageComponents(input: {
  nodeId: string
  fragmentId: string
  role: PromptProviderRole
  content: string
  components: readonly MessageComponentInstance[]
  registry?: MessageComponentRegistry
  capabilities?: MessageComponentTargetCapabilities
}): {
  messages: CompiledMessage[]
  diagnostics: MessageComponentDiagnostic[]
} {
  const registry = input.registry ?? defaultMessageComponentRegistry
  const diagnostics: MessageComponentDiagnostic[] = []
  const baseMessage: CompiledMessage = {
    role: input.role,
    content: input.content ?? '',
    fragmentIds: [input.fragmentId],
  }
  const trailingMessages: CompiledMessage[] = []

  for (const [index, component] of input.components.entries()) {
    if (component.enabled === false) continue
    const descriptor = registry.get(component.type)
    if (!descriptor) {
      diagnostics.push({
        severity: 'warning',
        code: 'prompt.component_unknown',
        componentType: component.type,
        message: `Unknown message component type: ${component.type}; skipped.`,
      })
      continue
    }
    if (!descriptor.allowedRoles.includes(input.role)) {
      diagnostics.push({
        severity: 'warning',
        code: 'prompt.component_role_mismatch',
        componentType: component.type,
        message: `Message component ${component.type} is not allowed on role "${input.role}"; skipped.`,
      })
      continue
    }
    const compileCtx: MessageComponentCompileContext = {
      nodeId: input.nodeId,
      fragmentId: input.fragmentId,
      role: input.role,
      capabilities: input.capabilities,
      componentIndex: index,
      message: baseMessage,
      trailingMessages,
      diagnostics,
    }
    descriptor.compile(component, compileCtx)
    if (compileCtx.dropMessage) {
      return { messages: [], diagnostics }
    }
  }

  // Always preserve `content: string` ('' instead of undefined) so run-recovery.ts invariants hold.
  if (typeof baseMessage.content !== 'string') {
    baseMessage.content = ''
  }

  const hasVisiblePayload = baseMessage.content.trim().length > 0
    || hasStructuredMessageFields(baseMessage)

  if (!hasVisiblePayload && trailingMessages.length === 0) {
    return { messages: [], diagnostics }
  }

  return {
    messages: [baseMessage, ...trailingMessages],
    diagnostics,
  }
}

export function hasStructuredMessageFields(message: ChatMessage): boolean {
  if (message.role === 'tool') return Boolean(message.tool_call_id)
  if (message.role === 'assistant') {
    return Boolean(
      message.tool_calls?.length
      || message.reasoning_content?.trim()
      || message.providerReplay,
    )
  }
  const withReplay = message as ChatMessage & { providerReplay?: JsonObject }
  return Boolean(withReplay.providerReplay)
}

function sanitizeCallIdSegment(value: string): string {
  const cleaned = value.replace(/[^A-Za-z0-9_-]/g, '_')
  return cleaned.slice(0, 32) || 'node'
}
