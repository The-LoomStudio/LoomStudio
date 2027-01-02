import type { DataCommitOperation, DataCommitOperationScope, SqliteDataTransaction } from '@loom-studio/kernel/data-engine'
import { isRecord, stripPromptAuthorDepth, type JsonObject } from '@loom-studio/shared'
import type { DatabaseSync } from 'node:sqlite'
import {
  PromptResourceStoreError,
  type CreatePromptResourceInput,
  type DeletePromptResourceInput,
  type MutatePromptResourceInput,
  type PromptResource,
  type PromptResourceWriteContext,
  type RestorePromptResourceInput,
} from './types.js'
import {
  applyNodePatch,
  assertContainer,
  cloneNodeMap,
  collectSubtree,
  flattenTree,
  isDescendant,
  nextSiblingOrder,
  nodeDepth,
  nodeFromDraft,
  nodeFromRow,
  parseJson,
  parseObject,
  readResourceKind,
  requireNode,
  sameJson,
  sameNodeValue,
  stringifyJson,
  toTree,
  validateCategory,
  validateId,
  validateJsonObject,
  validateJsonValue,
  validateNodeDraft,
  validateOrderIndex,
  validateResourceKind,
  validateTree,
  type NodeRow,
  type ResourceRow,
  type StoredNode,
} from './tree.js'

export function applyCreateResource(
  database: DatabaseSync,
  tx: SqliteDataTransaction,
  input: Omit<CreatePromptResourceInput, keyof PromptResourceWriteContext>,
  nextId: (prefix: string) => string,
  now: () => string,
): PromptResource {
  validateId(input.id, 'resourceId', true)
  validateResourceKind(input.resourceKind)
  if (input.label !== undefined && typeof input.label !== 'string') throw new PromptResourceStoreError('prompt_resource.label_invalid', 'Prompt resource label must be a string')
  if (input.metadata !== undefined) validateJsonObject(input.metadata, 'metadata')
  const resourceId = input.id ?? nextId('prompt-resource')
  if (readResourceRow(database, resourceId)) throw new PromptResourceStoreError('prompt_resource.conflict', `Prompt resource already exists: ${resourceId}`)
  const timestamp = now()
  const flat = flattenTree(input.rootNode, resourceId, timestamp)
  normalizeAuthorNodeDepths(input.resourceKind, flat)
  validateTree(resourceId, flat, input.rootNode.id)
  const root = flat.get(input.rootNode.id)
  if (!root || root.kind !== 'module') throw new PromptResourceStoreError('prompt_resource.root_invalid', 'Prompt resource root must be a module')
  const resource: PromptResource = {
    id: resourceId,
    resourceKind: input.resourceKind,
    rootNodeId: root.id,
    label: input.label?.trim() || root.label,
    version: 1,
    metadata: input.metadata ?? {},
    rootNode: toTree(root, flat),
    createdAt: timestamp,
    updatedAt: timestamp,
  }
  database.prepare(`
    INSERT INTO prompt_resources (
      id, resource_kind, root_node_id, label, version, metadata_json,
      created_at, updated_at, tombstoned, deleted_at, deleted_by_json, delete_reason
    ) VALUES (?, ?, ?, ?, 1, ?, ?, ?, 0, NULL, NULL, NULL)
  `).run(resource.id, resource.resourceKind, resource.rootNodeId, resource.label, stringifyJson(resource.metadata, 'metadata'), timestamp, timestamp)
  for (const node of flat.values()) insertNode(database, node)
  tx.recordOperations([operation('create', resource.id, 'prompt-resource', undefined, resource.version, resourceAttributionScope(resource.id, resource.version, resource.metadata))])
  return resource
}

