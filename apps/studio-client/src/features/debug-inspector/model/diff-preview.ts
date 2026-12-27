import type { DebugPreviewProjection, DebugPromptNode, DebugStreamMessage } from './project-prompt-tree.js'

export type DiffLine = {
  kind: 'context' | 'added' | 'removed' | 'collapsed'
  text: string
  omittedCount?: number
}

export type MessageDiffInfo = {
  status: 'unchanged' | 'added' | 'modified'
  tokenDelta: number
  lines?: DiffLine[]
}

export type RemovedStreamMessage = {
  baselineIndex: number
  role: string
  text: string
  estimatedTokens: number
}

export type EntryDiffItem = {
  id: string
  label: string
  kind: 'activated' | 'deactivated' | 'modified'
  reason?: string
  estimatedTokens: number
  tokenDelta?: number
}

export type MacroDiffItem = {
  name: string
  before: string
  after: string
}

export type DebugPreviewDiff = {
  hasChanges: boolean
  tokenDelta: number
  activatedEntries: EntryDiffItem[]
  deactivatedEntries: EntryDiffItem[]
  modifiedEntries: EntryDiffItem[]
  entryStatusById: ReadonlyMap<string, 'activated' | 'deactivated' | 'modified'>
  macroChanges: MacroDiffItem[]
  messageDiffByIndex: ReadonlyMap<number, MessageDiffInfo>
  changedMessageCount: number
  removedMessages: RemovedStreamMessage[]
}

const STRUCTURAL_KINDS = new Set(['module', 'folder', 'message', 'virtual', 'anchor-group'])

function isLeafPromptNode(node: DebugPromptNode): boolean {
  return node.active && !STRUCTURAL_KINDS.has(node.nodeKind ?? '')
}

function collapseContextLines(raw: DiffLine[], contextWindow: number): DiffLine[] {
  const result: DiffLine[] = []
  let i = 0
  while (i < raw.length) {
    if (raw[i]!.kind !== 'context') {
      result.push(raw[i]!)
      i += 1
      continue
    }
    let j = i
    while (j < raw.length && raw[j]!.kind === 'context') j += 1
    const runLen = j - i
    const isLeading = i === 0
    const isTrailing = j === raw.length
    const keepStart = isLeading ? 0 : contextWindow
    const keepEnd = isTrailing ? 0 : contextWindow

    if (runLen <= keepStart + keepEnd + 1) {
      for (let k = i; k < j; k += 1) result.push(raw[k]!)
    } else {
      for (let k = i; k < i + keepStart; k += 1) result.push(raw[k]!)
      const omitted = runLen - keepStart - keepEnd
      result.push({ kind: 'collapsed', text: '', omittedCount: omitted })
      for (let k = j - keepEnd; k < j; k += 1) result.push(raw[k]!)
    }
    i = j
  }
  return result
}

export function computeLineDiff(beforeText: string, afterText: string, contextWindow = 2): DiffLine[] {
  if (beforeText === afterText) return []
  const beforeLines = beforeText.split('\n')
  const afterLines = afterText.split('\n')

  // Strip common prefix & suffix first so LCS only runs on the changed core
  let prefix = 0
  const minLen = Math.min(beforeLines.length, afterLines.length)
  while (prefix < minLen && beforeLines[prefix] === afterLines[prefix]) {
    prefix += 1
  }

  let suffix = 0
  while (
    suffix < minLen - prefix
    && beforeLines[beforeLines.length - 1 - suffix] === afterLines[afterLines.length - 1 - suffix]
  ) {
    suffix += 1
  }

  const raw: DiffLine[] = []
  for (let i = 0; i < prefix; i += 1) {
    raw.push({ kind: 'context', text: beforeLines[i]! })
  }

  const midBefore = beforeLines.slice(prefix, beforeLines.length - suffix)
  const midAfter = afterLines.slice(prefix, afterLines.length - suffix)

  if (midBefore.length === 0) {
    for (const line of midAfter) raw.push({ kind: 'added', text: line })
  } else if (midAfter.length === 0) {
    for (const line of midBefore) raw.push({ kind: 'removed', text: line })
  } else if (midBefore.length * midAfter.length <= 200_000) {
    const m = midBefore.length
    const n = midAfter.length
    const dp = new Uint32Array((m + 1) * (n + 1))
    const stride = n + 1
    for (let i = m - 1; i >= 0; i -= 1) {
      for (let j = n - 1; j >= 0; j -= 1) {
        if (midBefore[i] === midAfter[j]) {
          dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)]! + 1
        } else {
          const down = dp[(i + 1) * stride + j]!
          const right = dp[i * stride + (j + 1)]!
          dp[i * stride + j] = down >= right ? down : right
        }
      }
    }
    let i = 0
    let j = 0
    while (i < m && j < n) {
      if (midBefore[i] === midAfter[j]) {
        raw.push({ kind: 'context', text: midBefore[i]! })
        i += 1
        j += 1
      } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
        raw.push({ kind: 'removed', text: midBefore[i]! })
        i += 1
      } else {
        raw.push({ kind: 'added', text: midAfter[j]! })
        j += 1
      }
    }
    while (i < m) {
      raw.push({ kind: 'removed', text: midBefore[i]! })
      i += 1
    }
    while (j < n) {
      raw.push({ kind: 'added', text: midAfter[j]! })
      j += 1
    }
  } else {
    // Fallback for huge unaligned blocks: show removed then added
    for (const line of midBefore) raw.push({ kind: 'removed', text: line })
    for (const line of midAfter) raw.push({ kind: 'added', text: line })
  }

  for (let i = beforeLines.length - suffix; i < beforeLines.length; i += 1) {
    raw.push({ kind: 'context', text: beforeLines[i]! })
  }

  return collapseContextLines(raw, contextWindow)
}

