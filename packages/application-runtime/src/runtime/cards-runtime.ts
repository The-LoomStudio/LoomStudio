import { forgetDeletedSessionSummaries } from '../agents/session-summary.js'
import { validateCardFramework } from '../cards/card-framework.js'
import type { LoomScriptContent, LoomScriptMountContent } from '../scripts/loom-script-contracts.js'
import { listScriptTextTransformRules } from '../scripts/script-text-resources.js'
import type { DocumentRecord, DocumentStore, DocumentTransaction } from '@loom-studio/kernel/document-store'
import type { NarrativeTimeline } from '../data/index.js'
import type { JsonObject, JsonValue } from '@loom-studio/shared'
import { normalizeMacroOptions } from '@loom-studio/shared'
import { extensionInstallationId } from '@loom-studio/extension-sdk'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import { listDocuments, readDocument, writeDocument } from '../foundation/document-store.js'
import { collectPages } from '../foundation/pagination.js'
import { executeDocumentMutation } from '../foundation/mutation.js'
import {
  normalizeCardContent,
  normalizeMacros,
  normalizeCardMedia,
  normalizeOpening,
  normalizeOptionalString,
  normalizePreset,
  normalizeLore,
  toCardSource,
  toCardSummary,
} from '../cards/card.js'
import {
  exportCardArtifact,
  importCardBundle as importWorkspaceCardBundle,
} from '../cards/card-bundle.js'
import { assertEmbeddedExtensionPackages, isCardBundleArtifact, maxEmbeddedExtensionArchiveBase64Bytes } from '../cards/card-bundle-codec.js'
import type { CardBundleArtifact } from '../cards/card-bundle-types.js'
import {
  validateStateDefinitionDraft,
  validateTimelineStateBinding,
} from '../state/state-definition.js'
import { createCardStateContribution, materializeStateContribution } from '../state/state-contribution.js'
import { readTimelineRuntimeContext, timelineRuntimeContextId } from '../narrative/timeline-runtime-context.js'
import { deleteTimelinePresetConfigs } from '../prompt/timeline-preset-config.js'
import type {
  AttachCardExtensionPackageInput,
  CardMediaRefs,
  CardSourceContent,
  CreateCardInput,
  CreateCardResult,
  DeleteCardInput,
  DeleteCardResult,
  DeleteCardsInput,
  DeleteCardsResult,
  ExportCardBundleInput,
  ExportCardBundleResult,
  ExtensionInstallationContent,
  GetCardInput,
  GetCardResult,
  ImportCardBundleInput,
  ImportCardBundleResult,
  ListCardsInput,
  ListCardsResult,
  PreviewCardDeletionInput,
  PreviewCardDeletionResult,
  RuntimeRequestContext,
  StateDefinitionContent,
  StateDefinitionDraft,
  TimelineRuntimeContextContent,
  TextTransformRuleContent,
  UpdateCardInput,
  UpdateCardPromptResourcesInput,
  UpdateCardPromptResourcesResult,
  UpdateCardResult,
} from '../types.js'
import {
  applicationActor,
  narrativeWriteContext,
  promptResourceWriteContext,
  requireDocumentParticipant,
  requireNarratives,
  tombstoneExtensionStorageScope,
} from './context.js'

type CardsRuntimeContext = Pick<ApplicationRuntimeContext,
  | 'agents' | 'blobs' | 'createId' | 'dataEngine' | 'documents' | 'exportExtensionArchive' | 'mediaAssets' | 'narratives'
  | 'now' | 'promptResources' | 'sourceArtifacts' | 'states' | 'withCardDeletion' | 'withCardDeletions'
>

async function deleteCardDocuments(
  documents: DocumentTransaction,
  card: DocumentRecord<CardSourceContent>,
  ownedRules: readonly DocumentRecord<TextTransformRuleContent>[],
  missingRuntimeContexts: TimelineRuntimeContextContent[],
): Promise<void> {
  for (const runtimeContext of missingRuntimeContexts) {
    await writeDocument<TimelineRuntimeContextContent>(documents, {
      id: timelineRuntimeContextId(runtimeContext.timelineId),
      type: applicationDocumentTypes.timelineRuntimeContext,
      content: runtimeContext,
      expectedVersion: 'new',
    })
  }
  await tombstoneExtensionStorageScope(documents, { kind: 'card', cardId: card.id })
  for (const rule of ownedRules) await documents.delete({ id: rule.id, expectedVersion: rule.version })
  const scripts = (await listDocuments<LoomScriptContent>(documents, applicationDocumentTypes.loomScript))
    .filter(script => script.content.owner.kind === 'card' && script.content.owner.cardId === card.id)
  const scriptIds = new Set(scripts.map(script => script.id))
  for (const mount of await listDocuments<LoomScriptMountContent>(documents, applicationDocumentTypes.loomScriptMount)) {
    if (scriptIds.has(mount.content.scriptDocumentId) || (mount.content.target.kind === 'card' && mount.content.target.cardId === card.id)) {
      await documents.delete({ id: mount.id, expectedVersion: mount.version })
    }
  }
  for (const script of scripts) await documents.delete({ id: script.id, expectedVersion: script.version })
  await documents.delete({ id: card.id, expectedVersion: card.version })
}

