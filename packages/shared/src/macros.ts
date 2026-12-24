import type { JsonObject, JsonValue } from './index.js'

export type MacroSourceKind = 'card' | 'preset' | 'provider' | 'builtin' | 'state'

export type MacroCandidate = {
  sourceId: string
  optionId?: string
  optionLabel?: string
  defaultLabel?: string
  sourceKind: MacroSourceKind
  sourceLabel: string
  value?: string
  error?: string
}

export type MacroInspectionEntry = {
  name: string
  candidates: MacroCandidate[]
  selectedSourceId?: string
  selectedOptionId?: string
  defaultSelection?: MacroSelection
  defaultLabel?: string
  value?: string
  status: 'resolved' | 'conflict' | 'error'
}

export type MacroInspection = {
  snapshot: VariableSnapshot
  entries: MacroInspectionEntry[]
  capturedAt: string
}

export type VariableSnapshot = {
  global: JsonObject
  timeline?: JsonObject
  computed: JsonObject
  aliases: Record<string, string>
  macroDiagnostics?: Record<string, 'macro.conflict' | 'macro.error'>
}

export type MacroRenderTrace = {
  reads: VariableReadTrace[]
  diagnostics: VariableDiagnostic[]
  spans?: VariableRenderSpan[]
}

export type VariableReadTrace = {
  requestedPath: string
  resolvedPath: string
  source: 'global' | 'timeline' | 'computed'
  value?: JsonValue
  hostId?: string
  stage?: string
}

export type VariableRenderSpan = {
  hostId?: string
  stage?: string
  start: number
  end: number
  rawToken: string
  requestedPath: string
  resolvedPath: string
  source: 'global' | 'timeline' | 'computed' | 'unresolved'
  value?: JsonValue
  isEmpty: boolean
  fallbackUsed?: boolean
  diagnosticCode?: VariableDiagnostic['code']
}

export type VariableDiagnostic = {
  severity: 'warning'
  code: 'variable.path_missing' | 'variable.value_not_scalar' | 'macro.conflict' | 'macro.error'
  path: string
}

export type MacroRenderContext = {
  snapshot: VariableSnapshot
  trace: MacroRenderTrace
  collectSpans?: boolean
}

export type VariableRenderContext = MacroRenderContext
export type VariableRenderTrace = MacroRenderTrace

export const macroNamePattern = /^[\p{L}\p{N}_$]+(?:\.[\p{L}\p{N}_$]+)*$/u

export const builtinMacroAliases: Record<string, string> = {
  user: 'computed.user.name',
  'user.description': 'computed.user.description',
  char: 'computed.char.name', Char: 'computed.char.name', CHAR: 'computed.char.name', 'char.name': 'computed.char.name', char_name: 'computed.char.name',
  'char.description': 'computed.char.description', char_description: 'computed.char.description', char_desc: 'computed.char.description',
  bot: 'computed.bot.name', Bot: 'computed.bot.name', BOT: 'computed.bot.name', 'bot.name': 'computed.bot.name',
}

export function canonicalMacroName(name: string): string {
  return name.toLowerCase()
}

export function isReservedMacroName(name: string): boolean {
  const root = canonicalMacroName(name.split('.')[0]!)
  return root === 'global'
    || root === 'timeline'
    || root === 'computed'
    || Object.keys(builtinMacroAliases).some(alias => canonicalMacroName(alias) === canonicalMacroName(name))
}

export function isValidMacroName(name: string): boolean {
  return macroNamePattern.test(name)
}

export function createVariableRenderContext(input?: {
  global?: JsonObject
  timeline?: JsonObject
  computed?: JsonObject
  aliases?: Record<string, string>
}): VariableRenderContext {
  return {
    snapshot: {
      global: structuredClone(input?.global ?? {}),
      ...(input?.timeline ? { timeline: structuredClone(input.timeline) } : {}),
      computed: { user: { name: 'User', description: '' }, ...structuredClone(input?.computed ?? {}) },
      aliases: { ...builtinMacroAliases, ...(input?.aliases ?? {}) },
    },
    trace: { reads: [], diagnostics: [] },
  }
}

