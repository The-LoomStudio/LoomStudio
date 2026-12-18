import { isDeepStrictEqual } from 'node:util'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import {
  PromptResourceStoreError,
  type AgentRunCheckpointGroup,
  type AgentRunCheckpointRecord,
  type CheckpointEntityKind,
  type CheckpointOperation,
  type PromptResource,
} from '../data/index.js'
import type { PromptResourceContent, PromptResourceNode, RuntimeRequestContext } from '../types.js'
import { fromStoredResource, toStoredResourceInput } from '../prompt/prompt-resource-mapper.js'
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

function flattenPromptNodes(
  root: PromptResourceNode,
  out = new Map<string, PromptResourceNode>(),
): Map<string, PromptResourceNode> {
  out.set(root.id, root)
  for (const child of root.children ?? []) flattenPromptNodes(child, out)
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
  const currentFlat = flattenPromptNodes(fromStoredResource(current).rootNode)
  let added = 0
  let removed = 0
  let modified = 0
  for (const [id, node] of currentFlat) {
    const prev = beforeFlat.get(id)
    if (!prev) {
      added += 1
    } else if (
      prev.label !== node.label
      || prev.body !== node.body
      || prev.enabled !== node.enabled
      || prev.meta !== node.meta
      || !isDeepStrictEqual(prev.capabilities, node.capabilities)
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

async function restorePromptResourceSnapshot(
  ctx: AgentCheckpointsRuntimeContext,
  resourceId: string,
  version: number,
  before: PromptResourceContent,
  requestContext?: RuntimeRequestContext,
): Promise<void> {
  const desired = toStoredResourceInput({ content: before })
  try {
    await ctx.promptResources.mutateResource({
      ...promptResourceWriteContext(requestContext),
      reason: 'application.agentCheckpoint.restore',
      resourceId,
      expectedVersion: version,
      mutations: [
        { kind: 'tree.replace', rootNode: desired.rootNode },
        { kind: 'resource.update', patch: { label: desired.label, metadata: desired.metadata } },
      ],
    })
  } catch (error) {
    if (error instanceof PromptResourceStoreError && error.code === 'prompt_resource.noop') return
    throw error
  }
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

        const current = await ctx.promptResources.getResource(record.entityId, { includeTombstone: true })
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
          await restorePromptResourceSnapshot(ctx, current.id, current.version, before, requestContext)
          restoredEntities.push({
            entityKind: record.entityKind,
            entityId: record.entityId,
            entityName: record.entityName,
            action: 'restored',
          })
        } else if (current && current.tombstoned) {
          const restored = await ctx.promptResources.restoreResource({
            ...promptResourceWriteContext(requestContext),
            reason: 'application.agentCheckpoint.restoreFromTrash',
            resourceId: current.id,
            expectedVersion: current.version,
          })
          await restorePromptResourceSnapshot(ctx, restored.resource.id, restored.resource.version, before, requestContext)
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
            id: record.entityId,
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
