import type { JsonObject, JsonValue } from '@loom-studio/shared'
import type { DocumentTransaction } from '@loom-studio/kernel/document-store'
import type { StateRevision } from '../data/index.js'
import type { SqliteDataTransaction } from '@loom-studio/kernel/data-engine'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import { listDocuments } from '../foundation/document-store.js'
import { validateStateValue } from './state-definition.js'
import { readTimelineRuntimeContext } from '../narrative/timeline-runtime-context.js'
import { requireDocumentParticipant } from '../runtime/context.js'
import type {
  ApplyStateMutationInput,
  ApplyStateMutationResult,
  RuntimeRequestContext,
  StateMutationOperation,
  StateSnapshotView,
  StateTarget,
  StateDefinitionContent,
  StateChangeEvent,
} from '../types.js'

export type ApplicationStateContext = Pick<ApplicationRuntimeContext, 'dataEngine' | 'documents' | 'narratives' | 'states' | 'onStateChanged' | 'logger'>

const globalOwnerId = 'workspace'
const stateMutationQueues = new WeakMap<object, Map<string, Promise<unknown>>>()

function stateMutationQueueKey(target: StateTarget): string {
  return target.scope === 'global' ? 'global' : `timeline:${target.timelineId}:${target.branchId}`
}

async function withSerializedStateWrite<T>(
  ctx: ApplicationStateContext,
  target: StateTarget,
  work: () => Promise<T>,
): Promise<T> {
  let queues = stateMutationQueues.get(ctx.dataEngine)
  if (!queues) {
    queues = new Map<string, Promise<unknown>>()
    stateMutationQueues.set(ctx.dataEngine, queues)
  }
  const key = stateMutationQueueKey(target)
  const previous = queues.get(key) ?? Promise.resolve()
  const run = previous.catch(() => undefined).then(work)
  const settled = run.then(() => undefined, () => undefined).finally(() => {
    if (queues!.get(key) === settled) queues!.delete(key)
  })
  queues.set(key, settled)
  return await run
}

class StateMutationReplay extends Error {
  constructor(readonly revision: StateRevision) {
    super('State mutation already committed')
  }
}

export class ApplicationStateError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message)
    this.name = 'ApplicationStateError'
  }
}

export async function initializeGlobalState(ctx: ApplicationStateContext): Promise<void> {
  if (await ctx.states.getScope({ kind: 'global', ownerId: globalOwnerId })) return
  await ctx.states.createScopeWithInitialRevision({
    actor: { kind: 'kernel', id: 'application-runtime' },
    reason: 'application.initializeGlobalState',
    scope: { kind: 'global', ownerId: globalOwnerId },
    revision: {
      snapshot: {},
      operations: [],
      idempotencyKey: 'application.initializeGlobalState',
    },
  })
}

export async function getApplicationStateSnapshot(
  ctx: ApplicationStateContext,
  target: StateTarget,
): Promise<StateSnapshotView> {
  const snapshot = await readTargetSnapshot(ctx, target)
  return {
    scopeId: snapshot.scope.id,
    target,
    revisionId: snapshot.revision.id,
    value: structuredClone(snapshot.revision.snapshot),
    createdAt: snapshot.revision.createdAt,
  }
}

export async function previewApplicationStateMutation(
  ctx: ApplicationStateContext,
  input: {
    target: StateTarget
    expectedRevisionId?: string
    operations: StateMutationOperation[]
  },
): Promise<void> {
  validateMutationInput({
    target: input.target,
    expectedRevisionId: input.expectedRevisionId,
    operations: input.operations,
  })
  const current = await readTargetSnapshot(ctx, input.target)
  if (input.expectedRevisionId !== undefined && current.revision.id !== input.expectedRevisionId) {
    throw new ApplicationStateError('state.head_conflict', `State head conflict: ${current.scope.id}`)
  }
  const nextValue = applyStateOperations(current.revision.snapshot, input.operations)
  await validateSnapshotAgainstDefinitions(ctx, input.target, current.revision.snapshot, nextValue)
}

