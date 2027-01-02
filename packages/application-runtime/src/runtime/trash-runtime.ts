import type { SqliteDataTransaction } from '@loom-studio/kernel/data-engine'
import type { DocumentTransaction } from '@loom-studio/kernel/document-store'
import { forgetDeletedSessionSummaries } from '../agents/session-summary.js'
import type { ApplicationRuntimeContext } from '../foundation/application-context.js'
import { applicationDocumentTypes } from '../foundation/document-types.js'
import { listDocuments } from '../foundation/document-store.js'
import { timelineArchivePendingId } from '../archive/timeline-archive.js'
import type { ImportBundleContent } from '../cards/card-bundle-types.js'
import { timelineExtensionParticipationId } from '../extensions/timeline-participation.js'
import { timelineRuntimeContextId } from '../narrative/timeline-runtime-context.js'
import { resolveTimelineOperationScope } from '../data/scope.js'
import { deleteTimelinePresetConfigs } from '../prompt/timeline-preset-config.js'
import type { LoomScriptContent, LoomScriptMountContent } from '../scripts/loom-script-contracts.js'
import type {
  ExtensionInstallationContent,
  RuntimeRequestContext,
  TextExtractorContent,
  TextPipelineOverrideContent,
  TextTransformRuleContent,
} from '../types.js'
import {
  narrativeWriteContext,
  promptResourceWriteContext,
  requireDocumentParticipant,
  tombstoneExtensionStorageScope,
} from './context.js'

export type TrashEntityKind = 'card' | 'preset' | 'lore' | 'timeline'

export type TrashItemSummary = {
  id: string
  entityKind: TrashEntityKind
  entityId: string
  displayName: string
  metadata?: Record<string, unknown>
  deletedAt: string
  expiresAt: string
}

export const DEFAULT_TRASH_RETENTION_DAYS = 30
const MS_PER_DAY = 24 * 60 * 60 * 1000
const TRASH_ACTOR = { kind: 'kernel' as const, id: 'application.trash' }

type TrashRuntimeContext = Pick<ApplicationRuntimeContext,
  | 'agents'
  | 'dataEngine'
  | 'documents'
  | 'narratives'
  | 'now'
  | 'promptResources'
  | 'states'
  | 'swipes'
>

export type ListTrashInput = {
  entityKind?: TrashEntityKind
  limit?: number
}

export type ListTrashResult = {
  items: TrashItemSummary[]
}

export type RestoreTrashItemInput =
  | { id: string }
  | { entityKind: TrashEntityKind; entityId: string }

export type RestoreTrashItemResult = {
  restored: true
  trashId: string
  entityKind: TrashEntityKind
  originalEntityId: string
  restoredEntityId: string
  displayName: string
}

export type DeleteTrashItemInput =
  | { id: string }
  | { entityKind: TrashEntityKind; entityId: string }

export type DeleteTrashItemResult = {
  deleted: boolean
}

export type EmptyTrashResult = {
  deletedCount: number
}

function makeTrashId(entityKind: TrashEntityKind, entityId: string): string {
  return `${entityKind}:${entityId}`
}

function parseTrashId(id: string): { entityKind: TrashEntityKind; entityId: string } | null {
  const idx = id.indexOf(':')
  if (idx <= 0) return null
  const kind = id.slice(0, idx)
  const entityId = id.slice(idx + 1)
  if (!entityId) return null
  if (kind !== 'card' && kind !== 'preset' && kind !== 'lore' && kind !== 'timeline') return null
  return { entityKind: kind, entityId }
}

function resolveTrashTarget(
  input: { id: string } | { entityKind: TrashEntityKind; entityId: string },
): { trashId: string; entityKind: TrashEntityKind; entityId: string } | null {
  if ('entityKind' in input) {
    if (!input.entityId) return null
    return {
      trashId: makeTrashId(input.entityKind, input.entityId),
      entityKind: input.entityKind,
      entityId: input.entityId,
    }
  }
  const parsed = parseTrashId(input.id)
  if (!parsed) return null
  return { trashId: input.id, ...parsed }
}

