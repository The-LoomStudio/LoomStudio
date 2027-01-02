import { Script } from 'node:vm'
import type { DocumentRecord } from '@loom-studio/kernel/document-store'
import type { JsonObject, JsonValue } from '@loom-studio/shared'
import type {
  StateEntityRefAnnotation,
  StateDefinitionContent,
  StateDefinitionDraft,
  StateDefinitionEntry,
  TimelineStateBinding,
  TimelineStateTemplateDraft,
} from '../types.js'

export class StateDefinitionError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'StateDefinitionError'
  }
}

export function validateStateDefinitionDraft(definition: StateDefinitionDraft): void {
  validateSchema(definition.schema, `${definition.kind}.schema`)
  validateOptionalLabel(definition.label)
  if (definition.kind === 'global') {
    if (!/^global(?:\.[A-Za-z_$][\w$]*)+$/.test(definition.path)) {
      throw new StateDefinitionError('state.definition_path_invalid', `Global definition path is invalid: ${definition.path}`)
    }
    if (definition.default !== undefined) validateStateValue(definition.default, definition.schema, definition.path)
    return
  }
  if (!Number.isInteger(definition.templateVersion) || definition.templateVersion < 1) {
    throw new StateDefinitionError('state.template_version_invalid', 'Timeline templateVersion must be a positive integer')
  }
  validateStateValue(definition.initial, definition.schema, 'initial')
}

export function validateTimelineStateBinding(binding: TimelineStateBinding): void {
  if (!/^(?:[A-Za-z0-9_$-]+|\*)(?:\.(?:[A-Za-z0-9_$-]+|\*))*$/.test(binding.path)) {
    throw new StateDefinitionError('state.binding_path_invalid', `Timeline state binding path is invalid: ${binding.path}`)
  }
  if (!binding.templateId.trim()) {
    throw new StateDefinitionError('state.binding_template_invalid', 'Timeline state binding templateId is required')
  }
  if (!Number.isInteger(binding.templateVersion) || binding.templateVersion < 1) {
    throw new StateDefinitionError('state.binding_template_version_invalid', 'Timeline state binding templateVersion must be a positive integer')
  }
}

export function materializeTimelineState(input: {
  bindings: TimelineStateBinding[]
  templates: Map<string, TimelineStateTemplateDraft>
  base?: JsonObject
}): JsonObject {
  const result: JsonObject = structuredClone(input.base ?? {})
  const seenBindingKeys = new Set<string>()

  const exactBindings: TimelineStateBinding[] = []
  const wildcardBindings: TimelineStateBinding[] = []

  for (const binding of input.bindings) {
    validateTimelineStateBinding(binding)
    if (seenBindingKeys.has(binding.path)) {
      throw new StateDefinitionError('state.binding_path_conflict', `Timeline state binding path is duplicated: ${binding.path}`)
    }
    seenBindingKeys.add(binding.path)

    if (binding.path.includes('*')) {
      wildcardBindings.push(binding)
    } else {
      exactBindings.push(binding)
    }
  }

  for (const binding of exactBindings) {
    applySingleBinding(result, binding, input.templates)
  }

  if (wildcardBindings.length > 0) {
    const expanded = expandWildcards(wildcardBindings, result)
    for (const binding of expanded) {
      applySingleBinding(result, binding, input.templates)
    }
  }

  return result
}

function applySingleBinding(
  target: JsonObject,
  binding: TimelineStateBinding,
  templates: Map<string, TimelineStateTemplateDraft>,
): void {
  const template = templates.get(binding.templateId)
  if (!template) {
    throw new StateDefinitionError('state.template_not_found', `Timeline state template not found: ${binding.templateId}`)
  }
  if (template.templateVersion !== binding.templateVersion) {
    throw new StateDefinitionError('state.template_version_mismatch', `Timeline state template version mismatch: ${binding.templateId}`)
  }
  const value: JsonValue = binding.initial === undefined
    ? structuredClone(template.initial)
    : isJsonObject(template.initial) && isJsonObject(binding.initial)
      ? deepMerge(template.initial, binding.initial)
      : structuredClone(binding.initial)
  validateStateValue(value, template.schema, binding.path)
  setObjectPath(target, binding.path.split('.'), value)
}

const MAX_STATE_SCHEMA_PATTERN_LENGTH = 512
const STATE_SCHEMA_PATTERN_TIMEOUT_MS = 50
const statePatternScript = new Script('new RegExp(pattern).test(value)')