export async function readApplicationStateSchema(
  ctx: ApplicationStateContext,
  target: StateTarget,
  options?: { mountPrefix?: string },
): Promise<JsonObject> {
  const mountPrefix = options?.mountPrefix ?? '/state'
  const toVfsValuePath = (dotPath: string) =>
    `${mountPrefix}/data/${dotPath.split('.').map(safeStateVfsSegment).join('/')}/@value.yaml`
  const toVfsDirPath = (dotPath: string) =>
    `${mountPrefix}/data/${dotPath.split('.').map(safeStateVfsSegment).join('/')}`

  if (target.scope === 'global') {
    const definitions = await listDocuments<StateDefinitionContent>(ctx.documents, applicationDocumentTypes.stateDefinition)
    const globals = definitions
      .flatMap(definition => {
        if (definition.content.kind !== 'global') return []
        const relativePath = definition.content.path.replace(/^global\./, '')
        return [{
          path: definition.content.path,
          vfsPath: toVfsValuePath(relativePath),
          ...(definition.content.label ? { label: definition.content.label } : {}),
          readOnly: Boolean(definition.content.readOnly),
          schema: summarizeStateSchema(definition.content.schema),
        }]
      })
    return {
      scope: 'global',
      mountPrefix,
      usage: 'Read any vfsPath with ctx.readValue(vfsPath), then update via ctx.write(vfsPath, value). Use ctx.create(parentDir, { key, value }) to add a key or ctx.delete(vfsPath) to remove a key.',
      definitions: globals,
    }
  }

  const [runtimeContext, current] = await Promise.all([
    readTimelineRuntimeContext(ctx, target.timelineId),
    readTargetSnapshot(ctx, target),
  ])
  if (!runtimeContext) throw new ApplicationStateError('state.runtime_context_missing', 'Timeline Runtime Context is missing')

  const componentSchemaMap = new Map<string, Map<string, JsonObject>>()
  const registerComponentSchema = (typeId: string, componentKey: string, schema: JsonObject) => {
    let map = componentSchemaMap.get(typeId)
    if (!map) {
      map = new Map<string, JsonObject>()
      componentSchemaMap.set(typeId, map)
    }
    if (!map.has(componentKey)) map.set(componentKey, schema)
  }
  for (const source of runtimeContext.stateContributionSources ?? []) {
    for (const template of source.declaration.templates ?? []) {
      if (!template.componentKey) continue
      const targets = template.targetEntityTypeIds?.length
        ? template.targetEntityTypeIds
        : runtimeContext.stateEntityTypes.map(type => type.id)
      for (const typeId of targets) registerComponentSchema(typeId, template.componentKey, template.schema)
    }
  }
  for (const component of runtimeContext.stateComponents ?? []) {
    for (const entityType of runtimeContext.stateEntityTypes) {
      const prefix = `${entityType.collectionPath}.`
      if (component.path.startsWith(prefix)) {
        const rest = component.path.slice(prefix.length)
        if (/^[^.]+\.components\.[^.]+$/.test(rest)) {
          registerComponentSchema(entityType.id, component.componentKey, component.schema)
        }
      }
    }
  }

  const entityTypes = runtimeContext.stateEntityTypes.map(entityType => {
    const collection = readDotPath(current.revision.snapshot, entityType.collectionPath)
    const entities: JsonObject[] = []
    if (collection.found && isJsonObject(collection.value)) {
      for (const [entityId, entityValue] of Object.entries(collection.value)) {
        const entityPath = `${entityType.collectionPath}.${entityId}`
        const componentKeys = isJsonObject(entityValue) && isJsonObject(entityValue.components)
          ? Object.keys(entityValue.components)
          : []
        entities.push({
          id: entityId,
          vfsPath: toVfsValuePath(entityPath),
          components: componentKeys.map(key => ({
            key,
            vfsPath: toVfsValuePath(`${entityPath}.components.${key}`),
          })),
        })
      }
    }
    const templates = componentSchemaMap.get(entityType.id)
    return {
      id: entityType.id,
      collectionPath: entityType.collectionPath,
      collectionVfsDir: toVfsDirPath(entityType.collectionPath),
      entities,
      ...(templates && templates.size > 0
        ? {
            componentSchemas: Object.fromEntries(
              [...templates.entries()].map(([key, schema]) => [key, summarizeStateSchema(schema)]),
            ),
          }
        : {}),
    }
  })

  const bindings = runtimeContext.stateBindings.map(binding => ({
    path: binding.path,
    vfsPath: toVfsValuePath(binding.path),
    schema: summarizeStateSchema(binding.schema),
  }))

  const components = (runtimeContext.stateComponents ?? []).map(component => ({
    path: component.path,
    componentKey: component.componentKey,
    vfsPath: toVfsValuePath(component.path),
    schema: summarizeStateSchema(component.schema),
  }))

  return {
    scope: 'timeline',
    mountPrefix,
    usage: 'Read any vfsPath with ctx.readValue(vfsPath), then update via ctx.write(vfsPath, value). Use ctx.create(parentDir, { key, value }) to add a key or ctx.delete(vfsPath) to remove a key.',
    entityTypes,
    bindings,
    components,
  }
}

