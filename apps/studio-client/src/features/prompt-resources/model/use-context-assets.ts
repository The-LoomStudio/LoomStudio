import { useRef, useState } from 'react'
import type { ContextAssetNode, PromptResource } from '../../../entities/index.js'
import type { StudioApi } from '../../../shared/api/studio-api.js'
import type { Translator } from '../../../shared/i18n/index.js'
import type { HistoryEntry } from '../../edit-history/model/history-model.js'
import {
  addContextAssetAnchorNode,
  addContextAssetMessageSequenceNode,
  addContextAssetFolderNode,
  addContextAssetInZoneNode,
  addContextAssetMessageBlockNode,
  addContextAssetNode,
  deleteContextAssetNode,
  duplicateContextAssetNode,
  canMoveContextAssetNode,
  updateContextAssetNode,
} from './tree-ops.js'
import { normalizeContextAssets } from './context-asset-normalization.js'
import { findContextAssetNode } from './context-asset-tree.js'
type ContextAssetUpdate = { id: string; partial: Partial<ContextAssetNode> }

type UseContextAssetsInput = {
  api: StudioApi
  scope: string
  onResourceChange(resource: PromptResource): void
  recordEdit(entry: HistoryEntry): void
  runAction(action: () => Promise<void>): Promise<void>
  resources: PromptResource[]
  t: Translator
}

type ResourceDraft = {
  base: PromptResource
  edits: Map<string, Partial<ContextAssetNode>>
  failure?: unknown
}

type ResourceScope = {
  resources: PromptResource[]
  visible: PromptResource[]
  drafts: Map<string, ResourceDraft>
  queue: Promise<void>
}

