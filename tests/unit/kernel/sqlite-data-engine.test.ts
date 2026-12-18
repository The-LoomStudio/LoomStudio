import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { DatabaseSync } from 'node:sqlite'
import { describe, expect, it, vi } from 'vitest'

function createTestEngine() {
  let nextId = 0
  let nextTime = 0
  return createSqliteDataEngine({
    filename: ':memory:',
    createId: prefix => `${prefix}-${++nextId}`,
    now: () => `2026-08-12T00:00:0${nextTime++}.000Z`,
  })
}

describe('sqlite data engine', () => {
  it('keeps nested reads consistent while another queued transaction waits', async () => {
    const engine = createTestEngine()
    engine.database.exec('CREATE TABLE snapshot_value (value INTEGER); INSERT INTO snapshot_value VALUES (1)')
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const read = () => engine.read(db => db.prepare('SELECT value FROM snapshot_value').get()!.value)
    try {
      const snapshot = engine.readSnapshot(async () => {
        const first = await read()
        entered.resolve()
        await release.promise
        return [first, await engine.readSnapshot(read)]
      })
      await entered.promise
      const writer = engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
        tx.database.exec('UPDATE snapshot_value SET value = 2')
        tx.recordOperations([{ store: 'test', kind: 'update', entityId: 'value', entityType: 'test' }])
      })
      release.resolve()
      expect(await snapshot).toEqual([1, 1])
      await writer
      expect(await read()).toBe(2)
    } finally { await engine.close() }
  })

  it('rejects writes inside a snapshot and clears failed and inherited snapshot authority', async () => {
    const engine = createTestEngine()
    const releaseInherited = Promise.withResolvers<void>()
    let inherited: Promise<unknown> | undefined
    const write = () => engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
      tx.recordOperations([{ store: 'test', kind: 'create', entityId: 'value', entityType: 'test' }])
    })
    try {
      await expect(engine.readSnapshot(async () => {
        inherited = releaseInherited.promise.then(write)
        await write()
      })).rejects.toMatchObject({ code: 'data.read_snapshot_write' })
      releaseInherited.resolve()
      await inherited
      expect(await engine.readSnapshot(() => engine.read(db => db.prepare('SELECT id FROM changesets').all()))).toHaveLength(1)
    } finally { await engine.close() }
  })

  it('does not pass a writers transaction guard to independently subscribed work', async () => {
    const engine = createTestEngine()
    let active = true
    let followup: Promise<unknown> | undefined
    const write = (id: string) => engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
      tx.recordOperations([{ store: 'test', kind: 'create', entityId: id, entityType: 'test' }])
    })
    engine.subscribeCommits(commit => {
      if (commit.operations[0]?.entityId !== 'parent') return
      active = false
      followup = write('subscriber')
    })
    try {
      await engine.withTransactionGuard(async () => { if (!active) throw new Error('Revoked') }, () => write('parent'))
      await followup
      expect(engine.database.prepare('SELECT id FROM changesets').all()).toHaveLength(2)
    } finally { await engine.close() }
  })

  it('rolls back a task whose guard is revoked during its transaction without affecting other tasks', async () => {
    const engine = createTestEngine()
    engine.database.exec('CREATE TABLE guarded_writes (id TEXT)')
    let active = true
    const guard = async () => { if (!active) throw new Error('Revoked') }
    const write = (id: string, revoke = false) => engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
      tx.database.prepare('INSERT INTO guarded_writes VALUES (?)').run(id)
      tx.recordOperations([{ store: 'test', kind: 'create', entityId: id, entityType: 'test' }])
      if (revoke) active = false
    })
    try {
      await expect(engine.withTransactionGuard(guard, () => write('rolled-back', true))).rejects.toThrow('Revoked')
      await write('independent')
      expect(engine.database.prepare('SELECT id FROM guarded_writes').all()).toEqual([{ id: 'independent' }])
      expect(engine.database.prepare('SELECT id FROM changesets').all()).toHaveLength(1)
    } finally { await engine.close() }
  })

  it('commits one journal fact after a successful transaction without storing entity content', async () => {
    const engine = createTestEngine()
    engine.initializeSchema({ namespace: 'test.notes', version: 1, initialize: database => database.exec('CREATE TABLE test_notes (id TEXT PRIMARY KEY, content TEXT NOT NULL)') })

    const observed = vi.fn()
    engine.subscribeCommits(observed)
    const result = await engine.transact({ actor: { kind: 'system', id: 'test' }, reason: 'test.write' }, async tx => {
      tx.database.prepare('INSERT INTO test_notes (id, content) VALUES (?, ?)').run('note-1', 'private body')
      tx.recordOperations([{
        store: 'test.notes',
        kind: 'create',
        entityId: 'note-1',
        entityType: 'note',
        toVersion: 1,
      }])
      return 'done'
    })

    const journal = engine.database.prepare('SELECT id, operations_json FROM changesets').get() as {
      id: string
      operations_json: string
    }
    expect(result.value).toBe('done')
    expect(result.commit).toMatchObject({
      changesetId: journal.id,
      reason: 'test.write',
      operations: [{ store: 'test.notes', entityId: 'note-1' }],
    })
    expect(journal.operations_json).not.toContain('private body')
    expect(observed).toHaveBeenCalledOnce()
    engine.close()
  })

  it('rolls back failed and empty transactions without notifying observers', async () => {
    const engine = createTestEngine()
    engine.initializeSchema({ namespace: 'test.notes', version: 1, initialize: database => database.exec('CREATE TABLE test_notes (id TEXT PRIMARY KEY)') })
    const observed = vi.fn()
    engine.subscribeCommits(observed)

    await expect(engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
      tx.database.prepare('INSERT INTO test_notes (id) VALUES (?)').run('failed')
      tx.recordOperations([{ store: 'test.notes', kind: 'create', entityId: 'failed', entityType: 'note' }])
      throw new Error('stop transaction')
    })).rejects.toThrow('stop transaction')

    await expect(engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
      tx.database.prepare('INSERT INTO test_notes (id) VALUES (?)').run('empty')
    })).rejects.toMatchObject({ code: 'data.transaction_empty' })

    expect(engine.database.prepare('SELECT id FROM test_notes').all()).toEqual([])
    expect(engine.database.prepare('SELECT id FROM changesets').all()).toEqual([])
    expect(observed).not.toHaveBeenCalled()
    engine.close()
  })

  it('isolates observer failures after commit', async () => {
    const engine = createTestEngine()
    const delivered = vi.fn()
    engine.subscribeCommits(() => {
      throw new Error('observer failed')
    })
    engine.subscribeCommits(delivered)

    await engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
      tx.database.exec('CREATE TABLE committed_value (id TEXT PRIMARY KEY)')
      tx.recordOperations([{ store: 'test', kind: 'create', entityId: 'value-1', entityType: 'value' }])
    })

    expect(delivered).toHaveBeenCalledOnce()
    expect(engine.database.prepare('SELECT id FROM changesets').all()).toHaveLength(1)
    engine.close()
  })

  it('initializes the current namespaced schema once and rejects mismatched versions', async () => {
    const engine = createTestEngine()
    const initialize = vi.fn(database => database.exec('CREATE TABLE current_rows (id TEXT)'))
    try {
      engine.initializeSchema({ namespace: 'test.current', version: 9, initialize })
      engine.initializeSchema({ namespace: 'test.current', version: 9, initialize })
      expect(initialize).toHaveBeenCalledOnce()
      expect(() => engine.initializeSchema({ namespace: 'test.current', version: 1, initialize })).toThrow('newer than supported version')
      expect(() => engine.initializeSchema({ namespace: 'test.current', version: 10, initialize })).toThrow('not supported')
      expect(() => engine.initializeSchema({ namespace: 'test.failed', version: 3, initialize: db => {
        db.exec('CREATE TABLE rolled_back (id TEXT)')
        throw new Error('initialization failed')
      } })).toThrow('initialization failed')
      expect(engine.database.prepare("SELECT name FROM sqlite_master WHERE name = 'rolled_back'").get()).toBeUndefined()
      expect(engine.database.prepare("SELECT version FROM schema_migrations WHERE namespace = 'test.failed'").get()).toBeUndefined()
      expect(engine.database.prepare("SELECT version FROM schema_migrations WHERE namespace = 'test.current'").get()).toEqual({ version: 9 })
    } finally { await engine.close() }
  })

  it('rejects reentrant calls to read and transact inside an active transaction', async () => {
    const engine = createTestEngine()
    engine.initializeSchema({ namespace: 'test.reentrancy', version: 1, initialize: database => database.exec('CREATE TABLE test_reentrancy (id TEXT PRIMARY KEY)') })

    await expect(engine.transact({ actor: { kind: 'system', id: 'test' } }, async () => {
      await engine.read(database => database.prepare('SELECT 1').get())
      return 'done'
    })).rejects.toMatchObject({ code: 'data.reentrant_transaction' })

    await expect(engine.transact({ actor: { kind: 'system', id: 'test' } }, async () => {
      await engine.transact({ actor: { kind: 'system', id: 'test' } }, async () => 'nested')
      return 'done'
    })).rejects.toMatchObject({ code: 'data.reentrant_transaction' })

    engine.close()
  })

  it('rejects operations after engine is closed', async () => {
    const engine = createTestEngine()
    engine.close()

    expect(() => engine.initializeSchema({ namespace: 'test.closed', version: 1, initialize: () => undefined })).toThrowError(
      expect.objectContaining({ code: 'data.engine_closed' }),
    )
    await expect(engine.read(database => database.prepare('SELECT 1').get())).rejects.toMatchObject({
      code: 'data.engine_closed',
    })
    await expect(engine.transact({ actor: { kind: 'system', id: 'test' } }, async () => 'test')).rejects.toMatchObject({
      code: 'data.engine_closed',
    })
  })

  it('drains an active operation before closing the database', async () => {
    const engine = createTestEngine()
    engine.initializeSchema({ namespace: 'test.drain', version: 1, initialize: database => database.exec('CREATE TABLE test_drain (id TEXT PRIMARY KEY)') })
    let release!: () => void
    const entered = new Promise<void>(resolve => {
      release = resolve
    })
    const operation = engine.read(async database => {
      await entered
      return database.prepare('SELECT 1 AS value').get()
    })
    const closing = engine.close()
    let settled = false
    void closing.then(() => { settled = true })
    await Promise.resolve()
    expect(settled).toBe(false)
    release()
    await expect(operation).resolves.toEqual({ value: 1 })
    await expect(closing).resolves.toBeUndefined()
    await expect(engine.read(() => 1)).rejects.toMatchObject({
      code: 'data.engine_closed',
    })
  })

  it('rejects backup on an in-memory database', async () => {
    const engine = createTestEngine()
    try {
      await expect(engine.backup('/tmp/unused-backup.sqlite')).rejects.toMatchObject({
        code: 'data.backup_unsupported',
      })
    } finally {
      await engine.close()
    }
  })

  it('creates an isolated SQLite backup via VACUUM INTO containing committed tables and rows', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'loom-sqlite-backup-'))
    const sourceFile = join(dir, 'source.sqlite')
    const backupFile = join(dir, 'nested', 'backups', 'snapshot.sqlite')
    let nextId = 0
    const engine = createSqliteDataEngine({
      filename: sourceFile,
      createId: prefix => `${prefix}-${++nextId}`,
      now: () => '2026-11-17T00:00:00.000Z',
    })
    try {
      engine.initializeSchema({
        namespace: 'test.backup',
        version: 1,
        initialize: db => db.exec('CREATE TABLE backup_items (id TEXT PRIMARY KEY, label TEXT NOT NULL)'),
      })
      await engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
        tx.database.prepare('INSERT INTO backup_items (id, label) VALUES (?, ?)').run('item-1', 'Committed')
        tx.recordOperations([{ store: 'test', kind: 'create', entityId: 'item-1', entityType: 'backup_item' }])
      })

      await engine.backup(backupFile)

      await engine.transact({ actor: { kind: 'system', id: 'test' } }, async tx => {
        tx.database.prepare('INSERT INTO backup_items (id, label) VALUES (?, ?)').run('item-2', 'Post-backup')
        tx.recordOperations([{ store: 'test', kind: 'create', entityId: 'item-2', entityType: 'backup_item' }])
      })

      const restored = new DatabaseSync(backupFile, { readOnly: true })
      try {
        expect(restored.prepare('PRAGMA integrity_check').get()).toEqual({ integrity_check: 'ok' })
        expect(restored.prepare('SELECT id, label FROM backup_items ORDER BY id').all()).toEqual([
          { id: 'item-1', label: 'Committed' },
        ])
        expect(restored.prepare('SELECT namespace, version FROM schema_migrations WHERE namespace = ?').get('test.backup')).toEqual({
          namespace: 'test.backup',
          version: 1,
        })
        expect(restored.prepare('SELECT COUNT(*) AS count FROM changesets').get()).toEqual({ count: 1 })
      } finally {
        restored.close()
      }
    } finally {
      await engine.close()
      await rm(dir, { recursive: true, force: true })
    }
  })
})