async function deleteCards(
  ctx: CardsRuntimeContext,
  input: DeleteCardsInput,
  requestContext?: RuntimeRequestContext,
): Promise<DeleteCardsResult> {
  const cardIds = [...new Set(input.cardIds)]
  if (cardIds.length === 0) throw new Error('deleteCards requires at least one Card ID')
  if (cardIds.length > 100) throw new Error('deleteCards cannot delete more than 100 Cards at once')

  const commit = async (): Promise<DeleteCardsResult> => {
    const deletedSessionIds = new Set<string>()
    let stale = false
    const subscription = ctx.dataEngine.subscribeCommits(() => { stale = true })
    // ponytail: reject concurrent writes during the deletion snapshot; replace with scoped revision checks if contention becomes common.
    const assertSnapshot = () => { if (stale) throw new Error('Card deletion snapshot changed; retry deletion') }
    try {
      const deletedCardIds = new Set(cardIds)
      const cards = await Promise.all(cardIds.map(cardId =>
        readDocument<CardSourceContent>(ctx.documents, cardId, applicationDocumentTypes.cardSource),
      ))
      const timelinesByCard = new Map<string, NarrativeTimeline[]>()
      for (const card of cards) {
        timelinesByCard.set(card.id, ctx.narratives ? await listAllCardTimelines(ctx, card.id) : [])
      }
      const allRules = await listDocuments<TextTransformRuleContent>(ctx.documents, applicationDocumentTypes.textTransformRule)
      const rulesByCard = new Map(cards.map(card => [
        card.id,
        allRules.filter(rule => rule.content.owner.kind === 'card' && rule.content.owner.cardId === card.id),
      ]))

      const targetResources = new Map<string, NonNullable<Awaited<ReturnType<typeof ctx.promptResources.getResource>>>>()
      if (input.includePromptResources) {
        for (const resourceId of new Set(cards.flatMap(card => card.content.promptResourceIds ?? []))) {
          const resource = await ctx.promptResources.getResource(resourceId)
          if (resource && !resource.tombstoned) targetResources.set(resource.id, resource)
        }
      }
      const retainedResources = new Set<string>()
      if (input.includePromptResources) {
        for (const other of await listDocuments<CardSourceContent>(ctx.documents, applicationDocumentTypes.cardSource)) {
          if (!deletedCardIds.has(other.id)) for (const id of other.content.promptResourceIds ?? []) retainedResources.add(id)
        }
        for (const mount of await ctx.promptResources.listLoreMounts({})) retainedResources.add(mount.loreResourceId)
        if (ctx.narratives) {
          const timelines = await collectPages(async cursor => {
            const page = await ctx.narratives!.listTimelines({ cursor, limit: 100 })
            return { items: page.timelines, nextCursor: page.nextCursor }
          })
          for (const timeline of timelines) {
            if (input.includePlayData && timeline.createdFrom?.cardId && deletedCardIds.has(timeline.createdFrom.cardId)) continue
            for (const id of timeline.promptResourceIds) retainedResources.add(id)
          }
        }
      }

      const missingRuntimeContexts = new Map<string, TimelineRuntimeContextContent[]>()
      if (!input.includePlayData) {
        for (const card of cards) {
          const cardContent = normalizeCardContent(card.content)
          const templates = new Map<string, Extract<StateDefinitionDraft, { kind: 'timeline-template' }>>()
          for (const definitionId of cardContent.stateDefinitionIds ?? []) {
            const definition = await readDocument<StateDefinitionContent>(ctx.documents, definitionId, applicationDocumentTypes.stateDefinition)
            if (definition.content.kind === 'timeline-template') templates.set(definition.id, definition.content)
          }
          const contexts: TimelineRuntimeContextContent[] = []
          for (const timeline of timelinesByCard.get(card.id) ?? []) {
            if (await readTimelineRuntimeContext(ctx, timeline.id)) continue
            contexts.push(await buildTimelineRuntimeContextInternal(ctx, {
              timelineId: timeline.id,
              card,
              cardContent,
              templates,
            }))
          }
          missingRuntimeContexts.set(card.id, contexts)
        }
      }

      const scopes = new Map<string, string>()
      if (input.includePlayData) {
        for (const timelines of timelinesByCard.values()) {
          for (const timeline of timelines) {
            const scope = await ctx.states.getScope({ kind: 'timeline', ownerId: timeline.id })
            if (scope) scopes.set(timeline.id, scope.id)
          }
        }
      }

      if (!input.permanent) {
        const deletedAt = ctx.now()
        const result = await ctx.dataEngine.transact(
          narrativeWriteContext(requestContext, 'application.deleteCards'),
          async dataTx => {
            assertSnapshot()
            const actorJson = JSON.stringify(dataTx.actor)
            const ops: Array<{ store: string; kind: 'delete'; entityId: string; entityType: string }> = []
            if (input.includePlayData) {
              for (const timelines of timelinesByCard.values()) {
                for (const timeline of timelines) {
                  dataTx.database.prepare(`
                    UPDATE narrative_timelines
                    SET tombstoned = 1, deleted_at = ?, deleted_by_json = ?, delete_reason = ?, updated_at = ?
                    WHERE id = ? AND tombstoned = 0
                  `).run(deletedAt, actorJson, dataTx.reason ?? null, deletedAt, timeline.id)
                  deletedSessionIds.add(timeline.id)
                  ops.push({ store: 'narrative', kind: 'delete', entityId: timeline.id, entityType: 'narrative.timeline' })
                }
              }
            }
            if (input.includePromptResources) {
              for (const resource of targetResources.values()) {
                if (!retainedResources.has(resource.id)) {
                  dataTx.database.prepare(`
                    UPDATE prompt_resources
                    SET version = version + 1, updated_at = ?, tombstoned = 1, deleted_at = ?, deleted_by_json = ?, delete_reason = ?
                    WHERE id = ? AND tombstoned = 0
                  `).run(deletedAt, deletedAt, actorJson, dataTx.reason ?? null, resource.id)
                  ops.push({ store: 'prompt-resources', kind: 'delete', entityId: resource.id, entityType: 'prompt-resource' })
                }
              }
            }
            for (const card of cards) {
              dataTx.database.prepare('UPDATE cards SET deleted_at = ?, updated_at = ? WHERE id = ? AND deleted_at IS NULL')
                .run(deletedAt, deletedAt, card.id)
              ops.push({ store: 'documents', kind: 'delete', entityId: card.id, entityType: applicationDocumentTypes.cardSource })
            }
            dataTx.recordOperations(ops)
            return true as const
          },
        )
        forgetDeletedSessionSummaries(ctx.agents, deletedSessionIds)
        return { cardIds, deleted: true, mutation: { changesetId: result.commit.changesetId } }
      }

      const documentParticipant = requireDocumentParticipant(ctx)
      const result = await ctx.dataEngine.transact(
        narrativeWriteContext(requestContext, 'application.deleteCards'),
        async dataTx => documentParticipant.participateTransaction(dataTx, async documents => {
          assertSnapshot()
          if (input.includePlayData) {
            const narrativeTx = [...timelinesByCard.values()].some(timelines => timelines.length > 0)
              ? requireNarratives(ctx).transaction(dataTx)
              : undefined
            const stateTx = narrativeTx ? ctx.states.transaction(dataTx) : undefined
            for (const timelines of timelinesByCard.values()) {
              for (const timeline of timelines) {
                narrativeTx!.deleteTimeline({ timelineId: timeline.id })
                dataTx.database.prepare('UPDATE narrative_timelines SET deleted_at = NULL WHERE id = ?').run(timeline.id)
                deletedSessionIds.add(timeline.id)
                await tombstoneExtensionStorageScope(documents, { kind: 'agent-session', agentSessionId: timeline.id })
                if (ctx.agents) {
                  const agents = ctx.agents.transaction(dataTx)
                  let page
                  do {
                    // Deletion invalidates cursors; consume the first live page again.
                    page = agents.listSessions({ timelineId: timeline.id, limit: 100 })
                    for (const session of page.sessions) {
                      agents.deleteSession({ agentSessionId: session.id })
                      deletedSessionIds.add(session.id)
                      await tombstoneExtensionStorageScope(documents, {
                        kind: 'agent-session', agentSessionId: session.id,
                      })
                    }
                  } while (page.nextCursor)
                }
                const scopeId = scopes.get(timeline.id)
                if (scopeId) stateTx!.tombstoneScope({ scopeId })
                const runtimeContext = await documents.get(timelineRuntimeContextId(timeline.id))
                if (runtimeContext && !runtimeContext.meta.tombstone) {
                  await documents.delete({ id: runtimeContext.id, expectedVersion: runtimeContext.version })
                }
                await tombstoneExtensionStorageScope(documents, { kind: 'timeline', timelineId: timeline.id })
                await deleteTimelinePresetConfigs(documents, timeline.id)
              }
            }
          }
          if (input.includePromptResources) {
            const resourceTx = ctx.promptResources.transaction(dataTx)
            for (const resource of targetResources.values()) {
              if (!retainedResources.has(resource.id)) {
                resourceTx.deleteResource({ resourceId: resource.id, expectedVersion: resource.version })
                dataTx.database.prepare('UPDATE prompt_resources SET deleted_at = NULL WHERE id = ?').run(resource.id)
              }
            }
            for (const card of cards) {
              for (const payloadId of card.content.portableExtensionPayloadIds ?? []) {
                const payloadDoc = await documents.get(payloadId)
                if (payloadDoc && !payloadDoc.meta.tombstone) {
                  await documents.delete({ id: payloadDoc.id, expectedVersion: payloadDoc.version })
                }
              }
              if (card.content.importBundleId) {
                const bundleDoc = await documents.get(card.content.importBundleId)
                if (bundleDoc && !bundleDoc.meta.tombstone) {
                  await documents.delete({ id: bundleDoc.id, expectedVersion: bundleDoc.version })
                }
              }
            }
          }
          for (const installation of await listDocuments<ExtensionInstallationContent>(documents, applicationDocumentTypes.extensionInstallation)) {
            if (installation.content.target.kind === 'card' && deletedCardIds.has(installation.content.target.cardId)) {
              await documents.delete({ id: installation.id, expectedVersion: installation.version })
            }
          }
          for (const card of cards) {
            const currentCard = await readDocument<CardSourceContent>(documents, card.id, applicationDocumentTypes.cardSource)
            await deleteCardDocuments(
              documents,
              currentCard,
              rulesByCard.get(card.id) ?? [],
              missingRuntimeContexts.get(card.id) ?? [],
            )
          }
          return true as const
        }, { allowEmpty: true }),
      )
      forgetDeletedSessionSummaries(ctx.agents, deletedSessionIds)
      return { cardIds, deleted: true, mutation: { changesetId: result.commit.changesetId } }
    } finally {
      subscription.dispose()
    }
  }

  if (ctx.withCardDeletions) return ctx.withCardDeletions(cardIds, commit)
  if (cardIds.length === 1 && ctx.withCardDeletion) {
    const result = await ctx.withCardDeletion(cardIds[0]!, async () => {
      const batch = await commit()
      return { deleted: batch.deleted, mutation: batch.mutation }
    })
    return { ...result, cardIds }
  }
  return commit()
}

