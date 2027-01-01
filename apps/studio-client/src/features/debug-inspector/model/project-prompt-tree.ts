import type { ChatMessage, MacroInspection, VariableRenderSpan } from '@loom-studio/shared'
import type { RequestTokenEstimate } from '@loom-studio/ai-gateway'
import type { ObservationBuild, ObservationSource, ObservationVariable } from '../../../entities/observation.js'
import { buildSourceTree, type SourceTreeNode } from '../../observability/model/observation-source-tree.js'
import type { ObservationSource as CanonicalObservationSource } from '../../observability/model/observation-view.js'

export type TokenBucketId = 'preset' | 'memory' | 'lore' | 'narrative' | 'tools'

export type TokenSegment = {
  id: TokenBucketId
  label: string
  tokens: number
  ratio: number
}

export type MissedLoreBucketId = 'budget_trimmed' | 'condition_failed' | 'keyword_missed' | 'disabled'

export type DebugActivationTone = 'always' | 'conditional' | 'manual'

export type DebugPromptNode = {
  id: string
  label: string
  path?: string
  nodeKind?: string
  anchorId?: string
  activationTone: DebugActivationTone
  sourceKind: TokenBucketId
  role?: string
  active: boolean
  reason: string
  reasonCode?: ObservationSource['reasonCode']
  evaluatedFacts: NonNullable<ObservationSource['evaluatedFacts']>
  resourceId?: string
  sourceResourceLabel?: string
  original?: string
  rendered?: string
  fragmentIds: string[]
  estimatedTokens: number
  subtreeTokens: number
  spans: VariableRenderSpan[]
  children: DebugPromptNode[]
  /** Ordered leaf entries actually injected under this anchor or anchor-group. */
  injectedEntries?: DebugPromptNode[]
  /** Missed lore items targeting this anchor (for quick debugging in anchor detail view). */
  missedEntries?: DebugMissedLoreItem[]
}

export type DebugMissedLoreItem = {
  id: string
  label: string
  bucket: MissedLoreBucketId
  reason: string
  reasonCode?: ObservationSource['reasonCode']
  evaluatedFacts: NonNullable<ObservationSource['evaluatedFacts']>
  resourceId?: string
  sourceResourceLabel?: string
  targetAnchorIds?: string[]
  content?: string
  estimatedTokens: number
}

export type DebugMissedLoreBucket = {
  id: MissedLoreBucketId
  label: string
  items: DebugMissedLoreItem[]
}

export type DebugToolNode = {
  id: string
  toolId?: string
  name: string
  description: string
  guidance?: string
  transport?: string
  schema?: unknown
  source?: string
  estimatedTokens: number
}

export type DebugMacroRef = {
  name: string
  path: string
  kind: 'state' | 'static' | 'dynamic' | 'builtin'
  resolvedValue: string
  source: string
  status: 'ok' | 'empty' | 'warning' | 'error'
  warningMessage?: string
  occurrenceCount: number
  conditionCount: number
  readSites: Array<{ id: string; label: string; kind: 'expand' | 'condition' }>
  spans: VariableRenderSpan[]
}

export type DebugAnomaly = {
  id: string
  severity: 'error' | 'warning'
  title: string
  detail: string
  targetType: 'macro' | 'node' | 'tool' | 'stream'
  targetId?: string
}

export type DebugStreamToolCall = {
  id: string
  name: string
  arguments: string
}

export type DebugStreamMessage = {
  index: number
  role: string
  text: string
  toolCalls?: DebugStreamToolCall[]
  sourceLabels: string[]
  sourceIds: string[]
  spans: VariableRenderSpan[]
  estimatedTokens: number
}

export type DebugPreviewProjection = {
  totalTokens: number
  tokenSegments: TokenSegment[]
  toolNodes: DebugToolNode[]
  promptTree: DebugPromptNode[]
  flatActiveNodes: DebugPromptNode[]
  missedLoreBuckets: DebugMissedLoreBucket[]
  missedLoreCount: number
  macroRefs: DebugMacroRef[]
  anomalies: DebugAnomaly[]
  streamMessages: DebugStreamMessage[]
}

export type ProjectDebugPreviewInput = {
  build?: ObservationBuild | null
  messages?: ChatMessage[] | null
  tokenEstimate?: RequestTokenEstimate | null
  toolExposures?: Array<{
    toolId?: string
    name?: string
    description?: string
    transport?: string
    owner?: { namespace?: string }
    prompt?: {
      description?: string
      parameterDescriptions?: Record<string, string>
      guidance?: string
    }
    input?: {
      kind?: 'structured' | 'freeform' | 'hybrid'
      schema?: Record<string, unknown>
      metadataSchema?: Record<string, unknown>
      rawField?: string
      mediaType?: string
      grammar?: { kind?: string; source?: string }
      structuredFallback?: { schema?: Record<string, unknown> }
    }
    parameters?: unknown
    inputSchema?: unknown
    source?: string
    definition?: { name?: string; description?: string; parameters?: unknown }
  }> | null
  macroInspection?: MacroInspection | null
  promptBuildDiagnostics?: readonly unknown[] | null
  activePresetId?: string | null
}

const BUCKET_LABELS: Record<TokenBucketId, string> = {
  preset: '预设',
  memory: '记忆',
  lore: '世界书',
  narrative: '原文',
  tools: '工具',
}

