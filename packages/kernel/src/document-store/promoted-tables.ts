import type { DatabaseSync } from 'node:sqlite'
import { isJsonObject, type JsonValue } from '@loom-studio/shared'
import type { DocumentMeta, DocumentRecord, ListDocumentsInput, PageResult } from './types.js'
import { readDocumentPage } from './pagination.js'

export const PROMOTED_ENTITY_TABLES = {
  'airp.cardSource': 'cards',
  'airp.providerProfile': 'provider_profiles',
  'airp.extensionInstallation': 'extension_installation_records',
  'airp.loomScript': 'loom_scripts',
} as const

export type PromotedDocumentType = keyof typeof PROMOTED_ENTITY_TABLES
export type PromotedTableName = (typeof PROMOTED_ENTITY_TABLES)[PromotedDocumentType]

const PROMOTED_ENTRIES = Object.entries(PROMOTED_ENTITY_TABLES) as Array<[PromotedDocumentType, PromotedTableName]>

export function isPromotedDocumentType(type: string): type is PromotedDocumentType {
  return Object.hasOwn(PROMOTED_ENTITY_TABLES, type)
}

export function createPromotedTablesSchema(database: DatabaseSync): void {
  database.exec(`
CREATE TABLE IF NOT EXISTS cards (
  id TEXT PRIMARY KEY,
  artifact_id TEXT,
  name TEXT NOT NULL DEFAULT '',
  user_name TEXT,
  description TEXT,
  version INTEGER NOT NULL,
  content_json TEXT NOT NULL,
  meta_json TEXT NOT NULL,
  owner_extension_id TEXT,
  updated_at TEXT NOT NULL,
  deleted_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_cards_artifact_id ON cards(artifact_id);
CREATE INDEX IF NOT EXISTS idx_cards_updated_at ON cards(updated_at);

CREATE TABLE IF NOT EXISTS provider_profiles (
  id TEXT PRIMARY KEY,
  provider_extension_id TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL,
  content_json TEXT NOT NULL,
  meta_json TEXT NOT NULL,
  owner_extension_id TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_provider_profiles_ext ON provider_profiles(provider_extension_id);

CREATE TABLE IF NOT EXISTS extension_installation_records (
  id TEXT PRIMARY KEY,
  package_id TEXT NOT NULL DEFAULT '',
  package_version TEXT NOT NULL DEFAULT '',
  target_kind TEXT NOT NULL DEFAULT 'global',
  target_card_id TEXT,
  version INTEGER NOT NULL,
  content_json TEXT NOT NULL,
  meta_json TEXT NOT NULL,
  owner_extension_id TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_ext_installation_records_package ON extension_installation_records(package_id);
CREATE INDEX IF NOT EXISTS idx_ext_installation_records_target ON extension_installation_records(target_kind, target_card_id);

CREATE TABLE IF NOT EXISTS loom_scripts (
  id TEXT PRIMARY KEY,
  owner_kind TEXT NOT NULL DEFAULT '',
  owner_id TEXT,
  file_name TEXT NOT NULL DEFAULT '',
  version INTEGER NOT NULL,
  content_json TEXT NOT NULL,
  meta_json TEXT NOT NULL,
  owner_extension_id TEXT,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_loom_scripts_owner ON loom_scripts(owner_kind, owner_id);
  `)
  ensurePromotedTablesColumns(database)
}
export function ensurePromotedTablesColumns(database: DatabaseSync): void {
  const cardCols = new Set(
    (database.prepare('PRAGMA table_info(cards)').all() as Array<{ name?: string }>)
      .map(row => row.name)
      .filter((name): name is string => typeof name === 'string'),
  )
  if (!cardCols.has('deleted_at')) {
    database.exec('ALTER TABLE cards ADD COLUMN deleted_at TEXT')
  }
  database.exec(`
CREATE INDEX IF NOT EXISTS idx_cards_deleted_at ON cards(deleted_at);
CREATE INDEX IF NOT EXISTS idx_cards_active_updated ON cards(updated_at) WHERE deleted_at IS NULL;
CREATE INDEX IF NOT EXISTS idx_cards_deleted_only ON cards(deleted_at) WHERE deleted_at IS NOT NULL;
  `)
}