export function useContextAssets(input: UseContextAssetsInput) {
  const [, refreshView] = useState(0)
  const scopesRef = useRef(new Map<string, ResourceScope>())
  const activeScopeRef = useRef(input.scope)
  activeScopeRef.current = input.scope
  const scope = scopesRef.current.get(input.scope) ?? {
    resources: input.resources,
    visible: input.resources,
    drafts: new Map<string, ResourceDraft>(),
    queue: Promise.resolve(),
  }
  scopesRef.current.set(input.scope, scope)
  const displayedResources = scope.visible

  function recordEdit(entry: Parameters<UseContextAssetsInput['recordEdit']>[0]) {
    if (activeScopeRef.current === input.scope) input.recordEdit(entry)
  }

  function publishDrafts() {
    const visible = new Map(scope.resources.map(resource => [resource.id, resource]))
    for (const [id, draft] of scope.drafts) {
      let roots = [draft.base.rootNode]
      for (const [nodeId, partial] of draft.edits) roots = updateContextAssetNode(roots, nodeId, partial)
      visible.set(id, { ...draft.base, rootNode: normalizeContextAssets(roots)[0]! })
    }
    scope.visible = [...visible.values()]
    refreshView(revision => revision + 1)
  }

  function setResources(next: PromptResource[]) {
    const previous = new Map(scope.resources.map(resource => [resource.id, resource]))
    const merged = next.map(resource => {
      const current = previous.get(resource.id)
      return current && current.version > resource.version ? current : resource
    })
    if (merged.length === scope.resources.length && merged.every((resource, index) => resource === scope.resources[index])) {
      return
    }
    scope.resources = merged
    publishDrafts()
  }

  function applyResource(resource: PromptResource) {
    const draft = scope.drafts.get(resource.id)
    const previous = scope.resources.find(current => current.id === resource.id)
    if (draft && !draft.failure && previous?.version === draft.base.version
      && resource.version === draft.base.version + 1
      && [...draft.edits.keys()].every(id => findContextAssetNode([resource.rootNode], id))) {
      draft.base = resource
    }
    setResources(scope.resources.map(current => current.id === resource.id ? resource : current))
    input.onResourceChange(resource)
  }

  function readDraft(assetId: string) {
    const existing = [...scope.drafts.values()].find(draft => findContextAssetNode([draft.base.rootNode], assetId))
    if (existing) return existing
    const resource = displayedResources.find(resource => findContextAssetNode([resource.rootNode], assetId))
    if (!resource) throw new Error(`Prompt resource not found for asset: ${assetId}`)
    const draft: ResourceDraft = { base: resource, edits: new Map() }
    scope.drafts.set(resource.id, draft)
    return draft
  }

  function discardDraft(resourceId: string) {
    scope.drafts.delete(resourceId)
    publishDrafts()
  }

  function retryDraft(resourceId: string): Promise<void> {
    const draft = scope.drafts.get(resourceId)
    if (!draft || draft.edits.size === 0) return Promise.resolve()
    return commitEdits([...draft.edits].map(([id, partial]) => ({ id, partial })), true, true)
  }

  function readResourceId(assetId: string): string {
    const resourceId = scope.resources.find(resource => findContextAssetNode([resource.rootNode], assetId))?.id
    if (!resourceId) throw new Error(`Prompt resource not found for asset: ${assetId}`)
    return resourceId
  }

  function firstChildPlacement(parentId: string) {
    const firstChild = findContextAssetNode(scope.resources.map(resource => resource.rootNode), parentId)?.children?.[0]
    return {
      targetAssetId: firstChild?.id ?? parentId,
      position: firstChild ? 'before' as const : 'inside' as const,
    }
  }

  function enqueueMutation(action: () => Promise<void>): Promise<void> {
    const pending = scope.queue.then(() => input.runAction(action))
    scope.queue = pending.catch(() => undefined)
    return pending
  }

  function previewContextAsset(id: string, partial: Partial<ContextAssetNode>) {
    const draft = readDraft(id)
    draft.edits.set(id, { ...draft.edits.get(id), ...partial })
    publishDrafts()
  }

  function updateContextAsset(id: string, partial: Partial<ContextAssetNode>): Promise<void> {
    return commitEdits([{ id, partial }], false)
  }

  function updateContextAssets(updates: ContextAssetUpdate[]): Promise<void> {
    if (updates.length === 0) return Promise.resolve()
    return commitEdits(updates, true)
  }

  function commitEdits(updates: ContextAssetUpdate[], batch: boolean, reapply = false): Promise<void> {
    const drafts = updates.map(update => readDraft(update.id))
    const draft = drafts[0]!
    if (drafts.some(candidate => candidate !== draft)) {
      for (const candidate of drafts) {
        if (candidate.edits.size === 0) scope.drafts.delete(candidate.base.id)
      }
      publishDrafts()
      return enqueueMutation(async () => { throw new Error('Cross-resource prompt asset updates are not supported') })
    }
    for (const update of updates) previewContextAsset(update.id, update.partial)
    const submitted = new Map(updates.map(update => [update.id, draft.edits.get(update.id)!]))
    return enqueueMutation(async () => {
      if (scope.drafts.get(draft.base.id) !== draft) return
      try {
        if (reapply) {
          const { resource } = await input.api.promptResources.get(draft.base.id)
          if (scope.drafts.get(draft.base.id) !== draft || activeScopeRef.current !== input.scope) return
          for (const id of submitted.keys()) {
            if (!findContextAssetNode([resource.rootNode], id)) throw new Error(`Prompt asset not found: ${id}`)
          }
          draft.base = resource
          draft.failure = undefined
          applyResource(resource)
        }
        if (draft.failure) throw draft.failure
        const current = scope.resources.find(resource => resource.id === draft.base.id)
        if (!current || current.version !== draft.base.version) throw new Error(input.t('context.draftConflict'))
        const patchPairs = [...submitted].flatMap(([id, partial]) => {
          const previousNode = findContextAssetNode([draft.base.rootNode], id)
          const nextNode = findContextAssetNode(updateContextAssetNode([draft.base.rootNode], id, partial), id)
          if (!previousNode || !nextNode) throw new Error(`Prompt asset not found: ${id}`)
          return samePromptAssetPatch(previousNode, nextNode)
            ? []
            : [{ prev: readPromptAssetPatch(previousNode), next: readPromptAssetPatch(nextNode) }]
        })
        if (patchPairs.length > 0) {
          const resourceId = draft.base.id
          const prevPatches = patchPairs.map(pair => pair.prev)
          const nextPatches = patchPairs.map(pair => pair.next)
          const result = batch
            ? await input.api.promptResources.updateAssets({ resourceId, updates: nextPatches })
            : await input.api.promptResources.updateAsset({ resourceId, ...nextPatches[0]! })
          draft.base = result.resource
          recordEdit({
            id: result.mutation.changesetId,
            label: input.t(batch ? 'history.context.reorder' : 'history.context.update'),
            anchor: { documentId: result.resource.id, subjectId: updates[0]?.id },
            undo: async () => {
              const restored = batch
                ? await input.api.promptResources.updateAssets({ resourceId, updates: prevPatches })
                : await input.api.promptResources.updateAsset({ resourceId, ...prevPatches[0]! })
              applyResource(restored.resource)
            },
            redo: async () => {
              const reapplied = batch
                ? await input.api.promptResources.updateAssets({ resourceId, updates: nextPatches })
                : await input.api.promptResources.updateAsset({ resourceId, ...nextPatches[0]! })
              applyResource(reapplied.resource)
            },
          })
          applyResource(result.resource)
        }
        for (const [id, partial] of submitted) {
          if (draft.edits.get(id) === partial) draft.edits.delete(id)
        }
        if (draft.edits.size === 0 && scope.drafts.get(draft.base.id) === draft) scope.drafts.delete(draft.base.id)
        publishDrafts()
      } catch (error) {
        draft.failure = error
        throw error
      }
    })
  }

  async function createContextAsset(
    parentId: string,
    build: () => ReturnType<typeof addContextAssetNode>,
  ): Promise<string | undefined> {
    let nextSelectedId: string | undefined
    await enqueueMutation(async () => {
      const creation = build()
      if (!creation) return
      const { asset, targetAssetId, position } = creation
      const resourceId = readResourceId(parentId)
      const placement = position === 'inside' ? firstChildPlacement(targetAssetId) : { targetAssetId, position }
      const result = await input.api.promptResources.createAsset({
        resourceId,
        ...placement,
        asset,
      })
      applyResource(result.resource)
      nextSelectedId = asset.id
      recordEdit({
        id: result.mutation.changesetId,
        label: input.t('history.context.create'),
        anchor: { documentId: resourceId, subjectId: asset.id },
        undo: async () => {
          const undone = await input.api.promptResources.deleteAsset({ resourceId, assetId: asset.id })
          applyResource(undone.resource)
        },
        redo: async () => {
          const redone = await input.api.promptResources.createAsset({ resourceId, ...placement, asset })
          applyResource(redone.resource)
        },
      })
    })
    return nextSelectedId
  }

  function addContextAsset(parentId: string): Promise<string | undefined> {
    return createContextAsset(parentId, () => addContextAssetNode(scope.resources.map(resource => resource.rootNode), parentId))
  }

  function addContextAssetFolder(parentId: string): Promise<string | undefined> {
    return createContextAsset(parentId, () => addContextAssetFolderNode(scope.resources.map(resource => resource.rootNode), parentId))
  }

  function addContextAssetAnchor(parentId: string): Promise<string | undefined> {
    return createContextAsset(parentId, () => addContextAssetAnchorNode(scope.resources.map(resource => resource.rootNode), parentId))
  }

  function addContextAssetMessageBlock(parentId: string, role: 'system' | 'user' | 'assistant' = 'system'): Promise<string | undefined> {
    return createContextAsset(parentId, () => addContextAssetMessageBlockNode(scope.resources.map(resource => resource.rootNode), parentId, role))
  }

  function addContextAssetMessageSequence(parentId: string): Promise<string | undefined> {
    return createContextAsset(parentId, () => addContextAssetMessageSequenceNode(scope.resources.map(resource => resource.rootNode), parentId))
  }

  function moveContextAsset(draggedId: string, targetId: string, position: 'before' | 'inside' | 'after'): Promise<void> {
    return enqueueMutation(async () => {
      if (!canMoveContextAssetNode(scope.resources.map(resource => resource.rootNode), draggedId, targetId, position)) return
      const resourceId = readResourceId(draggedId)
      if (readResourceId(targetId) !== resourceId) throw new Error('Cross-resource prompt asset move is not supported')
      const resource = scope.resources.find(item => item.id === resourceId)
      const previousPlacement = resource ? findNodePlacement(resource.rootNode, draggedId) : undefined
      const result = await input.api.promptResources.moveAsset({
        resourceId,
        assetId: draggedId,
        targetAssetId: targetId,
        position,
      })
      applyResource(result.resource)
      if (previousPlacement) {
        recordEdit({
          id: result.mutation.changesetId,
          label: input.t('history.context.move'),
          anchor: { documentId: resourceId, subjectId: draggedId },
          undo: async () => {
            const undone = await input.api.promptResources.moveAsset({
              resourceId,
              assetId: draggedId,
              ...previousPlacement,
            })
            applyResource(undone.resource)
          },
          redo: async () => {
            const redone = await input.api.promptResources.moveAsset({
              resourceId,
              assetId: draggedId,
              targetAssetId: targetId,
              position,
            })
            applyResource(redone.resource)
          },
        })
      }
    })
  }

  async function duplicateContextAsset(id: string): Promise<string | undefined> {
    let nextSelectedId: string | undefined
    await enqueueMutation(async () => {
      const creation = duplicateContextAssetNode(scope.resources.map(resource => resource.rootNode), id)
      if (!creation) return
      const { asset, targetAssetId, position } = creation
      const resourceId = readResourceId(id)
      const result = await input.api.promptResources.createAsset({
        resourceId,
        targetAssetId,
        position,
        asset,
      })
      applyResource(result.resource)
      nextSelectedId = asset.id
      recordEdit({
        id: result.mutation.changesetId,
        label: input.t('history.context.duplicate'),
        anchor: { documentId: resourceId, subjectId: asset.id },
        undo: async () => {
          const undone = await input.api.promptResources.deleteAsset({ resourceId, assetId: asset.id })
          applyResource(undone.resource)
        },
        redo: async () => {
          const redone = await input.api.promptResources.createAsset({ resourceId, targetAssetId, position, asset })
          applyResource(redone.resource)
        },
      })
    })
    return nextSelectedId
  }

  async function copyContextAssetToResource(id: string, targetResourceId: string): Promise<string | undefined> {
    let createdId: string | undefined
    await enqueueMutation(async () => {
      const targetResource = scope.resources.find(resource => resource.id === targetResourceId)
      if (!targetResource) return
      const creation = duplicateContextAssetNode(scope.resources.map(resource => resource.rootNode), id)
      if (!creation) return
      const result = await input.api.promptResources.createAsset({
        resourceId: targetResource.id,
        targetAssetId: targetResource.rootNode.id,
        position: 'inside',
        asset: creation.asset,
      })
      applyResource(result.resource)
      createdId = creation.asset.id
      recordEdit({
        id: result.mutation.changesetId,
        label: input.t('history.context.duplicate'),
        anchor: { documentId: targetResource.id, subjectId: creation.asset.id },
        undo: async () => {
          const undone = await input.api.promptResources.deleteAsset({ resourceId: targetResource.id, assetId: creation.asset.id })
          applyResource(undone.resource)
        },
        redo: async () => {
          const redone = await input.api.promptResources.createAsset({
            resourceId: targetResource.id,
            targetAssetId: targetResource.rootNode.id,
            position: 'inside',
            asset: creation.asset,
          })
          applyResource(redone.resource)
        },
      })
    })
    return createdId
  }

  async function moveContextAssetToResource(id: string, targetResourceId: string): Promise<string | undefined> {
    let createdId: string | undefined
    await enqueueMutation(async () => {
      const sourceResourceId = readResourceId(id)
      if (sourceResourceId === targetResourceId) return
      const sourceResource = scope.resources.find(resource => resource.id === sourceResourceId)
      const targetResource = scope.resources.find(resource => resource.id === targetResourceId)
      if (!sourceResource || !targetResource) return
      const originalNode = findContextAssetNode([sourceResource.rootNode], id)
      const originalPlacement = findNodePlacement(sourceResource.rootNode, id)
      const creation = duplicateContextAssetNode(scope.resources.map(resource => resource.rootNode), id)
      if (!creation) return
      const created = await input.api.promptResources.createAsset({
        resourceId: targetResource.id,
        targetAssetId: targetResource.rootNode.id,
        position: 'inside',
        asset: creation.asset,
      })
      applyResource(created.resource)
      createdId = creation.asset.id
      const deleted = await input.api.promptResources.deleteAsset({
        resourceId: sourceResourceId,
        assetId: id,
      })
      applyResource(deleted.resource)
      if (originalNode && originalPlacement) {
        recordEdit({
          id: deleted.mutation.changesetId,
          changesetIds: [created.mutation.changesetId, deleted.mutation.changesetId],
          label: input.t('history.context.move'),
          anchor: { documentId: targetResource.id, subjectId: creation.asset.id },
          undo: async () => {
            const restoredSource = await input.api.promptResources.createAsset({
              resourceId: sourceResourceId,
              ...originalPlacement,
              asset: originalNode,
            })
            applyResource(restoredSource.resource)
            const cleanedTarget = await input.api.promptResources.deleteAsset({
              resourceId: targetResource.id,
              assetId: creation.asset.id,
            })
            applyResource(cleanedTarget.resource)
          },
          redo: async () => {
            const recreatedTarget = await input.api.promptResources.createAsset({
              resourceId: targetResource.id,
              targetAssetId: targetResource.rootNode.id,
              position: 'inside',
              asset: creation.asset,
            })
            applyResource(recreatedTarget.resource)
            const removedSource = await input.api.promptResources.deleteAsset({
              resourceId: sourceResourceId,
              assetId: id,
            })
            applyResource(removedSource.resource)
          },
        })
      }
    })
    return createdId
  }

  async function deleteContextAsset(id: string, currentSelectedId?: string): Promise<string | undefined> {
    let nextSelectedId: string | undefined
    await enqueueMutation(async () => {
      const mutation = deleteContextAssetNode(scope.resources.map(resource => resource.rootNode), id, currentSelectedId)
      if (!mutation) return
      const resourceId = readResourceId(id)
      const resource = scope.resources.find(item => item.id === resourceId)
      const deletedNode = resource ? findContextAssetNode([resource.rootNode], id) : undefined
      const previousPlacement = resource ? findNodePlacement(resource.rootNode, id) : undefined
      const result = await input.api.promptResources.deleteAsset({
        resourceId,
        assetId: id,
      })
      applyResource(result.resource)
      nextSelectedId = mutation.selectedId
      if (deletedNode && previousPlacement) {
        recordEdit({
          id: result.mutation.changesetId,
          label: input.t('history.context.delete'),
          anchor: { documentId: resourceId, subjectId: id },
          undo: async () => {
            const restored = await input.api.promptResources.createAsset({
              resourceId,
              ...previousPlacement,
              asset: deletedNode,
            })
            applyResource(restored.resource)
          },
          redo: async () => {
            const removed = await input.api.promptResources.deleteAsset({ resourceId, assetId: id })
            applyResource(removed.resource)
          },
        })
      }
    })
    return nextSelectedId
  }

  async function addContextAssetInZone(resourceId: string, zoneId: string): Promise<string | undefined> {
    const targetResource = scope.resources.find(r => r.id === resourceId || r.rootNode.id === resourceId)
    const targetResourceId = targetResource?.id ?? resourceId
    const targetAssetId = targetResource?.rootNode.id ?? resourceId

    let nextSelectedId: string | undefined
    await enqueueMutation(async () => {
      const creation = addContextAssetInZoneNode(scope.resources.map(resource => resource.rootNode), targetAssetId, zoneId)
      if (!creation) return
      const { asset } = creation
      const placement = firstChildPlacement(targetAssetId)
      const result = await input.api.promptResources.createAsset({
        resourceId: targetResourceId,
        ...placement,
        asset,
      })
      applyResource(result.resource)
      nextSelectedId = asset.id
      recordEdit({
        id: result.mutation.changesetId,
        label: input.t('history.context.create'),
        anchor: { documentId: targetResourceId, subjectId: asset.id },
        undo: async () => {
          const undone = await input.api.promptResources.deleteAsset({ resourceId: targetResourceId, assetId: asset.id })
          applyResource(undone.resource)
        },
        redo: async () => {
          const redone = await input.api.promptResources.createAsset({ resourceId: targetResourceId, ...placement, asset })
          applyResource(redone.resource)
        },
      })
    })
    return nextSelectedId
  }

  return {
    nodes: scope.visible.map(resource => resource.rootNode),
    resources: scope.visible,
    draftResourceIds: [...scope.drafts.keys()],
    failedDraftResourceIds: [...scope.drafts.entries()].filter(([, draft]) => Boolean(draft.failure)).map(([id]) => id),
    discardDraft,
    retryDraft,
    setResources,
    previewContextAsset,
    updateContextAsset,
    updateContextAssets,
    moveContextAsset,
    addContextAsset,
    addContextAssetFolder,
    addContextAssetAnchor,
    addContextAssetMessageBlock,
    addContextAssetMessageSequence,
    addContextAssetInZone,
    duplicateContextAsset,
    copyContextAssetToResource,
    moveContextAssetToResource,
    deleteContextAsset,
  }
}

function readPromptAssetPatch(node: ContextAssetNode) {
  return {
    assetId: node.id,
    body: node.body,
    capabilities: node.capabilities,
    enabled: node.enabled,
    extra: node.extra ?? null,
    label: node.label,
    meta: node.meta,
    skeletonPatch: node.skeletonPatch,
    slotRanks: node.slotRanks,
  }
}

function samePromptAssetPatch(left: ContextAssetNode, right: ContextAssetNode): boolean {
  return JSON.stringify(readPromptAssetPatch(left)) === JSON.stringify(readPromptAssetPatch(right))
}

function findNodePlacement(
  root: ContextAssetNode,
  nodeId: string,
): { targetAssetId: string; position: 'before' | 'after' | 'inside' } | undefined {
  const children = root.children ?? []
  const index = children.findIndex(child => child.id === nodeId)
  if (index >= 0) {
    if (index > 0) return { targetAssetId: children[index - 1]!.id, position: 'after' }
    if (index + 1 < children.length) return { targetAssetId: children[index + 1]!.id, position: 'before' }
    return { targetAssetId: root.id, position: 'inside' }
  }
  for (const child of children) {
    const found = findNodePlacement(child, nodeId)
    if (found) return found
  }
  return undefined
}