const MISSED_BUCKET_ORDER: ReadonlyArray<{ id: MissedLoreBucketId; label: string }> = [
  { id: 'budget_trimmed', label: '预算裁剪' },
  { id: 'condition_failed', label: '条件未满足' },
  { id: 'keyword_missed', label: '关键词未命中' },
  { id: 'disabled', label: '已禁用' },
]

function evidenceObject(value: unknown): Record<string, unknown> | undefined {
  return value !== null && typeof value === 'object' && !Array.isArray(value)
    ? value as Record<string, unknown>
    : undefined
}

export function estimateTextTokens(text: string | undefined): number {
  if (!text) return 0
  return Math.max(1, Math.ceil(text.length / 3.2))
}

export function extractChatMessageText(message: ChatMessage): string {
  const content = (message as { content?: unknown }).content
  if (typeof content === 'string') return content
  if (Array.isArray(content)) {
    return content
      .map(part => {
        if (typeof part === 'string') return part
        if (part && typeof part === 'object' && 'text' in part && typeof (part as { text?: unknown }).text === 'string') {
          return (part as { text: string }).text
        }
        return JSON.stringify(part)
      })
      .join('\n')
  }
  return content == null ? '' : JSON.stringify(content)
}

function classifySourceBucket(
  source: ObservationSource,
  activePresetId?: string | null,
  inheritedTargetAnchors: string[] = [],
  primaryAnchorId?: string,
): TokenBucketId {
  const anchor = (primaryAnchorId ?? inheritedTargetAnchors[0] ?? '').toLowerCase()
  const hay = `${source.nodeKind ?? ''} ${source.path ?? ''} ${source.title} ${source.id}`.toLowerCase()

  // 1. Explicit anchor prefix is the most reliable signal in LoomStudio prompt assembly.
  if (anchor.startsWith('@memory') || anchor.includes('memory') || anchor.includes('summary')) {
    return 'memory'
  }
  if (anchor.startsWith('@preset')) {
    return 'preset'
  }
  if (anchor.startsWith('@chat.tools') || anchor.includes('tools')) {
    return 'tools'
  }
  if (
    anchor.startsWith('@chat.narrative')
    || anchor.startsWith('@chat.session')
    || anchor.startsWith('@chat.input')
    || anchor.startsWith('@fresh.')
  ) {
    return 'narrative'
  }
  if (anchor.startsWith('@lore')) {
    return 'lore'
  }

  // 2. Fallback to node metadata keywords.
  if (hay.includes('memory') || hay.includes('summary') || hay.includes('workspace') || hay.includes('记忆')) {
    return 'memory'
  }
  if (
    hay.includes('tool')
    || hay.includes('codeact')
  ) {
    return 'tools'
  }
  if (
    hay.includes('narrative')
    || hay.includes('history')
    || hay.includes('transcript')
    || hay.includes('user-input')
    || hay.includes('故事正文')
    || hay.includes('会话历史')
  ) {
    return 'narrative'
  }
  if (
    hay.includes('lore')
    || hay.includes('world')
    || source.activationKind === 'keyword'
    || source.activationKind === 'conditional'
    || source.activationKind === 'keyword-or-conditional'
  ) {
    return 'lore'
  }

  // 3. Ownership fallback: preset-owned entries count as preset, external resource entries as lore.
  if (Boolean(activePresetId) && Boolean(source.resourceId)) {
    return source.resourceId === activePresetId ? 'preset' : 'lore'
  }
  return 'preset'
}

function classifyMissedBucket(source: ObservationSource): MissedLoreBucketId {
  if (source.reasonCode === 'budget_trimmed') return 'budget_trimmed'
  if (source.reasonCode === 'condition_failed') return 'condition_failed'
  if (source.reasonCode === 'keyword_missed') return 'keyword_missed'
  if (source.reasonCode === 'disabled') return 'disabled'
  const reason = (source.reason ?? '').toLowerCase()
  if (reason.includes('budget') || reason.includes('trim') || reason.includes('token')) return 'budget_trimmed'
  if (reason.includes('condition') || reason.includes('predicate') || reason.includes('fact')) return 'condition_failed'
  if (reason.includes('disable') || reason.includes('off') || reason.includes('inactive')) return 'disabled'
  return 'keyword_missed'
}

export function formatVariableValue(value: unknown): string {
  if (value === undefined || value === null) return ''
  if (typeof value === 'string') return value
  try {
    return JSON.stringify(value)
  } catch {
    return String(value)
  }
}

function classifyMacroKind(name: string, source: string): DebugMacroRef['kind'] {
  if (
    name.startsWith('timeline.')
    || name.startsWith('global.')
    || name.startsWith('state.')
    || source === 'timeline'
    || source === 'global'
    || source.includes('state')
  ) {
    return 'state'
  }
  if (source === 'computed' || source.includes('dynamic') || source.includes('script')) return 'dynamic'
  if (source.includes('builtin') || source.includes('system')) return 'builtin'
  return 'static'
}

function collectLeafEntries(nodes: DebugPromptNode[]): DebugPromptNode[] {
  const out: DebugPromptNode[] = []
  for (const node of nodes) {
    if (node.children.length === 0) {
      out.push(node)
    } else {
      if (node.rendered && node.rendered.trim()) {
        out.push(node)
      }
      out.push(...collectLeafEntries(node.children))
    }
  }
  return out
}