export function createCardsRuntimeMethods(ctx: CardsRuntimeContext) {
  return {
    validateCardFramework: (input: { card: import('../types.js').CardFrameworkFields }) => validateCardFramework(ctx.documents, ctx.promptResources, input.card),
    createCard: async (input: CreateCardInput, requestContext?: RuntimeRequestContext): Promise<CreateCardResult> => {
      if (input.name.trim().length === 0) {
        throw new Error('createCard name cannot be empty')
      }
      await assertCardMedia(ctx, input.media)

      const mutation = await executeDocumentMutation(ctx.documents, requestContext, 'application.createCard', async documents => {
        const timestamp = ctx.now()
        const card = await writeDocument<CardSourceContent>(documents, {
          id: ctx.createId('card'),
          type: applicationDocumentTypes.cardSource,
          content: {
            artifactId: ctx.createId('card-artifact'),
            name: input.name,
            userName: normalizeOptionalString(input.userName),
            description: input.description,
            promptResourceIds: [],
            media: normalizeCardMedia(input.media),
            preset: normalizePreset(input.preset),
            opening: normalizeOpening(input.opening),
            lore: normalizeLore(input.lore),
            ...(input.macros !== undefined ? { macros: normalizeMacros(input.macros, 'Card') } : {}),
            ...(input.macroOptions !== undefined ? { macroOptions: normalizeMacroOptions(input.macroOptions) } : {}),
            createdAt: timestamp,
            updatedAt: timestamp,
          },
          expectedVersion: 'new',
        })

        return toCardSource(card)
      })

      return {
        card: mutation.value,
        mutation: mutation.mutation,
      }
    },

    getCard: async (input: GetCardInput): Promise<GetCardResult> => {
      const card = await readDocument<CardSourceContent>(ctx.documents, input.cardId, applicationDocumentTypes.cardSource)
      return {
        card: toCardSource(card),
      }
    },

    forkCard: async (input: { cardId: string; expectedVersion: number }, requestContext?: RuntimeRequestContext): Promise<ImportCardBundleResult> => {
      const original = await readDocument<CardSourceContent>(ctx.documents, input.cardId, applicationDocumentTypes.cardSource)
      if (original.version !== input.expectedVersion) throw new Error('Card changed before creating the derived work')
      const artifact = await exportCardArtifact({ cardId: input.cardId, documents: ctx.documents, promptResources: ctx.promptResources, blobs: ctx.blobs, exportExtensionArchive: ctx.exportExtensionArchive })
      if ((await ctx.documents.get(input.cardId))?.version !== original.version) throw new Error('Card changed while creating the derived work')
      await assertCardMedia(ctx, artifact.card.media)
      const now = ctx.now()
      const forked = await importWorkspaceCardBundle({
        artifact: { ...artifact, artifactId: ctx.createId('card-artifact'), derivedFrom: { artifactId: artifact.artifactId } },
        context: requestContext, documents: ctx.documents, promptResources: ctx.promptResources,
        dataEngine: ctx.dataEngine, blobs: ctx.blobs, now,
      })
      // Contract 2: Card-owned extension installations are independently copied to the forked Card
      // (new installationId => runtime starts disabled/ungranted; never converted to a dependency ref).
      const cardOwnedInstallations = (await listDocuments<ExtensionInstallationContent>(ctx.documents, applicationDocumentTypes.extensionInstallation))
        .filter(inst => inst.content.target.kind === 'card' && inst.content.target.cardId === original.id)
      if (cardOwnedInstallations.length > 0) {
        await executeDocumentMutation(ctx.documents, requestContext, 'application.forkCard.copyInstallations', async documents => {
          for (const inst of cardOwnedInstallations) {
            const newTarget = { kind: 'card' as const, cardId: forked.card.id }
            await writeDocument<ExtensionInstallationContent>(documents, {
              id: extensionInstallationId(inst.content.packageId, newTarget),
              type: applicationDocumentTypes.extensionInstallation,
              expectedVersion: 'new',
              content: {
                packageId: inst.content.packageId,
                packageVersion: inst.content.packageVersion,
                ...(inst.content.participation !== undefined ? { participation: inst.content.participation } : {}),
                ...(inst.content.dependencies !== undefined ? { dependencies: structuredClone(inst.content.dependencies) } : {}),
                ...(inst.content.archiveBlobId !== undefined ? { archiveBlobId: inst.content.archiveBlobId } : {}),
                source: { kind: 'card' },
                target: newTarget,
                createdAt: now,
                updatedAt: now,
              },
            })
          }
        })
      }
      return forked
    },

    attachCardExtensionPackage: async (input: AttachCardExtensionPackageInput, requestContext?: RuntimeRequestContext): Promise<UpdateCardResult> => {
      assertEmbeddedExtensionPackages([input.archive])
      const card = await readDocument<CardSourceContent>(ctx.documents, input.cardId, applicationDocumentTypes.cardSource)
      if (card.version !== input.expectedVersion) throw new Error('Card changed before attaching the extension package')
      const archives = (card.content.extensionPackages ?? []).filter(item => item.packageId !== input.archive.packageId)
      if (archives.length >= 32) throw new Error('Card extensionPackages must contain at most 32 archives')
      const documents = requireDocumentParticipant(ctx)
      if (!ctx.blobs) throw new Error('Blob Store is required to attach extension packages')
      let encodedBytes = input.archive.archiveBase64.length
      for (const archive of archives) {
        const bytes = await ctx.blobs.read(archive.blobId, { maxBytes: maxEmbeddedExtensionArchiveBase64Bytes })
        encodedBytes += Math.ceil(bytes.byteLength / 3) * 4
        if (encodedBytes > maxEmbeddedExtensionArchiveBase64Bytes) throw new Error('Embedded extension archives exceed the Card bundle budget')
      }
      const prepared = await ctx.blobs.prepareWrite({
        source: Buffer.from(input.archive.archiveBase64, 'base64'), mediaType: 'application/zip',
      })
      const result = await ctx.dataEngine.transact({
        ...promptResourceWriteContext(requestContext), reason: 'application.attachCardExtensionPackage',
      }, async dataTx => documents.participateTransaction(dataTx, async tx => {
        const blob = ctx.blobs!.participateWrite(dataTx, prepared).blob
        return await writeDocument<CardSourceContent>(tx, {
          id: card.id, type: applicationDocumentTypes.cardSource, expectedVersion: input.expectedVersion,
          content: {
            ...card.content,
            extensionPackages: [...archives, { packageId: input.archive.packageId, version: input.archive.version, blobId: blob.id }],
            updatedAt: ctx.now(),
          },
        })
      }))
      return { card: toCardSource(result.value.value), mutation: { changesetId: result.commit.changesetId } }
    },

    getCardExtensionPackage: async (input: { cardId: string; packageId: string; source?: 'installed' }) => {
      const card = await readDocument<CardSourceContent>(ctx.documents, input.cardId, applicationDocumentTypes.cardSource)
      let archive = card.content.extensionPackages?.find(item => item.packageId === input.packageId)
      if (input.source === 'installed') {
        const installation = await readDocument<ExtensionInstallationContent>(
          ctx.documents, extensionInstallationId(input.packageId, { kind: 'card', cardId: input.cardId }),
          applicationDocumentTypes.extensionInstallation,
        )
        if (!installation.content.archiveBlobId) throw new Error('Installed extension archive is not recorded; import the Card package first')
        archive = {
          packageId: installation.content.packageId, version: installation.content.packageVersion,
          blobId: installation.content.archiveBlobId,
        }
      }
      if (!archive) throw new Error('Embedded extension package not found')
      if (!ctx.blobs) throw new Error('Blob Store is required to read embedded extension packages')
      return {
        cardVersion: card.version,
        archive: {
          packageId: archive.packageId, version: archive.version,
          archiveBase64: Buffer.from(await ctx.blobs.read(archive.blobId, { maxBytes: maxEmbeddedExtensionArchiveBase64Bytes })).toString('base64'),
        },
      }
    },

    detachCardExtensionPackage: async (input: { cardId: string; expectedVersion: number; packageId: string }, requestContext?: RuntimeRequestContext): Promise<UpdateCardResult> => {
      const result = await executeDocumentMutation(ctx.documents, requestContext, 'application.detachCardExtensionPackage', async documents => {
        const card = await readDocument<CardSourceContent>(documents, input.cardId, applicationDocumentTypes.cardSource)
        if (card.version !== input.expectedVersion) throw new Error('Card changed before detaching the extension package')
        if (!card.content.extensionPackages?.some(item => item.packageId === input.packageId)) throw new Error('Embedded extension package not found')
        const updated = await writeDocument<CardSourceContent>(documents, {
          id: card.id, type: applicationDocumentTypes.cardSource, expectedVersion: input.expectedVersion,
          content: {
            ...card.content,
            extensionPackages: card.content.extensionPackages.filter(item => item.packageId !== input.packageId),
            updatedAt: ctx.now(),
          },
        })
        return toCardSource(updated)
      })
      return { card: result.value, mutation: result.mutation }
    },

    listCards: async (input?: ListCardsInput): Promise<ListCardsResult> => {
      const result = await ctx.documents.list({
        type: applicationDocumentTypes.cardSource,
        cursor: input?.cursor,
        limit: input?.limit,
      })

      return {
        cards: result.items.map(card => toCardSummary(card as never)),
        nextCursor: result.nextCursor,
      }
    },

    updateCard: async (input: UpdateCardInput, requestContext?: RuntimeRequestContext): Promise<UpdateCardResult> => {
      if (input.expectedVersion !== undefined
        && (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1)) {
        throw new Error('updateCard expectedVersion must be a positive integer')
      }
      if (input.name !== undefined && input.name.trim().length === 0) {
        throw new Error('updateCard name cannot be empty')
      }
      await assertCardMedia(ctx, input.media)
      const mutation = await executeDocumentMutation(ctx.documents, requestContext, 'application.updateCard', async documents => {
        const existing = await readDocument<CardSourceContent>(documents, input.cardId, applicationDocumentTypes.cardSource)
        const stateTemplates = input.stateTemplates ?? existing.content.stateTemplates ?? []
        const stateDefinitionIds = input.stateDefinitionIds ?? existing.content.stateDefinitionIds ?? []
        const stateEntityTypes = input.stateEntityTypes ?? existing.content.stateEntityTypes ?? []
        const timelineStateEntities = input.timelineStateEntities ?? existing.content.timelineStateEntities ?? []
        const timelineComponentMounts = input.timelineComponentMounts ?? existing.content.timelineComponentMounts ?? []
        const stateContributionIds = input.stateContributionIds ?? existing.content.stateContributionIds ?? []
        const timelineStateBindings = input.timelineStateBindings ?? existing.content.timelineStateBindings ?? []
        if (new Set(stateDefinitionIds).size !== stateDefinitionIds.length) throw new Error('Duplicate State Definition id')
        if (new Set(stateContributionIds).size !== stateContributionIds.length) throw new Error('Duplicate State contribution id')

        const availableTemplates = new Map<string, Extract<StateDefinitionDraft, { kind: 'timeline-template' }>>()
        for (const template of stateTemplates) {
          if (!template.id.trim()) throw new Error('State template id is required')
          if (availableTemplates.has(template.id)) throw new Error(`Duplicate State template id: ${template.id}`)
          const definition = {
            kind: 'timeline-template',
            templateVersion: template.templateVersion,
            schema: template.schema,
            initial: template.initial,
            ...(template.componentKey !== undefined ? { componentKey: template.componentKey } : {}),
            ...(template.targetEntityTypeIds !== undefined ? { targetEntityTypeIds: [...template.targetEntityTypeIds] } : {}),
            ...(template.label !== undefined ? { label: template.label } : {}),
          } as const
          validateStateDefinitionDraft(definition)
          availableTemplates.set(template.id, definition)
        }

        for (const definitionId of stateDefinitionIds) {
          if (availableTemplates.has(definitionId)) continue
          const definition = await readDocument<StateDefinitionContent>(documents, definitionId, applicationDocumentTypes.stateDefinition)
          if (definition.content.kind !== 'timeline-template') throw new Error(`Card State Definition is not a timeline template: ${definitionId}`)
          availableTemplates.set(definitionId, definition.content)
        }

        for (const binding of timelineStateBindings) {
          validateTimelineStateBinding(binding)
          const template = availableTemplates.get(binding.templateId)
          if (!template) {
            throw new Error(`Timeline State Binding template is not mounted on Card: ${binding.templateId}`)
          }
          if (template.templateVersion !== binding.templateVersion) {
            throw new Error(`Timeline State Binding template version mismatch: ${binding.templateId}`)
          }
        }
        materializeStateContribution(createCardStateContribution(existing.id, {
          ...existing.content,
          stateTemplates,
          stateDefinitionIds,
          stateEntityTypes,
          timelineStateEntities,
          timelineComponentMounts,
          stateContributionIds,
          timelineStateBindings,
        }, availableTemplates))
        const updated = await writeDocument<CardSourceContent>(documents, {
          id: existing.id,
          type: applicationDocumentTypes.cardSource,
          content: normalizeCardContent({
            ...existing.content,
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.userName !== undefined ? { userName: normalizeOptionalString(input.userName) } : {}),
            ...(input.description !== undefined ? { description: input.description } : {}),
            ...(input.preset !== undefined ? { preset: input.preset } : {}),
            ...(input.opening !== undefined ? { opening: input.opening } : {}),
            ...(input.lore !== undefined ? { lore: input.lore } : {}),
            ...(input.media !== undefined ? { media: input.media } : {}),
            ...(input.stateTemplates !== undefined ? { stateTemplates: structuredClone(input.stateTemplates) } : {}),
            ...(input.stateDefinitionIds !== undefined ? { stateDefinitionIds: [...input.stateDefinitionIds] } : {}),
            ...(input.stateEntityTypes !== undefined ? { stateEntityTypes: structuredClone(input.stateEntityTypes) } : {}),
            ...(input.timelineStateEntities !== undefined ? { timelineStateEntities: structuredClone(input.timelineStateEntities) } : {}),
            ...(input.timelineComponentMounts !== undefined ? { timelineComponentMounts: structuredClone(input.timelineComponentMounts) } : {}),
            ...(input.stateContributionIds !== undefined ? { stateContributionIds: [...input.stateContributionIds] } : {}),
            ...(input.extensionAdoptions !== undefined ? { extensionAdoptions: input.extensionAdoptions } : {}),
            ...(input.timelineStateBindings !== undefined ? { timelineStateBindings: structuredClone(input.timelineStateBindings) } : {}),
            ...(input.macros !== undefined ? { macros: normalizeMacros(input.macros, 'Card') } : {}),
            ...(input.macroOptions !== undefined ? { macroOptions: normalizeMacroOptions(input.macroOptions) } : {}),
            updatedAt: ctx.now(),
          }),
          expectedVersion: input.expectedVersion ?? existing.version,
        })

        return toCardSource(updated)
      })

      return { card: mutation.value, mutation: mutation.mutation }
    },

    previewCardDeletion: async (input: PreviewCardDeletionInput): Promise<PreviewCardDeletionResult> => {
      await readDocument<CardSourceContent>(ctx.documents, input.cardId, applicationDocumentTypes.cardSource)
      const timelines = ctx.narratives ? await listAllCardTimelines(ctx, input.cardId) : []
      const timelineIds = new Set(timelines.map(timeline => timeline.id))
      const extensionData = await countCardDeletionExtensionData(ctx.documents, input.cardId, timelineIds)
      const textTransformRuleIds = (await listScriptTextTransformRules(ctx.documents))
        .filter(rule => rule.owner.kind === 'card' && rule.owner.cardId === input.cardId)
        .map(rule => rule.id)
      return {
        cardId: input.cardId,
        timelines: timelines.map(timeline => ({
          id: timeline.id,
          ...(timeline.title ? { title: timeline.title } : {}),
        })),
        extensionData,
        textTransformRuleIds,
      }
    },

    deleteCard: async (input: DeleteCardInput, requestContext?: RuntimeRequestContext): Promise<DeleteCardResult> => {
      const result = await deleteCards(ctx, {
        cardIds: [input.cardId],
        ...(input.includePlayData ? { includePlayData: true } : {}),
        ...(input.includePromptResources ? { includePromptResources: true } : {}),
        ...(input.permanent ? { permanent: true } : {}),
      }, requestContext)
      return { deleted: result.deleted, mutation: result.mutation }
    },

    deleteCards: (input: DeleteCardsInput, requestContext?: RuntimeRequestContext): Promise<DeleteCardsResult> =>
      deleteCards(ctx, input, requestContext),

    updateCardPromptResources: async (
      input: UpdateCardPromptResourcesInput,
      requestContext?: RuntimeRequestContext,
    ): Promise<UpdateCardPromptResourcesResult> => {
      if (!Number.isSafeInteger(input.expectedVersion) || input.expectedVersion < 1) throw new Error('Card resource updates require expectedVersion')
      if (new Set(input.promptResourceIds).size !== input.promptResourceIds.length) throw new Error('Duplicate prompt resource id')
      if (input.externalPromptResourceIds !== undefined
        && (new Set(input.externalPromptResourceIds).size !== input.externalPromptResourceIds.length
          || input.externalPromptResourceIds.some(id => !input.promptResourceIds.includes(id)))) {
        throw new Error('External prompt resources must be unique Card resource references')
      }
      for (const resourceId of input.promptResourceIds) {
        if (!await ctx.promptResources.getResource(resourceId)) throw new Error(`Prompt resource not found: ${resourceId}`)
      }
      const documentParticipant = requireDocumentParticipant(ctx)
      const transaction = await ctx.dataEngine.transact({
        ...promptResourceWriteContext(requestContext),
        reason: 'application.updateCardPromptResources',
      }, async dataTx => documentParticipant.participateTransaction(dataTx, async documents => {
        const card = await readDocument<CardSourceContent>(documents, input.cardId, applicationDocumentTypes.cardSource)
        return await writeDocument<CardSourceContent>(documents, {
          id: card.id,
          type: applicationDocumentTypes.cardSource,
          content: normalizeCardContent({
            ...card.content,
            promptResourceIds: [...input.promptResourceIds],
            ...(input.externalPromptResourceIds !== undefined ? { externalPromptResourceIds: [...input.externalPromptResourceIds] } : {}),
            updatedAt: ctx.now(),
          }),
          expectedVersion: input.expectedVersion,
        })
      }))
      return {
        card: toCardSource(transaction.value.value),
        mutation: { changesetId: transaction.commit.changesetId },
      }
    },

    importCardBundle: async (
      input: ImportCardBundleInput,
      requestContext?: RuntimeRequestContext,
    ): Promise<ImportCardBundleResult> => {
      const artifact = input.source ? parseCardBundleSource(input.source.text) : input.artifact
      await assertCardMedia(ctx, artifact.card.media)
      const storedSourceArtifact = ctx.sourceArtifacts && input.source
        ? await ctx.sourceArtifacts.preserve({
          source: new TextEncoder().encode(input.source.text),
          format: 'loom.cardBundle',
          originalFileName: input.source.originalFileName,
          mediaType: 'application/json',
          importerVersion: 'loom.cardBundle@2',
          actor: requestContext?.actor ?? (requestContext?.clientId
            ? { kind: 'client', id: requestContext.clientId }
            : applicationActor),
          reason: 'application.importCardBundle.sourceArtifact',
          correlationId: requestContext?.correlationId,
          callId: requestContext?.callId,
          parentCallId: requestContext?.parentCallId,
        })
        : undefined
      return await importWorkspaceCardBundle({
        newCardId: input.newCardId,
        artifact,
        context: requestContext,
        documents: ctx.documents,
        promptResources: ctx.promptResources,
        dataEngine: ctx.dataEngine,
        blobs: ctx.blobs,
        now: ctx.now(),
        storedSourceArtifact,
      })
    },

    exportCardBundle: async (input: ExportCardBundleInput): Promise<ExportCardBundleResult> => {
      return {
        artifact: await exportCardArtifact({
          cardId: input.cardId,
          documents: ctx.documents,
          promptResources: ctx.promptResources,
          blobs: ctx.blobs,
          exportExtensionArchive: ctx.exportExtensionArchive,
        }),
      }
    },
  }
}