export function hardDeletePromptResourceRows(
  db: import('node:sqlite').DatabaseSync,
  resourceId: string,
): void {
  db.prepare('DELETE FROM preset_tool_mounts WHERE preset_resource_id = ?').run(resourceId)
  db.prepare('DELETE FROM global_lore_mounts WHERE (source_kind = ? AND source_id = ?) OR lore_resource_id = ?')
    .run('preset', resourceId, resourceId)
  while (true) {
    const deleted = db.prepare(`
      DELETE FROM prompt_resource_nodes
      WHERE resource_id = ?
        AND id NOT IN (
          SELECT parent_id FROM prompt_resource_nodes
          WHERE resource_id = ? AND parent_id IS NOT NULL
        )
    `).run(resourceId, resourceId)
    if (Number(deleted.changes) === 0) break
  }
  db.prepare('DELETE FROM prompt_resources WHERE id = ?').run(resourceId)
}

export function hardDeleteNarrativeTimelineRows(
  db: import('node:sqlite').DatabaseSync,
  timelineId: string,
): void {
  db.prepare('UPDATE narrative_timelines SET active_branch_id = NULL WHERE id = ?').run(timelineId)
  db.prepare('UPDATE narrative_branches SET head_node_id = NULL, parent_branch_id = NULL, forked_from_node_id = NULL WHERE timeline_id = ?').run(timelineId)
  db.prepare('UPDATE narrative_nodes SET parent_node_id = NULL WHERE timeline_id = ?').run(timelineId)
  db.prepare('DELETE FROM narrative_nodes WHERE timeline_id = ?').run(timelineId)
  db.prepare('DELETE FROM narrative_branches WHERE timeline_id = ?').run(timelineId)
  db.prepare('DELETE FROM narrative_timelines WHERE id = ?').run(timelineId)
}

function hardDeleteAgentSessionRows(
  db: import('node:sqlite').DatabaseSync,
  sessionIds: ReadonlySet<string>,
): void {
  if (sessionIds.size === 0) return
  if (hasTable(db, 'agent_run_checkpoints')) {
    for (const sessionId of sessionIds) {
      db.prepare('DELETE FROM agent_run_checkpoints WHERE session_id = ?').run(sessionId)
    }
  }
  if (!hasTable(db, 'agent_sessions')) return
  for (const sessionId of sessionIds) {
    if (hasTable(db, 'agent_summary_tasks')) {
      db.prepare('DELETE FROM agent_summary_tasks WHERE agent_session_id = ?').run(sessionId)
    }
    if (hasTable(db, 'agent_tool_invocations')) {
      db.prepare('DELETE FROM agent_tool_invocations WHERE agent_session_id = ?').run(sessionId)
    }
    if (hasTable(db, 'agent_transcript_entries')) {
      db.prepare('UPDATE agent_transcript_entries SET parent_entry_id = NULL WHERE agent_session_id = ?').run(sessionId)
      db.prepare('DELETE FROM agent_transcript_entries WHERE agent_session_id = ?').run(sessionId)
    }
    db.prepare('DELETE FROM agent_sessions WHERE id = ?').run(sessionId)
  }
}