function inferContainerRole(node: DebugPromptNode): string | undefined {
  if (node.role) return node.role
  for (const child of node.children) {
    const r = inferContainerRole(child)
    if (r) return r
  }
  for (const entry of node.injectedEntries ?? []) {
    if (entry.role) return entry.role
  }
  return undefined
}

function projectToolNodes(
  rawTools: NonNullable<ProjectDebugPreviewInput['toolExposures']>,
  toolTokenArray: readonly number[],
): DebugToolNode[] {
  // 1. Tool exposures (supports CompiledToolExposure from previewAgentTurn & legacy flat shapes)
  let nativeToolIndex = 0
  const toolNodes: DebugToolNode[] = rawTools.map((tool, index) => {
    const name = tool.name ?? tool.definition?.name ?? `tool_${index + 1}`
    const description = tool.prompt?.description ?? tool.description ?? tool.definition?.description ?? ''
    const guidance = tool.prompt?.guidance
    const source = tool.source ?? tool.owner?.namespace
    const transport = tool.transport
    let schema: unknown
    if (tool.input) {
      const baseSchema = tool.input.kind === 'structured'
        ? tool.input.schema
        : tool.input.structuredFallback?.schema ?? (tool.input.kind === 'hybrid' ? tool.input.metadataSchema : undefined)
      if (baseSchema && typeof baseSchema === 'object') {
        const cloned = JSON.parse(JSON.stringify(baseSchema)) as Record<string, unknown>
        for (const [paramPath, paramDesc] of Object.entries(tool.prompt?.parameterDescriptions ?? {})) {
          let cursor: Record<string, unknown> | undefined = cloned
          for (const part of paramPath.split('.')) {
            const props = cursor?.properties
            if (!props || typeof props !== 'object' || Array.isArray(props)) {
              cursor = undefined
              break
            }
            const next = (props as Record<string, unknown>)[part]
            if (!next || typeof next !== 'object' || Array.isArray(next)) {
              cursor = undefined
              break
            }
            cursor = next as Record<string, unknown>
          }
          if (cursor) cursor.description = paramDesc
        }
        schema = cloned
      } else if (tool.input.kind === 'freeform') {
        schema = {
          kind: 'freeform',
          ...(tool.input.mediaType ? { mediaType: tool.input.mediaType } : {}),
          ...(tool.input.grammar ? { grammar: tool.input.grammar } : {}),
        }
      }
    }
    if (schema === undefined) {
      schema = tool.parameters ?? tool.inputSchema ?? tool.definition?.parameters
    }
    const schemaText = schema ? JSON.stringify(schema) : ''
    const isNativeTool = !transport || transport === 'native-function'
    const nativeTokenEstimate = isNativeTool ? toolTokenArray[nativeToolIndex++] : undefined
    const estimatedTokens = typeof nativeTokenEstimate === 'number'
      ? nativeTokenEstimate
      : estimateTextTokens(`${name}\n${description}\n${schemaText}`)
    return {
      id: `tool:${name}:${index}`,
      toolId: tool.toolId,
      name,
      description,
      guidance,
      transport,
      schema,
      source,
      estimatedTokens,
    }
  })

  return toolNodes
}