const macroTokenPattern = /\{\{\s*([\p{L}\p{N}_$]+(?:\.[\p{L}\p{N}_$]+)*)(?:\s*\?\?\s*(?:"((?:[^"\\]|\\.)*)"|'((?:[^'\\]|\\.)*)'|([^"'}\s][^}]*?)))?\s*\}\}/gu

function unescapeQuotedFallback(value: string, quote: '"' | "'"): string {
  return value.replace(/\\(.)/g, (_match, char: string) => {
    if (char === 'n') return '\n'
    if (char === 'r') return '\r'
    if (char === 't') return '\t'
    if (char === quote || char === '\\') return char
    return `\\${char}`
  })
}

function decodeMacroFallback(
  doubleQuoted: string | undefined,
  singleQuoted: string | undefined,
  bare: string | undefined,
): string | undefined {
  if (doubleQuoted !== undefined) return unescapeQuotedFallback(doubleQuoted, '"')
  if (singleQuoted !== undefined) return unescapeQuotedFallback(singleQuoted, "'")
  if (bare !== undefined) return bare.trim()
  return undefined
}

export function extractReferencedMacroNames(texts: Iterable<string>): Set<string> {
  const names = new Set<string>()
  for (const text of texts) {
    if (!text || !text.includes('{{')) continue
    macroTokenPattern.lastIndex = 0
    for (const match of text.matchAll(macroTokenPattern)) {
      const requestedPath = match[1]
      if (requestedPath) names.add(canonicalMacroName(requestedPath))
    }
  }
  return names
}

function resolveMacroToken(
  context: VariableRenderContext,
  token: string,
  requestedPath: string,
  fallback: string | undefined,
  host?: { hostId: string; stage: string },
): {
  replacement: string
  resolvedPath: string
  source: VariableRenderSpan['source']
  value?: JsonValue
  fallbackUsed?: boolean
  diagnosticCode?: VariableDiagnostic['code']
} {
  const directAlias = Object.hasOwn(context.snapshot.aliases, requestedPath)
    ? context.snapshot.aliases[requestedPath]
    : undefined
  const normalizedKey = requestedPath.toLowerCase()
  const caseInsensitiveKey = Object.keys(context.snapshot.aliases).find(key => key.toLowerCase() === normalizedKey)
  const resolvedPath = directAlias ?? (caseInsensitiveKey ? context.snapshot.aliases[caseInsensitiveKey] : requestedPath)
  const requestedDiagnosticName = canonicalMacroName(requestedPath)
  const resolvedDiagnosticName = canonicalMacroName(resolvedPath)
  const diagnosticCode = (context.snapshot.macroDiagnostics && Object.hasOwn(context.snapshot.macroDiagnostics, requestedDiagnosticName)
    ? context.snapshot.macroDiagnostics[requestedDiagnosticName]
    : undefined)
    ?? (context.snapshot.macroDiagnostics && Object.hasOwn(context.snapshot.macroDiagnostics, resolvedDiagnosticName)
      ? context.snapshot.macroDiagnostics[resolvedDiagnosticName]
      : undefined)
  if (diagnosticCode) {
    context.trace.diagnostics.push({ severity: 'warning', code: diagnosticCode, path: resolvedPath })
    return { replacement: token, resolvedPath, source: 'unresolved', diagnosticCode }
  }
  const resolved = resolveVariable(context.snapshot, resolvedPath)
  if (!resolved) {
    if (fallback !== undefined) {
      context.trace.reads.push({ requestedPath, resolvedPath, source: 'computed', ...(host ? { ...host, value: fallback } : {}) })
      return { replacement: fallback, resolvedPath, source: 'computed', value: fallback, fallbackUsed: true }
    }
    context.trace.diagnostics.push({ severity: 'warning', code: 'variable.path_missing', path: resolvedPath })
    return { replacement: token, resolvedPath, source: 'unresolved', diagnosticCode: 'variable.path_missing' }
  }
  if (typeof resolved.value === 'object' && resolved.value !== null) {
    context.trace.diagnostics.push({ severity: 'warning', code: 'variable.value_not_scalar', path: resolvedPath })
    return { replacement: token, resolvedPath, source: resolved.source, value: resolved.value, diagnosticCode: 'variable.value_not_scalar' }
  }
  context.trace.reads.push({ requestedPath, resolvedPath, source: resolved.source, ...(host ? { ...host, value: resolved.value } : {}) })
  if (resolved.value === null) {
    const replacement = fallback ?? ''
    return {
      replacement,
      resolvedPath,
      source: resolved.source,
      value: fallback !== undefined ? fallback : null,
      ...(fallback !== undefined ? { fallbackUsed: true } : {}),
    }
  }
  return {
    replacement: String(resolved.value),
    resolvedPath,
    source: resolved.source,
    value: resolved.value,
  }
}

export function renderVariableMacros(input: string, context: VariableRenderContext, host?: { hostId: string; stage: string }): string {
  if (!context.collectSpans) {
    return input.replace(macroTokenPattern, (
      token,
      requestedPath: string,
      doubleQuoted: string | undefined,
      singleQuoted: string | undefined,
      bare: string | undefined,
    ) => {
      const fallback = decodeMacroFallback(doubleQuoted, singleQuoted, bare)
      return resolveMacroToken(context, token, requestedPath, fallback, host).replacement
    })
  }

  if (!input.includes('{{')) return input
  macroTokenPattern.lastIndex = 0
  const spans = context.trace.spans ??= []
  let output = ''
  let lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = macroTokenPattern.exec(input)) !== null) {
    const [token, requestedPath, doubleQuoted, singleQuoted, bare] = match
    if (match.index > lastIndex) {
      output += input.slice(lastIndex, match.index)
    }
    const fallback = decodeMacroFallback(doubleQuoted, singleQuoted, bare)
    const result = resolveMacroToken(context, token, requestedPath!, fallback, host)
    const start = output.length
    output += result.replacement
    const end = output.length
    spans.push({
      ...(host ? { hostId: host.hostId, stage: host.stage } : {}),
      start,
      end,
      rawToken: token,
      requestedPath: requestedPath!,
      resolvedPath: result.resolvedPath,
      source: result.source,
      ...(result.value !== undefined ? { value: result.value } : {}),
      isEmpty: result.replacement.length === 0,
      ...(result.fallbackUsed ? { fallbackUsed: true } : {}),
      ...(result.diagnosticCode ? { diagnosticCode: result.diagnosticCode } : {}),
    })
    lastIndex = match.index + token.length
  }
  if (lastIndex < input.length) {
    output += input.slice(lastIndex)
  }
  return output
}