export function migrateDocumentsToPromotedTables(database: DatabaseSync): {
  cards: number
  providerProfiles: number
  extensionInstallations: number
  loomScripts: number
  purgedTombstones: number
} {
  createPromotedTablesSchema(database)

  const docCols = new Set(
    (database.prepare('PRAGMA table_info(documents)').all() as Array<{ name?: string }>)
      .map(row => row.name)
      .filter((name): name is string => typeof name === 'string'),
  )
  const hasTombstoned = docCols.has('tombstoned')
  const activeClause = hasTombstoned ? 'AND tombstoned = 0' : ''

  const counts = {
    cards: 0,
    providerProfiles: 0,
    extensionInstallations: 0,
    loomScripts: 0,
    purgedTombstones: 0,
  }

  for (const [docType] of PROMOTED_ENTRIES) {
    const rows = database
      .prepare(`SELECT id, type, version, content_json, meta_json FROM documents WHERE type = ? ${activeClause} ORDER BY rowid`)
      .all(docType) as Array<{
        id: string
        type: string
        version: number
        content_json: string
        meta_json: string
      }>

    for (const row of rows) {
      const doc: DocumentRecord = {
        id: row.id,
        type: row.type,
        version: row.version,
        content: JSON.parse(row.content_json) as JsonValue,
        meta: JSON.parse(row.meta_json) as DocumentMeta,
      }
      if (doc.meta.tombstone) continue
      upsertPromotedDocument(database, doc)
      if (docType === 'airp.cardSource') counts.cards += 1
      else if (docType === 'airp.providerProfile') counts.providerProfiles += 1
      else if (docType === 'airp.extensionInstallation') counts.extensionInstallations += 1
      else if (docType === 'airp.loomScript') counts.loomScripts += 1
    }

    database.prepare('DELETE FROM documents WHERE type = ?').run(docType)
  }

  if (hasTombstoned) {
    const deleted = database.prepare('DELETE FROM documents WHERE tombstoned = 1').run()
    counts.purgedTombstones = Number(deleted.changes ?? 0)
  }

  return counts
}

function asString(value: unknown, fallback = ''): string {
  return typeof value === 'string' ? value : fallback
}

function asNullableString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null
}

export function upsertPromotedDocument(database: DatabaseSync, document: DocumentRecord): void {
  const contentJson = JSON.stringify(document.content)
  const metaJson = JSON.stringify(document.meta)
  const ownerExt = document.meta.ownerExtensionId ?? null
  const updatedAt = document.meta.updatedAt
  const obj = isJsonObject(document.content) ? document.content : {}

  switch (document.type) {
    case 'airp.cardSource': {
      database.prepare(`
        INSERT INTO cards (id, artifact_id, name, user_name, description, version, content_json, meta_json, owner_extension_id, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          artifact_id = excluded.artifact_id,
          name = excluded.name,
          user_name = excluded.user_name,
          description = excluded.description,
          version = excluded.version,
          content_json = excluded.content_json,
          meta_json = excluded.meta_json,
          owner_extension_id = excluded.owner_extension_id,
          updated_at = excluded.updated_at
      `).run(
        document.id,
        asNullableString(obj.artifactId),
        asString(obj.name),
        asNullableString(obj.userName),
        asNullableString(obj.description),
        document.version,
        contentJson,
        metaJson,
        ownerExt,
        updatedAt,
      )
      return
    }
    case 'airp.providerProfile': {
      database.prepare(`
        INSERT INTO provider_profiles (id, provider_extension_id, display_name, version, content_json, meta_json, owner_extension_id, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          provider_extension_id = excluded.provider_extension_id,
          display_name = excluded.display_name,
          version = excluded.version,
          content_json = excluded.content_json,
          meta_json = excluded.meta_json,
          owner_extension_id = excluded.owner_extension_id,
          updated_at = excluded.updated_at
      `).run(
        document.id,
        asString(obj.providerExtensionId),
        asString(obj.displayName),
        document.version,
        contentJson,
        metaJson,
        ownerExt,
        updatedAt,
      )
      return
    }
    case 'airp.extensionInstallation': {
      const target = isJsonObject(obj.target) ? obj.target : {}
      database.prepare(`
        INSERT INTO extension_installation_records (id, package_id, package_version, target_kind, target_card_id, version, content_json, meta_json, owner_extension_id, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          package_id = excluded.package_id,
          package_version = excluded.package_version,
          target_kind = excluded.target_kind,
          target_card_id = excluded.target_card_id,
          version = excluded.version,
          content_json = excluded.content_json,
          meta_json = excluded.meta_json,
          owner_extension_id = excluded.owner_extension_id,
          updated_at = excluded.updated_at
      `).run(
        document.id,
        asString(obj.packageId),
        asString(obj.packageVersion),
        asString(target.kind, 'global'),
        target.kind === 'card' ? asNullableString(target.cardId) : null,
        document.version,
        contentJson,
        metaJson,
        ownerExt,
        updatedAt,
      )
      return
    }
    case 'airp.loomScript': {
      const owner = isJsonObject(obj.owner) ? obj.owner : {}
      const ownerKind = asString(owner.kind)
      const ownerId = ownerKind === 'card'
        ? asNullableString(owner.cardId)
        : ownerKind === 'preset'
          ? asNullableString(owner.presetId)
          : ownerKind === 'extension'
            ? asNullableString(owner.installationId ?? owner.packageId)
            : null
      database.prepare(`
        INSERT INTO loom_scripts (id, owner_kind, owner_id, file_name, version, content_json, meta_json, owner_extension_id, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT(id) DO UPDATE SET
          owner_kind = excluded.owner_kind,
          owner_id = excluded.owner_id,
          file_name = excluded.file_name,
          version = excluded.version,
          content_json = excluded.content_json,
          meta_json = excluded.meta_json,
          owner_extension_id = excluded.owner_extension_id,
          updated_at = excluded.updated_at
      `).run(
        document.id,
        ownerKind,
        ownerId,
        asString(obj.fileName),
        document.version,
        contentJson,
        metaJson,
        ownerExt,
        updatedAt,
      )
      return
    }
  }
}

