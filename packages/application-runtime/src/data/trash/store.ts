import type { SqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createId, nowIso } from '@loom-studio/shared'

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

export type TrashItemRecord = TrashItemSummary & {
  payloadJson: string
}

export type PutTrashItemInput = {
  entityKind: TrashEntityKind
  entityId: string
  displayName: string
  payloadJson: string
  metadata?: Record<string, unknown>
  retentionDays?: number
}

export type ListTrashItemsInput = {
  entityKind?: TrashEntityKind
  limit?: number
}

export const DEFAULT_TRASH_RETENTION_DAYS = 30
const TRASH_ACTOR = { kind: 'kernel' as const, id: 'application.trash' }
const MS_PER_DAY = 24 * 60 * 60 * 1000

type TrashRow = {
  id: string
  entity_kind: string
  entity_id: string
  display_name: string
  payload_json?: string
  metadata_json: string | null
  deleted_at: string
  expires_at: string
}

function parseMetadata(raw: string | null): Record<string, unknown> | undefined {
  if (!raw) return undefined
  try {
    const parsed = JSON.parse(raw) as unknown
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? parsed as Record<string, unknown>
      : undefined
  } catch {
    return undefined
  }
}

function toSummary(row: TrashRow): TrashItemSummary {
  const metadata = parseMetadata(row.metadata_json)
  return {
    id: row.id,
    entityKind: row.entity_kind as TrashEntityKind,
    entityId: row.entity_id,
    displayName: row.display_name,
    ...(metadata ? { metadata } : {}),
    deletedAt: row.deleted_at,
    expiresAt: row.expires_at,
  }
}

export function createTrashStore(options: {
  engine: SqliteDataEngine
  createId?: (prefix: string) => string
  now?: () => string
}) {
  const { engine } = options
  const nextId = options.createId ?? createId
  const now = options.now ?? nowIso

  engine.initializeSchema({
    namespace: 'application.trash',
    version: 1,
    initialize(db) {
      db.exec(`
        CREATE TABLE IF NOT EXISTS trash_items (
          id TEXT PRIMARY KEY,
          entity_kind TEXT NOT NULL,
          entity_id TEXT NOT NULL,
          display_name TEXT NOT NULL,
          payload_json TEXT NOT NULL,
          metadata_json TEXT,
          deleted_at TEXT NOT NULL,
          expires_at TEXT NOT NULL
        );
        CREATE INDEX IF NOT EXISTS trash_items_expires_idx ON trash_items(expires_at);
        CREATE INDEX IF NOT EXISTS trash_items_deleted_idx ON trash_items(deleted_at DESC, id DESC);
        CREATE INDEX IF NOT EXISTS trash_items_kind_idx ON trash_items(entity_kind, deleted_at DESC);
      `)
    },
  })

  return {
    async put(input: PutTrashItemInput): Promise<TrashItemSummary> {
      const id = nextId('trash')
      const deletedAt = now()
      const retentionDays = Math.max(1, Math.floor(input.retentionDays ?? DEFAULT_TRASH_RETENTION_DAYS))
      const deletedMs = Date.parse(deletedAt)
      const expiresAt = new Date((Number.isNaN(deletedMs) ? Date.now() : deletedMs) + retentionDays * MS_PER_DAY).toISOString()
      const metadataJson = input.metadata ? JSON.stringify(input.metadata) : null

      await engine.transact({ actor: TRASH_ACTOR, reason: 'trash.put' }, async tx => {
        tx.database.prepare(`
          INSERT INTO trash_items (id, entity_kind, entity_id, display_name, payload_json, metadata_json, deleted_at, expires_at)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        `).run(id, input.entityKind, input.entityId, input.displayName, input.payloadJson, metadataJson, deletedAt, expiresAt)
        tx.recordOperations([{ store: 'trash', kind: 'create', entityId: id, entityType: `trash.${input.entityKind}` }])
      })

      return {
        id,
        entityKind: input.entityKind,
        entityId: input.entityId,
        displayName: input.displayName,
        ...(input.metadata ? { metadata: input.metadata } : {}),
        deletedAt,
        expiresAt,
      }
    },

    async list(input?: ListTrashItemsInput): Promise<TrashItemSummary[]> {
      const limit = Math.max(1, Math.min(200, Math.floor(input?.limit ?? 100)))
      const cutoff = now()
      return engine.read(db => {
        const rows = input?.entityKind
          ? db.prepare(`
              SELECT id, entity_kind, entity_id, display_name, metadata_json, deleted_at, expires_at
              FROM trash_items
              WHERE entity_kind = ? AND expires_at > ?
              ORDER BY deleted_at DESC, id DESC
              LIMIT ?
            `).all(input.entityKind, cutoff, limit) as TrashRow[]
          : db.prepare(`
              SELECT id, entity_kind, entity_id, display_name, metadata_json, deleted_at, expires_at
              FROM trash_items
              WHERE expires_at > ?
              ORDER BY deleted_at DESC, id DESC
              LIMIT ?
            `).all(cutoff, limit) as TrashRow[]
        return rows.map(toSummary)
      })
    },

    async get(id: string): Promise<TrashItemRecord | null> {
      return engine.read(db => {
        const row = db.prepare(`
          SELECT id, entity_kind, entity_id, display_name, payload_json, metadata_json, deleted_at, expires_at
          FROM trash_items
          WHERE id = ?
        `).get(id) as TrashRow | undefined
        if (!row || typeof row.payload_json !== 'string') return null
        return {
          ...toSummary(row),
          payloadJson: row.payload_json,
        }
      })
    },

    async remove(id: string): Promise<boolean> {
      const exists = await engine.read(db => Boolean(db.prepare('SELECT 1 FROM trash_items WHERE id = ?').get(id)))
      if (!exists) return false
      await engine.transact({ actor: TRASH_ACTOR, reason: 'trash.remove' }, async tx => {
        tx.database.prepare('DELETE FROM trash_items WHERE id = ?').run(id)
        tx.recordOperations([{ store: 'trash', kind: 'delete', entityId: id, entityType: 'trash.item' }])
      })
      return true
    },

    async empty(): Promise<number> {
      const count = await engine.read(db => Number(db.prepare('SELECT COUNT(*) AS n FROM trash_items').get()!.n))
      if (count === 0) return 0
      await engine.transact({ actor: TRASH_ACTOR, reason: 'trash.empty' }, async tx => {
        tx.database.prepare('DELETE FROM trash_items').run()
        tx.recordOperations([{ store: 'trash', kind: 'delete', entityId: 'all', entityType: 'trash.item' }])
      })
      return count
    },

    async purgeExpired(): Promise<number> {
      const cutoff = now()
      const count = await engine.read(db => Number(db.prepare('SELECT COUNT(*) AS n FROM trash_items WHERE expires_at <= ?').get(cutoff)!.n))
      if (count === 0) return 0
      await engine.transact({ actor: TRASH_ACTOR, reason: 'trash.purgeExpired' }, async tx => {
        tx.database.prepare('DELETE FROM trash_items WHERE expires_at <= ?').run(cutoff)
        tx.recordOperations([{ store: 'trash', kind: 'delete', entityId: 'expired', entityType: 'trash.item' }])
      })
      return count
    },
  }
}

export type TrashStore = ReturnType<typeof createTrashStore>
