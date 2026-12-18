import { isDeepStrictEqual } from 'node:util'
import type { JsonObject } from '@loom-studio/shared'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import {
  PromptResourceStoreError,
  type AgentRunCheckpointGroup,
  type AgentRunCheckpointRecord,
  type CheckpointEntityKind,
  type CheckpointOperation,
  type PromptResource,
  type PromptResourceTransaction,
} from '../data/index.js'
import type { PromptResourceContent, PromptResourceNode, RuntimeRequestContext, StateChangeEvent, StateTarget } from '../types.js'
import { fromStoredResource, toStoredResourceInput } from '../prompt/prompt-resource-mapper.js'
import { getApplicationStateSnapshot, notifyStateChange } from '../state/state.js'
import { promptResourceWriteContext } from './context.js'

type AgentCheckpointsRuntimeContext = Pick<ApplicationRuntimeContext,
  | 'agentCheckpoints'
  | 'dataEngine'
  | 'documents'
  | 'logger'
  | 'narratives'
  | 'onStateChanged'
  | 'promptResources'
  | 'states'
  | 'now'
>

type StoredStateCheckpoint = {
  target: StateTarget
  revisionId: string
  value: JsonObject
}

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
      || !isDeepStrictEqual(prev.meta, node.meta)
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

function summarizeStateDiff(before: JsonObject, current: JsonObject | null): string {
  if (!current) return '目标状态域当前不可用'
  const keys = new Set([...Object.keys(before), ...Object.keys(current)])
  let added = 0
  let removed = 0
  let modified = 0
  for (const key of keys) {
    const hasBefore = Object.prototype.hasOwnProperty.call(before, key)
    const hasCurrent = Object.prototype.hasOwnProperty.call(current, key)
    if (!hasBefore && hasCurrent) added += 1
    else if (hasBefore && !hasCurrent) removed += 1
    else if (!isDeepStrictEqual(before[key], current[key])) modified += 1
  }
  const parts: string[] = []
  if (modified > 0) parts.push(`修改 ${modified} 项顶级状态`)
  if (added > 0) parts.push(`新增 ${added} 项顶级状态`)
  if (removed > 0) parts.push(`移除 ${removed} 项顶级状态`)
  return parts.length > 0 ? parts.join('，') : '状态与执行前一致'
}