export function getPromotedDocumentById(database: DatabaseSync, id: string): DocumentRecord | undefined {
  for (const [docType, table] of PROMOTED_ENTRIES) {
    const activeFilter = table === 'cards' ? ' AND deleted_at IS NULL' : ''
    const row = database
      .prepare(`SELECT id, version, content_json, meta_json FROM ${table} WHERE id = ?${activeFilter}`)
      .get(id) as { id: string; version: number; content_json: string; meta_json: string } | undefined
    if (row) {
      return {
        id: row.id,
        type: docType,
        version: row.version,
        content: JSON.parse(row.content_json) as JsonValue,
        meta: JSON.parse(row.meta_json) as DocumentMeta,
      }
    }
  }
  return undefined
}

export function deletePromotedDocumentById(database: DatabaseSync, id: string, type: PromotedDocumentType): void {
  const table = PROMOTED_ENTITY_TABLES[type]
  database.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id)
}

export function listPromotedDocuments(
  database: DatabaseSync,
  type: PromotedDocumentType,
  input?: ListDocumentsInput,
): PageResult<DocumentRecord> {
  const table = PROMOTED_ENTITY_TABLES[type]
  const page = readDocumentPage(input)
  const clauses: string[] = ['rowid > ?']
  if (table === 'cards') clauses.push('deleted_at IS NULL')
  const values: Array<string | number> = [page.after]

  if (input?.ownerExtensionId) {
    clauses.push('owner_extension_id = ?')
    values.push(input.ownerExtensionId)
  }
  if (input?.ownerInstallationId === null) {
    clauses.push("json_extract(meta_json, '$.ownerInstallationId') IS NULL")
  } else if (input?.ownerInstallationId !== undefined) {
    clauses.push("json_extract(meta_json, '$.ownerInstallationId') = ?")
    values.push(input.ownerInstallationId)
  }

  const where = `WHERE ${clauses.join(' AND ')}`
  const rows = database
    .prepare(`SELECT rowid AS position, id, version, content_json, meta_json FROM ${table} ${where} ORDER BY rowid LIMIT ?`)
    .all(...values, page.limit + 1) as Array<{
      position: number
      id: string
      version: number
      content_json: string
      meta_json: string
    }>

  const items: DocumentRecord[] = rows.slice(0, page.limit).map(row => ({
    id: row.id,
    type,
    version: row.version,
    content: JSON.parse(row.content_json) as JsonValue,
    meta: JSON.parse(row.meta_json) as DocumentMeta,
  }))

  return {
    items,
    nextCursor: rows.length > page.limit ? page.cursor(Number(rows[page.limit - 1]!.position)) : undefined,
  }
}

export function listAllTablesDocuments(
  database: DatabaseSync,
  input?: ListDocumentsInput,
): PageResult<DocumentRecord> {
  const page = readDocumentPage(input)
  const clauses: string[] = []
  const values: Array<string | number> = []

  if (input?.ownerExtensionId) {
    clauses.push('owner_extension_id = ?')
    values.push(input.ownerExtensionId)
  }
  if (input?.ownerInstallationId === null) {
    clauses.push("json_extract(meta_json, '$.ownerInstallationId') IS NULL")
  } else if (input?.ownerInstallationId !== undefined) {
    clauses.push("json_extract(meta_json, '$.ownerInstallationId') = ?")
    values.push(input.ownerInstallationId)
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : ''
  const unionParts: string[] = [
    `SELECT id, type, version, content_json, meta_json, owner_extension_id FROM documents`,
    ...PROMOTED_ENTRIES.map(([docType, table]) =>
      `SELECT id, '${docType}' AS type, version, content_json, meta_json, owner_extension_id FROM ${table}${table === 'cards' ? ' WHERE deleted_at IS NULL' : ''}`,
    ),
  ]

  const allRows = database
    .prepare(`SELECT id, type, version, content_json, meta_json FROM (${unionParts.join(' UNION ALL ')}) ${where} ORDER BY type, id`)
    .all(...values) as Array<{
      id: string
      type: string
      version: number
      content_json: string
      meta_json: string
    }>

  const start = page.after
  const slice = allRows.slice(start, start + page.limit)
  const items: DocumentRecord[] = slice.map(row => ({
    id: row.id,
    type: row.type,
    version: row.version,
    content: JSON.parse(row.content_json) as JsonValue,
    meta: JSON.parse(row.meta_json) as DocumentMeta,
  }))

  return {
    items,
    nextCursor: start + page.limit < allRows.length ? page.cursor(start + page.limit) : undefined,
  }
}

export function listCardBindingsFromCardsTable(
  database: DatabaseSync,
  resourceId: string,
): Array<{ id: string; name: string }> {
  return database.prepare(`
    SELECT id, name
    FROM cards
    WHERE deleted_at IS NULL AND EXISTS (
      SELECT 1 FROM json_each(cards.content_json, '$.promptResourceIds')
      WHERE json_each.type = 'text' AND json_each.value = ?
    )
    ORDER BY rowid
  `).all(resourceId) as Array<{ id: string; name: string }>
}