function alignStreamMessages(
  baseline: readonly DebugStreamMessage[],
  current: readonly DebugStreamMessage[],
): {
  messageDiffByIndex: Map<number, MessageDiffInfo>
  removedMessages: RemovedStreamMessage[]
} {
  const m = baseline.length
  const n = current.length
  const keyOf = (msg: DebugStreamMessage) => `${msg.role}\u0000${msg.text}`
  const baseKeys = baseline.map(keyOf)
  const curKeys = current.map(keyOf)

  // Step 1: LCS on exact (role, text) so unchanged messages never false-positive on index shifts
  const dp = new Uint32Array((m + 1) * (n + 1))
  const stride = n + 1
  for (let i = m - 1; i >= 0; i -= 1) {
    for (let j = n - 1; j >= 0; j -= 1) {
      if (baseKeys[i] === curKeys[j]) {
        dp[i * stride + j] = dp[(i + 1) * stride + (j + 1)]! + 1
      } else {
        const down = dp[(i + 1) * stride + j]!
        const right = dp[i * stride + (j + 1)]!
        dp[i * stride + j] = down >= right ? down : right
      }
    }
  }

  const anchors: Array<{ bi: number; ci: number }> = []
  let i = 0
  let j = 0
  while (i < m && j < n) {
    if (baseKeys[i] === curKeys[j]) {
      anchors.push({ bi: i, ci: j })
      i += 1
      j += 1
    } else if (dp[(i + 1) * stride + j]! >= dp[i * stride + (j + 1)]!) {
      i += 1
    } else {
      j += 1
    }
  }

  const messageDiffByIndex = new Map<number, MessageDiffInfo>()
  const removedMessages: RemovedStreamMessage[] = []

  // Step 2: Reconcile each gap between exact anchors
  const boundaries = [...anchors, { bi: m, ci: n }]
  let prevB = 0
  let prevC = 0

  for (const anchor of boundaries) {
    const gapB = baseline.slice(prevB, anchor.bi)
    const gapC = current.slice(prevC, anchor.ci)

    const usedB = new Set<number>()
    for (const curMsg of gapC) {
      // Find best matching baseline message in this gap with same role
      let bestIdx = -1
      let bestScore = -1
      const curSources = new Set(curMsg.sourceIds)
      for (let bIdx = 0; bIdx < gapB.length; bIdx += 1) {
        if (usedB.has(bIdx)) continue
        const bMsg = gapB[bIdx]!
        if (bMsg.role !== curMsg.role) continue
        let overlap = 0
        for (const sid of bMsg.sourceIds) {
          if (curSources.has(sid)) overlap += 1
        }
        const score = overlap * 10 + 1
        if (score > bestScore) {
          bestScore = score
          bestIdx = bIdx
        }
      }

      if (bestIdx >= 0) {
        usedB.add(bestIdx)
        const matchedBase = gapB[bestIdx]!
        messageDiffByIndex.set(curMsg.index, {
          status: 'modified',
          tokenDelta: curMsg.estimatedTokens - matchedBase.estimatedTokens,
          lines: computeLineDiff(matchedBase.text, curMsg.text),
        })
      } else {
        messageDiffByIndex.set(curMsg.index, {
          status: 'added',
          tokenDelta: curMsg.estimatedTokens,
        })
      }
    }

    for (let bIdx = 0; bIdx < gapB.length; bIdx += 1) {
      if (usedB.has(bIdx)) continue
      const removed = gapB[bIdx]!
      removedMessages.push({
        baselineIndex: removed.index,
        role: removed.role,
        text: removed.text,
        estimatedTokens: removed.estimatedTokens,
      })
    }

    if (anchor.bi < m && anchor.ci < n) {
      messageDiffByIndex.set(current[anchor.ci]!.index, {
        status: 'unchanged',
        tokenDelta: 0,
      })
    }

    prevB = anchor.bi + 1
    prevC = anchor.ci + 1
  }

  return { messageDiffByIndex, removedMessages }
}