export async function purgeTimelineDataInTransaction(
  ctx: Pick<ApplicationRuntimeContext, 'agents' | 'states' | 'swipes'>,
  dataTx: SqliteDataTransaction,
  documents: DocumentTransaction,
  timelineId: string,
  scopeId: string | undefined,
  deletedSessionIds: Set<string>,
): Promise<void> {
  deletedSessionIds.add(timelineId)
  const sessionsToPurge = new Set<string>([timelineId])
  ctx.swipes.transaction(dataTx).deleteTimeline(timelineId, { permanent: true })
  if (ctx.agents) {
    const agentsTx = ctx.agents.transaction(dataTx)
    let page
    do {
      // Deletion invalidates cursors; consume the first live page again.
      page = agentsTx.listSessions({ timelineId, limit: 100, includeTimelines: true, includeTombstonedTimeline: true })
      for (const session of page.sessions) {
        agentsTx.deleteSession({ agentSessionId: session.id })
        deletedSessionIds.add(session.id)
        sessionsToPurge.add(session.id)
        await tombstoneExtensionStorageScope(documents, { kind: 'agent-session', agentSessionId: session.id })
      }
    } while (page.nextCursor)
  }
  if (hasTable(dataTx.database, 'agent_sessions')) {
    const extraRows = dataTx.database.prepare('SELECT id FROM agent_sessions WHERE timeline_id = ?').all(timelineId) as Array<{ id: string }>
    for (const row of extraRows) sessionsToPurge.add(row.id)
  }
  await tombstoneExtensionStorageScope(documents, { kind: 'agent-session', agentSessionId: timelineId })
  if (scopeId) ctx.states.transaction(dataTx).tombstoneScope({ scopeId })
  for (const docId of [
    timelineRuntimeContextId(timelineId),
    timelineExtensionParticipationId(timelineId),
    timelineArchivePendingId(timelineId),
  ]) {
    const doc = await documents.get(docId)
    if (doc && !doc.meta.tombstone) {
      await documents.delete({ id: doc.id })
    }
  }
  for (const override of await listDocuments<TextPipelineOverrideContent>(documents, applicationDocumentTypes.textPipelineOverride)) {
    const matchesTimeline = override.content.source.kind === 'narrative' && override.content.source.timelineId === timelineId
    const matchesSession = override.content.source.kind === 'agent-session' && sessionsToPurge.has(override.content.source.sessionId)
    const matchesConsumer = override.content.consumerAgentSessionId !== undefined && sessionsToPurge.has(override.content.consumerAgentSessionId)
    if (matchesTimeline || matchesSession || matchesConsumer) {
      await documents.delete({ id: override.id })
    }
  }
  await deleteTimelinePresetConfigs(documents, timelineId)
  await tombstoneExtensionStorageScope(documents, { kind: 'timeline', timelineId })
  if (hasTable(dataTx.database, 'workspace_revisions')) {
    dataTx.database.prepare('UPDATE workspace_revisions SET parent_revision_id = NULL WHERE timeline_id = ?').run(timelineId)
    dataTx.database.prepare('DELETE FROM workspace_revisions WHERE timeline_id = ?').run(timelineId)
  }
  const timelineScope = resolveTimelineOperationScope(dataTx.database, timelineId)
  hardDeleteNarrativeTimelineRows(dataTx.database, timelineId)
  hardDeleteAgentSessionRows(dataTx.database, sessionsToPurge)
  dataTx.recordOperations([{ store: 'narrative', kind: 'delete', entityId: timelineId, entityType: 'narrative.timeline', scope: timelineScope }])
}

function computeExpiresAt(deletedAt: string): string {
  const deletedMs = Date.parse(deletedAt)
  return new Date((Number.isNaN(deletedMs) ? Date.now() : deletedMs) + DEFAULT_TRASH_RETENTION_DAYS * MS_PER_DAY).toISOString()
}

function cutoffIsoForRetention(nowIsoStr: string): string {
  const nowMs = Date.parse(nowIsoStr)
  return new Date((Number.isNaN(nowMs) ? Date.now() : nowMs) - DEFAULT_TRASH_RETENTION_DAYS * MS_PER_DAY).toISOString()
}

function hasTable(db: import('node:sqlite').DatabaseSync, tableName: string): boolean {
  return Boolean(db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(tableName))
}

