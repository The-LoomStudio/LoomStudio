import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import type { TrashEntityKind, TrashItemSummary } from '../data/index.js'
import type {
  CardBundleArtifact,
  PromptResourceArtifact,
  RuntimeRequestContext,
} from '../types.js'
import { exportCardArtifact, importCardBundle as importWorkspaceCardBundle } from '../cards/card-bundle.js'
import { readMappedResource } from '../prompt/prompt-resource-mapper.js'
import { serializeTimelineArchive, type TimelineArchive } from '../archive/timeline-archive.js'

type TrashRuntimeContext = Pick<ApplicationRuntimeContext,
  | 'blobs'
  | 'dataEngine'
  | 'documents'
  | 'exportExtensionArchive'
  | 'now'
  | 'promptResources'
  | 'trash'
>

export type ListTrashInput = {
  entityKind?: TrashEntityKind
  limit?: number
}

export type ListTrashResult = {
  items: TrashItemSummary[]
}

export type RestoreTrashItemInput = {
  id: string
}

export type RestoreTrashItemResult = {
  restored: true
  trashId: string
  entityKind: TrashEntityKind
  originalEntityId: string
  restoredEntityId: string
  displayName: string
}

export type DeleteTrashItemInput = {
  id: string
}

export type DeleteTrashItemResult = {
  deleted: boolean
}

export type EmptyTrashResult = {
  deletedCount: number
}

export async function archiveCardToTrash(
  ctx: TrashRuntimeContext,
  cardId: string,
): Promise<TrashItemSummary> {
  const artifact = await exportCardArtifact({
    cardId,
    documents: ctx.documents,
    promptResources: ctx.promptResources,
    blobs: ctx.blobs,
    exportExtensionArchive: ctx.exportExtensionArchive,
  })
  return await ctx.trash.put({
    entityKind: 'card',
    entityId: cardId,
    displayName: artifact.card.name || '未命名角色',
    payloadJson: JSON.stringify(artifact),
    metadata: {
      artifactId: artifact.artifactId,
      promptResourceCount: artifact.contextAssets?.length ?? 0,
    },
  })
}

export async function archivePromptResourceToTrash(
  ctx: Pick<ApplicationRuntimeContext, 'promptResources' | 'trash'>,
  resourceId: string,
): Promise<TrashItemSummary | null> {
  const resource = await readMappedResource(ctx.promptResources, resourceId)
  if (resource.resourceKind !== 'preset' && resource.resourceKind !== 'lore') {
    return null
  }
  const artifact: PromptResourceArtifact = {
    format: 'loom.promptResource',
    schemaVersion: 2,
    resourceKind: resource.resourceKind,
    rootNode: resource.rootNode,
    ...(resource.metadata ? { metadata: structuredClone(resource.metadata) } : {}),
    ...(resource.macros !== undefined ? { macros: structuredClone(resource.macros) } : {}),
    ...(resource.macroOptions !== undefined ? { macroOptions: structuredClone(resource.macroOptions) } : {}),
    ...(resource.useCardLore !== undefined ? { useCardLore: resource.useCardLore } : {}),
    ...(resource.useCardText !== undefined ? { useCardText: resource.useCardText } : {}),
    ...(resource.useGlobalLore !== undefined ? { useGlobalLore: resource.useGlobalLore } : {}),
    ...(resource.useGlobalText !== undefined ? { useGlobalText: resource.useGlobalText } : {}),
    ...(resource.textUses !== undefined ? { textUses: structuredClone(resource.textUses) } : {}),
  }
  const entityKind = resource.resourceKind === 'preset' ? 'preset' : 'lore'
  return await ctx.trash.put({
    entityKind,
    entityId: resource.id,
    displayName: resource.rootNode.label || (entityKind === 'preset' ? '未命名预设' : '未命名 Lore'),
    payloadJson: JSON.stringify(artifact),
    metadata: {
      resourceKind: entityKind,
    },
  })
}

export async function archiveTimelineToTrash(
  ctx: Pick<ApplicationRuntimeContext, 'trash'>,
  archive: TimelineArchive,
): Promise<TrashItemSummary> {
  return await ctx.trash.put({
    entityKind: 'timeline',
    entityId: archive.timeline.id,
    displayName: archive.timeline.title || '未命名故事',
    payloadJson: serializeTimelineArchive(archive),
    metadata: {
      cardId: archive.timeline.createdFrom?.cardId,
      nodeCount: archive.nodes.length,
      branchCount: archive.branches.length,
    },
  })
}

export function createTrashRuntimeMethods(
  ctx: TrashRuntimeContext,
  deps: {
    importPromptResource: (
      input: { artifact: PromptResourceArtifact },
      requestContext?: RuntimeRequestContext,
    ) => Promise<{ resource: { id: string } }>
    importTimelineArchive: (input: { source: string }) => Promise<{ timelineId: string }>
  },
) {
  return {
    listTrash: async (input?: ListTrashInput): Promise<ListTrashResult> => ({
      items: await ctx.trash.list(input),
    }),

    restoreTrashItem: async (
      input: RestoreTrashItemInput,
      requestContext?: RuntimeRequestContext,
    ): Promise<RestoreTrashItemResult> => {
      const item = await ctx.trash.get(input.id)
      if (!item) {
        throw new Error(`Trash item not found: ${input.id}`)
      }

      let restoredEntityId: string
      if (item.entityKind === 'card') {
        const artifact = JSON.parse(item.payloadJson) as CardBundleArtifact
        const imported = await importWorkspaceCardBundle({
          artifact,
          context: requestContext,
          documents: ctx.documents,
          promptResources: ctx.promptResources,
          dataEngine: ctx.dataEngine,
          blobs: ctx.blobs,
          now: ctx.now(),
        })
        restoredEntityId = imported.card.id
      } else if (item.entityKind === 'preset' || item.entityKind === 'lore') {
        const artifact = JSON.parse(item.payloadJson) as PromptResourceArtifact
        const imported = await deps.importPromptResource({ artifact }, requestContext)
        restoredEntityId = imported.resource.id
      } else if (item.entityKind === 'timeline') {
        const imported = await deps.importTimelineArchive({ source: item.payloadJson })
        restoredEntityId = imported.timelineId
      } else {
        throw new Error(`Unsupported trash entity kind: ${String(item.entityKind)}`)
      }

      await ctx.trash.remove(item.id)
      return {
        restored: true,
        trashId: item.id,
        entityKind: item.entityKind,
        originalEntityId: item.entityId,
        restoredEntityId,
        displayName: item.displayName,
      }
    },

    deleteTrashItem: async (input: DeleteTrashItemInput): Promise<DeleteTrashItemResult> => ({
      deleted: await ctx.trash.remove(input.id),
    }),

    emptyTrash: async (): Promise<EmptyTrashResult> => ({
      deletedCount: await ctx.trash.empty(),
    }),

    purgeExpiredTrash: async (): Promise<EmptyTrashResult> => ({
      deletedCount: await ctx.trash.purgeExpired(),
    }),
  }
}