function testStatePattern(pattern: string, value: string, path: string): boolean {
  if (pattern.length > MAX_STATE_SCHEMA_PATTERN_LENGTH) {
    throw new StateDefinitionError('state.schema_invalid', `Schema pattern exceeds maximum length (${MAX_STATE_SCHEMA_PATTERN_LENGTH}) at ${path}`)
  }
  try {
    return Boolean(statePatternScript.runInNewContext({ pattern, value }, { timeout: STATE_SCHEMA_PATTERN_TIMEOUT_MS }))
  } catch (error) {
    if (error && typeof error === 'object' && (error as { code?: unknown }).code === 'ERR_SCRIPT_EXECUTION_TIMEOUT') {
      throw new StateDefinitionError('state.schema_pattern_timeout', `Schema pattern evaluation timed out at ${path}`)
    }
    throw new StateDefinitionError('state.schema_invalid', `Schema pattern is not a valid regular expression at ${path}`)
  }
}

function expandWildcards(bindings: TimelineStateBinding[], tree: JsonObject): TimelineStateBinding[] {
  const expanded: TimelineStateBinding[] = []
  const queue: Array<{ binding: TimelineStateBinding; segments: string[]; fromIndex: number }> = bindings.map(binding => ({
    binding,
    segments: binding.path.split('.'),
    fromIndex: 0,
  }))
  while (queue.length > 0) {
    const item = queue.shift()!
    const starIdx = item.segments.indexOf('*', item.fromIndex)
    if (starIdx === -1) {
      expanded.push({ ...item.binding, path: item.segments.join('.') })
      continue
    }
    const prefixSegments = item.segments.slice(0, starIdx)
    const suffixSegments = item.segments.slice(starIdx + 1)
    const parentObj = getObjectPath(tree, prefixSegments)
    if (isJsonObject(parentObj)) {
      for (const childKey of Object.keys(parentObj)) {
        if (!childKey || childKey.includes('*') || childKey.includes('.')) continue
        queue.push({
          binding: item.binding,
          segments: [...prefixSegments, childKey, ...suffixSegments],
          fromIndex: starIdx + 1,
        })
      }
    }
  }
  return expanded
}

export function expandTimelineStateBindings(
  bindings: TimelineStateBinding[],
  tree: JsonObject,
): TimelineStateBinding[] {
  const exact: TimelineStateBinding[] = []
  const wildcards: TimelineStateBinding[] = []
  for (const b of bindings) {
    if (b.path.includes('*')) wildcards.push(b)
    else exact.push(b)
  }
  const expandedWildcards = expandWildcards(wildcards, tree)
  return [...exact, ...expandedWildcards]
}

function getObjectPath(root: JsonObject, segments: string[]): JsonValue | undefined {
  let current: JsonValue = root
  for (const seg of segments) {
    if (!isJsonObject(current) || !Object.hasOwn(current, seg)) return undefined
    current = current[seg]
  }
  return current
}

export function validateStateValue(value: JsonValue, schema: JsonObject, path = '$'): void {
  const reference = readEntityReferenceAnnotation(schema, path)
  if (reference) validateEntityReferenceValue(value, reference, path)
  const type = schema.type
  if (type !== undefined && !(Array.isArray(type) ? type : [type]).some(candidate => typeof candidate === 'string' && matchesType(value, candidate))) {
    const expected = Array.isArray(type) ? type.join(' | ') : String(type)
    throw new StateDefinitionError('state.schema_type', `Expected ${expected} at ${path}`)
  }
  if (Array.isArray(schema.enum) && !schema.enum.some(candidate => jsonEquals(candidate, value))) {
    const allowed = schema.enum.map(candidate => JSON.stringify(candidate)).join(', ')
    throw new StateDefinitionError('state.schema_enum', `Value is not allowed at ${path} (allowed: ${allowed})`)
  }
  if (typeof value === 'number') {
    if (typeof schema.minimum === 'number' && value < schema.minimum) {
      throw new StateDefinitionError('state.schema_minimum', `Value ${value} is below minimum ${schema.minimum} at ${path}`)
    }
    if (typeof schema.maximum === 'number' && value > schema.maximum) {
      throw new StateDefinitionError('state.schema_maximum', `Value ${value} is above maximum ${schema.maximum} at ${path}`)
    }
  }
  if (typeof value === 'string') {
    if (typeof schema.minLength === 'number' && value.length < schema.minLength) {
      throw new StateDefinitionError('state.schema_min_length', `String length ${value.length} is shorter than minLength ${schema.minLength} at ${path}`)
    }
    if (typeof schema.maxLength === 'number' && value.length > schema.maxLength) {
      throw new StateDefinitionError('state.schema_max_length', `String length ${value.length} is longer than maxLength ${schema.maxLength} at ${path}`)
    }
    if (typeof schema.pattern === 'string' && !testStatePattern(schema.pattern, value, path)) {
      throw new StateDefinitionError('state.schema_pattern', `String value does not match pattern ${schema.pattern} at ${path}`)
    }
  }
  if (Array.isArray(value)) {
    if (isJsonObject(schema.items)) {
      value.forEach((item, index) => validateStateValue(item, schema.items as JsonObject, `${path}/${index}`))
    }
    return
  }
  if (!isJsonObject(value)) return
  const properties = isJsonObject(schema.properties) ? schema.properties : {}
  if (Array.isArray(schema.required)) {
    for (const key of schema.required) {
      if (typeof key === 'string' && !Object.hasOwn(value, key)) {
        throw new StateDefinitionError('state.schema_required', `Required property is missing at ${path}/${key}`)
      }
    }
  }
  for (const [key, child] of Object.entries(value)) {
    const childSchema = Object.hasOwn(properties, key) ? properties[key] : undefined
    if (isJsonObject(childSchema)) {
      validateStateValue(child, childSchema, `${path}/${key}`)
    } else if (isJsonObject(schema.additionalProperties)) {
      validateStateValue(child, schema.additionalProperties, `${path}/${key}`)
    } else if (schema.additionalProperties === false) {
      throw new StateDefinitionError('state.schema_additional_property', `Additional property is not allowed at ${path}/${key}`)
    }
  }
}