function queryNativeTrashItems(
  ctx: TrashRuntimeContext,
  options: { entityKind?: TrashEntityKind; expiredOnly?: boolean; includeExpired?: boolean; limit?: number } = {},
): Promise<TrashItemSummary[]> {
  const limit = Math.max(1, Math.min(200, Math.floor(options.limit ?? 100)))
  const cutoff = cutoffIsoForRetention(ctx.now())
  const kindFilter = options.entityKind

  return ctx.dataEngine.read(db => {
    const items: TrashItemSummary[] = []
    const datePredicate = options.expiredOnly
      ? 'deleted_at IS NOT NULL AND deleted_at <= ?'
      : options.includeExpired
        ? 'deleted_at IS NOT NULL'
        : 'deleted_at IS NOT NULL AND deleted_at > ?'
    const dateParams = options.includeExpired ? [] : [cutoff]

    if ((!kindFilter || kindFilter === 'card') && hasTable(db, 'cards')) {
      const rows = db.prepare(`
        SELECT id, name, artifact_id, deleted_at
        FROM cards
        WHERE ${datePredicate}
      `).all(...dateParams) as Array<{ id: string; name: string; artifact_id: string | null; deleted_at: string }>
      for (const row of rows) {
        items.push({
          id: makeTrashId('card', row.id),
          entityKind: 'card',
          entityId: row.id,
          displayName: row.name || '未命名角色',
          ...(row.artifact_id ? { metadata: { artifactId: row.artifact_id } } : {}),
          deletedAt: row.deleted_at,
          expiresAt: computeExpiresAt(row.deleted_at),
        })
      }
    }

    if ((!kindFilter || kindFilter === 'preset' || kindFilter === 'lore') && hasTable(db, 'prompt_resources')) {
      const kinds = kindFilter ? [kindFilter] : ['preset', 'lore']
      const placeholders = kinds.map(() => '?').join(', ')
      const rows = db.prepare(`
        SELECT id, resource_kind, label, deleted_at
        FROM prompt_resources
        WHERE tombstoned = 1 AND resource_kind IN (${placeholders}) AND ${datePredicate}
      `).all(...kinds, ...dateParams) as Array<{ id: string; resource_kind: string; label: string; deleted_at: string }>
      for (const row of rows) {
        const entityKind = row.resource_kind as 'preset' | 'lore'
        items.push({
          id: makeTrashId(entityKind, row.id),
          entityKind,
          entityId: row.id,
          displayName: row.label || (entityKind === 'preset' ? '未命名预设' : '未命名 Lore'),
          metadata: { resourceKind: entityKind },
          deletedAt: row.deleted_at,
          expiresAt: computeExpiresAt(row.deleted_at),
        })
      }
    }

    if ((!kindFilter || kindFilter === 'timeline') && hasTable(db, 'narrative_timelines')) {
      const rows = db.prepare(`
        SELECT id, title, created_from_card_id, deleted_at
        FROM narrative_timelines
        WHERE tombstoned = 1 AND ${datePredicate}
      `).all(...dateParams) as Array<{ id: string; title: string | null; created_from_card_id: string | null; deleted_at: string }>
      for (const row of rows) {
        items.push({
          id: makeTrashId('timeline', row.id),
          entityKind: 'timeline',
          entityId: row.id,
          displayName: row.title || '未命名故事',
          ...(row.created_from_card_id ? { metadata: { cardId: row.created_from_card_id } } : {}),
          deletedAt: row.deleted_at,
          expiresAt: computeExpiresAt(row.deleted_at),
        })
      }
    }

    items.sort((a, b) => b.deletedAt.localeCompare(a.deletedAt) || b.id.localeCompare(a.id))
    return items.slice(0, limit)
  })
}

