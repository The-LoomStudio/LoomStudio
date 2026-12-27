import type { JsonObject, JsonValue } from '@loom-studio/shared'

export type ActivationFacts = JsonObject

export type ActivationCondition =
  | { fact: string; equals: JsonValue }
  | { fact: string; notEquals: JsonValue }
  | { fact: string; gt: number }
  | { fact: string; gte: number }
  | { fact: string; lt: number }
  | { fact: string; lte: number }
  | { fact: string; includes: JsonValue }
  | { fact: string; exists: boolean }
  | { allOf: ActivationCondition[] }
  | { anyOf: ActivationCondition[] }
  | { not: ActivationCondition }

export const DEFAULT_KEYWORD_SCAN_DEPTH = 4
export const MAX_KEYWORD_REGEX_LENGTH = 256

export type KeywordMatchMode = 'literal' | 'regex'
export type KeywordSecondaryLogic = 'and-any' | 'and-all' | 'not-any'

export type KeywordRegexSpec = {
  pattern: string
  caseSensitive: boolean
}

export function keywordRegexKey(pattern: string, caseSensitive: boolean): string {
  return `${caseSensitive ? 'cs' : 'ci'}:${pattern}`
}

export function collectKeywordRegexPatterns(
  activations: Iterable<PromptActivation | undefined>,
): KeywordRegexSpec[] {
  const seen = new Set<string>()
  const collected: KeywordRegexSpec[] = []
  const visit = (activation: PromptActivation | undefined): void => {
    if (!activation) return
    if (activation.kind === 'all') {
      for (const item of activation.activations) visit(item)
      return
    }
    if (activation.kind !== 'keyword' || (activation.matchMode ?? 'literal') !== 'regex') return
    const caseSensitive = Boolean(activation.caseSensitive)
    const candidates = [...activation.keywords, ...(activation.secondaryKeywords ?? [])]
    for (const pattern of candidates) {
      if (!pattern || pattern.length > MAX_KEYWORD_REGEX_LENGTH) continue
      const key = keywordRegexKey(pattern, caseSensitive)
      if (seen.has(key)) continue
      seen.add(key)
      collected.push({ pattern, caseSensitive })
    }
  }
  for (const activation of activations) visit(activation)
  return collected
}

export type PromptActivation =
  | { kind: 'always' }
  | { kind: 'manual' }
  | {
      kind: 'keyword'
      keywords: string[]
      caseSensitive?: boolean
      matchMode?: KeywordMatchMode
      secondaryKeywords?: string[]
      secondaryLogic?: KeywordSecondaryLogic
    }
  | { kind: 'condition'; conditions: ActivationCondition[] }
  | { kind: 'all'; activations: PromptActivation[] }

export type ActivationReasonCode =
  | 'matched'
  | 'budget_trimmed'
  | 'condition_failed'
  | 'keyword_missed'
  | 'disabled'
  | 'manual'

export type EvaluatedConditionFact = {
  path: string
  operator: 'equals' | 'notEquals' | 'gt' | 'gte' | 'lt' | 'lte' | 'includes' | 'exists'
  expected?: JsonValue
  actual?: JsonValue
  passed: boolean
}

export type ActivationEvaluation = {
  active: boolean
  reason: string
  reasonCode?: ActivationReasonCode
  evaluatedFacts?: EvaluatedConditionFact[]
}

export function combineActivationGates(activations: PromptActivation[]): PromptActivation | undefined {
  if (activations.length === 0) return undefined
  if (activations.length === 1) return activations[0]
  return { kind: 'all', activations }
}