function parseCardBundleSource(source: string): CardBundleArtifact {
  if (new TextEncoder().encode(source).byteLength > 16 * 1024 * 1024) {
    throw new Error('Card bundle source exceeds 16 MiB')
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(source)
  } catch {
    throw new Error('Card bundle source must be valid JSON')
  }
  if (!isCardBundleArtifact(parsed as JsonValue)) throw new Error('Card bundle source does not contain a valid CardBundleArtifact')
  return parsed as CardBundleArtifact
}

async function assertCardMedia(
  ctx: Pick<ApplicationRuntimeContext, 'mediaAssets'>,
  media: CardMediaRefs | undefined,
): Promise<void> {
  const assetIds = [...new Set([media?.avatarAssetId, media?.coverAssetId].filter((value): value is string => Boolean(value)))]
  if (assetIds.length === 0) return
  if (!ctx.mediaAssets) throw new Error('Media Asset Store is not configured')
  for (const assetId of assetIds) {
    if (!await ctx.mediaAssets.get(assetId)) throw new Error(`Media Asset not found: ${assetId}`)
  }
}

async function listAllCardTimelines(
  ctx: Pick<ApplicationRuntimeContext, 'narratives'>,
  cardId: string,
): Promise<NarrativeTimeline[]> {
  return await collectPages(async cursor => {
    const page = await ctx.narratives!.listTimelines({ createdFromCardId: cardId, ...(cursor ? { cursor } : {}), limit: 100 })
    return { items: page.timelines, nextCursor: page.nextCursor }
  })
}