async function purgeSingleEntity(
  ctx: TrashRuntimeContext,
  entityKind: TrashEntityKind,
  entityId: string,
  requestContext?: RuntimeRequestContext,
): Promise<boolean> {
  const documentParticipant = requireDocumentParticipant(ctx)

  if (entityKind === 'card') {
    let purged = false
    await ctx.dataEngine.transact(
      narrativeWriteContext(requestContext, 'application.trash.purgeCard'),
      async dataTx => documentParticipant.participateTransaction(dataTx, async documents => {
        const existing = dataTx.database.prepare('SELECT version, content_json FROM cards WHERE id = ? AND deleted_at IS NOT NULL').get(entityId) as { version: number; content_json: string } | undefined
        if (!existing) return
        let importBundleId: string | undefined
        let portableExtensionPayloadIds: string[] = []
        try {
          const parsed = JSON.parse(existing.content_json) as { importBundleId?: unknown; portableExtensionPayloadIds?: unknown }
          if (typeof parsed.importBundleId === 'string') importBundleId = parsed.importBundleId
          if (Array.isArray(parsed.portableExtensionPayloadIds)) {
            portableExtensionPayloadIds = parsed.portableExtensionPayloadIds.filter((id): id is string => typeof id === 'string')
          }
        } catch {
          // Ignore malformed content_json when inspecting owned attachments.
        }
        const ownedRules = (await listDocuments<TextTransformRuleContent>(documents, applicationDocumentTypes.textTransformRule))
          .filter(rule => rule.content.owner.kind === 'card' && rule.content.owner.cardId === entityId)
        await tombstoneExtensionStorageScope(documents, { kind: 'card', cardId: entityId })
        for (const rule of ownedRules) await documents.delete({ id: rule.id })
        const ownedExtractors = (await listDocuments<TextExtractorContent>(documents, applicationDocumentTypes.textExtractor))
          .filter(extractor => extractor.content.owner.kind === 'card' && extractor.content.owner.cardId === entityId)
        for (const extractor of ownedExtractors) await documents.delete({ id: extractor.id })
        for (const payloadId of portableExtensionPayloadIds) {
          const payloadDoc = await documents.get(payloadId)
          if (payloadDoc && !payloadDoc.meta.tombstone) await documents.delete({ id: payloadDoc.id })
        }
        if (importBundleId) {
          const bundleDoc = await documents.get(importBundleId)
          if (bundleDoc && !bundleDoc.meta.tombstone) await documents.delete({ id: bundleDoc.id })
        }
        for (const bundle of await listDocuments<ImportBundleContent>(documents, applicationDocumentTypes.importBundle)) {
          if (bundle.content.cardId === entityId && bundle.id !== importBundleId) {
            await documents.delete({ id: bundle.id })
          }
        }
        const scripts = (await listDocuments<LoomScriptContent>(documents, applicationDocumentTypes.loomScript))
          .filter(script => script.content.owner.kind === 'card' && script.content.owner.cardId === entityId)
        const scriptIds = new Set(scripts.map(script => script.id))
        for (const mount of await listDocuments<LoomScriptMountContent>(documents, applicationDocumentTypes.loomScriptMount)) {
          if (scriptIds.has(mount.content.scriptDocumentId) || (mount.content.target.kind === 'card' && mount.content.target.cardId === entityId)) {
            await documents.delete({ id: mount.id })
          }
        }
        for (const script of scripts) await documents.delete({ id: script.id })
        for (const installation of await listDocuments<ExtensionInstallationContent>(documents, applicationDocumentTypes.extensionInstallation)) {
          if (installation.content.target.kind === 'card' && installation.content.target.cardId === entityId) {
            await documents.delete({ id: installation.id })
          }
        }
        const deleted = dataTx.database.prepare('DELETE FROM cards WHERE id = ? AND deleted_at IS NOT NULL').run(entityId)
        if (deleted.changes === 0) return
        dataTx.recordOperations([{ store: 'documents', kind: 'delete', entityId, entityType: applicationDocumentTypes.cardSource, fromVersion: existing.version, toVersion: existing.version + 1 }])
        purged = true
      }, { allowEmpty: true }),
    )
    return purged
  }

  if (entityKind === 'preset' || entityKind === 'lore') {
    let purged = false
    await ctx.dataEngine.transact(
      { ...promptResourceWriteContext(requestContext), reason: 'application.trash.purgePromptResource' },
      async dataTx => documentParticipant.participateTransaction(dataTx, async documents => {
        const row = dataTx.database.prepare('SELECT id, resource_kind FROM prompt_resources WHERE id = ? AND tombstoned = 1 AND deleted_at IS NOT NULL')
          .get(entityId) as { id: string; resource_kind: string } | undefined
        if (!row || row.resource_kind !== entityKind) return
        const ownedScripts = entityKind === 'preset'
          ? (await listDocuments<LoomScriptContent>(documents, applicationDocumentTypes.loomScript))
            .filter(script => script.content.owner.kind === 'preset' && script.content.owner.presetId === entityId)
          : []
        const adoptedScripts = entityKind === 'preset'
          ? (await listDocuments<LoomScriptMountContent>(documents, applicationDocumentTypes.loomScriptMount))
            .filter(mount => mount.content.target.kind === 'preset' && mount.content.target.presetId === entityId)
          : []
        for (const mount of adoptedScripts) await documents.delete({ id: mount.id })
        for (const script of ownedScripts) await documents.delete({ id: script.id })
        hardDeletePromptResourceRows(dataTx.database, entityId)
        dataTx.recordOperations([{ store: 'prompt-resources', kind: 'delete', entityId, entityType: 'prompt-resource' }])
        purged = true
      }, { allowEmpty: true }),
    )
    return purged
  }

  if (entityKind === 'timeline') {
    const deletedSessionIds = new Set<string>([entityId])
    const scope = await ctx.states.getScope({ kind: 'timeline', ownerId: entityId })
    let purged = false
    await ctx.dataEngine.transact(
      narrativeWriteContext(requestContext, 'application.trash.purgeTimeline'),
      async dataTx => documentParticipant.participateTransaction(dataTx, async documents => {
        const exists = Boolean(dataTx.database.prepare('SELECT 1 FROM narrative_timelines WHERE id = ? AND tombstoned = 1 AND deleted_at IS NOT NULL').get(entityId))
        if (!exists) return
        await purgeTimelineDataInTransaction(ctx, dataTx, documents, entityId, scope?.id, deletedSessionIds)
        purged = true
      }, { allowEmpty: true }),
    )
    if (purged) forgetDeletedSessionSummaries(ctx.agents, deletedSessionIds)
    return purged
  }

  return false
}