function restorePromptResourceSnapshotInTx(
  resourceTx: PromptResourceTransaction,
  resourceId: string,
  before: PromptResourceContent,
): void {
  const desired = toStoredResourceInput({ content: before })
  try {
    resourceTx.mutateResource({
      resourceId,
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
    } else if (record.entityKind === 'state' && record.beforeSnapshotJson) {
      const before = JSON.parse(record.beforeSnapshotJson) as StoredStateCheckpoint
      let currentSnapshot: Awaited<ReturnType<typeof getApplicationStateSnapshot>> | null = null
      try {
        currentSnapshot = await getApplicationStateSnapshot(ctx, before.target)
      } catch {
        currentSnapshot = null
      }
      const userModifiedSince = Boolean(
        currentSnapshot
        && record.afterUpdatedAt
        && currentSnapshot.revisionId !== record.afterUpdatedAt,
      )
      items.push({
        id: record.id,
        entityKind: record.entityKind,
        entityId: record.entityId,
        entityName: record.entityName,
        operation: record.operation,
        existsNow: Boolean(currentSnapshot),
        userModifiedSince,
        currentUpdatedAt: currentSnapshot?.revisionId ?? null,
        afterUpdatedAt: record.afterUpdatedAt,
        summary: summarizeStateDiff(before.value, currentSnapshot?.value ?? null),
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

      const currentResources = new Map<string, PromptResource | null>()
      const currentStates = new Map<string, Awaited<ReturnType<typeof getApplicationStateSnapshot>> | null>()
      for (const record of records) {
        if (record.entityKind === 'preset' || record.entityKind === 'lore') {
          currentResources.set(record.id, await ctx.promptResources.getResource(record.entityId, { includeTombstone: true }))
        } else if (record.entityKind === 'state' && record.beforeSnapshotJson) {
          const before = JSON.parse(record.beforeSnapshotJson) as StoredStateCheckpoint
          try {
            currentStates.set(record.id, await getApplicationStateSnapshot(ctx, before.target))
          } catch {
            currentStates.set(record.id, null)
          }
        }
      }

      const restoredEntities: Array<{
        entityKind: CheckpointEntityKind
        entityId: string
        entityName: string
        action: 'restored' | 'recreated' | 'deleted'
      }> = []
      const stateEvents: StateChangeEvent[] = []

      await ctx.dataEngine.transact(
        { ...promptResourceWriteContext(requestContext), reason: 'application.agentCheckpoint.restore' },
        async dataTx => {
          const resourceTx = ctx.promptResources.transaction(dataTx)
          const stateTx = ctx.states.transaction(dataTx)
          const narrativeTx = ctx.narratives?.transaction(dataTx)

          for (const record of records) {
            if (record.entityKind === 'preset' || record.entityKind === 'lore') {
              const current = currentResources.get(record.id) ?? null
              if (record.operation === 'create') {
                if (current && !current.tombstoned) {
                  resourceTx.deleteResource({ resourceId: current.id })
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
                restorePromptResourceSnapshotInTx(resourceTx, current.id, before)
                restoredEntities.push({
                  entityKind: record.entityKind,
                  entityId: record.entityId,
                  entityName: record.entityName,
                  action: 'restored',
                })
              } else if (current && current.tombstoned) {
                const restored = resourceTx.restoreResource({ resourceId: current.id })
                restorePromptResourceSnapshotInTx(resourceTx, restored.id, before)
                restoredEntities.push({
                  entityKind: record.entityKind,
                  entityId: record.entityId,
                  entityName: record.entityName,
                  action: 'restored',
                })
              } else {
                const created = resourceTx.createResource({
                  id: record.entityId,
                  ...toStoredResourceInput({ content: { ...before, updatedAt: ctx.now() } }),
                })
                restoredEntities.push({
                  entityKind: record.entityKind,
                  entityId: created.id,
                  entityName: record.entityName,
                  action: 'recreated',
                })
              }
              continue
            }

            if (record.entityKind === 'state' && record.beforeSnapshotJson) {
              const before = JSON.parse(record.beforeSnapshotJson) as StoredStateCheckpoint
              const current = currentStates.get(record.id)
              if (!current) continue
              if (isDeepStrictEqual(current.value, before.value)) {
                restoredEntities.push({
                  entityKind: 'state',
                  entityId: record.entityId,
                  entityName: record.entityName,
                  action: 'restored',
                })
                continue
              }
              const created = stateTx.createRevision({
                scopeId: current.scopeId,
                parentRevisionId: current.revisionId,
                snapshot: before.value,
                operations: [{ op: 'restore-checkpoint', runId: input.runId }],
              }).revision
              if (before.target.scope === 'global') {
                stateTx.setGlobalHead({
                  scopeId: current.scopeId,
                  expectedRevisionId: current.revisionId,
                  revisionId: created.id,
                })
              } else {
                if (!narrativeTx) throw new Error('Narrative Store is not configured')
                narrativeTx.setBranchStateHead({
                  timelineId: before.target.timelineId,
                  branchId: before.target.branchId,
                  expectedStateHeadRevisionId: current.revisionId,
                  stateRevisionId: created.id,
                })
              }
              stateEvents.push({
                target: before.target,
                revisionId: created.id,
                changesetId: dataTx.changesetId,
                paths: [''],
              })
              restoredEntities.push({
                entityKind: 'state',
                entityId: record.entityId,
                entityName: record.entityName,
                action: 'restored',
              })
            }
          }

          if (restoredEntities.length > 0) {
            dataTx.recordOperations([{
              store: 'agent-checkpoints',
              kind: 'restore',
              entityId: input.runId,
              entityType: 'agent.checkpoint',
            }])
          }
        },
      )

      for (const event of stateEvents) {
        notifyStateChange(ctx, event)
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
