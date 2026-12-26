import { useEffect, useId, useState } from 'react'
import { DatabaseBackup, FileText, RotateCcw, Save } from 'lucide-react'
import { Button, Toggle } from '@loom-studio/ui'
import type { StudioApi } from '../../shared/api/studio-api.js'
import type { Translator } from '../../shared/i18n/index.js'
import { notify } from '../../shared/notifications/index.js'
import { SettingsGroup, SettingsPage, SettingsRow, settingsPrimitiveStyles as styles } from './settings-primitives.js'

type BackupSettingsState = {
  enabled: boolean
  retentionDays: number
  backupDirectory?: string
  effectiveBackupDirectory: string
}

export function DataSettingsView(props: {
  backupSettingsApi?: Pick<StudioApi['settings'], 'getBackup' | 'updateBackup'>
  onCreateBackup?(): Promise<void>
  onOpenLogs?(): void
  onRerunOnboarding?(): void
  t: Translator
}) {
  const idPrefix = useId()
  const [backingUp, setBackingUp] = useState(false)
  const [backupSettings, setBackupSettings] = useState<BackupSettingsState>()
  const [backupRetentionDraft, setBackupRetentionDraft] = useState('7')
  const [backupDirDraft, setBackupDirDraft] = useState('')
  const [backupSaving, setBackupSaving] = useState(false)

  useEffect(() => {
    if (!props.backupSettingsApi) return
    let cancelled = false
    void props.backupSettingsApi.getBackup().then(result => {
      if (cancelled) return
      setBackupSettings(result)
      setBackupRetentionDraft(String(result.retentionDays))
      setBackupDirDraft(result.backupDirectory ?? '')
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [props.backupSettingsApi])

  const backupDirty = Boolean(
    backupSettings && (
      backupRetentionDraft !== String(backupSettings.retentionDays)
      || backupDirDraft.trim() !== (backupSettings.backupDirectory ?? '')
    ),
  )

  return (
    <SettingsPage>
      {backupSettings && props.backupSettingsApi ? (
        <SettingsGroup title={props.t('settings.groupAutoBackup')}>
          <SettingsRow
            settingId="autoBackupEnabled"
            title={props.t('settings.autoBackupEnabled')}
            description={props.t('settings.autoBackupEnabledDesc')}
            control={(
              <Toggle
                disabled={backupSaving}
                checked={backupSettings.enabled}
                label={props.t('settings.autoBackupEnabled')}
                onChange={nextEnabled => {
                  setBackupSaving(true)
                  void props.backupSettingsApi!.updateBackup({ enabled: nextEnabled })
                    .then(updated => {
                      setBackupSettings(updated)
                      notify.success(nextEnabled ? '已开启每日自动冷备' : '已关闭每日自动冷备')
                    })
                    .catch(error => notify.failure('保存备份策略失败', error))
                    .finally(() => setBackupSaving(false))
                }}
              />
            )}
          />
          <SettingsRow
            settingId="autoBackupRetention"
            htmlFor={`${idPrefix}-backup-retention`}
            title={props.t('settings.autoBackupRetention')}
            description={props.t('settings.autoBackupRetentionDesc')}
            control={(
              <input
                id={`${idPrefix}-backup-retention`}
                className={`${styles.input} ${styles.numberInput}`}
                type="number"
                min={1}
                max={365}
                step={1}
                disabled={backupSaving}
                value={backupRetentionDraft}
                onChange={event => setBackupRetentionDraft(event.target.value)}
              />
            )}
          />
          <SettingsRow
            settingId="autoBackupDirectory"
            htmlFor={`${idPrefix}-backup-dir`}
            title={props.t('settings.autoBackupDirectory')}
            description={backupSettings.effectiveBackupDirectory}
            control={(
              <input
                id={`${idPrefix}-backup-dir`}
                className={styles.input}
                type="text"
                disabled={backupSaving}
                placeholder={backupSettings.effectiveBackupDirectory}
                value={backupDirDraft}
                onChange={event => setBackupDirDraft(event.target.value)}
              />
            )}
          />
          {backupDirty ? (
            <div className={styles.formActions}>
              <Button
                type="button"
                disabled={backupSaving}
                onClick={() => {
                  const parsedDays = Math.max(1, Math.min(365, Math.floor(Number(backupRetentionDraft) || backupSettings.retentionDays)))
                  const nextDir = backupDirDraft.trim()
                  setBackupSaving(true)
                  void props.backupSettingsApi!.updateBackup({
                    retentionDays: parsedDays,
                    backupDirectory: nextDir,
                  })
                    .then(updated => {
                      setBackupSettings(updated)
                      setBackupRetentionDraft(String(updated.retentionDays))
                      setBackupDirDraft(updated.backupDirectory ?? '')
                      notify.success('已保存自动冷备策略')
                    })
                    .catch(error => notify.failure('保存备份策略失败', error))
                    .finally(() => setBackupSaving(false))
                }}
              >
                <Save aria-hidden="true" size={15} />
                {props.t('settings.autoBackupSave')}
              </Button>
            </div>
          ) : null}
        </SettingsGroup>
      ) : null}

      {(props.onCreateBackup || props.onOpenLogs || props.onRerunOnboarding) ? (
        <SettingsGroup title={props.t('settings.maintenance')}>
          {props.onCreateBackup ? (
            <SettingsRow
              settingId="backupDatabase"
              title={props.t('settings.backupDatabase')}
              description={props.t('settings.backupDatabaseDesc')}
              control={(
                <Button
                  type="button"
                  disabled={backingUp}
                  onClick={() => {
                    setBackingUp(true)
                    void props.onCreateBackup!().finally(() => setBackingUp(false))
                  }}
                >
                  <DatabaseBackup aria-hidden="true" size={15} />
                  {backingUp ? props.t('settings.backingUp') : props.t('settings.backupDatabase')}
                </Button>
              )}
            />
          ) : null}
          {props.onOpenLogs ? (
            <SettingsRow
              settingId="openLogsReport"
              title={props.t('settings.openLogsReport')}
              description={props.t('settings.openLogsReportDesc')}
              control={(
                <Button type="button" onClick={props.onOpenLogs}>
                  <FileText aria-hidden="true" size={15} />
                  {props.t('settings.openLogsReport')}
                </Button>
              )}
            />
          ) : null}
          {props.onRerunOnboarding ? (
            <SettingsRow
              settingId="rerunOnboarding"
              title={props.t('settings.rerunOnboarding')}
              description={props.t('settings.rerunOnboardingDesc')}
              control={(
                <Button type="button" onClick={props.onRerunOnboarding}>
                  <RotateCcw aria-hidden="true" size={15} />
                  {props.t('settings.rerunOnboarding')}
                </Button>
              )}
            />
          ) : null}
        </SettingsGroup>
      ) : null}
    </SettingsPage>
  )
}