function summarizeStateSchema(schema: JsonObject): JsonObject {
  const summary: JsonObject = {}
  const scalarKeys = ['type', 'title', 'description', 'enum', 'minimum', 'maximum', 'minLength', 'maxLength', 'pattern', 'required', 'default', 'examples', 'x-loom-entity-ref'] as const
  for (const key of scalarKeys) {
    if (schema[key] !== undefined) summary[key] = structuredClone(schema[key]!)
  }
  if (schema.additionalProperties !== undefined) {
    summary.additionalProperties = isJsonObject(schema.additionalProperties)
      ? summarizeStateSchema(schema.additionalProperties)
      : schema.additionalProperties
  }
  if (isJsonObject(schema.properties)) {
    summary.properties = Object.fromEntries(
      Object.entries(schema.properties).map(([key, child]) => [
        key,
        isJsonObject(child) ? summarizeStateSchema(child) : structuredClone(child),
      ]),
    )
  }
  if (isJsonObject(schema.items)) {
    summary.items = summarizeStateSchema(schema.items)
  }
  return summary
}

function safeStateVfsSegment(value: string): string {
  if (!value) return '%00'
  if (value === '.' || value === '..') return value.replaceAll('.', '%2E')
  return Array.from(value, char => {
    const code = char.charCodeAt(0)
    return '%/\\@'.includes(char) || code < 32 || code === 127
      ? `%${code.toString(16).toUpperCase().padStart(2, '0')}`
      : char
  }).join('')
}

