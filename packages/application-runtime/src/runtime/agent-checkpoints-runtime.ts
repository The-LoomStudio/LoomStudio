import { isDeepStrictEqual } from 'node:util'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import type {
  AgentRunCheckpointGroup,
  AgentRunCheckpointRecord,
  CheckpointEntityKind,
  CheckpointOperation,
  PromptResource,
  PromptResourceMutation,
  PromptResourceTreeNode,
} from '../data/index.js'
import type { PromptResourceContent, PromptResourceNode, RuntimeRequestContext } from '../types.js'
import { fromStoredResource, toStoredNodeDraft, toStoredResourceInput } from '../prompt/prompt-resource-mapper.js'
import { promptResourceWriteContext } from './context.js'

type AgentCheckpointsRuntimeContext = Pick<ApplicationRuntimeContext,
  | 'agentCheckpoints'
  | 'promptResources'
  | 'now'
>

export type ListAgentRunCheckpointsInput = {
  sessionId: string
  limit?: number
}

export type ListAgentRunCheckpointsResult = {
  runs: AgentRunCheckpointGroup[]
}

export type AgentCheckpointPreviewItem = {
  id: string
  entityKind: CheckpointEntityKind
  entityId: string
  entityName: string
  operation: CheckpointOperation
  existsNow: boolean
  userModifiedSince: boolean
  currentUpdatedAt: string | null
  afterUpdatedAt: string | null
  summary: string
}

export type PreviewAgentRunCheckpointRestoreInput = {
  runId: string
}

export type PreviewAgentRunCheckpointRestoreResult = {
  runId: string
  hasUserEditsSince: boolean
  items: AgentCheckpointPreviewItem[]
}

export type RestoreAgentRunCheckpointInput = {
  runId: string
  forceOverwriteUserEdits?: boolean
}

export type RestoreAgentRunCheckpointResult =
  | {
    restored: false
    requiresConfirmation: true
    runId: string
    modifiedEntities: Array<{
      entityKind: CheckpointEntityKind
      entityId: string
      entityName: string
    }>
  }
  | {
    restored: true
    requiresConfirmation: false
    runId: string
    restoredCount: number
    restoredEntities: Array<{
      entityKind: CheckpointEntityKind
      entityId: string
      entityName: string
      action: 'restored' | 'recreated' | 'deleted'
    }>
  }

type FlatNode<T> = {
  node: T
  parentId: string | null
  orderIndex: number
}

function flattenPromptNodes(
  root: PromptResourceNode,
  parentId: string | null = null,
  orderIndex = 0,
  out = new Map<string, FlatNode<PromptResourceNode>>(),
): Map<string, FlatNode<PromptResourceNode>> {
  out.set(root.id, { node: root, parentId, orderIndex })
  ;(root.children ?? []).forEach((child, idx) => flattenPromptNodes(child, root.id, idx, out))
  return out
}

function flattenStoredNodes(
  root: PromptResourceTreeNode,
  parentId: string | null = null,
  orderIndex = 0,
  out = new Map<string, FlatNode<PromptResourceTreeNode>>(),
): Map<string, FlatNode<PromptResourceTreeNode>> {
  out.set(root.id, { node: root, parentId, orderIndex })
  ;(root.children ?? []).forEach((child, idx) => flattenStoredNodes(child, root.id, idx, out))
  return out
}

function summarizePromptResourceDiff(
  before: PromptResourceContent | null,
  current: PromptResource | null,
  operation: CheckpointOperation,
): string {
  if (operation === 'create') {
    return current ? '将删除本次 Agent 新建的资源' : '本次新建的资源已不存在'
  }
  if (!before) return '无前置快照'
  if (!current) return '资源当前已删除，还原后将重新创建'
  const beforeFlat = flattenPromptNodes(before.rootNode)
  const currentMapped = fromStoredResource(current)
  const currentFlat = flattenPromptNodes(currentMapped.rootNode)
  let added = 0
  let removed = 0
  let modified = 0
  for (const [id, entry] of currentFlat) {
    const prev = beforeFlat.get(id)
    if (!prev) {
      added += 1
    } else if (
      prev.node.label !== entry.node.label
      || prev.node.body !== entry.node.body
      || prev.node.enabled !== entry.node.enabled
      || prev.node.meta !== entry.node.meta
      || !isDeepStrictEqual(prev.node.capabilities, entry.node.capabilities)
    ) {
      modified += 1
    }
  }
  for (const id of beforeFlat.keys()) {
    if (!currentFlat.has(id)) removed += 1
  }
  const parts: string[] = []
  if (modified > 0) parts.push(`修改 ${modified} 个节点`)
  if (added > 0) parts.push(`新增 ${added} 个节点`)
  if (removed > 0) parts.push(`删除 ${removed} 个节点`)
  if (parts.length === 0) parts.push('元数据或顺序有变更')
  return parts.join('，')
}