function aggregateMacrosAndAnomalies(input: {
  variables: readonly ObservationVariable[]
  variableSpans: readonly VariableRenderSpan[]
  sources: readonly ObservationSource[]
  activeNodesById: ReadonlyMap<string, DebugPromptNode>
  macroInspection?: MacroInspection
  rawDiagnostics: readonly unknown[]
  budgetTrimmedItems: readonly DebugMissedLoreItem[]
}): { macroRefs: DebugMacroRef[]; anomalies: DebugAnomaly[] } {
  const {
    variables,
    variableSpans,
    sources,
    activeNodesById,
    macroInspection,
    rawDiagnostics,
    budgetTrimmedItems,
  } = input
  // 5. Macro references aggregation
  const macroMap = new Map<string, DebugMacroRef>()
  const ensureMacro = (name: string, path: string, source: string, resolvedValue: string): DebugMacroRef => {
    const existing = macroMap.get(name)
    if (existing) return existing
    const isEmpty = resolvedValue.trim() === ''
    const created: DebugMacroRef = {
      name,
      path,
      kind: classifyMacroKind(name, source),
      resolvedValue,
      source: source || 'runtime',
      status: isEmpty ? 'empty' : 'ok',
      occurrenceCount: 0,
      conditionCount: 0,
      readSites: [],
      spans: [],
    }
    macroMap.set(name, created)
    return created
  }

  for (const v of variables) {
    const ref = ensureMacro(v.name, v.path || v.name, v.source, formatVariableValue(v.value))
    ref.occurrenceCount += 1
    if (v.hostId) {
      const hostNode = activeNodesById.get(v.hostId)
      ref.readSites.push({ id: v.hostId, label: hostNode?.label ?? v.hostId, kind: 'expand' })
    }
  }

  for (const span of variableSpans) {
    const spanName = span.resolvedPath || span.requestedPath
    const renderedText = formatVariableValue(span.value)
    const ref = ensureMacro(spanName, span.resolvedPath || span.requestedPath, span.source, renderedText)
    ref.spans.push(span)
    if (ref.occurrenceCount === 0) ref.occurrenceCount = 1
    if (span.isEmpty || span.source === 'unresolved') {
      ref.status = span.diagnosticCode ? 'warning' : 'empty'
    }
  }

  for (const source of sources) {
    for (const fact of source.evaluatedFacts ?? []) {
      const ref = ensureMacro(fact.path, fact.path, 'timeline', formatVariableValue(fact.actual))
      ref.conditionCount += 1
      ref.readSites.push({ id: source.id, label: source.title || source.id, kind: 'condition' })
    }
  }

  const anomalies: DebugAnomaly[] = []

  for (const entry of macroInspection?.entries ?? []) {
    if (entry.status === 'conflict' || entry.status === 'error') {
      const ref = ensureMacro(entry.name, entry.name, 'macro', entry.value ?? '')
      ref.status = entry.status === 'error' ? 'error' : 'warning'
      const detail = entry.status === 'conflict'
        ? `宏 {{${entry.name}}} 存在多来源冲突（${entry.candidates.length} 个候选），请前往宏面板指定优先级。`
        : `宏 {{${entry.name}}} 解析出错。`
      ref.warningMessage = detail
      anomalies.push({
        id: `macro:${entry.status}:${entry.name}`,
        severity: entry.status === 'error' ? 'error' : 'warning',
        title: `${entry.status === 'conflict' ? '宏冲突' : '宏错误'} · {{${entry.name}}}`,
        detail,
        targetType: 'macro',
        targetId: entry.name,
      })
    }
  }

  for (let i = 0; i < rawDiagnostics.length; i += 1) {
    const diag = rawDiagnostics[i]
    if (!diag || typeof diag !== 'object') continue
    const rec = diag as Record<string, unknown>
    const code = typeof rec.code === 'string' ? rec.code : `diag_${i}`
    const message = typeof rec.message === 'string' ? rec.message : JSON.stringify(diag)
    const severity = rec.severity === 'error' || code.includes('error') || code.includes('failed') ? 'error' : 'warning'
    const macroName = typeof rec.macroName === 'string' ? rec.macroName : typeof rec.name === 'string' ? rec.name : undefined
    if (macroName) {
      const ref = ensureMacro(macroName, macroName, 'macro', '')
      ref.status = severity === 'error' ? 'error' : 'warning'
      ref.warningMessage = message
    }
    anomalies.push({
      id: `diag:${code}:${i}`,
      severity,
      title: macroName ? `宏异常 · {{${macroName}}}` : code,
      detail: message,
      targetType: macroName ? 'macro' : 'stream',
      targetId: macroName,
    })
  }

  for (const ref of macroMap.values()) {
    if (ref.status === 'empty') {
      anomalies.push({
        id: `empty-macro:${ref.name}`,
        severity: 'warning',
        title: `空值展开 · {{${ref.name}}}`,
        detail: `变量 {{${ref.name}}} 当前展开为空字符串，可能未初始化或拼写有误。`,
        targetType: 'macro',
        targetId: ref.name,
      })
    }
  }

  if (budgetTrimmedItems.length > 0) {
    anomalies.push({
      id: 'lore:budget_trimmed',
      severity: 'warning',
      title: `${budgetTrimmedItems.length} 条世界书被预算裁剪`,
      detail: budgetTrimmedItems.map(item => item.label).join('、'),
      targetType: 'node',
      targetId: budgetTrimmedItems[0]?.id,
    })
  }

  return { macroRefs: Array.from(macroMap.values()), anomalies }
}

const TOKEN_BUCKET_ORDER: readonly TokenBucketId[] = ['preset', 'memory', 'lore', 'narrative', 'tools']

export function reconcileTokenSegments(
  rawBuckets: Record<TokenBucketId, number>,
  targetTotal?: number,
): TokenSegment[] {
  const adjusted: Record<TokenBucketId, number> = {
    preset: Math.max(0, Math.round(rawBuckets.preset)),
    memory: Math.max(0, Math.round(rawBuckets.memory)),
    lore: Math.max(0, Math.round(rawBuckets.lore)),
    narrative: Math.max(0, Math.round(rawBuckets.narrative)),
    tools: Math.max(0, Math.round(rawBuckets.tools)),
  }
  const sum = TOKEN_BUCKET_ORDER.reduce((acc, id) => acc + adjusted[id], 0)
  const target = targetTotal !== undefined && targetTotal > 0 ? Math.round(targetTotal) : sum

  if (sum !== target) {
    // Keep exact tool token estimate fixed when possible; scale non-tool active buckets proportionally.
    const adjustableIds = TOKEN_BUCKET_ORDER.filter(id => id !== 'tools' && adjusted[id] > 0)
    const activeIds = adjustableIds.length > 0
      ? adjustableIds
      : TOKEN_BUCKET_ORDER.filter(id => adjusted[id] > 0)
    if (activeIds.length === 0) {
      adjusted.preset = target
    } else {
      const fixedSum = sum - activeIds.reduce((acc, id) => acc + adjusted[id], 0)
      const remainingTarget = Math.max(0, target - fixedSum)
      const activeSum = activeIds.reduce((acc, id) => acc + adjusted[id], 0)
      if (remainingTarget === 0 && fixedSum > target) {
        // Target is smaller than even the fixed bucket: scale every non-zero bucket.
        const allActive = TOKEN_BUCKET_ORDER.filter(id => adjusted[id] > 0)
        const scale = target / Math.max(1, sum)
        let running = 0
        for (const id of allActive) {
          adjusted[id] = Math.floor(adjusted[id] * scale)
          running += adjusted[id]
        }
        const largest = allActive.reduce((best, id) => (adjusted[id] >= adjusted[best] ? id : best), allActive[0]!)
        adjusted[largest] += target - running
      } else {
        const scale = remainingTarget / Math.max(1, activeSum)
        let running = 0
        for (const id of activeIds) {
          adjusted[id] = Math.floor(adjusted[id] * scale)
          running += adjusted[id]
        }
        const largest = activeIds.reduce((best, id) => (adjusted[id] >= adjusted[best] ? id : best), activeIds[0]!)
        adjusted[largest] += remainingTarget - running
      }
    }
  }

  const denominator = Math.max(1, target)
  return TOKEN_BUCKET_ORDER.map(id => ({
    id,
    label: BUCKET_LABELS[id],
    tokens: adjusted[id],
    ratio: adjusted[id] / denominator,
  }))
}