export function toStateDefinitionEntry(document: DocumentRecord<StateDefinitionContent>): StateDefinitionEntry {
  return {
    ...document.content,
    id: document.id,
    version: document.version,
  }
}

function validateSchema(schema: JsonObject, path: string): void {
  const supported = new Set(['type', 'properties', 'required', 'items', 'additionalProperties', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'title', 'description', 'default', 'examples', '$schema', '$id', '$comment'])
  for (const key of Object.keys(schema)) {
    if (!supported.has(key) && !key.startsWith('x-')) throw new StateDefinitionError('state.schema_unsupported', `Unsupported State Schema keyword ${key} at ${path}`)
  }

  const allowedTypes = new Set(['null', 'boolean', 'number', 'integer', 'string', 'array', 'object'])
  const types = Array.isArray(schema.type) ? schema.type : [schema.type]
  if (schema.type !== undefined && (!types.length || types.some(type => typeof type !== 'string' || !allowedTypes.has(type)))) {
    throw new StateDefinitionError('state.schema_invalid', `Schema type is unsupported: ${path}`)
  }
  if (schema.properties !== undefined && !isJsonObject(schema.properties)) {
    throw new StateDefinitionError('state.schema_invalid', `Schema properties must be an object: ${path}`)
  }
  if (isJsonObject(schema.properties)) {
    for (const [key, child] of Object.entries(schema.properties)) {
      if (!isJsonObject(child)) throw new StateDefinitionError('state.schema_invalid', `Property Schema must be an object: ${path}.properties.${key}`)
      validateSchema(child, `${path}.properties.${key}`)
    }
  }
  if (schema.required !== undefined && (!Array.isArray(schema.required) || schema.required.some(item => typeof item !== 'string'))) {
    throw new StateDefinitionError('state.schema_invalid', `Schema required must be a string array: ${path}`)
  }
  if (Array.isArray(schema.required) && new Set(schema.required).size !== schema.required.length) {
    throw new StateDefinitionError('state.schema_invalid', `Schema required entries must be unique: ${path}`)
  }
  if (schema.items !== undefined) {
    if (!isJsonObject(schema.items)) throw new StateDefinitionError('state.schema_invalid', `Schema items must be an object: ${path}`)
    validateSchema(schema.items, `${path}.items`)
  }
  if (schema.additionalProperties !== undefined) {
    if (typeof schema.additionalProperties !== 'boolean' && !isJsonObject(schema.additionalProperties)) {
      throw new StateDefinitionError('state.schema_invalid', `Schema additionalProperties must be boolean or object: ${path}`)
    }
    if (isJsonObject(schema.additionalProperties)) {
      validateSchema(schema.additionalProperties, `${path}.additionalProperties`)
    }
  }
  for (const key of ['minimum', 'maximum'] as const) {
    if (schema[key] !== undefined && (typeof schema[key] !== 'number' || !Number.isFinite(schema[key]))) {
      throw new StateDefinitionError('state.schema_invalid', `Schema ${key} must be finite: ${path}`)
    }
  }
  for (const key of ['minLength', 'maxLength'] as const) {
    if (schema[key] !== undefined && (typeof schema[key] !== 'number' || !Number.isInteger(schema[key]) || schema[key] < 0)) {
      throw new StateDefinitionError('state.schema_invalid', `Schema ${key} must be a non-negative integer: ${path}`)
    }
  }
  if (typeof schema.minimum === 'number' && typeof schema.maximum === 'number' && schema.minimum > schema.maximum) {
    throw new StateDefinitionError('state.schema_invalid', `Schema minimum cannot exceed maximum: ${path}`)
  }
  if (typeof schema.minLength === 'number' && typeof schema.maxLength === 'number' && schema.minLength > schema.maxLength) {
    throw new StateDefinitionError('state.schema_invalid', `Schema minLength cannot exceed maxLength: ${path}`)
  }
  if (schema.pattern !== undefined) {
    if (typeof schema.pattern !== 'string') {
      throw new StateDefinitionError('state.schema_invalid', `Schema pattern must be a string: ${path}`)
    }
    if (schema.pattern.length > MAX_STATE_SCHEMA_PATTERN_LENGTH) {
      throw new StateDefinitionError('state.schema_invalid', `Schema pattern exceeds maximum length (${MAX_STATE_SCHEMA_PATTERN_LENGTH}): ${path}`)
    }
    try {
      new RegExp(schema.pattern)
    } catch {
      throw new StateDefinitionError('state.schema_invalid', `Schema pattern is not a valid regular expression: ${path}`)
    }
  }
  if (schema.enum !== undefined && (!Array.isArray(schema.enum) || schema.enum.length === 0)) {
    throw new StateDefinitionError('state.schema_invalid', `Schema enum must be a non-empty array: ${path}`)
  }
  readEntityReferenceAnnotation(schema, path)
}

