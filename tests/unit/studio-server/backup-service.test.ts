import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { createSqliteDataEngine } from '@loom-studio/kernel/data-engine'
import { createBackupSettingsStore } from '@loom-studio/kernel/platform'
import { createId, nowIso } from '@loom-studio/shared'
import { createStudioBackupService } from '../../../apps/studio-server/src/backup/backup-service.js'

const directories: string[] = []
function tempDir() {
  const dir = mkdtempSync(join(tmpdir(), 'loom-backup-'))
  directories.push(dir)
  return dir
}

afterEach(() => {
  for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true })
})

describe('backup settings store and studio backup service', () => {
  it('defaults to auto backup enabled with 3 days retention and persists updates', () => {
    const dir = tempDir()
    const defaultDir = join(dir, 'backups')
    const store = createBackupSettingsStore({
      filename: join(dir, 'backup.json'),
      defaultBackupDirectory: defaultDir,
    })

    expect(store.get()).toEqual({
      enabled: true,
      retentionDays: 3,
      effectiveBackupDirectory: defaultDir,
    })

    const customDir = join(dir, 'custom-backups')
    const updated = store.update({ enabled: false, retentionDays: 7, backupDirectory: customDir })
    expect(updated).toEqual({
      enabled: false,
      retentionDays: 7,
      backupDirectory: customDir,
      effectiveBackupDirectory: customDir,
    })

    const reopened = createBackupSettingsStore({
      filename: join(dir, 'backup.json'),
      defaultBackupDirectory: defaultDir,
    })
    expect(reopened.get()).toEqual(updated)
  })

  it('creates one daily auto backup per day and prunes old auto backups while preserving manual and migration backups', async () => {
    const dir = tempDir()
    const dbFile = join(dir, 'studio.sqlite')
    const backupDir = join(dir, 'backups')
    const engine = createSqliteDataEngine({ filename: dbFile, createId, now: nowIso })
    try {
      let currentTime = '2026-12-10T09:00:00.000Z'
      const settings = createBackupSettingsStore({
        filename: join(dir, 'backup.json'),
        defaultBackupDirectory: backupDir,
      })
      const service = createStudioBackupService({
        databaseFile: dbFile,
        dataEngine: engine,
        settings,
        now: () => currentTime,
      })

      // New database skips daily auto-backup
      const skippedNew = await service.runDailyAutoBackupIfNeeded(false)
      expect(skippedNew).toEqual({ created: false, reason: 'new-database', pruned: 0 })

      // Manual & pre-migration backups should never be pruned
      const manual = await service.createBackup('studio-backup')
      const migration = await service.createBackup('pre-stage-b')
      expect(existsSync(manual.path)).toBe(true)
      expect(existsSync(migration.path)).toBe(true)

      // Day 1: creates daily backup
      const day1 = await service.runDailyAutoBackupIfNeeded(true)
      expect(day1.created).toBe(true)

      // Same day second start: skips
      const day1Again = await service.runDailyAutoBackupIfNeeded(true)
      expect(day1Again).toEqual({ created: false, reason: 'already-backed-up-today', pruned: 0 })

      // Days 2, 3, 4: on day 4, day 1 should be pruned (default retention = 3 days)
      currentTime = '2026-12-11T09:00:00.000Z'
      expect((await service.runDailyAutoBackupIfNeeded(true)).created).toBe(true)

      currentTime = '2026-12-12T09:00:00.000Z'
      expect((await service.runDailyAutoBackupIfNeeded(true)).created).toBe(true)

      currentTime = '2026-12-13T09:00:00.000Z'
      const day4 = await service.runDailyAutoBackupIfNeeded(true)
      expect(day4.created).toBe(true)
      expect(day4.pruned).toBe(1)

      const listed = await service.listBackups()
      const autoBackups = listed.filter(item => item.kind === 'auto')
      const manualBackups = listed.filter(item => item.kind === 'manual')
      const migrationBackups = listed.filter(item => item.kind === 'migration')

      expect(autoBackups).toHaveLength(3)
      expect(manualBackups).toHaveLength(1)
      expect(migrationBackups).toHaveLength(1)

      // Disabling auto backup skips creation
      service.updateSettings({ enabled: false })
      currentTime = '2026-12-14T09:00:00.000Z'
      const disabledRun = await service.runDailyAutoBackupIfNeeded(true)
      expect(disabledRun).toEqual({ created: false, reason: 'disabled', pruned: 0 })
    } finally {
      await engine.close()
    }
  })

  it('validates retentionDays bounds', () => {
    const dir = tempDir()
    const store = createBackupSettingsStore({
      filename: join(dir, 'backup.json'),
      defaultBackupDirectory: join(dir, 'backups'),
    })
    expect(() => store.update({ retentionDays: 0 })).toThrow('retentionDays')
    expect(() => store.update({ retentionDays: 400 })).toThrow('retentionDays')
    // Corrupted JSON fails clearly
    writeFileSync(join(dir, 'bad.json'), '{not-json')
    expect(() => createBackupSettingsStore({
      filename: join(dir, 'bad.json'),
      defaultBackupDirectory: join(dir, 'backups'),
    })).toThrow('Invalid backup settings JSON')
  })
})