export async function applyApplicationStateMutation(
  ctx: ApplicationStateContext,
  input: ApplyStateMutationInput,
  requestContext?: RuntimeRequestContext,
): Promise<ApplyStateMutationResult> {
  validateMutationInput(input)
  return await withSerializedStateWrite(ctx, input.target, async () => {
    const current = await readTargetSnapshot(ctx, input.target)
    const expectedRevisionId = input.expectedRevisionId ?? current.revision.id
    if (input.idempotencyKey) {
      const replay = await ctx.states.getRevisionByIdempotencyKey(current.scope.id, input.idempotencyKey)
      if (replay) {
        if (
          (input.expectedRevisionId !== undefined && replay.parentRevisionId !== input.expectedRevisionId)
          || JSON.stringify(replay.operations) !== JSON.stringify(input.operations)
        ) {
          throw new ApplicationStateError('state.idempotency_conflict', `State idempotency key was reused with different content: ${input.idempotencyKey}`)
        }
        return {
          snapshot: {
            scopeId: current.scope.id,
            target: input.target,
            revisionId: replay.id,
            value: structuredClone(replay.snapshot),
            createdAt: replay.createdAt,
          },
          mutation: { changesetId: replay.changesetId },
        }
      }
    }
    if (current.revision.id !== expectedRevisionId) {
      throw new ApplicationStateError('state.head_conflict', `State head conflict: ${current.scope.id}`)
    }
    const nextValue = applyStateOperations(current.revision.snapshot, input.operations)
    if (input.target.scope !== 'global') {
      await validateSnapshotAgainstDefinitions(ctx, input.target, current.revision.snapshot, nextValue)
    }
    let replayed = false
    const result = await ctx.dataEngine.transact({
      actor: requestContext?.actor ?? (requestContext?.clientId
        ? { kind: 'client', id: requestContext.clientId }
        : { kind: 'kernel', id: 'application-runtime' }),
      reason: 'application.applyStateMutation',
      correlationId: requestContext?.correlationId,
      callId: requestContext?.callId,
      parentCallId: requestContext?.parentCallId,
    }, async dataTx => {
      const stateTx = ctx.states.transaction(dataTx)
      const created = stateTx.createRevision({
        scopeId: current.scope.id,
        parentRevisionId: current.revision.id,
        snapshot: nextValue,
        operations: input.operations.map(operation => operation as unknown as JsonObject),
        idempotencyKey: input.idempotencyKey,
      })
      // Roll back the empty transaction and return the original receipt outside it.
      if (created.replayed) throw new StateMutationReplay(created.revision)
      if (input.target.scope === 'global') {
        await requireDocumentParticipant(ctx).participateTransaction(dataTx, documents =>
          validateGlobalSnapshotAgainstDefinitions(documents, current.revision.snapshot, nextValue), { allowEmpty: true })
      }
      if (input.target.scope === 'global') {
        stateTx.setGlobalHead({
          scopeId: current.scope.id,
          expectedRevisionId: current.revision.id,
          revisionId: created.revision.id,
        })
      } else {
        if (!ctx.narratives) throw new ApplicationStateError('state.timeline_not_initialized', 'Narrative Store is not configured')
        ctx.narratives.transaction(dataTx).setBranchStateHead({
          timelineId: input.target.timelineId,
          branchId: input.target.branchId,
          expectedStateHeadRevisionId: current.revision.id,
          stateRevisionId: created.revision.id,
        })
      }
      return created.revision
    }).catch(error => {
      if (!(error instanceof StateMutationReplay)) throw error
      replayed = true
      return { value: error.revision, commit: { changesetId: error.revision.changesetId } }
    })
    if (!replayed) notifyStateChange(ctx, {
      target: input.target,
      revisionId: result.value.id,
      changesetId: result.commit.changesetId,
      paths: input.operations.map(operation => operation.path),
    })
    return {
      snapshot: {
        scopeId: current.scope.id,
        target: input.target,
        revisionId: result.value.id,
        value: structuredClone(result.value.snapshot),
        createdAt: result.value.createdAt,
      },
      mutation: { changesetId: result.commit.changesetId },
    }
  })
}

export async function applyGlobalStateDefaultInTransaction(
  ctx: ApplicationStateContext,
  dataTx: SqliteDataTransaction,
  documents: DocumentTransaction,
  input: {
    definitionId: string
    scopeId: string
    parentRevisionId: string
    snapshot: JsonObject
    path: string
    value: JsonValue
  },
): Promise<StateChangeEvent> {
  const nextSnapshot = structuredClone(input.snapshot)
  setDotPath(nextSnapshot, input.path, structuredClone(input.value))
  await validateGlobalSnapshotAgainstDefinitions(documents, input.snapshot, nextSnapshot, input.definitionId)
  const stateTx = ctx.states.transaction(dataTx)
  const created = stateTx.createRevision({
    scopeId: input.scopeId,
    parentRevisionId: input.parentRevisionId,
    snapshot: nextSnapshot,
    operations: [{ op: 'set', path: `/${input.path.split('.').join('/')}`, value: input.value }],
  })
  stateTx.setGlobalHead({
    scopeId: input.scopeId,
    expectedRevisionId: input.parentRevisionId,
    revisionId: created.revision.id,
  })
  return {
    target: { scope: 'global' },
    revisionId: created.revision.id,
    changesetId: dataTx.changesetId,
    paths: [`/${input.path.split('.').join('/')}`],
  }
}