export function diffDebugPreview(
  baseline: DebugPreviewProjection | null | undefined,
  current: DebugPreviewProjection,
): DebugPreviewDiff | null {
  if (!baseline) return null

  const baseLeaves = new Map<string, DebugPromptNode>()
  for (const node of baseline.flatActiveNodes) {
    if (isLeafPromptNode(node)) baseLeaves.set(node.id, node)
  }
  const curLeaves = new Map<string, DebugPromptNode>()
  for (const node of current.flatActiveNodes) {
    if (isLeafPromptNode(node)) curLeaves.set(node.id, node)
  }

  const curMissedById = new Map(
    current.missedLoreBuckets.flatMap(b => b.items.map(item => [item.id, { bucketLabel: b.label, item }] as const)),
  )

  const activatedEntries: EntryDiffItem[] = []
  const deactivatedEntries: EntryDiffItem[] = []
  const modifiedEntries: EntryDiffItem[] = []
  const entryStatusById = new Map<string, 'activated' | 'deactivated' | 'modified'>()

  for (const [id, node] of curLeaves) {
    const prev = baseLeaves.get(id)
    if (!prev) {
      activatedEntries.push({
        id,
        label: node.label,
        kind: 'activated',
        reason: node.reason,
        estimatedTokens: node.estimatedTokens,
        tokenDelta: node.estimatedTokens,
      })
      entryStatusById.set(id, 'activated')
    } else {
      const prevText = prev.rendered ?? prev.original ?? ''
      const curText = node.rendered ?? node.original ?? ''
      if (prevText !== curText) {
        modifiedEntries.push({
          id,
          label: node.label,
          kind: 'modified',
          reason: node.reason,
          estimatedTokens: node.estimatedTokens,
          tokenDelta: node.estimatedTokens - prev.estimatedTokens,
        })
        entryStatusById.set(id, 'modified')
      }
    }
  }

  for (const [id, prev] of baseLeaves) {
    if (!curLeaves.has(id)) {
      const missedInfo = curMissedById.get(id)
      deactivatedEntries.push({
        id,
        label: prev.label,
        kind: 'deactivated',
        reason: missedInfo?.bucketLabel ?? missedInfo?.item.reason ?? '不再命中',
        estimatedTokens: prev.estimatedTokens,
        tokenDelta: -prev.estimatedTokens,
      })
      entryStatusById.set(id, 'deactivated')
    }
  }

  const baseMacros = new Map(baseline.macroRefs.map(m => [m.name, m.resolvedValue]))
  const curMacros = new Map(current.macroRefs.map(m => [m.name, m.resolvedValue]))
  const allMacroNames = new Set([...baseMacros.keys(), ...curMacros.keys()])
  const macroChanges: MacroDiffItem[] = []
  for (const name of allMacroNames) {
    const before = baseMacros.get(name) ?? ''
    const after = curMacros.get(name) ?? ''
    if (before !== after) {
      macroChanges.push({ name, before, after })
    }
  }

  const { messageDiffByIndex, removedMessages } = alignStreamMessages(
    baseline.streamMessages,
    current.streamMessages,
  )

  let changedMessageCount = 0
  for (const info of messageDiffByIndex.values()) {
    if (info.status !== 'unchanged') changedMessageCount += 1
  }

  const tokenDelta = current.totalTokens - baseline.totalTokens
  const hasChanges = activatedEntries.length > 0
    || deactivatedEntries.length > 0
    || modifiedEntries.length > 0
    || macroChanges.length > 0
    || changedMessageCount > 0
    || removedMessages.length > 0

  return {
    hasChanges,
    tokenDelta,
    activatedEntries,
    deactivatedEntries,
    modifiedEntries,
    entryStatusById,
    macroChanges,
    messageDiffByIndex,
    changedMessageCount,
    removedMessages,
  }
}