export function evaluatePromptActivation(input: {
  activation?: PromptActivation
  currentInput?: string
  lowerCurrentInput?: string
  facts?: ActivationFacts
  regexCache?: ReadonlyMap<string, boolean>
  collectDetail?: boolean
}): ActivationEvaluation {
  const activation = input.activation ?? { kind: 'always' }
  const detail = Boolean(input.collectDetail)

  if (activation.kind === 'always') {
    return detail
      ? { active: true, reason: 'activation: always', reasonCode: 'matched' }
      : { active: true, reason: 'activation: always' }
  }
  if (activation.kind === 'manual') {
    return detail
      ? { active: false, reason: 'activation: manual', reasonCode: 'manual' }
      : { active: false, reason: 'activation: manual' }
  }
  if (activation.kind === 'all') {
    const collectedFacts: EvaluatedConditionFact[] = []
    let blocked: ActivationEvaluation | undefined
    for (const item of activation.activations) {
      const evaluation = evaluatePromptActivation({
        activation: item,
        currentInput: input.currentInput,
        lowerCurrentInput: input.lowerCurrentInput,
        facts: input.facts,
        regexCache: input.regexCache,
        collectDetail: detail,
      })
      if (detail && evaluation.evaluatedFacts?.length) {
        collectedFacts.push(...evaluation.evaluatedFacts)
      }
      if (!evaluation.active) {
        if (!detail) {
          return { active: false, reason: `activation: all blocked (${evaluation.reason})` }
        }
        blocked ??= evaluation
      }
    }
    if (blocked) {
      return {
        active: false,
        reason: `activation: all blocked (${blocked.reason})`,
        reasonCode: blocked.reasonCode,
        ...(collectedFacts.length > 0 ? { evaluatedFacts: collectedFacts } : {}),
      }
    }
    return detail
      ? {
          active: true,
          reason: 'activation: all matched',
          reasonCode: 'matched',
          ...(collectedFacts.length > 0 ? { evaluatedFacts: collectedFacts } : {}),
        }
      : { active: true, reason: 'activation: all matched' }
  }
  if (activation.kind === 'keyword') {
    const rawText = input.currentInput ?? ''
    const matchMode = activation.matchMode ?? 'literal'
    const caseSensitive = Boolean(activation.caseSensitive)
    const normalizedText = caseSensitive ? rawText : (input.lowerCurrentInput ?? rawText.toLocaleLowerCase())
    const matchesOne = (keyword: string) => {
      if (!keyword) return false
      if (matchMode === 'regex') {
        if (keyword.length > MAX_KEYWORD_REGEX_LENGTH) return false
        if (input.regexCache) {
          return input.regexCache.get(keywordRegexKey(keyword, caseSensitive)) ?? false
        }
        try {
          return new RegExp(keyword, caseSensitive ? '' : 'i').test(rawText)
        } catch {
          return false
        }
      }
      return normalizedText.includes(caseSensitive ? keyword : keyword.toLocaleLowerCase())
    }
    const primaryHit = activation.keywords.some(matchesOne)
    if (!primaryHit) {
      return detail
        ? { active: false, reason: 'activation: keyword not matched', reasonCode: 'keyword_missed' }
        : { active: false, reason: 'activation: keyword not matched' }
    }
    const secondary = activation.secondaryKeywords?.filter(Boolean) ?? []
    if (secondary.length > 0) {
      const logic = activation.secondaryLogic ?? 'and-any'
      const secondaryPass = logic === 'and-all'
        ? secondary.every(matchesOne)
        : logic === 'not-any'
          ? !secondary.some(matchesOne)
          : secondary.some(matchesOne)
      if (!secondaryPass) {
        return detail
          ? { active: false, reason: `activation: keyword secondary blocked (${logic})`, reasonCode: 'keyword_missed' }
          : { active: false, reason: `activation: keyword secondary blocked (${logic})` }
      }
    }
    return detail
      ? { active: true, reason: 'activation: keyword matched', reasonCode: 'matched' }
      : { active: true, reason: 'activation: keyword matched' }
  }

  const facts = input.facts ?? {}
  if (!detail) {
    const active = activation.conditions.every(condition => evaluateCondition(condition, facts))
    return {
      active,
      reason: active ? 'activation: conditions matched' : 'activation: conditions not matched',
    }
  }
  const evaluatedFacts: EvaluatedConditionFact[] = []
  let active = true
  for (const condition of activation.conditions) {
    if (!evaluateConditionWithTrace(condition, facts, evaluatedFacts)) {
      active = false
    }
  }
  return {
    active,
    reason: active ? 'activation: conditions matched' : 'activation: conditions not matched',
    reasonCode: active ? 'matched' : 'condition_failed',
    evaluatedFacts,
  }
}

function evaluateConditionWithTrace(
  condition: ActivationCondition,
  facts: ActivationFacts,
  out: EvaluatedConditionFact[],
): boolean {
  if ('allOf' in condition) {
    let allPassed = true
    for (const item of condition.allOf) {
      if (!evaluateConditionWithTrace(item, facts, out)) allPassed = false
    }
    return allPassed
  }
  if ('anyOf' in condition) {
    let anyPassed = false
    for (const item of condition.anyOf) {
      if (evaluateConditionWithTrace(item, facts, out)) anyPassed = true
    }
    return anyPassed
  }
  if ('not' in condition) {
    const startIndex = out.length
    const inner = evaluateConditionWithTrace(condition.not, facts, out)
    for (let index = startIndex; index < out.length; index++) {
      out[index] = { ...out[index]!, passed: !out[index]!.passed }
    }
    return !inner
  }

  const actual = readFact(facts, condition.fact)
  if ('exists' in condition) {
    const passed = condition.exists ? actual !== undefined : actual === undefined
    out.push({ path: condition.fact, operator: 'exists', expected: condition.exists, actual, passed })
    return passed
  }
  if ('equals' in condition) {
    const passed = jsonEquals(actual, condition.equals)
    out.push({ path: condition.fact, operator: 'equals', expected: condition.equals, actual, passed })
    return passed
  }
  if ('notEquals' in condition) {
    const passed = !jsonEquals(actual, condition.notEquals)
    out.push({ path: condition.fact, operator: 'notEquals', expected: condition.notEquals, actual, passed })
    return passed
  }
  if ('includes' in condition) {
    const passed = valueIncludes(actual, condition.includes)
    out.push({ path: condition.fact, operator: 'includes', expected: condition.includes, actual, passed })
    return passed
  }
  if ('gt' in condition) {
    const passed = typeof actual === 'number' && actual > condition.gt
    out.push({ path: condition.fact, operator: 'gt', expected: condition.gt, actual, passed })
    return passed
  }
  if ('gte' in condition) {
    const passed = typeof actual === 'number' && actual >= condition.gte
    out.push({ path: condition.fact, operator: 'gte', expected: condition.gte, actual, passed })
    return passed
  }
  if ('lt' in condition) {
    const passed = typeof actual === 'number' && actual < condition.lt
    out.push({ path: condition.fact, operator: 'lt', expected: condition.lt, actual, passed })
    return passed
  }
  const passed = typeof actual === 'number' && actual <= condition.lte
  out.push({ path: condition.fact, operator: 'lte', expected: condition.lte, actual, passed })
  return passed
}