function buildRestoreMutations(
  current: PromptResource,
  before: PromptResourceContent,
): PromptResourceMutation[] {
  const mutations: PromptResourceMutation[] = []
  const currentFlat = flattenStoredNodes(current.rootNode)
  const beforeFlat = flattenPromptNodes(before.rootNode)

  // 1. Delete top-most nodes present in current that did not exist before
  const toDelete = new Set<string>()
  for (const [id, entry] of currentFlat) {
    if (id === current.rootNodeId) continue
    if (!beforeFlat.has(id)) {
      let ancestorId = entry.parentId
      let ancestorAlreadyDeleted = false
      while (ancestorId) {
        if (!beforeFlat.has(ancestorId)) {
          ancestorAlreadyDeleted = true
          break
        }
        ancestorId = currentFlat.get(ancestorId)?.parentId ?? null
      }
      if (!ancestorAlreadyDeleted) {
        toDelete.add(id)
      }
    }
  }
  for (const nodeId of toDelete) {
    mutations.push({ kind: 'node.delete', nodeId })
  }

  // 2. Create missing nodes in top-down DFS order
  const appendMissing = (node: PromptResourceNode, parentId: string | null, orderIndex: number) => {
    if (!currentFlat.has(node.id) && parentId) {
      const { children: _children, ...leaf } = node
      const draft = toStoredNodeDraft(leaf)
      mutations.push({
        kind: 'node.create',
        parentId,
        node: { ...draft, orderIndex },
      })
    }
    ;(node.children ?? []).forEach((child, idx) => appendMissing(child, node.id, idx))
  }
  appendMissing(before.rootNode, null, 0)

  // 3. Update existing nodes whose fields differ
  const currentMappedFlat = flattenPromptNodes(fromStoredResource(current).rootNode)
  for (const [id, beforeEntry] of beforeFlat) {
    const curEntry = currentMappedFlat.get(id)
    if (!curEntry) continue
    const { children: _bc, ...bLeaf } = beforeEntry.node
    const { children: _cc, ...cLeaf } = curEntry.node
    if (!isDeepStrictEqual(bLeaf, cLeaf)) {
      const draft = toStoredNodeDraft(bLeaf)
      mutations.push({
        kind: 'node.update',
        nodeId: id,
        patch: {
          label: draft.label,
          category: draft.category,
          meta: draft.meta,
          enabled: draft.enabled,
          body: draft.body,
          capabilities: draft.capabilities,
          extra: draft.extra,
        },
      })
    }
  }

  // 4. Restore parent/order for non-root nodes that existed in both
  for (const [id, beforeEntry] of beforeFlat) {
    if (!beforeEntry.parentId) continue
    const curEntry = currentFlat.get(id)
    if (!curEntry) continue
    if (curEntry.parentId !== beforeEntry.parentId || curEntry.orderIndex !== beforeEntry.orderIndex) {
      mutations.push({
        kind: 'node.move',
        nodeId: id,
        parentId: beforeEntry.parentId,
        orderIndex: beforeEntry.orderIndex,
      })
    }
  }

  // 5. Restore resource-level metadata if changed
  const desiredStored = toStoredResourceInput({ content: before })
  if (!isDeepStrictEqual(current.metadata, desiredStored.metadata)) {
    mutations.push({
      kind: 'resource.update',
      patch: { metadata: desiredStored.metadata },
    })
  }

  return mutations
}

async function buildPreview(
  ctx: AgentCheckpointsRuntimeContext,
  records: AgentRunCheckpointRecord[],
): Promise<AgentCheckpointPreviewItem[]> {
  const items: AgentCheckpointPreviewItem[] = []
  for (const record of records) {
    if (record.entityKind === 'preset' || record.entityKind === 'lore') {
      const current = await ctx.promptResources.getResource(record.entityId)
      const before = record.beforeSnapshotJson
        ? JSON.parse(record.beforeSnapshotJson) as PromptResourceContent
        : null
      const userModifiedSince = Boolean(
        current
        && !current.tombstoned
        && record.afterUpdatedAt
        && current.updatedAt !== record.afterUpdatedAt,
      )
      items.push({
        id: record.id,
        entityKind: record.entityKind,
        entityId: record.entityId,
        entityName: record.entityName,
        operation: record.operation,
        existsNow: Boolean(current && !current.tombstoned),
        userModifiedSince,
        currentUpdatedAt: current && !current.tombstoned ? current.updatedAt : null,
        afterUpdatedAt: record.afterUpdatedAt,
        summary: summarizePromptResourceDiff(before, current && !current.tombstoned ? current : null, record.operation),
      })
    }
  }
  return items
}