export function applyMutateResource(
  database: DatabaseSync,
  tx: SqliteDataTransaction,
  input: Omit<MutatePromptResourceInput, keyof PromptResourceWriteContext>,
  now: () => string,
): PromptResource {
  const row = requireResourceRow(database, input.resourceId)
  if (row.tombstoned) throw new PromptResourceStoreError('prompt_resource.deleted', `Prompt resource is deleted: ${input.resourceId}`)
  if (input.mutations.length === 0) throw new PromptResourceStoreError('prompt_resource.mutations_empty', 'Prompt resource mutation requires at least one operation')

  const before = readNodeMap(database, row.id)
  let after = cloneNodeMap(before)
  const touched = new Set<string>()
  const header = { rootNodeId: row.root_node_id, label: row.label, metadata: parseObject(row.metadata_json, 'metadata') }
  const originalHeader = { ...header }

  for (const mutation of input.mutations) {
    if (mutation.kind === 'tree.replace') {
      after = flattenTree(mutation.rootNode, row.id, now())
      header.rootNodeId = mutation.rootNode.id
      if (mutation.rootNode.kind !== 'module') throw new PromptResourceStoreError('prompt_resource.root_invalid', 'Prompt resource root must be a module')
      continue
    }
    if (mutation.kind === 'resource.update') {
      if (mutation.patch.label !== undefined) {
        if (typeof mutation.patch.label !== 'string') throw new PromptResourceStoreError('prompt_resource.label_invalid', 'Prompt resource label must be a string')
        const label = mutation.patch.label.trim()
        if (!label) throw new PromptResourceStoreError('prompt_resource.label_invalid', 'Prompt resource label must not be empty')
        header.label = label
      }
      if (mutation.patch.metadata !== undefined) {
        validateJsonObject(mutation.patch.metadata, 'metadata')
        header.metadata = mutation.patch.metadata
      }
      continue
    }
    const targetId = mutation.kind === 'node.create' ? mutation.node.id : mutation.nodeId
    if (touched.has(targetId)) throw new PromptResourceStoreError('prompt_resource.mutation_duplicate', `Node is addressed more than once: ${targetId}`)
    touched.add(targetId)
    if (mutation.kind === 'node.create') {
      if ('children' in mutation.node) throw new PromptResourceStoreError('prompt_resource.node_shape_invalid', 'Node create cannot include nested children')
      validateNodeDraft(mutation.node)
      if (after.has(mutation.node.id)) throw new PromptResourceStoreError('prompt_resource.node_conflict', `Prompt resource node already exists: ${mutation.node.id}`)
      const parent = requireNode(after, mutation.parentId)
      assertContainer(parent)
      const timestamp = now()
      after.set(mutation.node.id, nodeFromDraft(mutation.node, row.id, mutation.parentId, mutation.node.orderIndex ?? nextSiblingOrder(after, mutation.parentId), timestamp))
    } else if (mutation.kind === 'node.update') {
      const node = requireNode(after, mutation.nodeId)
      const patch = mutation.patch
      if (patch.label !== undefined && (typeof patch.label !== 'string' || !patch.label.trim())) throw new PromptResourceStoreError('prompt_resource.label_invalid', 'Prompt resource node label must be a non-empty string')
      validateCategory(patch.category)
      if (patch.extra !== undefined && patch.extra !== null) validateJsonObject(patch.extra, 'extra')
      if (patch.capabilities !== undefined && patch.capabilities !== null) validateJsonValue(patch.capabilities, 'capabilities')
      const candidate = applyNodePatch(node, patch)
      if (!sameNodeValue(node, candidate)) after.set(node.id, { ...candidate, updatedAt: now() })
    } else if (mutation.kind === 'node.move') {
      const node = requireNode(after, mutation.nodeId)
      if (!node.parentId) throw new PromptResourceStoreError('prompt_resource.root_move_invalid', 'Prompt resource root cannot move')
      const parent = requireNode(after, mutation.parentId)
      assertContainer(parent)
      if (isDescendant(after, mutation.nodeId, mutation.parentId)) throw new PromptResourceStoreError('prompt_resource.cycle', `Prompt resource move would create a cycle: ${mutation.nodeId}`)
      validateOrderIndex(mutation.orderIndex)
      const candidate = { ...node, parentId: mutation.parentId, orderIndex: mutation.orderIndex, updatedAt: node.updatedAt }
      if (!sameNodeValue(node, candidate)) after.set(node.id, { ...candidate, updatedAt: now() })
    } else {
      const node = requireNode(after, mutation.nodeId)
      if (!node.parentId) throw new PromptResourceStoreError('prompt_resource.root_delete_invalid', 'Prompt resource root cannot be deleted')
      const removed = collectSubtree(after, node.id)
      for (const id of removed) after.delete(id)
    }
  }

  normalizeAuthorNodeDepths(row.resource_kind, after)
  validateTree(row.id, after, header.rootNodeId)
  const headerChanged = header.rootNodeId !== originalHeader.rootNodeId || header.label !== originalHeader.label || !sameJson(header.metadata, originalHeader.metadata)
  const changedIds = new Set<string>()
  for (const id of new Set([...before.keys(), ...after.keys()])) {
    if (!sameJson(before.get(id), after.get(id))) changedIds.add(id)
  }
  if (changedIds.size === 0 && !headerChanged) throw new PromptResourceStoreError('prompt_resource.noop', 'Prompt resource mutation does not change anything')
  // Retained children may still reference deleted parents until their updates below.
  // SQLite checks the final graph at commit; root uniqueness remains immediate.
  database.exec('PRAGMA defer_foreign_keys = ON')
  const timestamp = now()
  const version = row.version + 1
  database.prepare('UPDATE prompt_resources SET root_node_id = ?, label = ?, metadata_json = ?, version = ?, updated_at = ? WHERE id = ?')
    .run(header.rootNodeId, header.label, stringifyJson(header.metadata, 'metadata'), version, timestamp, row.id)

  for (const id of [...changedIds].filter(id => before.has(id) && !after.has(id)).sort((left, right) => nodeDepth(before, right) - nodeDepth(before, left))) {
    const previous = before.get(id)
    const current = after.get(id)
    if (previous && !current) deleteNode(database, id)
  }
  for (const id of [...changedIds].filter(id => after.has(id)).sort((left, right) => nodeDepth(after, left) - nodeDepth(after, right))) {
    const previous = before.get(id)
    const current = after.get(id)
    if (!current) continue
    if (!previous) insertNode(database, current)
    else updateNode(database, current)
  }
  const resource = readResource(database, row.id, true)
  if (!resource) throw new PromptResourceStoreError('prompt_resource.not_found', `Prompt resource not found: ${row.id}`)
  tx.recordOperations([operation('update', row.id, 'prompt-resource', row.version, version, resourceAttributionScope(row.id, version, resource.metadata))])
  return resource
}

