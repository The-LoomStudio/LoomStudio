import { existsSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { afterEach, describe, expect, it } from 'vitest'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createBackupSettingsStore } from '@loom-studio/kernel/platform'
import { createId, nowIso } from '@loom-studio/shared'
import { createStudioBackupService } from '../../../apps/studio-server/src/backup/backup-service.js'

const directories: string[] = []
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'loom-stage-b-'))
  directories.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

function seedLegacyV2Database(dbFile: string): void {
  const db = new DatabaseSync(dbFile)
  try {
    db.exec(`
      CREATE TABLE schema_migrations (namespace TEXT PRIMARY KEY, version INTEGER NOT NULL);
      CREATE TABLE changesets (
        id TEXT PRIMARY KEY, created_at TEXT NOT NULL, committed_at TEXT,
        created_by_json TEXT NOT NULL, reason TEXT, correlation_id TEXT,
        call_id TEXT, parent_call_id TEXT, operations_json TEXT NOT NULL
      );
      CREATE TABLE documents (
        id TEXT PRIMARY KEY, type TEXT NOT NULL, version INTEGER NOT NULL,
        content_json TEXT NOT NULL, meta_json TEXT NOT NULL,
        owner_extension_id TEXT, tombstoned INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
      );
      CREATE TABLE document_revisions (
        document_id TEXT NOT NULL, version INTEGER NOT NULL, type TEXT NOT NULL,
        content_json TEXT NOT NULL, meta_json TEXT NOT NULL,
        changeset_id TEXT NOT NULL, created_at TEXT NOT NULL, created_by_json TEXT NOT NULL,
        PRIMARY KEY (document_id, version), FOREIGN KEY (document_id) REFERENCES documents(id)
      );
      INSERT INTO schema_migrations (namespace, version) VALUES ('platform.data-engine', 1);
      INSERT INTO schema_migrations (namespace, version) VALUES ('platform.documents', 2);
    `)

    const meta = JSON.stringify({
      createdAt: '2026-12-01T00:00:00.000Z',
      updatedAt: '2026-12-01T00:00:00.000Z',
      createdBy: { kind: 'user', id: 'u1' },
      updatedBy: { kind: 'user', id: 'u1' },
    })
    const insertDoc = db.prepare(
      'INSERT INTO documents (id, type, version, content_json, meta_json, owner_extension_id, tombstoned, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )
    const insertRev = db.prepare(
      'INSERT INTO document_revisions (document_id, version, type, content_json, meta_json, changeset_id, created_at, created_by_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
    )

    // Active promoted entities
    const cardContent = JSON.stringify({
      artifactId: 'art-card-1',
      name: 'Aria',
      userName: 'Traveler',
      description: 'Chronicler',
      promptResourceIds: ['lore-1'],
    })
    insertDoc.run('card-1', 'airp.cardSource', 3, cardContent, meta, null, 0, '2026-12-01T00:00:00.000Z')
    insertRev.run('card-1', 3, 'airp.cardSource', cardContent, meta, 'chg-1', '2026-12-01T00:00:00.000Z', '{"kind":"user","id":"u1"}')

    insertDoc.run(
      'prov-1',
      'airp.providerProfile',
      2,
      JSON.stringify({ providerExtensionId: 'openai-compat', displayName: 'My OpenAI', config: {}, enabledModelIds: ['gpt-5'] }),
      meta,
      null,
      0,
      '2026-12-01T00:00:00.000Z',
    )
    insertDoc.run(
      'ext-inst-1',
      'airp.extensionInstallation',
      1,
      JSON.stringify({ packageId: 'official.story-memory', packageVersion: '1.0.0', target: { kind: 'global' } }),
      meta,
      null,
      0,
      '2026-12-01T00:00:00.000Z',
    )
    insertDoc.run(
      'script-1',
      'airp.loomScript',
      1,
      JSON.stringify({ owner: { kind: 'card', cardId: 'card-1' }, fileName: 'hud.loom.ts', source: '// script' }),
      meta,
      null,
      0,
      '2026-12-01T00:00:00.000Z',
    )

    // Active non-promoted config document
    insertDoc.run(
      'user-profiles',
      'airp.userProfiles',
      1,
      JSON.stringify({ profiles: [] }),
      meta,
      null,
      0,
      '2026-12-01T00:00:00.000Z',
    )

    // Tombstoned documents (should be purged on v2 -> v3 migration)
    insertDoc.run('card-deleted', 'airp.cardSource', 2, JSON.stringify({ name: 'Ghost' }), meta, null, 1, '2026-12-01T00:00:00.000Z')
    insertDoc.run('old-cfg-deleted', 'airp.userProfiles', 2, JSON.stringify({}), meta, null, 1, '2026-12-01T00:00:00.000Z')
  } finally {
    db.close()
  }
}

describe('Stage B3 + B4: v2 -> v3 lossless migration, promoted entity tables, hard-delete, and no global optimistic locking', () => {
  it('backs up v2 DB, migrates promoted core entities into dedicated tables, drops document_revisions, and purges tombstones', async () => {
    const dir = tempDir()
    const dbFile = join(dir, 'studio.sqlite')
    seedLegacyV2Database(dbFile)

    const engine = createSqliteDataEngine({ filename: dbFile, createId, now: nowIso })
    try {
      expect(engine.readSchemaVersion('platform.documents')).toBe(2)

      // Pre-migration cold backup
      const backupSettings = createBackupSettingsStore({
        filename: join(dir, 'backup.json'),
        defaultBackupDirectory: join(dir, 'backups'),
      })
      const backupService = createStudioBackupService({
        databaseFile: dbFile,
        dataEngine: engine,
        settings: backupSettings,
        now: nowIso,
      })
      const backup = await backupService.createBackup('pre-stage-b-v3')
      expect(existsSync(backup.path)).toBe(true)

      // Opening DocumentStore runs v2 -> v3 migration atomically
      const store = createSqliteDocumentStore({ engine })
      expect(engine.readSchemaVersion('platform.documents')).toBe(3)

      // document_revisions must be dropped
      const revTable = engine.database
        .prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = 'document_revisions'")
        .get()
      expect(revTable).toBeUndefined()

      // Promoted tables have migrated active rows with indexed columns
      const cardRow = engine.database.prepare('SELECT id, artifact_id, name, version FROM cards WHERE id = ?').get('card-1') as
        | { id: string; artifact_id: string; name: string; version: number }
        | undefined
      expect(cardRow).toEqual({ id: 'card-1', artifact_id: 'art-card-1', name: 'Aria', version: 3 })

      const provRow = engine.database.prepare('SELECT id, provider_extension_id, display_name FROM provider_profiles WHERE id = ?').get('prov-1') as
        | { id: string; provider_extension_id: string; display_name: string }
        | undefined
      expect(provRow).toEqual({ id: 'prov-1', provider_extension_id: 'openai-compat', display_name: 'My OpenAI' })

      const instRow = engine.database.prepare('SELECT id, package_id, target_kind FROM extension_installation_records WHERE id = ?').get('ext-inst-1') as
        | { id: string; package_id: string; target_kind: string }
        | undefined
      expect(instRow).toEqual({ id: 'ext-inst-1', package_id: 'official.story-memory', target_kind: 'global' })

      const scriptRow = engine.database.prepare('SELECT id, owner_kind, owner_id, file_name FROM loom_scripts WHERE id = ?').get('script-1') as
        | { id: string; owner_kind: string; owner_id: string; file_name: string }
        | undefined
      expect(scriptRow).toEqual({ id: 'script-1', owner_kind: 'card', owner_id: 'card-1', file_name: 'hud.loom.ts' })

      // Remaining documents table only has the non-promoted active config document
      const remainingDocs = engine.database.prepare('SELECT id, type FROM documents').all() as Array<{ id: string; type: string }>
      expect(remainingDocs).toEqual([{ id: 'user-profiles', type: 'airp.userProfiles' }])

      // listCardBindings queries the cards table directly
      expect(await store.listCardBindings({ type: 'airp.cardSource', resourceId: 'lore-1' })).toEqual([
        { id: 'card-1', name: 'Aria' },
      ])

      // Stale numeric expectedVersion does NOT throw optimistic-lock conflict
      const updated = await store.write({
        id: 'card-1',
        type: 'airp.cardSource',
        expectedVersion: 1, // stale (actual is 3)
        content: { artifactId: 'art-card-1', name: 'Aria Updated', promptResourceIds: ['lore-1'] },
      })
      expect(updated.documents[0]?.version).toBe(4)

      // Hard-delete physically removes the row from cards table
      await store.delete({ id: 'card-1', expectedVersion: 1 })
      expect(await store.get('card-1')).toBeNull()
      expect(engine.database.prepare('SELECT COUNT(*) AS count FROM cards').get()).toEqual({ count: 0 })

      // revertChangeset reports unsupported cleanly
      await expect(store.revertChangeset({ actor: { kind: 'client', id: 'u1' }, changesetId: 'chg-1' }))
        .rejects.toThrow('Document revision history has been removed')
    } finally {
      await engine.close()
    }
  })
})