export function readEntityReferenceAnnotation(
  schema: JsonObject,
  path = '$',
): StateEntityRefAnnotation | undefined {
  const value = schema['x-loom-entity-ref']
  if (value === undefined) return undefined
  if (!isJsonObject(value)
    || !Array.isArray(value.allowedTypeIds)
    || value.allowedTypeIds.length === 0
    || value.allowedTypeIds.some(typeId => typeof typeId !== 'string' || typeId.trim().length === 0)
    || new Set(value.allowedTypeIds).size !== value.allowedTypeIds.length) {
    throw new StateDefinitionError('state.entity_ref_schema_invalid', `Entity reference annotation is invalid: ${path}`)
  }
  return { allowedTypeIds: [...value.allowedTypeIds] as string[] }
}

function validateEntityReferenceValue(
  value: JsonValue,
  annotation: StateEntityRefAnnotation,
  path: string,
): void {
  if (!isJsonObject(value)
    || typeof value.typeId !== 'string'
    || value.typeId.trim().length === 0
    || typeof value.entityId !== 'string'
    || value.entityId.trim().length === 0) {
    throw new StateDefinitionError('state.entity_ref_value_invalid', `Entity reference value is invalid at ${path}`)
  }
  if (!annotation.allowedTypeIds.includes(value.typeId)) {
    throw new StateDefinitionError('state.entity_ref_type_invalid', `Entity reference type is not allowed at ${path}: ${value.typeId}`)
  }
}

function validateOptionalLabel(value: string | undefined): void {
  if (value !== undefined && value.trim().length === 0) {
    throw new StateDefinitionError('state.definition_label_invalid', 'State definition label cannot be empty')
  }
}

function matchesType(value: JsonValue, type: string): boolean {
  if (type === 'null') return value === null
  if (type === 'array') return Array.isArray(value)
  if (type === 'object') return isJsonObject(value)
  if (type === 'integer') return typeof value === 'number' && Number.isInteger(value)
  return typeof value === type
}

function deepMerge(base: JsonObject, override: JsonObject): JsonObject {
  const result = structuredClone(base)
  for (const [key, value] of Object.entries(override)) {
    const current = Object.hasOwn(result, key) ? result[key] : undefined
    const next = isJsonObject(current) && isJsonObject(value)
      ? deepMerge(current, value)
      : structuredClone(value)
    Object.defineProperty(result, key, { configurable: true, enumerable: true, writable: true, value: next })
  }
  return result
}

function setObjectPath(root: JsonObject, segments: string[], value: JsonValue): void {
  let current = root
  for (const segment of segments.slice(0, -1)) {
    const existing = Object.hasOwn(current, segment) ? current[segment] : undefined
    if (existing === undefined) {
      const child: JsonObject = {}
      Object.defineProperty(current, segment, { configurable: true, enumerable: true, writable: true, value: child })
      current = child
      continue
    }
    if (!isJsonObject(existing)) {
      throw new StateDefinitionError('state.binding_path_conflict', `Timeline state binding path conflicts at: ${segment}`)
    }
    current = existing
  }
  const key = segments.at(-1)!
  const existing = Object.hasOwn(current, key) ? current[key] : undefined
  if (existing !== undefined) {
    if (isJsonObject(existing) && isJsonObject(value)) {
      Object.defineProperty(current, key, { configurable: true, enumerable: true, writable: true, value: deepMerge(existing, value) })
      return
    }
    throw new StateDefinitionError('state.binding_path_conflict', `Timeline state binding path conflicts at: ${segments.join('.')}`)
  }
  Object.defineProperty(current, key, { configurable: true, enumerable: true, writable: true, value: structuredClone(value) })
}

function isJsonObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function jsonEquals(left: JsonValue, right: JsonValue): boolean {
  return JSON.stringify(left) === JSON.stringify(right)
}