export async function revertApplicationStateChangeset(
  ctx: ApplicationStateContext,
  changesetId: string,
  requestContext?: RuntimeRequestContext,
): Promise<{ changesetId: string }> {
  const revision = await ctx.states.getRevisionByChangesetId(changesetId)
  if (!revision) throw new ApplicationStateError('state.revert_not_found', `State Changeset not found: ${changesetId}`)
  if (!revision.parentRevisionId) throw new ApplicationStateError('state.revert_initial_forbidden', 'Initial State Revision cannot be reverted')
  const scope = await ctx.states.getScopeById(revision.scopeId)
  if (!scope) throw new ApplicationStateError('state.timeline_revision_invalid', `State Scope not found: ${revision.scopeId}`)
  const parent = await ctx.states.getRevision(revision.parentRevisionId)
  if (!parent) throw new ApplicationStateError('state.timeline_revision_invalid', `Parent State Revision not found: ${revision.parentRevisionId}`)
  let branchId: string | undefined
  if (scope.kind === 'global') {
    if (scope.headRevisionId !== revision.id) throw new ApplicationStateError('state.revert_conflict', 'Only the current Global State head can be reverted')
  } else {
    if (!ctx.narratives) throw new ApplicationStateError('state.timeline_not_initialized', 'Narrative Store is not configured')
    const branches = (await ctx.narratives.listBranches(scope.ownerId)).filter(branch => branch.stateHeadRevisionId === revision.id)
    if (branches.length !== 1) {
      throw new ApplicationStateError(
        branches.length === 0 ? 'state.revert_conflict' : 'state.revert_ambiguous',
        branches.length === 0
          ? 'Only a current Timeline Branch State head can be reverted'
          : 'State Changeset is the current head of more than one Timeline Branch',
      )
    }
    branchId = branches[0]!.id
  }
  const result = await ctx.dataEngine.transact({
    actor: requestContext?.actor
      ?? (requestContext?.clientId ? { kind: 'client', id: requestContext.clientId } : { kind: 'kernel', id: 'application-runtime' }),
    reason: 'application.revertStateChangeset',
    correlationId: requestContext?.correlationId,
    callId: requestContext?.callId,
    parentCallId: requestContext?.parentCallId,
  }, async dataTx => {
    if (scope.kind === 'global') {
      await requireDocumentParticipant(ctx).participateTransaction(dataTx, transaction =>
        validateGlobalSnapshotAgainstDefinitions(transaction, revision.snapshot, parent.snapshot), { allowEmpty: true })
    }
    const stateTx = ctx.states.transaction(dataTx)
    const compensation = stateTx.createRevision({
      scopeId: revision.scopeId,
      parentRevisionId: revision.id,
      snapshot: parent.snapshot,
      operations: [{ op: 'compensate', revertedChangesetId: changesetId }],
    }).revision
    if (scope.kind === 'global') {
      stateTx.setGlobalHead({ scopeId: revision.scopeId, expectedRevisionId: revision.id, revisionId: compensation.id })
    } else {
      ctx.narratives!.transaction(dataTx).setBranchStateHead({
        timelineId: scope.ownerId,
        branchId: branchId!,
        expectedStateHeadRevisionId: revision.id,
        stateRevisionId: compensation.id,
      })
    }
    return compensation
  })
  notifyStateChange(ctx, {
    target: scope.kind === 'global' ? { scope: 'global' } : { scope: 'timeline', timelineId: scope.ownerId, branchId: branchId! },
    revisionId: result.value.id,
    changesetId: result.commit.changesetId,
    paths: [''],
  })
  return { changesetId: result.commit.changesetId }
}

export function notifyStateChange(ctx: Pick<ApplicationStateContext, 'onStateChanged' | 'logger'>, event: StateChangeEvent): void {
  try {
    ctx.onStateChanged?.(structuredClone(event))
  } catch (error) {
    // Notification failure cannot turn an already committed write into a failed mutation.
    ctx.logger?.error('State change notification failed', {
      event: 'state.notification_failed',
      data: { message: error instanceof Error ? error.message : String(error), changesetId: event.changesetId },
    })
  }
}

export function applyStateOperations(
  snapshot: JsonObject,
  operations: StateMutationOperation[],
): JsonObject {
  let next = structuredClone(snapshot)
  for (const operation of operations) {
    if (operation.op === 'set') {
      if (operation.path === '') {
        if (!isJsonObject(operation.value)) {
          throw new ApplicationStateError('state.root_object_required', 'State root must remain a JSON object')
        }
        next = structuredClone(operation.value)
        continue
      }
      const target = resolveParent(next, operation.path, true)
      setChild(target.parent, target.key, structuredClone(operation.value), operation.path)
      continue
    }
    if (operation.op === 'remove') {
      if (operation.path === '') {
        throw new ApplicationStateError('state.root_remove_forbidden', 'State root cannot be removed')
      }
      const target = resolveParent(next, operation.path)
      removeChild(target.parent, target.key, operation.path)
      continue
    }
    if (!Number.isFinite(operation.by)) {
      throw new ApplicationStateError('state.increment_invalid', 'State increment must be finite')
    }
    const current = readPointer(next, operation.path)
    if (typeof current !== 'number' || !Number.isFinite(current)) {
      throw new ApplicationStateError('state.increment_target_invalid', `State increment target must be a finite number: ${operation.path}`)
    }
    const value = current + operation.by
    if (!Number.isFinite(value)) {
      throw new ApplicationStateError('state.increment_invalid', `State increment result must be finite: ${operation.path}`)
    }
    const target = resolveParent(next, operation.path)
    setChild(target.parent, target.key, value, operation.path)
  }
  return next
}

