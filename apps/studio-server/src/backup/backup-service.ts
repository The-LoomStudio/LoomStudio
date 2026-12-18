import { existsSync } from 'node:fs'
import { mkdir, readdir, stat, unlink } from 'node:fs/promises'
import { join } from 'node:path'
import type { SqliteDataEngine } from '@loom-studio/kernel/data-engine'
import type { BackupSettingsStore, BackupSettingsUpdateInput, BackupSettingsView } from '@loom-studio/kernel/platform'
import type { Logger } from '@loom-studio/logging'

export type BackupKind = 'auto' | 'manual' | 'migration'

export type BackupEntry = {
  filename: string
  path: string
  sizeBytes: number
  kind: BackupKind
  createdAt: string
}

export type BackupReceipt = {
  filename: string
  path: string
  sizeBytes: number
}

export type AutoBackupRunResult =
  | { created: true; backup: BackupReceipt; pruned: number }
  | { created: false; reason: 'disabled' | 'unsupported' | 'new-database' | 'already-backed-up-today'; pruned: number }

export type StudioBackupService = {
  getSettings(): BackupSettingsView
  updateSettings(input: BackupSettingsUpdateInput): BackupSettingsView
  createBackup(prefix?: string): Promise<BackupReceipt>
  listBackups(): Promise<BackupEntry[]>
  runDailyAutoBackupIfNeeded(databaseExistedBeforeOpen: boolean): Promise<AutoBackupRunResult>
}

const AUTO_PREFIX = 'auto-'
const MANUAL_PREFIX = 'studio-backup'
const AUTO_FILE_RE = /^auto-(\d{4}-\d{2}-\d{2})-.+\.sqlite$/

function localDateKey(date: Date): string {
  const year = date.getFullYear()
  const month = String(date.getMonth() + 1).padStart(2, '0')
  const day = String(date.getDate()).padStart(2, '0')
  return `${year}-${month}-${day}`
}

function classifyBackupKind(filename: string): BackupKind {
  if (filename.startsWith(AUTO_PREFIX)) return 'auto'
  if (filename.startsWith('pre-')) return 'migration'
  return 'manual'
}

export function createStudioBackupService(options: {
  databaseFile: string
  dataEngine: SqliteDataEngine
  settings: BackupSettingsStore
  now(): string
  logger?: Logger
}): StudioBackupService {
  let backupSequence = 0
  let backupQueue = Promise.resolve()

  function enqueue<T>(work: () => Promise<T>): Promise<T> {
    const run = backupQueue.then(work)
    backupQueue = run.then(() => undefined, () => undefined)
    return run
  }

  async function writeBackup(prefix: string): Promise<BackupReceipt> {
    if (options.databaseFile === ':memory:') {
      throw Object.assign(new Error('In-memory SQLite databases cannot be backed up'), { code: 'data.backup_unsupported' })
    }
    const backupDir = options.settings.resolveBackupDirectory()
    await mkdir(backupDir, { recursive: true })
    const stamp = options.now().replace(/[:.]/g, '-')
    let filename: string
    let path: string
    do {
      backupSequence += 1
      filename = `${prefix}-${stamp}-${backupSequence}.sqlite`
      path = join(backupDir, filename)
    } while (existsSync(path))
    await options.dataEngine.backup(path)
    const info = await stat(path)
    return { filename, path, sizeBytes: info.size }
  }

  async function pruneAutoBackups(backupDir: string, retentionDays: number): Promise<number> {
    let entries: string[]
    try {
      entries = await readdir(backupDir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return 0
      throw error
    }
    const autoFiles = entries
      .filter(name => AUTO_FILE_RE.test(name))
      .sort()
      .reverse()
    if (autoFiles.length <= retentionDays) return 0

    // Group by calendar day (newest days first); keep the newest `retentionDays` days of auto backups.
    const keptDays = new Set<string>()
    const toDelete: string[] = []
    for (const filename of autoFiles) {
      const match = AUTO_FILE_RE.exec(filename)
      const day = match?.[1]
      if (!day) continue
      if (keptDays.has(day) || keptDays.size < retentionDays) {
        keptDays.add(day)
      } else {
        toDelete.push(filename)
      }
    }
    let pruned = 0
    for (const filename of toDelete) {
      try {
        await unlink(join(backupDir, filename))
        pruned += 1
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
          options.logger?.warn('Failed to prune expired auto backup', {
            event: 'backup.prune_failed',
            data: { filename, message: error instanceof Error ? error.message : String(error) },
          })
        }
      }
    }
    return pruned
  }

  return {
    getSettings: () => options.settings.get(),
    updateSettings: input => options.settings.update(input),
    createBackup: (prefix = MANUAL_PREFIX) => enqueue(() => writeBackup(prefix)),
    listBackups: async () => {
      const backupDir = options.settings.resolveBackupDirectory()
      let names: string[]
      try {
        names = await readdir(backupDir)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
        throw error
      }
      const items: BackupEntry[] = []
      for (const filename of names) {
        if (!filename.endsWith('.sqlite')) continue
        const path = join(backupDir, filename)
        try {
          const info = await stat(path)
          if (!info.isFile()) continue
          items.push({
            filename,
            path,
            sizeBytes: info.size,
            kind: classifyBackupKind(filename),
            createdAt: info.mtime.toISOString(),
          })
        } catch {
          // Ignore concurrently removed files.
        }
      }
      return items.sort((a, b) => b.createdAt.localeCompare(a.createdAt) || b.filename.localeCompare(a.filename))
    },
    runDailyAutoBackupIfNeeded: databaseExistedBeforeOpen => enqueue(async () => {
      if (options.databaseFile === ':memory:') {
        return { created: false, reason: 'unsupported', pruned: 0 }
      }
      const settings = options.settings.get()
      if (!settings.enabled) {
        return { created: false, reason: 'disabled', pruned: 0 }
      }
      if (!databaseExistedBeforeOpen) {
        return { created: false, reason: 'new-database', pruned: 0 }
      }
      const backupDir = settings.effectiveBackupDirectory
      const todayKey = localDateKey(new Date(options.now()))
      let existingNames: string[] = []
      try {
        existingNames = await readdir(backupDir)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
      }
      const todayPrefix = `${AUTO_PREFIX}${todayKey}-`
      if (existingNames.some(name => name.startsWith(todayPrefix) && name.endsWith('.sqlite'))) {
        const pruned = await pruneAutoBackups(backupDir, settings.retentionDays)
        return { created: false, reason: 'already-backed-up-today', pruned }
      }
      const backup = await writeBackup(`auto-${todayKey}`)
      const pruned = await pruneAutoBackups(backupDir, settings.retentionDays)
      options.logger?.info('Daily automatic SQLite backup created', {
        event: 'backup.auto_created',
        data: { filename: backup.filename, sizeBytes: backup.sizeBytes, pruned },
      })
      return { created: true, backup, pruned }
    }),
  }
}
