import { useEffect, useId, useState } from 'react'
import { Copy, Eye, EyeOff, RefreshCw, Terminal } from 'lucide-react'
import { Button, Toggle } from '@loom-studio/ui'
import type { StudioApi } from '../../shared/api/studio-api.js'
import type { Translator } from '../../shared/i18n/index.js'
import { notify } from '../../shared/notifications/index.js'
import { useDeveloperPreferencesStore } from '../../shared/studio-shell/developer-preferences-store.js'
import { SettingsGroup, SettingsPage, SettingsRow, settingsPrimitiveStyles as styles } from './settings-primitives.js'

export function DeveloperSettingsView(props: {
  developerBridgeSettingsApi?: Pick<StudioApi['settings'], 'getDeveloperBridge' | 'updateDeveloperBridge'>
  t: Translator
}) {
  const idPrefix = useId()
  const creatorDebugToolsEnabled = useDeveloperPreferencesStore(state => state.creatorDebugToolsEnabled)
  const setCreatorDebugToolsEnabled = useDeveloperPreferencesStore(state => state.setCreatorDebugToolsEnabled)

  const [devBridgeSettings, setDevBridgeSettings] = useState<{ enabled: boolean; token: string | null }>()
  const [devBridgeSaving, setDevBridgeSaving] = useState(false)
  const [showDevToken, setShowDevToken] = useState(false)

  useEffect(() => {
    if (!props.developerBridgeSettingsApi) return
    let cancelled = false
    void props.developerBridgeSettingsApi.getDeveloperBridge().then(result => {
      if (cancelled) return
      setDevBridgeSettings(result)
    }).catch(() => undefined)
    return () => { cancelled = true }
  }, [props.developerBridgeSettingsApi])

  return (
    <SettingsPage>
      <SettingsGroup title={props.t('settings.groupCreatorDebug')}>
        <SettingsRow
          settingId="creatorDebugTools"
          title={props.t('settings.creatorDebugTools')}
          description={props.t('settings.creatorDebugToolsDesc')}
          control={(
            <Toggle
              checked={creatorDebugToolsEnabled}
              label={props.t('settings.creatorDebugTools')}
              onChange={setCreatorDebugToolsEnabled}
            />
          )}
        />
      </SettingsGroup>

      {props.developerBridgeSettingsApi && devBridgeSettings ? (
        <SettingsGroup title={props.t('settings.groupDeveloperBridge')}>
          <SettingsRow
            settingId="devBridgeEnabled"
            title={props.t('settings.devBridgeEnabled')}
            description={props.t('settings.devBridgeEnabledDesc')}
            control={(
              <Toggle
                disabled={devBridgeSaving}
                checked={devBridgeSettings.enabled}
                label={props.t('settings.devBridgeEnabled')}
                onChange={nextEnabled => {
                  setDevBridgeSaving(true)
                  void props.developerBridgeSettingsApi!.updateDeveloperBridge({ enabled: nextEnabled })
                    .then(updated => {
                      setDevBridgeSettings(updated)
                      notify.success(nextEnabled ? '已开启外部 CLI 接入' : '已关闭外部 CLI 接入')
                    })
                    .catch(error => notify.failure('更新外部 CLI 接入设置失败', error))
                    .finally(() => setDevBridgeSaving(false))
                }}
              />
            )}
          />
          {devBridgeSettings.enabled && devBridgeSettings.token ? (
            <>
              <SettingsRow
                layout="stacked"
                htmlFor={`${idPrefix}-dev-token`}
                title={props.t('settings.devBridgeToken')}
                control={(
                  <div className={styles.tokenRow}>
                    <input
                      id={`${idPrefix}-dev-token`}
                      className={styles.input}
                      readOnly
                      type={showDevToken ? 'text' : 'password'}
                      value={devBridgeSettings.token}
                      aria-label={props.t('settings.devBridgeToken')}
                    />
                    <Button
                      type="button"
                      onClick={() => setShowDevToken(prev => !prev)}
                    >
                      {showDevToken ? <EyeOff aria-hidden="true" size={14} /> : <Eye aria-hidden="true" size={14} />}
                      {showDevToken ? props.t('settings.devBridgeTokenHide') : props.t('settings.devBridgeTokenShow')}
                    </Button>
                    <Button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(devBridgeSettings.token!)
                          .then(() => notify.success('已复制访问令牌'))
                          .catch(error => notify.failure('复制令牌失败', error))
                      }}
                    >
                      <Copy aria-hidden="true" size={14} />
                      {props.t('settings.devBridgeTokenCopy')}
                    </Button>
                    <Button
                      type="button"
                      disabled={devBridgeSaving}
                      onClick={() => {
                        setDevBridgeSaving(true)
                        void props.developerBridgeSettingsApi!.updateDeveloperBridge({ regenerateToken: true })
                          .then(updated => {
                            setDevBridgeSettings(updated)
                            notify.success('已重新生成访问令牌，旧令牌立即失效')
                          })
                          .catch(error => notify.failure('重新生成令牌失败', error))
                          .finally(() => setDevBridgeSaving(false))
                      }}
                    >
                      <RefreshCw aria-hidden="true" size={14} />
                      {props.t('settings.devBridgeTokenRegenerate')}
                    </Button>
                  </div>
                )}
              />
              <SettingsRow
                layout="stacked"
                title={props.t('settings.devBridgeEnvCommand')}
                control={(
                  <div className={styles.codeRow}>
                    <code>export LOOM_DEV_TOKEN=&quot;{showDevToken ? devBridgeSettings.token : '••••••••••••'}&quot;</code>
                    <Button
                      type="button"
                      onClick={() => {
                        void navigator.clipboard.writeText(`export LOOM_DEV_TOKEN="${devBridgeSettings.token!}"`)
                          .then(() => notify.success('已复制环境变量命令'))
                          .catch(error => notify.failure('复制命令失败', error))
                      }}
                    >
                      <Terminal aria-hidden="true" size={14} />
                      {props.t('settings.devBridgeCopyEnvCommand')}
                    </Button>
                  </div>
                )}
              />
            </>
          ) : null}
        </SettingsGroup>
      ) : null}
    </SettingsPage>
  )
}