export function applyDeleteResource(
  database: DatabaseSync,
  tx: SqliteDataTransaction,
  input: Omit<DeletePromptResourceInput, keyof PromptResourceWriteContext>,
  now: () => string,
): PromptResource {
  const row = requireResourceRow(database, input.resourceId)
  if (row.tombstoned) throw new PromptResourceStoreError('prompt_resource.deleted', `Prompt resource is already deleted: ${input.resourceId}`)
  const timestamp = input.deletedAt ?? now()
  const version = row.version + 1
  if (row.resource_kind === 'preset' && !input.preserveMounts) {
    recordDeletedMountOperations(database, tx, 'source_kind = ? AND source_id = ?', 'preset', input.resourceId)
    database.prepare('DELETE FROM global_lore_mounts WHERE source_kind = ? AND source_id = ?').run('preset', input.resourceId)
    recordDeletedPresetToolMountOperations(database, tx, input.resourceId)
    database.prepare('DELETE FROM preset_tool_mounts WHERE preset_resource_id = ?').run(input.resourceId)
  }
  database.prepare(`
    UPDATE prompt_resources
    SET version = ?, updated_at = ?, tombstoned = 1, deleted_at = ?, deleted_by_json = ?, delete_reason = ?
    WHERE id = ?
  `).run(version, timestamp, timestamp, stringifyJson(tx.actor, 'deletedBy'), tx.reason ?? null, input.resourceId)
  const resource = readResource(database, input.resourceId, true)
  if (!resource) throw new PromptResourceStoreError('prompt_resource.not_found', `Prompt resource not found: ${input.resourceId}`)
  const resourceMetadata = parseObject(row.metadata_json, 'metadata')
  tx.recordOperations([operation('delete', input.resourceId, 'prompt-resource', row.version, version, resourceAttributionScope(input.resourceId, version, resourceMetadata))])
  return resource
}

export function applyRestoreResource(
  database: DatabaseSync,
  tx: SqliteDataTransaction,
  input: Omit<RestorePromptResourceInput, keyof PromptResourceWriteContext>,
  now: () => string,
): PromptResource {
  const row = requireResourceRow(database, input.resourceId)
  if (!row.tombstoned) throw new PromptResourceStoreError('prompt_resource.active', `Prompt resource is already active: ${input.resourceId}`)
  const timestamp = now()
  const version = row.version + 1
  database.prepare(`
    UPDATE prompt_resources
    SET version = ?, updated_at = ?, tombstoned = 0, deleted_at = NULL, deleted_by_json = NULL, delete_reason = NULL
    WHERE id = ?
  `).run(version, timestamp, input.resourceId)
  const resource = readResource(database, input.resourceId, false)
  if (!resource) throw new PromptResourceStoreError('prompt_resource.not_found', `Prompt resource not found: ${input.resourceId}`)
  const resourceMetadata = parseObject(row.metadata_json, 'metadata')
  tx.recordOperations([operation('restore', input.resourceId, 'prompt-resource', row.version, version, resourceAttributionScope(input.resourceId, version, resourceMetadata))])
  return resource
}