export function projectDebugPreview(input: ProjectDebugPreviewInput): DebugPreviewProjection {
  const build = input.build ?? undefined
  const messages: ChatMessage[] = input.messages ?? build?.messages ?? []
  const sources: ObservationSource[] = build?.sources ?? []
  const variables: ObservationVariable[] = build?.variables ?? []
  const variableSpans: VariableRenderSpan[] = build?.variableSpans ?? []
  const macroInspection = input.macroInspection ?? build?.macroInspection
  const messageFragments = build?.messageFragments ?? []

  // Extract emissions from build.transformations (matches observation-mapping.ts)
  // so injections carry targetAnchorId, role, messageIndex, and rendered text!
  const emissions = (build?.transformations ?? [])
    .map(evidenceObject)
    .filter((item): item is Record<string, unknown> => item?.kind === 'emission')

  const emissionsBySourceId = new Map<string, Record<string, unknown>[]>()
  for (const emission of emissions) {
    const sid = typeof emission.sourceNodeId === 'string'
      ? emission.sourceNodeId
      : typeof emission.hostId === 'string'
        ? emission.hostId
        : undefined
    if (!sid) continue
    const list = emissionsBySourceId.get(sid) ?? []
    list.push(emission)
    emissionsBySourceId.set(sid, list)
  }

  // Map fragmentId -> messageIndex & message role for role inference
  const fragmentMessageRole = new Map<string, string>()
  for (let idx = 0; idx < messageFragments.length; idx += 1) {
    const role = messages[idx]?.role
    if (!role) continue
    for (const fid of messageFragments[idx] ?? []) {
      fragmentMessageRole.set(fid, role)
    }
  }

  // 1. Tool exposures
  const toolNodes = projectToolNodes(input.toolExposures ?? [], input.tokenEstimate?.tools ?? [])

  // 2. Hydrate sources with injections from emissions + classify active vs missed
  const activeSources: ObservationSource[] = []
  const canonicalSources: CanonicalObservationSource[] = []
  const missedMap: Record<MissedLoreBucketId, DebugMissedLoreItem[]> = {
    budget_trimmed: [],
    condition_failed: [],
    keyword_missed: [],
    disabled: [],
  }

  const sourcesById = new Map(sources.map(s => [s.id, s]))

  const resolveInheritedTargetAnchors = (source: ObservationSource): string[] => {
    if (source.targetAnchorIds?.length) return source.targetAnchorIds
    const seen = new Set([source.id])
    let cur = source.parentId ? sourcesById.get(source.parentId) : undefined
    while (cur && !seen.has(cur.id)) {
      seen.add(cur.id)
      if (cur.targetAnchorIds?.length) return cur.targetAnchorIds
      cur = cur.parentId ? sourcesById.get(cur.parentId) : undefined
    }
    return []
  }

  const resolveRootSourceLabel = (source: ObservationSource): string | undefined => {
    const seen = new Set([source.id])
    let cur: ObservationSource = source
    while (cur.parentId && !seen.has(cur.parentId)) {
      const parent = sourcesById.get(cur.parentId)
      if (!parent) break
      seen.add(parent.id)
      cur = parent
    }
    if (cur.id === source.id) return undefined
    return cur.title || undefined
  }

  const hydratedInjectionsById = new Map<string, NonNullable<CanonicalObservationSource['injections']>>()

  for (const source of sources) {
    const sourceEmissions = emissionsBySourceId.get(source.id) ?? []
    const injections = sourceEmissions.flatMap((item, index) => {
      const placement = evidenceObject(item.placement)
      const targetAnchorId = typeof item.targetAnchorId === 'string'
        ? item.targetAnchorId
        : typeof placement?.targetAnchorId === 'string'
          ? placement.targetAnchorId
          : undefined
      const original = typeof item.original === 'string' ? item.original : undefined
      const messageIndex = messageFragments.findIndex(ids => typeof item.fragmentId === 'string' && ids.includes(item.fragmentId))
      const base = {
        targetAnchorId,
        original,
        messageIndex: messageIndex >= 0 ? messageIndex : undefined,
      }
      const fragmentMessages = Array.isArray(item.messages) ? item.messages : undefined
      if (fragmentMessages) {
        return fragmentMessages.map((msg, msgIdx) => {
          const msgObj = evidenceObject(msg)
          return {
            ...base,
            messageIndex: fragmentMessages.length === 1 ? base.messageIndex : undefined,
            id: `${source.id}:${index}:${msgIdx}`,
            role: typeof msgObj?.role === 'string' ? msgObj.role : undefined,
            rendered: String(msgObj?.content ?? ''),
          }
        })
      }
      return [{
        ...base,
        id: `${source.id}:${index}`,
        role: typeof placement?.role === 'string' ? placement.role : undefined,
        rendered: typeof item.rendered === 'string' ? item.rendered : '',
      }]
    })
    hydratedInjectionsById.set(source.id, injections)

    const isStructural = ['module', 'folder', 'message', 'virtual'].includes(source.nodeKind ?? '')
    const included = Boolean(source.fragmentIds?.length) || injections.length > 0 || (source.active && !isStructural)

    if (source.active || included || isStructural) {
      if (source.active || included) {
        activeSources.push(source)
      }
      canonicalSources.push({
        ...source,
        included: isStructural ? source.active : included,
        injections,
        path: source.path ?? '',
        original: source.original ?? '',
        rendered: source.rendered ?? '',
      })
    } else {
      const bucket = classifyMissedBucket(source)
      missedMap[bucket].push({
        id: source.id,
        label: source.title || source.id,
        bucket,
        reason: source.reason || bucket,
        reasonCode: source.reasonCode,
        evaluatedFacts: source.evaluatedFacts ?? [],
        resourceId: source.resourceId,
        sourceResourceLabel: resolveRootSourceLabel(source),
        targetAnchorIds: resolveInheritedTargetAnchors(source),
        content: source.original ?? source.rendered,
        estimatedTokens: estimateTextTokens(source.original ?? source.rendered),
      })
    }
  }

  const allMissedItems = [
    ...missedMap.budget_trimmed,
    ...missedMap.condition_failed,
    ...missedMap.keyword_missed,
    ...missedMap.disabled,
  ]

  const classifyActivationTone = (source: ObservationSource): DebugActivationTone => {
    const kind = source.activationKind
    if (kind === 'keyword' || kind === 'conditional' || kind === 'keyword-or-conditional') return 'conditional'
    if (kind === 'manual') return 'manual'
    if (source.reasonCode === 'keyword_missed' || source.reasonCode === 'condition_failed') return 'conditional'
    if (source.reasonCode === 'manual') return 'manual'
    return 'always'
  }

  const activeNodesById = new Map<string, DebugPromptNode>()
  for (const source of sources) {
    const injections = hydratedInjectionsById.get(source.id) ?? []
    const isStructural = ['module', 'folder', 'message', 'virtual'].includes(source.nodeKind ?? '')
    const included = Boolean(source.fragmentIds?.length) || injections.length > 0 || source.active
    if (!included && !isStructural) continue

    const injectionText = injections.map(inj => inj.rendered).filter(Boolean).join('\n\n')
    const text = source.rendered || injectionText || source.original || ''
    const matchedSpans = variableSpans.filter(span => {
      if (span.hostId && span.hostId === source.id) return true
      const renderedText = formatVariableValue(span.value)
      if (!text || !renderedText) return false
      return text.includes(renderedText)
    })
    const ownTokens = isStructural && !source.rendered && !injectionText ? 0 : estimateTextTokens(text)
    const inheritedTargetAnchors = resolveInheritedTargetAnchors(source)
    const anchorId = source.nodeKind === 'virtual'
      ? (source.anchorIds?.find(id => id.startsWith('@')) ?? source.anchorIds?.[0])
      : (injections.find(inj => inj.targetAnchorId)?.targetAnchorId ?? inheritedTargetAnchors[0])

    const sourceExtra = source as { role?: string; roleHint?: string }
    const fragmentRole = (source.fragmentIds ?? [])
      .map(fid => fragmentMessageRole.get(fid))
      .find((r): r is string => Boolean(r))
    const resolvedRole = sourceExtra.role
      ?? sourceExtra.roleHint
      ?? injections.find(inj => inj.role)?.role
      ?? fragmentRole

    activeNodesById.set(source.id, {
      id: source.id,
      label: source.title || anchorId || source.id,
      path: source.path,
      nodeKind: source.nodeKind,
      anchorId,
      activationTone: classifyActivationTone(source),
      sourceKind: classifySourceBucket(source, input.activePresetId, inheritedTargetAnchors, anchorId),
      role: resolvedRole,
      active: Boolean(source.active || injections.length > 0 || source.fragmentIds?.length),
      reason: source.reason,
      reasonCode: source.reasonCode,
      evaluatedFacts: source.evaluatedFacts ?? [],
      resourceId: source.resourceId,
      sourceResourceLabel: resolveRootSourceLabel(source),
      original: source.original,
      rendered: source.rendered || injectionText || undefined,
      fragmentIds: source.fragmentIds ?? [],
      estimatedTokens: ownTokens,
      subtreeTokens: ownTokens,
      spans: matchedSpans,
      children: [],
    })
  }

  // Build preset skeleton tree using Studio's canonical buildSourceTree (now with hydrated injections!)
  const canonicalTree = buildSourceTree(canonicalSources, '其他上下文')

  // Track anchor-group synthetic nodes so selecting them resolves in flatActiveNodes
  const syntheticNodes: DebugPromptNode[] = []

  const projectTreeNode = (treeNode: SourceTreeNode): DebugPromptNode | null => {
    const rawChildren = treeNode.children
      .map(projectTreeNode)
      .filter((child): child is DebugPromptNode => child !== null)
    const source = treeNode.source
    const base = source ? activeNodesById.get(source.id) : undefined
    if (!base && rawChildren.length === 0) return null

    // For virtual anchor nodes: collapse deep lorebook/memory trees into 1-level source-book groups
    // so the narrow left sidebar stays clean while clicking the anchor or group opens an ordered Injection Stream!
    if (base?.nodeKind === 'virtual') {
      const anchorAliases = new Set([base.id, base.anchorId, ...(source?.anchorIds ?? [])].filter((v): v is string => Boolean(v)))
      const missedForAnchor = allMissedItems.filter(item =>
        (item.targetAnchorIds ?? []).some(tid => anchorAliases.has(tid)),
      )
      const allInjected = collectLeafEntries(rawChildren)
      const anchorGroups: DebugPromptNode[] = []

      for (const child of rawChildren) {
        const leaves = collectLeafEntries([child])
        if (leaves.length === 0) continue
        // If a single leaf sits directly under the anchor without a parent book folder, keep it concise
        if (child.children.length === 0) {
          anchorGroups.push(child)
        } else {
          const groupTokens = leaves.reduce((sum, item) => sum + item.estimatedTokens, 0)
          const groupId = `anchor-group:${base.id}:${child.id}`
          const groupNode: DebugPromptNode = {
            id: groupId,
            label: child.label,
            path: child.path,
            nodeKind: 'anchor-group',
            anchorId: base.anchorId,
            activationTone: 'always',
            sourceKind: leaves[0]?.sourceKind ?? child.sourceKind,
            role: leaves[0]?.role,
            active: true,
            reason: `注入至 ${base.anchorId ?? base.label}（${leaves.length} 条）`,
            evaluatedFacts: [],
            resourceId: child.resourceId ?? leaves[0]?.resourceId,
            fragmentIds: leaves.flatMap(l => l.fragmentIds),
            estimatedTokens: 0,
            subtreeTokens: groupTokens,
            spans: [],
            children: [],
            injectedEntries: leaves,
          }
          syntheticNodes.push(groupNode)
          anchorGroups.push(groupNode)
        }
      }

      const subtreeTokens = allInjected.reduce((sum, item) => sum + item.estimatedTokens, 0) + base.estimatedTokens
      const projectedAnchor: DebugPromptNode = {
        ...base,
        label: source?.title || base.anchorId || treeNode.title,
        subtreeTokens,
        children: anchorGroups,
        injectedEntries: allInjected,
        missedEntries: missedForAnchor,
      }
      activeNodesById.set(base.id, projectedAnchor)
      return projectedAnchor
    }

    const ownTokens = base?.estimatedTokens ?? 0
    const childTokens = rawChildren.reduce((sum, child) => sum + child.subtreeTokens, 0)
    const subtreeTokens = ownTokens + childTokens

    if (base) {
      const projected: DebugPromptNode = {
        ...base,
        label: source?.title || treeNode.title,
        role: base.role ?? inferContainerRole({ ...base, children: rawChildren }),
        subtreeTokens,
        children: rawChildren,
      }
      activeNodesById.set(base.id, projected)
      return projected
    }

    const containerNode: DebugPromptNode = {
      id: treeNode.id,
      label: treeNode.title,
      nodeKind: 'folder',
      activationTone: 'always',
      sourceKind: rawChildren[0]?.sourceKind ?? 'preset',
      active: true,
      reason: 'container',
      evaluatedFacts: [],
      fragmentIds: [],
      estimatedTokens: 0,
      subtreeTokens,
      spans: [],
      children: rawChildren,
      injectedEntries: collectLeafEntries(rawChildren),
    }
    syntheticNodes.push(containerNode)
    return containerNode
  }

  let promptTree = canonicalTree
    .map(projectTreeNode)
    .filter((node): node is DebugPromptNode => node !== null)

  // Unwrap single Preset root module (matches Preset workbench hideRootNode) to save 1 indent level
  if (promptTree.length === 1 && promptTree[0]!.nodeKind === 'module' && promptTree[0]!.children.length > 0) {
    promptTree = promptTree[0]!.children
  } else {
    promptTree = promptTree.flatMap(node =>
      node.nodeKind === 'module' && node.children.length > 0 ? node.children : [node],
    )
  }

  const flatActiveNodes = [
    ...Array.from(activeNodesById.values()),
    ...syntheticNodes,
  ]

  // 3. Stream messages with matched source labels & properly deduplicated inline spans
  const messageTokens = input.tokenEstimate?.messages ?? []
  const fragmentToSource = new Map<string, DebugPromptNode>()
  for (const node of activeNodesById.values()) {
    for (const fid of node.fragmentIds) {
      fragmentToSource.set(fid, node)
    }
  }

  const streamMessages: DebugStreamMessage[] = messages.map((msg, index) => {
    const text = extractChatMessageText(msg)
    const fids = messageFragments[index] ?? []
    const matchedSources: DebugPromptNode[] = []
    const seenSourceIds = new Set<string>()
    for (const fid of fids) {
      const node = fragmentToSource.get(fid)
      if (node && !seenSourceIds.has(node.id)) {
        seenSourceIds.add(node.id)
        matchedSources.push(node)
      }
    }

    const rawMsgSpans: VariableRenderSpan[] = []
    const nextSearchPosByText = new Map<string, number>()
    const seenEmptyKeys = new Set<string>()

    for (const span of variableSpans) {
      const renderedText = formatVariableValue(span.value)
      if (span.hostId && seenSourceIds.size > 0 && !seenSourceIds.has(span.hostId)) {
        continue
      }
      if (span.isEmpty) {
        if (span.start >= 0 && span.start <= text.length) {
          const emptyKey = `${span.start}:${span.resolvedPath || span.requestedPath}`
          if (!seenEmptyKeys.has(emptyKey)) {
            seenEmptyKeys.add(emptyKey)
            rawMsgSpans.push(span)
          }
        }
        continue
      }
      if (!renderedText) continue

      if (span.start >= 0 && span.end <= text.length && text.slice(span.start, span.end) === renderedText) {
        rawMsgSpans.push(span)
      } else {
        // Advance search cursor per renderedText so multiple {{user}} occurrences map to distinct positions
        const fromIdx = nextSearchPosByText.get(renderedText) ?? 0
        const foundAt = text.indexOf(renderedText, fromIdx)
        if (foundAt >= 0) {
          nextSearchPosByText.set(renderedText, foundAt + renderedText.length)
          rawMsgSpans.push({ ...span, start: foundAt, end: foundAt + renderedText.length })
        }
      }
    }

    rawMsgSpans.sort((a, b) => a.start - b.start || (a.end - b.end))

    // Remove overlapping non-empty spans so renderMessageContent never collapses an overlap into a fake empty pill
    const msgSpans: VariableRenderSpan[] = []
    let lastEnd = -1
    for (const span of rawMsgSpans) {
      if (span.isEmpty) {
        if (span.start >= lastEnd) {
          msgSpans.push(span)
        }
        continue
      }
      if (span.start < lastEnd) continue
      msgSpans.push(span)
      lastEnd = span.end
    }

    const rawToolCalls = msg.role === 'assistant' && Array.isArray(msg.tool_calls) && msg.tool_calls.length > 0
      ? msg.tool_calls.map(tc => ({
        id: tc.id,
        name: tc.function.name,
        arguments: tc.function.arguments,
      }))
      : undefined

    const estimatedTokens = typeof messageTokens[index] === 'number'
      ? messageTokens[index]
      : estimateTextTokens(
        rawToolCalls
          ? `${text}\n${rawToolCalls.map(tc => `${tc.name} ${tc.arguments}`).join('\n')}`
          : text,
      )

    return {
      index,
      role: msg.role,
      text,
      ...(rawToolCalls ? { toolCalls: rawToolCalls } : {}),
      sourceLabels: matchedSources.map(s => s.label),
      sourceIds: matchedSources.map(s => s.id),
      spans: msgSpans,
      estimatedTokens,
    }
  })

  // 4. 5-segment token breakdown
  const bucketTotals: Record<TokenBucketId, number> = {
    preset: 0,
    memory: 0,
    lore: 0,
    narrative: 0,
    tools: toolNodes.reduce((sum, t) => sum + t.estimatedTokens, 0),
  }

  const leafActiveNodes = Array.from(activeNodesById.values()).filter(
    node => node.active && !['module', 'folder', 'message', 'virtual', 'anchor-group'].includes(node.nodeKind ?? ''),
  )

  if (leafActiveNodes.length > 0) {
    for (const node of leafActiveNodes) {
      bucketTotals[node.sourceKind] += node.estimatedTokens
    }
  } else {
    for (const msg of streamMessages) {
      if (msg.role === 'system' || msg.role === 'developer') {
        bucketTotals.preset += msg.estimatedTokens
      } else {
        bucketTotals.narrative += msg.estimatedTokens
      }
    }
  }

  const tokenSegments = reconcileTokenSegments(
    bucketTotals,
    input.tokenEstimate?.estimatedTokens && input.tokenEstimate.estimatedTokens > 0
      ? input.tokenEstimate.estimatedTokens
      : undefined,
  )
  const totalTokens = tokenSegments.reduce((sum, seg) => sum + seg.tokens, 0)

  // 5. Macro references & anomalies aggregation (merge build + promptBuildTrace diagnostics, deduplicated)
  const mergedDiagnostics: unknown[] = []
  const seenDiagnosticKeys = new Set<string>()
  for (const diag of [...(build?.diagnostics ?? []), ...(input.promptBuildDiagnostics ?? [])]) {
    if (diag && typeof diag === 'object') {
      const rec = diag as Record<string, unknown>
      const key = `${typeof rec.code === 'string' ? rec.code : ''}:${typeof rec.message === 'string' ? rec.message : JSON.stringify(diag)}`
      if (seenDiagnosticKeys.has(key)) continue
      seenDiagnosticKeys.add(key)
    }
    mergedDiagnostics.push(diag)
  }
  const { macroRefs, anomalies } = aggregateMacrosAndAnomalies({
    variables,
    variableSpans,
    sources,
    activeNodesById,
    macroInspection,
    rawDiagnostics: mergedDiagnostics,
    budgetTrimmedItems: missedMap.budget_trimmed,
  })

  const missedLoreBuckets: DebugMissedLoreBucket[] = MISSED_BUCKET_ORDER.map(({ id, label }) => ({
    id,
    label,
    items: missedMap[id],
  }))
  const missedLoreCount = missedLoreBuckets.reduce((sum, b) => sum + b.items.length, 0)

  return {
    totalTokens,
    tokenSegments,
    toolNodes,
    promptTree,
    flatActiveNodes,
    missedLoreBuckets,
    missedLoreCount,
    macroRefs,
    anomalies,
    streamMessages,
  }
}