function validateMutationInput(input: ApplyStateMutationInput): void {
  if (input.expectedRevisionId !== undefined && !input.expectedRevisionId.trim()) {
    throw new ApplicationStateError('state.input_invalid', 'expectedRevisionId must be a non-empty string')
  }
  if (input.operations.length === 0) {
    throw new ApplicationStateError('state.operations_empty', 'State mutation requires at least one operation')
  }
  if (input.idempotencyKey !== undefined && !input.idempotencyKey.trim()) {
    throw new ApplicationStateError('state.input_invalid', 'idempotencyKey must be a non-empty string')
  }
  for (const operation of input.operations) {
    if (typeof operation !== 'object' || operation === null || typeof operation.path !== 'string') {
      throw new ApplicationStateError('state.operation_invalid', 'State operation requires a string path')
    }
    if (operation.op === 'set') {
      if (!Object.hasOwn(operation, 'value')) throw new ApplicationStateError('state.operation_invalid', 'State set operation requires value')
      continue
    }
    if (operation.op === 'remove') continue
    if (operation.op === 'increment' && typeof operation.by === 'number' && Number.isFinite(operation.by)) continue
    throw new ApplicationStateError('state.operation_invalid', `Unsupported or invalid State operation: ${String((operation as { op?: unknown }).op)}`)
  }
}

async function readTargetSnapshot(ctx: ApplicationStateContext, target: StateTarget) {
  if (target.scope === 'global') {
    const snapshot = await ctx.states.getGlobalSnapshot(globalOwnerId)
    if (!snapshot) throw new ApplicationStateError('state.global_not_initialized', 'Global state is not initialized')
    return snapshot
  }
  if (!ctx.narratives) throw new ApplicationStateError('state.timeline_not_initialized', 'Narrative Store is not configured')
  const scope = await ctx.states.getScope({ kind: 'timeline', ownerId: target.timelineId })
  if (!scope) {
    throw new ApplicationStateError('state.timeline_not_initialized', `Timeline state is not initialized: ${target.timelineId}/${target.branchId}`)
  }
  const branches = await ctx.narratives.listBranches(target.timelineId)
  const branch = branches.find(candidate => candidate.id === target.branchId)
  if (!branch?.stateHeadRevisionId) {
    throw new ApplicationStateError('state.timeline_not_initialized', `Timeline state is not initialized: ${target.timelineId}/${target.branchId}`)
  }
  const revision = await ctx.states.getRevision(branch.stateHeadRevisionId)
  if (!revision || revision.scopeId !== scope.id) {
    throw new ApplicationStateError('state.timeline_revision_invalid', `Timeline state revision is invalid: ${target.timelineId}/${target.branchId}`)
  }
  return { scope, revision }
}