async function countCardDeletionExtensionData(
  documents: DocumentStore,
  cardId: string,
  timelineIds: ReadonlySet<string>,
) {
  const counts = {
    cardScoped: { configs: 0, records: 0 },
    timelineScoped: { configs: 0, records: 0 },
  }
  for (const [type, key] of [
    [applicationDocumentTypes.extensionConfig, 'configs'],
    [applicationDocumentTypes.extensionRecord, 'records'],
  ] as const) {
    const entries = await listDocuments<JsonObject>(documents, type)
    for (const entry of entries) {
      if (hasCardExtensionStorageScope(entry.content, cardId)) counts.cardScoped[key] += 1
      if (hasTimelineExtensionStorageScope(entry.content, timelineIds)) {
        counts.timelineScoped[key] += 1
      }
    }
  }
  return counts
}

function hasCardExtensionStorageScope(content: JsonObject, cardId: string): boolean {
  const scope = content.scope as JsonObject | undefined
  return Boolean(scope && scope.kind === 'card' && scope.cardId === cardId)
}

function hasTimelineExtensionStorageScope(content: JsonObject, timelineIds: ReadonlySet<string>): boolean {
  const scope = content.scope as JsonObject | undefined
  return Boolean(
    scope
    && typeof scope === 'object'
    && !Array.isArray(scope)
    && scope.kind === 'timeline'
    && typeof scope.timelineId === 'string'
    && timelineIds.has(scope.timelineId),
  )
}

async function buildTimelineRuntimeContextInternal(
  ctx: Pick<ApplicationRuntimeContext, 'documents' | 'now'>,
  input: {
    timelineId: string
    card: DocumentRecord<CardSourceContent>
    cardContent: CardSourceContent
    templates: Map<string, Extract<StateDefinitionDraft, { kind: 'timeline-template' }>>
  },
): Promise<TimelineRuntimeContextContent> {
  const materializedState = materializeStateContribution(createCardStateContribution(input.card.id, input.cardContent, input.templates))
  return {
    timelineId: input.timelineId,
    sourceCardId: input.card.id,
    sourceCardVersion: input.card.version,
    stateEntityTypes: structuredClone(materializedState.entityTypes),
    stateEntities: structuredClone(materializedState.entities),
    stateComponents: structuredClone(materializedState.components),
    stateReferences: structuredClone(materializedState.references),
    stateContributionSources: [],
    stateBindings: materializedState.bindings.map(binding => {
      const template = input.templates.get(binding.templateId)
      if (!template) throw new Error(`Timeline State template not found: ${binding.templateId}`)
      return { path: binding.path, schema: structuredClone(template.schema) }
    }),
    createdAt: ctx.now(),
  }
}