export function createTrashRuntimeMethods(ctx: TrashRuntimeContext) {
  return {
    listTrash: async (input?: ListTrashInput): Promise<ListTrashResult> => ({
      items: await queryNativeTrashItems(ctx, {
        entityKind: input?.entityKind,
        limit: input?.limit,
      }),
    }),

    restoreTrashItem: async (
      input: RestoreTrashItemInput,
      requestContext?: RuntimeRequestContext,
    ): Promise<RestoreTrashItemResult> => {
      const target = resolveTrashTarget(input)
      if (!target) throw new Error(`Trash item not found: ${'id' in input ? input.id : `${input.entityKind}:${input.entityId}`}`)
      const { trashId, entityKind, entityId } = target
      const timestamp = ctx.now()

      if (entityKind === 'card') {
        const row = await ctx.dataEngine.read(db =>
          db.prepare('SELECT id, name, version, deleted_at, content_json FROM cards WHERE id = ? AND deleted_at IS NOT NULL')
            .get(entityId) as { id: string; name: string; version: number; deleted_at: string; content_json: string } | undefined)
        if (!row) throw new Error(`Trash item not found: ${trashId}`)

        let linkedPromptResourceIds: string[] = []
        try {
          const parsedContent = JSON.parse(row.content_json) as { promptResourceIds?: unknown }
          if (Array.isArray(parsedContent.promptResourceIds)) {
            linkedPromptResourceIds = parsedContent.promptResourceIds.filter((value): value is string => typeof value === 'string')
          }
        } catch {
          // Ignore malformed content_json when inspecting linked resources.
        }

        await ctx.dataEngine.transact({ actor: requestContext?.actor ?? TRASH_ACTOR, reason: 'application.trash.restoreCard' }, async tx => {
          const ops: Array<{ store: string; kind: 'restore'; entityId: string; entityType: string; fromVersion?: number; toVersion?: number }> = []
          tx.database.prepare('UPDATE cards SET deleted_at = NULL, updated_at = ? WHERE id = ? AND deleted_at IS NOT NULL')
            .run(timestamp, entityId)
          ops.push({ store: 'documents', kind: 'restore', entityId, entityType: applicationDocumentTypes.cardSource, fromVersion: row.version, toVersion: row.version })

          if (hasTable(tx.database, 'narrative_timelines')) {
            const cascadeTimelines = tx.database.prepare(`
              SELECT id FROM narrative_timelines
              WHERE created_from_card_id = ? AND tombstoned = 1 AND deleted_at = ?
            `).all(entityId, row.deleted_at) as Array<{ id: string }>
            for (const timeline of cascadeTimelines) {
              tx.database.prepare(`
                UPDATE narrative_timelines
                SET tombstoned = 0, deleted_at = NULL, deleted_by_json = NULL, delete_reason = NULL, updated_at = ?
                WHERE id = ? AND tombstoned = 1
              `).run(timestamp, timeline.id)
              ops.push({ store: 'narrative', kind: 'restore', entityId: timeline.id, entityType: 'narrative.timeline' })
            }
          }

          if (linkedPromptResourceIds.length > 0 && hasTable(tx.database, 'prompt_resources')) {
            for (const resourceId of linkedPromptResourceIds) {
              const res = tx.database.prepare(`
                UPDATE prompt_resources
                SET version = version + 1, tombstoned = 0, deleted_at = NULL, deleted_by_json = NULL, delete_reason = NULL, updated_at = ?
                WHERE id = ? AND tombstoned = 1 AND deleted_at = ?
              `).run(timestamp, resourceId, row.deleted_at)
              if (Number(res.changes) > 0) {
                ops.push({ store: 'prompt-resources', kind: 'restore', entityId: resourceId, entityType: 'prompt-resource' })
              }
            }
          }

          tx.recordOperations(ops)
        })

        return {
          restored: true,
          trashId,
          entityKind,
          originalEntityId: entityId,
          restoredEntityId: entityId,
          displayName: row.name || '未命名角色',
        }
      }

      if (entityKind === 'preset' || entityKind === 'lore') {
        const row = await ctx.dataEngine.read(db =>
          db.prepare('SELECT id, resource_kind, label FROM prompt_resources WHERE id = ? AND tombstoned = 1 AND deleted_at IS NOT NULL')
            .get(entityId) as { id: string; resource_kind: string; label: string } | undefined)
        if (!row || row.resource_kind !== entityKind) throw new Error(`Trash item not found: ${trashId}`)

        await ctx.promptResources.restoreResource({
          ...promptResourceWriteContext(requestContext),
          reason: 'application.trash.restorePromptResource',
          resourceId: entityId,
        })

        return {
          restored: true,
          trashId,
          entityKind,
          originalEntityId: entityId,
          restoredEntityId: entityId,
          displayName: row.label || (entityKind === 'preset' ? '未命名预设' : '未命名 Lore'),
        }
      }

      if (entityKind === 'timeline') {
        const row = await ctx.dataEngine.read(db =>
          db.prepare('SELECT id, title FROM narrative_timelines WHERE id = ? AND tombstoned = 1 AND deleted_at IS NOT NULL')
            .get(entityId) as { id: string; title: string | null } | undefined)
        if (!row) throw new Error(`Trash item not found: ${trashId}`)

        await ctx.dataEngine.transact({ actor: requestContext?.actor ?? TRASH_ACTOR, reason: 'application.trash.restoreTimeline' }, async tx => {
          tx.database.prepare(`
            UPDATE narrative_timelines
            SET tombstoned = 0, deleted_at = NULL, deleted_by_json = NULL, delete_reason = NULL, updated_at = ?
            WHERE id = ? AND tombstoned = 1 AND deleted_at IS NOT NULL
          `).run(timestamp, entityId)
          tx.recordOperations([{ store: 'narrative', kind: 'restore', entityId, entityType: 'narrative.timeline' }])
        })

        return {
          restored: true,
          trashId,
          entityKind,
          originalEntityId: entityId,
          restoredEntityId: entityId,
          displayName: row.title || '未命名故事',
        }
      }

      throw new Error(`Unsupported trash entity kind: ${String(entityKind)}`)
    },

    deleteTrashItem: async (input: DeleteTrashItemInput, requestContext?: RuntimeRequestContext): Promise<DeleteTrashItemResult> => {
      const target = resolveTrashTarget(input)
      if (!target) return { deleted: false }
      const deleted = await purgeSingleEntity(ctx, target.entityKind, target.entityId, requestContext)
      return { deleted }
    },

    emptyTrash: async (requestContext?: RuntimeRequestContext): Promise<EmptyTrashResult> => {
      let deletedCount = 0
      while (true) {
        const items = await queryNativeTrashItems(ctx, { includeExpired: true, limit: 200 })
        if (items.length === 0) break
        let deletedThisRound = 0
        for (const item of items) {
          if (await purgeSingleEntity(ctx, item.entityKind, item.entityId, requestContext)) {
            deletedCount += 1
            deletedThisRound += 1
          }
        }
        if (deletedThisRound === 0) break
      }
      return { deletedCount }
    },

    purgeExpiredTrash: async (requestContext?: RuntimeRequestContext): Promise<EmptyTrashResult> => {
      let deletedCount = 0
      while (true) {
        const items = await queryNativeTrashItems(ctx, { expiredOnly: true, limit: 200 })
        if (items.length === 0) break
        let deletedThisRound = 0
        for (const item of items) {
          if (await purgeSingleEntity(ctx, item.entityKind, item.entityId, requestContext)) {
            deletedCount += 1
            deletedThisRound += 1
          }
        }
        if (deletedThisRound === 0) break
      }
      return { deletedCount }
    },
  }
}