export function evaluateCondition(condition: ActivationCondition, facts: ActivationFacts): boolean {
  if ('allOf' in condition) return condition.allOf.every(item => evaluateCondition(item, facts))
  if ('anyOf' in condition) return condition.anyOf.some(item => evaluateCondition(item, facts))
  if ('not' in condition) return !evaluateCondition(condition.not, facts)

  const actual = readFact(facts, condition.fact)

  if ('exists' in condition) return condition.exists ? actual !== undefined : actual === undefined
  if ('equals' in condition) return jsonEquals(actual, condition.equals)
  if ('notEquals' in condition) return !jsonEquals(actual, condition.notEquals)
  if ('includes' in condition) return valueIncludes(actual, condition.includes)
  if ('gt' in condition) return typeof actual === 'number' && actual > condition.gt
  if ('gte' in condition) return typeof actual === 'number' && actual >= condition.gte
  if ('lt' in condition) return typeof actual === 'number' && actual < condition.lt
  return typeof actual === 'number' && actual <= condition.lte
}

export function isPromptActivation(value: JsonValue | undefined): value is PromptActivation {
  if (!isObject(value) || typeof value.kind !== 'string') return false
  if (value.kind === 'always' || value.kind === 'manual') return true
  if (value.kind === 'keyword') {
    return Array.isArray(value.keywords)
      && value.keywords.every(keyword => typeof keyword === 'string')
      && (value.caseSensitive === undefined || typeof value.caseSensitive === 'boolean')
      && (value.matchMode === undefined || value.matchMode === 'literal' || value.matchMode === 'regex')
      && (value.secondaryKeywords === undefined || (Array.isArray(value.secondaryKeywords) && value.secondaryKeywords.every(keyword => typeof keyword === 'string')))
      && (value.secondaryLogic === undefined || value.secondaryLogic === 'and-any' || value.secondaryLogic === 'and-all' || value.secondaryLogic === 'not-any')
  }
  if (value.kind === 'all') {
    return Array.isArray(value.activations)
      && value.activations.every(isPromptActivation)
  }
  return value.kind === 'condition'
    && Array.isArray(value.conditions)
    && value.conditions.every(isActivationCondition)
}

export function isActivationCondition(value: JsonValue | undefined): value is ActivationCondition {
  if (!isObject(value)) return false
  if (typeof value.fact === 'string') {
    return Object.hasOwn(value, 'equals')
      || Object.hasOwn(value, 'notEquals')
      || typeof value.gt === 'number'
      || typeof value.gte === 'number'
      || typeof value.lt === 'number'
      || typeof value.lte === 'number'
      || Object.hasOwn(value, 'includes')
      || typeof value.exists === 'boolean'
  }
  if (Array.isArray(value.allOf)) return value.allOf.every(isActivationCondition)
  if (Array.isArray(value.anyOf)) return value.anyOf.every(isActivationCondition)
  return isActivationCondition(value.not)
}

function readFact(facts: ActivationFacts, path: string): JsonValue | undefined {
  if (Object.hasOwn(facts, path)) return facts[path]

  let cursor: JsonValue | undefined = facts
  for (const part of path.split('.')) {
    if (!isObject(cursor) || !Object.hasOwn(cursor, part)) return undefined
    cursor = cursor[part]
  }
  return cursor
}

function valueIncludes(actual: JsonValue | undefined, expected: JsonValue): boolean {
  if (Array.isArray(actual)) return actual.some(item => jsonEquals(item, expected))
  return typeof actual === 'string' && typeof expected === 'string' && actual.includes(expected)
}

function jsonEquals(left: JsonValue | undefined, right: JsonValue): boolean {
  if (left === right) return true
  if (left === undefined) return false
  return JSON.stringify(left) === JSON.stringify(right)
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
}
