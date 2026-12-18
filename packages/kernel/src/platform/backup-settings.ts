import { readFileSync } from 'node:fs'
import { isAbsolute, resolve } from 'node:path'
import { writeJsonAtomicallySync } from './atomic-json.js'

export const DEFAULT_BACKUP_RETENTION_DAYS = 3
export const MIN_BACKUP_RETENTION_DAYS = 1
export const MAX_BACKUP_RETENTION_DAYS = 365

export type BackupSettings = {
  enabled: boolean
  retentionDays: number
  backupDirectory?: string
}

export type BackupSettingsUpdateInput = Partial<BackupSettings>

export type BackupSettingsView = BackupSettings & {
  effectiveBackupDirectory: string
}

export type BackupSettingsStore = {
  get(): BackupSettingsView
  update(input: BackupSettingsUpdateInput): BackupSettingsView
  resolveBackupDirectory(): string
}

export function createBackupSettingsStore(options: {
  filename: string
  defaultBackupDirectory: string
}): BackupSettingsStore {
  const defaultBackupDirectory = resolve(options.defaultBackupDirectory)
  let settings = readSettings(options.filename)

  return {
    get: () => toView(settings, defaultBackupDirectory),
    update: input => {
      const merged: BackupSettings = {
        enabled: input.enabled ?? settings.enabled,
        retentionDays: input.retentionDays ?? settings.retentionDays,
        ...(input.backupDirectory !== undefined
          ? { backupDirectory: input.backupDirectory }
          : settings.backupDirectory !== undefined
            ? { backupDirectory: settings.backupDirectory }
            : {}),
      }
      const next = normalizeSettings(merged)
      writeJsonAtomicallySync(options.filename, next)
      settings = next
      return toView(settings, defaultBackupDirectory)
    },
    resolveBackupDirectory: () => settings.backupDirectory ?? defaultBackupDirectory,
  }
}

function defaultSettings(): BackupSettings {
  return {
    enabled: true,
    retentionDays: DEFAULT_BACKUP_RETENTION_DAYS,
  }
}

function readSettings(filename: string): BackupSettings {
  let text: string
  try {
    text = readFileSync(filename, 'utf8')
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return defaultSettings()
    throw error
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(text)
  } catch {
    throw new Error('Invalid backup settings JSON')
  }
  return normalizeSettings(parsed as BackupSettings)
}

function normalizeSettings(input: BackupSettings): BackupSettings {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Invalid backup settings')
  }
  if (typeof input.enabled !== 'boolean') {
    throw new Error('Backup enabled flag must be a boolean')
  }
  if (
    typeof input.retentionDays !== 'number'
    || !Number.isInteger(input.retentionDays)
    || input.retentionDays < MIN_BACKUP_RETENTION_DAYS
    || input.retentionDays > MAX_BACKUP_RETENTION_DAYS
  ) {
    throw new Error(`Backup retentionDays must be an integer between ${MIN_BACKUP_RETENTION_DAYS} and ${MAX_BACKUP_RETENTION_DAYS}`)
  }
  const rawDir = typeof input.backupDirectory === 'string' ? input.backupDirectory.trim() : undefined
  if (rawDir !== undefined && rawDir.length > 0) {
    if (!isAbsolute(rawDir)) {
      throw new Error('Backup directory must be an absolute path')
    }
    return {
      enabled: input.enabled,
      retentionDays: input.retentionDays,
      backupDirectory: resolve(rawDir),
    }
  }
  return {
    enabled: input.enabled,
    retentionDays: input.retentionDays,
  }
}

function toView(settings: BackupSettings, defaultBackupDirectory: string): BackupSettingsView {
  return {
    ...settings,
    effectiveBackupDirectory: settings.backupDirectory ?? defaultBackupDirectory,
  }
}
