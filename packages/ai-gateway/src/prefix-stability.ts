import type { ChatMessage } from '@loom-studio/shared/chat'

export type PrefixStabilityResult = {
  prefixStableRatio: number
  stablePrefixCount: number
  totalPreviousCount: number
  firstDivergedIndex?: number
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
    prefixStableRatio: Math.round((stable / previousMessages.length) * 10_000) / 10_000,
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
