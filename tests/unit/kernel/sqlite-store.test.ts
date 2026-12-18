import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createSqliteDocumentStore } from '@loom-studio/kernel/document-store'
import { createId, nowIso } from '@loom-studio/shared'
import { mkdtemp, rm } from 'node:fs/promises'
import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { describe, expect, it } from 'vitest'

describe('sqlite document store', () => {
  it('creates schema version 3 with promoted entity tables, indexes, and WAL mode', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-docstore-'))
    const filename = join(dir, 'store.sqlite')

    try {
      const store = createSqliteDocumentStore({ filename })
      await store.close()
      const database = new DatabaseSync(filename)
      const migrations = database.prepare('SELECT namespace, version FROM schema_migrations ORDER BY namespace').all()
      const journal = database.prepare('PRAGMA journal_mode').get() as { journal_mode: string }
      const objects = database.prepare("SELECT type, name FROM sqlite_master WHERE name NOT LIKE 'sqlite_%' ORDER BY type, name").all()
      const changesetColumns = database.prepare('PRAGMA table_info(changesets)').all() as Array<{ name: string }>
      database.close()

      expect(migrations).toEqual([
        { namespace: 'platform.data-engine', version: 1 },
        { namespace: 'platform.documents', version: 3 },
      ])
      expect(journal.journal_mode).toBe('wal')
      expect(changesetColumns.map(column => column.name)).toContain('committed_at')
      expect(objects).toEqual([
        { type: 'index', name: 'idx_cards_active_updated' },
        { type: 'index', name: 'idx_cards_artifact_id' },
        { type: 'index', name: 'idx_cards_deleted_at' },
        { type: 'index', name: 'idx_cards_deleted_only' },
        { type: 'index', name: 'idx_cards_updated_at' },
        { type: 'index', name: 'idx_documents_owner' },
        { type: 'index', name: 'idx_documents_type' },
        { type: 'index', name: 'idx_ext_installation_records_package' },
        { type: 'index', name: 'idx_ext_installation_records_target' },
        { type: 'index', name: 'idx_loom_scripts_owner' },
        { type: 'index', name: 'idx_provider_profiles_ext' },
        { type: 'table', name: 'cards' },
        { type: 'table', name: 'changesets' },
        { type: 'table', name: 'documents' },
        { type: 'table', name: 'extension_installation_records' },
        { type: 'table', name: 'loom_scripts' },
        { type: 'table', name: 'provider_profiles' },
        { type: 'table', name: 'schema_migrations' },
      ])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects an unsupported document schema version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-docstore-'))
    const filename = join(dir, 'store.sqlite')

    try {
      const legacy = new DatabaseSync(filename)
      legacy.exec(`
        CREATE TABLE schema_migrations (namespace TEXT PRIMARY KEY, version INTEGER NOT NULL);
        INSERT INTO schema_migrations (namespace, version) VALUES ('platform.documents', 1);
      `)
      legacy.close()

      expect(() => createSqliteDocumentStore({ filename })).toThrow(expect.objectContaining({
        code: 'document.sqlite_schema_unsupported',
        message: 'Unsupported platform.documents migration from version 1 to 3',
      }))
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rolls back a failed migration without advancing the schema version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-docstore-'))
    const filename = join(dir, 'store.sqlite')

    try {
      const incompatible = new DatabaseSync(filename)
      incompatible.exec('CREATE TABLE documents (id TEXT PRIMARY KEY);')
      incompatible.close()

      expect(() => createSqliteDocumentStore({ filename })).toThrow()

      const inspected = new DatabaseSync(filename)
      const migrations = inspected.prepare('SELECT namespace, version FROM schema_migrations ORDER BY namespace').all()
      const tables = inspected.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      const indexes = inspected.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name").all()
      inspected.close()

      expect(migrations).toEqual([{ namespace: 'platform.data-engine', version: 1 }])
      expect(tables).toEqual([
        { name: 'changesets' },
        { name: 'documents' },
        { name: 'schema_migrations' },
      ])
      expect(indexes).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects an incomplete unversioned schema without advancing the schema version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-docstore-'))
    const filename = join(dir, 'store.sqlite')

    try {
      const incomplete = new DatabaseSync(filename)
      incomplete.exec(`
        CREATE TABLE documents (
          id TEXT PRIMARY KEY, type TEXT NOT NULL, version INTEGER NOT NULL,
          content_json TEXT NOT NULL, meta_json TEXT NOT NULL, owner_extension_id TEXT,
          tombstoned INTEGER NOT NULL DEFAULT 0, updated_at TEXT NOT NULL
        );
        CREATE TABLE document_revisions (
          document_id TEXT NOT NULL, version INTEGER NOT NULL, type TEXT NOT NULL,
          content_json TEXT NOT NULL, meta_json TEXT NOT NULL, changeset_id TEXT NOT NULL,
          created_at TEXT NOT NULL, PRIMARY KEY (document_id, version)
        );
        CREATE TABLE changesets (
          id TEXT PRIMARY KEY, created_at TEXT NOT NULL, created_by_json TEXT NOT NULL,
          reason TEXT, correlation_id TEXT, call_id TEXT, parent_call_id TEXT,
          operations_json TEXT NOT NULL
        );
      `)
      incomplete.close()

      expect(() => createSqliteDocumentStore({ filename }))
        .toThrow('SQLite table changesets is missing required columns: committed_at')

      const inspected = new DatabaseSync(filename)
      const schemaTable = inspected.prepare("SELECT name FROM sqlite_master WHERE name = 'schema_migrations'").get()
      const tables = inspected.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
      const indexes = inspected.prepare("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'idx_%' ORDER BY name").all()
      inspected.close()

      expect(schemaTable).toBeUndefined()
      expect(tables).toEqual([
        { name: 'changesets' },
        { name: 'document_revisions' },
        { name: 'documents' },
      ])
      expect(indexes).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects databases created by a newer document schema version', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-docstore-'))
    const filename = join(dir, 'store.sqlite')

    try {
      const newer = new DatabaseSync(filename)
      newer.exec(`
        CREATE TABLE schema_migrations (namespace TEXT PRIMARY KEY, version INTEGER NOT NULL);
        INSERT INTO schema_migrations (namespace, version) VALUES ('platform.documents', 4);
      `)
      newer.close()

      expect(() => createSqliteDocumentStore({ filename })).toThrow(expect.objectContaining({
        code: 'data.sqlite_schema_newer',
        message: 'SQLite schema platform.documents@4 is newer than supported version 3',
      }))

      const inspected = new DatabaseSync(filename)
      const version = inspected.prepare('SELECT version FROM schema_migrations WHERE namespace = ?').get('platform.documents') as { version: number }
      const journal = inspected.prepare('PRAGMA journal_mode').get() as { journal_mode: string }
      inspected.close()

      expect(version.version).toBe(4)
      expect(journal.journal_mode).toBe('wal')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('persists current documents across store instances without historical revisions', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-docstore-'))
    const filename = join(dir, 'store.sqlite')

    try {
      const first = createSqliteDocumentStore({ filename })
      const created = await first.write({
        id: 'doc-1',
        type: 'example.note',
        content: { text: 'v1' },
        expectedVersion: 'new',
      })
      const updated = await first.write({
        id: 'doc-1',
        type: 'example.note',
        content: { text: 'v2' },
        expectedVersion: 1,
      })
      await first.close()

      const second = createSqliteDocumentStore({ filename })
      const current = await second.get('doc-1')
      const oldRevision = await second.get('doc-1', { version: 1 })
      const currentRevision = await second.get('doc-1', { version: 2 })
      const changeset = await second.getChangeset(updated.changesetId)
      const listed = await second.list({ type: 'example.note' })
      await second.close()

      expect(created.operations[0]).toMatchObject({ kind: 'create', toVersion: 1 })
      expect(updated.operations[0]).toMatchObject({ kind: 'update', fromVersion: 1, toVersion: 2 })
      expect(current).toMatchObject({ id: 'doc-1', version: 2, content: { text: 'v2' } })
      expect(oldRevision).toBeNull()
      expect(currentRevision).toEqual(current)
      expect(changeset).toMatchObject({ id: updated.changesetId, operations: updated.operations })
      expect(listed.items).toHaveLength(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('uses the shared data engine changeset id and leaves an external engine open', async () => {
    let nextId = 0
    const engine = createSqliteDataEngine({
      filename: ':memory:',
      createId: prefix => `${prefix}-${++nextId}`,
      now: () => '2026-08-12T00:00:00.000Z',
    })
    const store = createSqliteDocumentStore({ engine })
    const engineCommits: string[] = []
    const documentCommits: string[] = []
    engine.subscribeCommits(commit => engineCommits.push(commit.changesetId))
    store.subscribeCommits(commit => documentCommits.push(commit.changesetId))

    const written = await store.write({
      id: 'shared-doc',
      type: 'example.note',
      content: { ok: true },
      expectedVersion: 'new',
    })

    expect(written.changesetId).toBe(written.commit.changesetId)
    expect(engineCommits).toEqual([written.changesetId])
    expect(documentCommits).toEqual([written.changesetId])

    const mixed = await engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
      tx.recordOperations([
        {
          store: 'documents',
          kind: 'update',
          entityId: 'shared-doc',
          entityType: 'example.note',
          fromVersion: 1,
          toVersion: 1,
        },
        {
          store: 'agent',
          kind: 'create',
          entityId: 'message-1',
          entityType: 'agent.message',
        },
      ])
    })
    await expect(store.revertChangeset({
      changesetId: mixed.commit.changesetId,
      actor: { kind: 'system', id: 'test' },
    })).rejects.toMatchObject({ code: 'document.revert_unsupported' })

    await store.close()
    await expect(engine.read(database => database.prepare('SELECT 1 AS ok').get())).resolves.toEqual({ ok: 1 })
    await engine.close()
  })

  it('serializes concurrent public operations around an open transaction', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-docstore-'))
    const filename = join(dir, 'store.sqlite')

    try {
      const store = createSqliteDocumentStore({ filename })
      let releaseTransaction!: () => void
      const transactionGate = new Promise<void>(resolve => {
        releaseTransaction = resolve
      })
      let transactionStarted!: () => void
      const started = new Promise<void>(resolve => {
        transactionStarted = resolve
      })

      const transaction = store.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
        await tx.write({
          id: 'transaction-doc',
          type: 'example.note',
          content: { committed: false },
          expectedVersion: 'new',
        })
        transactionStarted()
        await transactionGate
      })
      await started

      const concurrentRead = store.get('transaction-doc')
      const concurrentWrite = store.write({
        id: 'concurrent-doc',
        type: 'example.note',
        content: { committed: true },
        expectedVersion: 'new',
      })
      let readSettled = false
      let writeSettled = false
      void concurrentRead.finally(() => {
        readSettled = true
      })
      void concurrentWrite.finally(() => {
        writeSettled = true
      })
      await Promise.resolve()

      expect(readSettled).toBe(false)
      expect(writeSettled).toBe(false)
      releaseTransaction()

      await expect(transaction).resolves.toMatchObject({ changeset: { operations: [{ documentId: 'transaction-doc' }] } })
      await expect(concurrentRead).resolves.toMatchObject({ id: 'transaction-doc' })
      await expect(concurrentWrite).resolves.toMatchObject({ documents: [{ id: 'concurrent-doc' }] })
      await store.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('waits for queued work, rejects new work, and makes repeated close await the same engine shutdown', async () => {
    const store = createSqliteDocumentStore({ filename: ':memory:' })
    let release!: () => void
    const gate = new Promise<void>(resolve => { release = resolve })
    const transaction = store.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
      await gate
      await tx.write({ id: 'drain', type: 'test', content: { ok: true }, expectedVersion: 'new' })
      return 'done'
    })
    const firstClose = store.close()
    const secondClose = store.close()

    await expect(store.get('after-close-request')).rejects.toMatchObject({ code: 'data.engine_closed' })
    release()
    await expect(transaction).resolves.toMatchObject({ value: 'done' })
    await expect(firstClose).resolves.toBeUndefined()
    await expect(secondClose).resolves.toBeUndefined()
    await expect(store.get('after-close')).rejects.toMatchObject({ code: 'data.engine_closed' })
  })

  it('hard-deletes documents out of reads and lists', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-docstore-'))
    const filename = join(dir, 'store.sqlite')

    try {
      const store = createSqliteDocumentStore({ filename })
      await store.write({
        id: 'doc-delete',
        type: 'example.note',
        content: { ok: true },
        expectedVersion: 'new',
      })
      const deleted = await store.delete({
        id: 'doc-delete',
        expectedVersion: 1,
        reason: 'test delete',
      })
      const hidden = await store.get('doc-delete')
      const included = await store.get('doc-delete', { includeTombstone: true })
      const revision = await store.get('doc-delete', { version: 1 })
      const listed = await store.list({ type: 'example.note' })
      await store.close()

      expect(deleted.operations[0]).toMatchObject({ kind: 'delete', fromVersion: 1, toVersion: 2 })
      expect(hidden).toBeNull()
      expect(included).toBeNull()
      expect(revision).toBeNull()
      expect(listed.items).toHaveLength(0)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('allows an explicitly empty Document participant only inside a non-empty composite transaction', async () => {
    let sequence = 0
    const engine = createSqliteDataEngine({
      filename: ':memory:',
      createId: prefix => `${prefix}-${++sequence}`,
      now: () => '2026-08-27T00:00:00.000Z',
    })
    const store = createSqliteDocumentStore({ engine })
    const operation = {
      store: 'test.lifecycle',
      kind: 'update' as const,
      entityId: 'scope-1',
      entityType: 'scope',
      fromVersion: 1,
      toVersion: 2,
    }

    await expect(engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
      tx.recordOperations([operation])
      return await store.participateTransaction(tx, async () => 'strict')
    })).rejects.toMatchObject({ code: 'document.transaction_empty' })

    const result = await engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
      tx.recordOperations([operation])
      return await store.participateTransaction(tx, async () => 'allowed', { allowEmpty: true })
    })

    expect(result.value).toMatchObject({ value: 'allowed', changeset: { operations: [] } })
    expect(result.commit.operations).toEqual([operation])
    engine.close()
  })

  it('rolls back writes when a transaction fails', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-docstore-'))
    const filename = join(dir, 'store.sqlite')

    try {
      const store = createSqliteDocumentStore({ filename })

      await expect(store.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
        await tx.write({
          id: 'rolled-back',
          type: 'example.note',
          content: { ok: false },
          expectedVersion: 'new',
        })
        throw new Error('stop transaction')
      })).rejects.toThrow('stop transaction')

      expect(await store.get('rolled-back')).toBeNull()
      store.close()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('attaches upfront DataCommitOperation.scope tags on document writes and deletes', async () => {
    let sequence = 0
    const engine = createSqliteDataEngine({
      filename: ':memory:',
      createId: prefix => `${prefix}-${++sequence}`,
      now: () => '2026-11-17T00:00:00.000Z',
    })
    const store = createSqliteDocumentStore({ engine })
    const observedScopes: Array<Record<string, unknown> | undefined> = []
    const subscription = engine.subscribeCommits(commit => {
      observedScopes.push(...commit.operations.map(op => op.scope as Record<string, unknown> | undefined))
    })

    try {
      await store.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
        await tx.write({
          id: 'card-1',
          type: 'airp.cardSource',
          content: { name: 'Card' },
          expectedVersion: 'new',
        })
        await tx.write({
          id: 'rule-1',
          type: 'airp.textTransformRule',
          meta: {
            ownerExtensionId: 'pkg.ext',
            ownerInstallationId: 'extension-installation:["card","card-1","pkg.ext"]',
          },
          content: {
            scope: { kind: 'timeline', timelineId: 'tl-9' },
          },
          expectedVersion: 'new',
        })
        await tx.write({
          id: 'extension-installation:["card","card-2","pkg.a"]',
          type: 'airp.extensionInstallation',
          content: {
            packageId: 'pkg.a',
            target: { kind: 'card', cardId: 'card-2' },
          },
          expectedVersion: 'new',
        })
        await tx.write({
          id: 'mismatch-1',
          type: 'airp.agentTool',
          meta: {
            ownerExtensionId: 'pkg.other',
            ownerInstallationId: 'extension-installation:["card","card-1","pkg.ext"]',
          },
          content: { label: 'Tool' },
          expectedVersion: 'new',
        })
      })

      await store.delete({
        id: 'card-1',
        expectedVersion: 1,
        actor: { kind: 'system', id: 'test' },
      })

      expect(observedScopes).toEqual([
        { store: 'documents', entityId: 'card-1', entityType: 'airp.cardSource', version: 1, cardId: 'card-1' },
        {
          store: 'documents',
          entityId: 'rule-1',
          entityType: 'airp.textTransformRule',
          version: 1,
          cardId: 'card-1',
          timelineId: 'tl-9',
          installationId: 'extension-installation:["card","card-1","pkg.ext"]',
        },
        {
          store: 'documents',
          entityId: 'extension-installation:["card","card-2","pkg.a"]',
          entityType: 'airp.extensionInstallation',
          version: 1,
          cardId: 'card-2',
          installationId: 'extension-installation:["card","card-2","pkg.a"]',
        },
        undefined,
        { store: 'documents', entityId: 'card-1', entityType: 'airp.cardSource', version: 2, cardId: 'card-1' },
      ])
    } finally {
      subscription.dispose()
      await engine.close()
    }
  })
})