export function readResource(database: DatabaseSync, id: string, includeTombstone: boolean): PromptResource | null {
  validateId(id, 'resourceId')
  const row = readResourceRow(database, id)
  if (!row || (row.tombstoned && !includeTombstone)) return null
  const nodes = readNodeMap(database, id)
  return buildPromptResourceFromRow(row, nodes)
}

export function readResourcesByIds(
  database: DatabaseSync,
  ids: readonly string[],
  includeTombstone: boolean,
): PromptResource[] {
  if (ids.length === 0) return []
  for (const id of ids) validateId(id, 'resourceId')
  const placeholders = ids.map(() => '?').join(', ')
  const resourceRows = database.prepare(`SELECT * FROM prompt_resources WHERE id IN (${placeholders})`)
    .all(...ids) as unknown as ResourceRow[]
  const rowById = new Map<string, ResourceRow>()
  const activeIds: string[] = []
  for (const row of resourceRows) {
    if (row.tombstoned && !includeTombstone) continue
    rowById.set(row.id, row)
    activeIds.push(row.id)
  }
  if (activeIds.length === 0) return []
  const nodePlaceholders = activeIds.map(() => '?').join(', ')
  const nodeRows = database.prepare(
    `SELECT * FROM prompt_resource_nodes WHERE resource_id IN (${nodePlaceholders}) ORDER BY resource_id ASC, parent_id ASC, order_index ASC, id ASC`,
  ).all(...activeIds) as unknown as NodeRow[]
  const nodesByResource = new Map<string, Map<string, StoredNode>>()
  for (const nodeRow of nodeRows) {
    let map = nodesByResource.get(nodeRow.resource_id)
    if (!map) {
      map = new Map<string, StoredNode>()
      nodesByResource.set(nodeRow.resource_id, map)
    }
    const stored = nodeFromRow(nodeRow)
    map.set(stored.id, stored)
  }
  const results: PromptResource[] = []
  for (const id of ids) {
    const row = rowById.get(id)
    if (!row) continue
    results.push(buildPromptResourceFromRow(row, nodesByResource.get(id) ?? new Map()))
  }
  return results
}

function buildPromptResourceFromRow(row: ResourceRow, nodes: Map<string, StoredNode>): PromptResource {
  const root = nodes.get(row.root_node_id)
  if (!root) throw new PromptResourceStoreError('prompt_resource.root_missing', `Prompt resource root is missing: ${row.id}`)
  return {
    id: row.id,
    resourceKind: readResourceKind(row.resource_kind),
    rootNodeId: row.root_node_id,
    label: row.label,
    version: row.version,
    metadata: parseObject(row.metadata_json, 'metadata'),
    rootNode: toTree(root, nodes),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
    ...(row.tombstoned ? {
      tombstoned: true,
      deletedAt: row.deleted_at ?? undefined,
      deletedBy: row.deleted_by_json ? (parseJson(row.deleted_by_json, 'deletedBy') as never) : undefined,
      deleteReason: row.delete_reason ?? undefined,
    } : {}),
  }
}

function readResourceRow(database: DatabaseSync, id: string): ResourceRow | undefined {
  return database.prepare('SELECT * FROM prompt_resources WHERE id = ?').get(id) as ResourceRow | undefined
}

export function requireResourceRow(database: DatabaseSync, id: string): ResourceRow {
  const row = readResourceRow(database, id)
  if (!row) throw new PromptResourceStoreError('prompt_resource.not_found', `Prompt resource not found: ${id}`)
  return row
}

function normalizeAuthorNodeDepths(resourceKind: string, nodes: Map<string, StoredNode>): void {
  if (resourceKind !== 'preset' && resourceKind !== 'lore') return
  for (const [id, node] of nodes) {
    const capabilities = stripPromptAuthorDepth(node.capabilities)
    if (capabilities !== node.capabilities) nodes.set(id, { ...node, capabilities })
  }
}

function readNodeMap(database: DatabaseSync, resourceId: string): Map<string, StoredNode> {
  const rows = database.prepare('SELECT * FROM prompt_resource_nodes WHERE resource_id = ? ORDER BY parent_id ASC, order_index ASC, id ASC').all(resourceId) as unknown as NodeRow[]
  return new Map(rows.map(row => [row.id, nodeFromRow(row)]))
}