export function cloneVariableRenderTrace(trace: VariableRenderTrace): VariableRenderTrace {
  return structuredClone(trace)
}

export function cloneVariableSnapshot(snapshot: VariableSnapshot): VariableSnapshot {
  return structuredClone(snapshot)
}

export function cloneMacroInspection(inspection: MacroInspection): MacroInspection {
  return structuredClone(inspection)
}

export type MacroProviderContext = {
  timelineTarget?: { timelineId: string; branchId: string }
  global: JsonObject
  timeline?: JsonObject
  cardId?: string
  presetId?: string
}

export type MacroProviderDefinition = {
  id: string
  name: string
  sourceLabel: string
  resolve(context: MacroProviderContext): string | Promise<string>
}

export type MacroOption = { id: string; label: string; value: string }
export type MacroOptions = Record<string, MacroOption[]>
export type MacroDefaultLabels = Record<string, string>
export type MacroSelection = string | { sourceId: string; optionId?: string }
export type MacroSelectionMap = Record<string, MacroSelection>

export function macroSelectionMatches(selection: MacroSelection | undefined, candidate: { sourceId: string; optionId?: string }): boolean {
  if (selection === undefined) return false
  const ref = typeof selection === 'string' ? { sourceId: selection } : selection
  return ref.sourceId === candidate.sourceId && ref.optionId === candidate.optionId
}

export function normalizeMacroSelections(input: unknown): MacroSelectionMap {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Macro selections must be an object')
  const entries: Array<[string, { sourceId: string; optionId?: string }]> = []
  const names = new Set<string>()
  for (const [name, value] of Object.entries(input)) {
    const key = canonicalMacroName(name)
    if (!isValidMacroName(name) || isReservedMacroName(name) || names.has(key)) throw new Error(`Invalid or duplicate configuration macro: ${name}`)
    names.add(key)
    const ref = typeof value === 'string' ? { sourceId: value } : value
    if (!ref || typeof ref !== 'object' || Array.isArray(ref)
      || typeof ref.sourceId !== 'string' || !ref.sourceId.trim()
      || (ref.optionId !== undefined && (typeof ref.optionId !== 'string' || !ref.optionId.trim()))) {
      throw new Error(`Invalid macro selection: ${name}`)
    }
    entries.push([key, { sourceId: ref.sourceId, ...(ref.optionId === undefined ? {} : { optionId: ref.optionId }) }])
  }
  return Object.fromEntries(entries)
}