export function createAgentCheckpointsRuntimeMethods(ctx: AgentCheckpointsRuntimeContext) {
  return {
    listAgentRunCheckpoints: async (input: ListAgentRunCheckpointsInput): Promise<ListAgentRunCheckpointsResult> => ({
      runs: await ctx.agentCheckpoints.listBySession(input),
    }),

    previewAgentRunCheckpointRestore: async (
      input: PreviewAgentRunCheckpointRestoreInput,
    ): Promise<PreviewAgentRunCheckpointRestoreResult> => {
      const records = await ctx.agentCheckpoints.listByRun(input.runId)
      if (records.length === 0) {
        throw new Error(`No checkpoints found for Agent run: ${input.runId}`)
      }
      const items = await buildPreview(ctx, records)
      return {
        runId: input.runId,
        hasUserEditsSince: items.some(item => item.userModifiedSince),
        items,
      }
    },

    restoreAgentRunCheckpoint: async (
      input: RestoreAgentRunCheckpointInput,
      requestContext?: RuntimeRequestContext,
    ): Promise<RestoreAgentRunCheckpointResult> => {
      const records = await ctx.agentCheckpoints.listByRun(input.runId)
      if (records.length === 0) {
        throw new Error(`No checkpoints found for Agent run: ${input.runId}`)
      }
      const preview = await buildPreview(ctx, records)
      const modified = preview.filter(item => item.userModifiedSince)
      if (modified.length > 0 && !input.forceOverwriteUserEdits) {
        return {
          restored: false,
          requiresConfirmation: true,
          runId: input.runId,
          modifiedEntities: modified.map(item => ({
            entityKind: item.entityKind,
            entityId: item.entityId,
            entityName: item.entityName,
          })),
        }
      }

      const restoredEntities: Array<{
        entityKind: CheckpointEntityKind
        entityId: string
        entityName: string
        action: 'restored' | 'recreated' | 'deleted'
      }> = []

      for (const record of records) {
        if (record.entityKind !== 'preset' && record.entityKind !== 'lore') continue

        const current = await ctx.promptResources.getResource(record.entityId)
        if (record.operation === 'create') {
          if (current && !current.tombstoned) {
            await ctx.promptResources.deleteResource({
              ...promptResourceWriteContext(requestContext),
              reason: 'application.agentCheckpoint.restoreDelete',
              resourceId: current.id,
              expectedVersion: current.version,
            })
            restoredEntities.push({
              entityKind: record.entityKind,
              entityId: record.entityId,
              entityName: record.entityName,
              action: 'deleted',
            })
          }
          continue
        }

        if (!record.beforeSnapshotJson) continue
        const before = JSON.parse(record.beforeSnapshotJson) as PromptResourceContent
        if (current && !current.tombstoned) {
          const mutations = buildRestoreMutations(current, before)
          if (mutations.length > 0) {
            await ctx.promptResources.mutateResource({
              ...promptResourceWriteContext(requestContext),
              reason: 'application.agentCheckpoint.restore',
              resourceId: current.id,
              expectedVersion: current.version,
              mutations,
            })
          }
          restoredEntities.push({
            entityKind: record.entityKind,
            entityId: record.entityId,
            entityName: record.entityName,
            action: 'restored',
          })
        } else {
          const created = await ctx.promptResources.createResource({
            ...promptResourceWriteContext(requestContext),
            reason: 'application.agentCheckpoint.recreate',
            ...toStoredResourceInput({ content: { ...before, updatedAt: ctx.now() } }),
          })
          restoredEntities.push({
            entityKind: record.entityKind,
            entityId: created.resource.id,
            entityName: record.entityName,
            action: 'recreated',
          })
        }
      }

      return {
        restored: true,
        requiresConfirmation: false,
        runId: input.runId,
        restoredCount: restoredEntities.length,
        restoredEntities,
      }
    },
  }
}