function insertNode(database: DatabaseSync, node: StoredNode): void {
  database.prepare(`
    INSERT INTO prompt_resource_nodes (
      id, resource_id, parent_id, order_index, kind, category, label, meta, enabled,
      body, capabilities_json, extra_json, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(
    node.id, node.resourceId, node.parentId ?? null, node.orderIndex, node.kind, node.category ?? null, node.label,
    node.meta ?? null, node.enabled === undefined ? null : (node.enabled ? 1 : 0), node.body ?? null,
    node.capabilities === undefined ? null : stringifyJson(node.capabilities, 'capabilities'), stringifyJson(node.extra ?? {}, 'extra'), node.createdAt, node.updatedAt,
  )
}

function updateNode(database: DatabaseSync, node: StoredNode): void {
  database.prepare(`
    UPDATE prompt_resource_nodes
    SET parent_id = ?, order_index = ?, kind = ?, category = ?, label = ?, meta = ?, enabled = ?,
        body = ?, capabilities_json = ?, extra_json = ?, updated_at = ?
    WHERE id = ? AND resource_id = ?
  `).run(
    node.parentId ?? null, node.orderIndex, node.kind, node.category ?? null, node.label, node.meta ?? null,
    node.enabled === undefined ? null : (node.enabled ? 1 : 0), node.body ?? null,
    node.capabilities === undefined ? null : stringifyJson(node.capabilities, 'capabilities'), stringifyJson(node.extra ?? {}, 'extra'), node.updatedAt,
    node.id, node.resourceId,
  )
}

function deleteNode(database: DatabaseSync, id: string): void {
  database.prepare('DELETE FROM prompt_resource_nodes WHERE id = ?').run(id)
}

export function operation(
  kind: DataCommitOperation['kind'],
  entityId: string,
  entityType: string,
  fromVersion?: number,
  toVersion?: number,
  scope?: DataCommitOperationScope,
): DataCommitOperation {
  return {
    kind,
    store: 'prompt-resources',
    entityType,
    entityId,
    ...(scope ? { scope } : {}),
    ...(fromVersion !== undefined ? { fromVersion } : {}),
    ...(toVersion !== undefined ? { toVersion } : {}),
  }
}

export function recordDeletedMountOperations(database: DatabaseSync, tx: SqliteDataTransaction, where: string, ...values: string[]): void {
  const rows = database.prepare(`SELECT id, source_kind, source_id FROM global_lore_mounts WHERE ${where} ORDER BY id ASC`)
    .all(...values) as Array<{ id: string; source_kind: string; source_id: string }>
  if (rows.length > 0) tx.recordOperations(rows.map(row => ({
    ...operation('delete', row.id, 'prompt-resource.mount'),
    ...(row.source_kind === 'preset' ? { scope: resourceScope(database, row.source_id) } : {}),
  })))
}

export function recordDeletedPresetToolMountOperations(database: DatabaseSync, tx: SqliteDataTransaction, presetResourceId: string): void {
  const rows = database.prepare('SELECT id FROM preset_tool_mounts WHERE preset_resource_id = ? ORDER BY id ASC').all(presetResourceId) as Array<{ id: string }>
  if (rows.length > 0) tx.recordOperations(rows.map(row => ({
    ...operation('delete', row.id, 'prompt-resource.tool-mount'), scope: resourceScope(database, presetResourceId),
  })))
}

export function resourceScope(database: DatabaseSync, resourceId: string): NonNullable<DataCommitOperation['scope']> {
  const resource = requireResourceRow(database, resourceId)
  const installationId = originInstallationId(parseObject(resource.metadata_json, 'metadata'))
  return {
    store: 'prompt-resources',
    entityType: 'prompt-resource',
    entityId: resourceId,
    version: resource.version,
    ...(installationId ? { installationId } : {}),
  }
}

function resourceAttributionScope(resourceId: string, version: number, metadata: JsonObject): DataCommitOperationScope | undefined {
  const installationId = originInstallationId(metadata)
  if (!installationId) return undefined
  return { store: 'prompt-resources', entityType: 'prompt-resource', entityId: resourceId, version, installationId }
}

const extensionInstallationPrefix = 'extension-installation:'

function originInstallationId(metadata: JsonObject): string | undefined {
  const origin = metadata.origin
  if (!isRecord(origin) || origin.kind !== 'extension-package') return undefined
  if (typeof origin.packageId !== 'string' || typeof origin.installationId !== 'string' || origin.installationId.length === 0) {
    return undefined
  }
  if (origin.installationId.startsWith(extensionInstallationPrefix)) {
    try {
      const parsed = JSON.parse(origin.installationId.slice(extensionInstallationPrefix.length)) as unknown
      if (Array.isArray(parsed) && parsed.at(-1) !== origin.packageId) return undefined
    } catch {
      return undefined
    }
  }
  return origin.installationId
}