export function normalizeMacroOptions(input: unknown): MacroOptions {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Macro options must be an object')
  const names = new Set<string>()
  return Object.fromEntries(Object.entries(input).map(([name, choices]) => {
    const key = canonicalMacroName(name)
    if (!isValidMacroName(name) || isReservedMacroName(name) || names.has(key)) throw new Error(`Invalid or duplicate configuration macro: ${name}`)
    names.add(key)
    if (!Array.isArray(choices)) throw new Error(`Macro options must be an array: ${name}`)
    const ids = new Set<string>()
    return [name, choices.map(choice => {
      if (!choice || typeof choice !== 'object' || typeof choice.id !== 'string' || !choice.id.trim()
        || typeof choice.label !== 'string' || !choice.label.trim() || typeof choice.value !== 'string' || ids.has(choice.id)) {
        throw new Error(`Invalid or duplicate macro option: ${name}`)
      }
      ids.add(choice.id)
      return { id: choice.id, label: choice.label, value: choice.value }
    })]
  }))
}

export function normalizeMacroDefaultLabels(input: unknown): MacroDefaultLabels {
  if (!input || typeof input !== 'object' || Array.isArray(input)) throw new Error('Macro default labels must be an object')
  const names = new Set<string>()
  const labels: MacroDefaultLabels = {}
  for (const [name, value] of Object.entries(input)) {
    const key = canonicalMacroName(name)
    if (!isValidMacroName(name) || isReservedMacroName(name) || names.has(key)) {
      throw new Error(`Invalid or duplicate macro default label: ${name}`)
    }
    if (typeof value !== 'string' || !value.trim()) {
      throw new Error(`Macro default label must be a non-empty string: ${name}`)
    }
    names.add(key)
    Object.defineProperty(labels, name, {
      configurable: true,
      enumerable: true,
      writable: true,
      value: value.trim(),
    })
  }
  return labels
}

export function isJsonScalar(value: JsonValue): value is null | boolean | number | string {
  return value === null || typeof value === 'boolean' || typeof value === 'number' || typeof value === 'string'
}

function resolveVariable(snapshot: VariableSnapshot, path: string): { value: JsonValue; source: VariableReadTrace['source'] } | undefined {
  const segments = path.split('.')
  const computed = readPath(snapshot.computed, segments)
  if (computed.found) return { value: computed.value, source: 'computed' }
  const [scope, ...relative] = segments
  if (scope === 'computed') {
    const value = readPath(snapshot.computed, relative)
    return value.found ? { value: value.value, source: 'computed' } : undefined
  }
  if (scope === 'global') {
    const value = readPath(snapshot.global, relative)
    return value.found ? { value: value.value, source: 'global' } : undefined
  }
  if (scope === 'timeline' && snapshot.timeline) {
    const value = readPath(snapshot.timeline, relative)
    return value.found ? { value: value.value, source: 'timeline' } : undefined
  }
  if (snapshot.timeline) {
    const value = readPath(snapshot.timeline, segments)
    if (value.found) return { value: value.value, source: 'timeline' }
  }
  const value = readPath(snapshot.global, segments)
  return value.found ? { value: value.value, source: 'global' } : undefined
}

function readPath(root: JsonObject, segments: string[]): { found: true; value: JsonValue } | { found: false } {
  if (segments.length > 1) {
    const flatKey = segments.join('.')
    if (Object.hasOwn(root, flatKey)) return { found: true, value: root[flatKey]! }
    const matchedFlatKey = Object.keys(root).find(key => key.toLowerCase() === flatKey.toLowerCase())
    if (matchedFlatKey) return { found: true, value: root[matchedFlatKey]! }
  }
  let current: JsonValue = root
  for (const segment of segments) {
    if (!current || typeof current !== 'object' || Array.isArray(current)) return { found: false }
    const object = current as JsonObject
    const key = Object.hasOwn(object, segment) ? segment : Object.keys(object).find(item => item.toLowerCase() === segment.toLowerCase())
    if (!key) return { found: false }
    current = object[key]!
  }
  return { found: true, value: current }
}
