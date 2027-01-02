import type { ChatAttachment } from './chat-attachments.js'

export type ChatToolCall = {
  id: string
  type: 'function'
  function: {
    name: string
    arguments: string
  }
}

export type ProviderReplayState = {
  kind: string
  content: import('./index.js').JsonValue
}

export type MessageCacheControl = {
  scope: 'ephemeral'
  ttl?: '5m' | '1h'
}

export type ChatMessage =
  | { role: 'system' | 'developer'; content: string; cacheControl?: MessageCacheControl }
  | { role: 'user'; content: string; attachments?: ChatAttachment[]; cacheControl?: MessageCacheControl }
  | {
      role: 'assistant'
      content?: string
      tool_calls?: ChatToolCall[]
      /**
       * Provider-native thinking content required by some OpenAI-compatible
       * models when the request carries tools. This is transport state, not
       * assistant-visible content.
       */
      reasoning_content?: string
      /**
       * Opaque AI SDK assistant content parts (including providerOptions such as
       * Google thoughtSignature, OpenAI Responses itemId/reasoningEncryptedContent,
       * or Anthropic thinking signatures) preserved for same-provider replay.
       */
      providerReplay?: ProviderReplayState
      cacheControl?: MessageCacheControl
    }
  | { role: 'tool'; tool_call_id: string; content: string }

export type AssistantChatMessage = Extract<ChatMessage, { role: 'assistant' }>