export async function validateSnapshotAgainstDefinitions(
  ctx: ApplicationStateContext,
  target: StateTarget,
  previous: JsonObject,
  snapshot: JsonObject,
): Promise<void> {
  if (target.scope === 'global') {
    return validateGlobalSnapshotAgainstDefinitions(ctx.documents, previous, snapshot)
  }
  const runtimeContext = await readTimelineRuntimeContext(ctx, target.timelineId)
  if (!runtimeContext) throw new ApplicationStateError('state.runtime_context_missing', 'Timeline Runtime Context is missing')
  const validatedPaths = new Set<string>()
  for (const binding of runtimeContext.stateBindings) {
    const value = readDotPath(snapshot, binding.path)
    if (!value.found && binding.installationId && !readDotPath(previous, binding.path).found) continue
    if (!value.found) throw new ApplicationStateError('state.schema_required', `Bound Timeline State is missing: timeline.${binding.path}`)
    validateStateValue(value.value, binding.schema, `timeline.${binding.path}`)
    validatedPaths.add(binding.path)
  }

  // Validate dynamically created runtime entities under registered entityType collectionPaths.
  if (runtimeContext.stateEntityTypes.length > 0) {
    const schemasByType = new Map<string, Map<string, JsonObject>>()
    const registerComponentSchema = (typeId: string, componentKey: string, schema: JsonObject) => {
      let map = schemasByType.get(typeId)
      if (!map) {
        map = new Map<string, JsonObject>()
        schemasByType.set(typeId, map)
      }
      if (!map.has(componentKey)) map.set(componentKey, schema)
    }
    for (const source of runtimeContext.stateContributionSources ?? []) {
      for (const template of source.declaration.templates ?? []) {
        if (!template.componentKey) continue
        const targets = template.targetEntityTypeIds?.length
          ? template.targetEntityTypeIds
          : runtimeContext.stateEntityTypes.map(type => type.id)
        for (const typeId of targets) {
          registerComponentSchema(typeId, template.componentKey, template.schema)
        }
      }
    }
    for (const component of runtimeContext.stateComponents ?? []) {
      for (const entityType of runtimeContext.stateEntityTypes) {
        const prefix = `${entityType.collectionPath}.`
        if (component.path.startsWith(prefix)) {
          const rest = component.path.slice(prefix.length)
          if (/^[^.]+\.components\.[^.]+$/.test(rest)) {
            registerComponentSchema(entityType.id, component.componentKey, component.schema)
          }
        }
      }
    }
    for (const entityType of runtimeContext.stateEntityTypes) {
      const componentSchemas = schemasByType.get(entityType.id)
      if (!componentSchemas || componentSchemas.size === 0) continue
      const collection = readDotPath(snapshot, entityType.collectionPath)
      if (!collection.found || !isJsonObject(collection.value)) continue
      for (const [entityId, entity] of Object.entries(collection.value)) {
        if (!isJsonObject(entity) || !isJsonObject(entity.components)) continue
        for (const [componentKey, componentValue] of Object.entries(entity.components)) {
          const schema = componentSchemas.get(componentKey)
          if (!schema) continue
          const componentPath = `${entityType.collectionPath}.${entityId}.components.${componentKey}`
          if (validatedPaths.has(componentPath)) continue
          validateStateValue(componentValue, schema, `timeline.${componentPath}`)
          validatedPaths.add(componentPath)
        }
      }
    }
  }
}

async function validateGlobalSnapshotAgainstDefinitions(
  documents: DocumentTransaction,
  previous: JsonObject,
  snapshot: JsonObject,
  initializedDefinitionId?: string,
): Promise<void> {
  const definitions = await listDocuments<StateDefinitionContent>(documents, applicationDocumentTypes.stateDefinition)
  for (const definition of definitions) {
    if (definition.content.kind !== 'global') continue
    const value = readDotPath(snapshot, definition.content.path.replace(/^global\./, ''))
    const previousValue = readDotPath(previous, definition.content.path.replace(/^global\./, ''))
    // A definition may initialize its own read-only default; all other protections still apply.
    if (definition.content.readOnly && definition.id !== initializedDefinitionId && JSON.stringify(value) !== JSON.stringify(previousValue)) {
      throw new ApplicationStateError('state.read_only', `Read-only State value cannot be changed: ${definition.content.path}`)
    }
    if (value.found) validateStateValue(value.value, definition.content.schema, definition.content.path)
  }
}

function readDotPath(root: JsonObject, path: string): { found: true; value: JsonValue } | { found: false } {
  let current: JsonValue = root
  for (const segment of path.split('.')) {
    if (typeof current !== 'object' || current === null || Array.isArray(current) || !Object.hasOwn(current, segment)) return { found: false }
    current = current[segment]!
  }
  return { found: true, value: current }
}

