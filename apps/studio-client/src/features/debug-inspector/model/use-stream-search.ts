import { useCallback, useMemo, useState } from 'react'
import type { DebugStreamMessage } from './project-prompt-tree.js'

export type StreamSearchMatch = {
  id: string
  messageIndex: number
  start: number
  end: number
  /** Normalized [0, 1] vertical position along the stream for the 6px marker track */
  trackPosition: number
}

export type StreamSearchOptions = {
  caseSensitive?: boolean
  useRegex?: boolean
}

export function computeStreamMatches(
  messages: DebugStreamMessage[],
  rawQuery: string,
  options?: StreamSearchOptions,
): StreamSearchMatch[] {
  const trimmed = rawQuery.trim()
  if (!trimmed) return []

  const caseSensitive = Boolean(options?.caseSensitive)
  const useRegex = Boolean(options?.useRegex)
  const totalChars = Math.max(1, messages.reduce((sum, msg) => sum + msg.text.length + 1, 0))
  const matches: StreamSearchMatch[] = []
  let offset = 0

  if (useRegex) {
    let regex: RegExp
    try {
      regex = new RegExp(trimmed, caseSensitive ? 'g' : 'gi')
    } catch {
      return []
    }
    for (const msg of messages) {
      regex.lastIndex = 0
      let found: RegExpExecArray | null
      let guard = 0
      while ((found = regex.exec(msg.text)) !== null && guard < 2000) {
        guard += 1
        const start = found.index
        const length = found[0].length
        if (length === 0) {
          regex.lastIndex = start + 1
          continue
        }
        const absolutePos = offset + start
        matches.push({
          id: `m:${msg.index}:${start}`,
          messageIndex: msg.index,
          start,
          end: start + length,
          trackPosition: Math.min(0.98, Math.max(0.02, absolutePos / totalChars)),
        })
      }
      offset += msg.text.length + 1
    }
    return matches
  }

  const needle = caseSensitive ? trimmed : trimmed.toLowerCase()
  for (const msg of messages) {
    const haystack = caseSensitive ? msg.text : msg.text.toLowerCase()
    let cursor = 0
    while (cursor < haystack.length) {
      const found = haystack.indexOf(needle, cursor)
      if (found < 0) break
      const absolutePos = offset + found
      matches.push({
        id: `m:${msg.index}:${found}`,
        messageIndex: msg.index,
        start: found,
        end: found + needle.length,
        trackPosition: Math.min(0.98, Math.max(0.02, absolutePos / totalChars)),
      })
      cursor = found + Math.max(1, needle.length)
    }
    offset += msg.text.length + 1
  }

  return matches
}

export function useStreamSearch(messages: DebugStreamMessage[]) {
  const [query, setQuery] = useState('')
  const [caseSensitive, setCaseSensitive] = useState(false)
  const [useRegex, setUseRegex] = useState(false)
  const [activeIndex, setActiveIndex] = useState(0)

  const regexError = useMemo(() => {
    if (!useRegex || !query.trim()) return undefined
    try {
      new RegExp(query.trim(), caseSensitive ? 'g' : 'gi')
      return undefined
    } catch (error) {
      return error instanceof Error ? error.message : '无效正则表达式'
    }
  }, [useRegex, query, caseSensitive])

  const matches = useMemo(
    () => (regexError ? [] : computeStreamMatches(messages, query, { caseSensitive, useRegex })),
    [messages, query, caseSensitive, useRegex, regexError],
  )

  const boundedIndex = matches.length === 0 ? -1 : ((activeIndex % matches.length) + matches.length) % matches.length
  const activeMatch = boundedIndex >= 0 ? matches[boundedIndex] : undefined

  const next = useCallback(() => {
    if (matches.length === 0) return
    setActiveIndex(i => (i + 1) % matches.length)
  }, [matches.length])

  const prev = useCallback(() => {
    if (matches.length === 0) return
    setActiveIndex(i => (i - 1 + matches.length) % matches.length)
  }, [matches.length])

  const updateQuery = useCallback((value: string) => {
    setQuery(value)
    setActiveIndex(0)
  }, [])

  const toggleCaseSensitive = useCallback(() => {
    setCaseSensitive(v => !v)
    setActiveIndex(0)
  }, [])

  const toggleUseRegex = useCallback(() => {
    setUseRegex(v => !v)
    setActiveIndex(0)
  }, [])

  const clear = useCallback(() => {
    setQuery('')
    setActiveIndex(0)
  }, [])

  return {
    query,
    setQuery: updateQuery,
    caseSensitive,
    toggleCaseSensitive,
    useRegex,
    toggleUseRegex,
    regexError,
    clear,
    matches,
    activeIndex: boundedIndex,
    activeMatch,
    next,
    prev,
  }
}