function setDotPath(root: JsonObject, path: string, value: JsonValue): void {
  const segments = path.split('.')
  let current = root
  for (const segment of segments.slice(0, -1)) {
    const existing = Object.hasOwn(current, segment) ? current[segment] : undefined
    if (existing === undefined) {
      const child: JsonObject = {}
      setOwnProperty(current, segment, child)
      current = child
      continue
    }
    if (!isJsonObject(existing)) {
      throw new ApplicationStateError('state.path_parent_invalid', `State Definition path conflicts with an existing value: ${path}`)
    }
    current = existing
  }
  setOwnProperty(current, segments.at(-1)!, value)
}

function parsePointer(path: string): string[] {
  if (path === '') return []
  if (!path.startsWith('/')) {
    throw new ApplicationStateError('state.path_invalid', `State path must be an RFC 6901 JSON Pointer: ${path}`)
  }
  return path.slice(1).split('/').map(segment => {
    if (/~(?:[^01]|$)/.test(segment)) {
      throw new ApplicationStateError('state.path_invalid', `State path contains an invalid escape: ${path}`)
    }
    return segment.replace(/~1/g, '/').replace(/~0/g, '~')
  })
}

function resolveParent(
  root: JsonObject,
  path: string,
  createMissingParents = false,
): { parent: JsonObject | JsonValue[]; key: string } {
  const segments = parsePointer(path)
  if (segments.length === 0) throw new ApplicationStateError('state.path_invalid', 'State path must select a child')
  const parentSegments = segments.slice(0, -1)
  const finalKey = segments.at(-1)!
  let current: JsonValue = root
  for (let index = 0; index < parentSegments.length; index += 1) {
    const segment = parentSegments[index]!
    if (createMissingParents && isJsonObject(current)) {
      if (!Object.hasOwn(current, segment) || current[segment] === undefined || current[segment] === null) {
        const shouldCreateArray = index === parentSegments.length - 1 && finalKey === '-'
        const child: JsonObject | JsonValue[] = shouldCreateArray ? [] : {}
        setOwnProperty(current, segment, child)
        current = child
        continue
      }
    }
    current = readChild(current, segment, path)
  }
  if (!isJsonObject(current) && !Array.isArray(current)) {
    throw new ApplicationStateError('state.path_parent_invalid', `State path parent is not a container: ${path}`)
  }
  return { parent: current, key: finalKey }
}

function readPointer(root: JsonObject, path: string): JsonValue {
  let current: JsonValue = root
  for (const segment of parsePointer(path)) current = readChild(current, segment, path)
  return current
}

function readChild(parent: JsonValue, key: string, path: string): JsonValue {
  if (Array.isArray(parent)) {
    const index = readArrayIndex(key, parent.length, path)
    return parent[index]!
  }
  if (!isJsonObject(parent) || !Object.hasOwn(parent, key)) {
    throw new ApplicationStateError('state.path_not_found', `State path does not exist: ${path}`)
  }
  return parent[key]!
}

function setChild(parent: JsonObject | JsonValue[], key: string, value: JsonValue, path: string): void {
  if (Array.isArray(parent)) {
    if (key === '-') {
      parent.push(value)
      return
    }
    const index = readArrayIndex(key, parent.length, path)
    parent[index] = value
    return
  }
  if (key === '-') {
    throw new ApplicationStateError('state.array_index_invalid', `Cannot append (/-) to non-array container: ${path}`)
  }
  setOwnProperty(parent, key, value)
}

function removeChild(parent: JsonObject | JsonValue[], key: string, path: string): void {
  if (Array.isArray(parent)) {
    const index = readArrayIndex(key, parent.length, path)
    parent.splice(index, 1)
    return
  }
  if (!Object.hasOwn(parent, key)) throw new ApplicationStateError('state.path_not_found', `State path does not exist: ${path}`)
  delete parent[key]
}

function setOwnProperty(parent: JsonObject, key: string, value: JsonValue): void {
  Object.defineProperty(parent, key, {
    configurable: true,
    enumerable: true,
    writable: true,
    value,
  })
}

function readArrayIndex(value: string, length: number, path: string): number {
  if (value === '-' || !/^(0|[1-9]\d*)$/.test(value)) {
    throw new ApplicationStateError('state.array_index_invalid', `State array index is invalid: ${path}`)
  }
  const index = Number(value)
  if (index >= length) {
    throw new ApplicationStateError('state.path_not_found', `State array index does not exist: ${path}`)
  }
  return index
}

function isJsonObject(value: JsonValue): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}
