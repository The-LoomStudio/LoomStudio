import { useEffect, useId, useState, type FormEvent } from 'react'
import { Save } from 'lucide-react'
import { Button } from '@loom-studio/ui'
import type { NetworkSettings } from '../../shared/api/studio-api.js'
import type { Translator } from '../../shared/i18n/index.js'
import { SettingsGroup, SettingsPage, SettingsRow, settingsPrimitiveStyles as styles } from './settings-primitives.js'

export function resolveNetworkSettingsPayload(
  proxyMode: NetworkSettings['proxyMode'],
  proxyUrl?: string,
): { proxyMode: NetworkSettings['proxyMode']; proxyUrl?: string } {
  return {
    proxyMode,
    ...(proxyMode === 'manual' ? { proxyUrl } : {}),
  }
}

export function NetworkSettingsView(props: {
  busy: boolean
  networkSettings: NetworkSettings
  onUpdateNetworkSettings(value: { proxyMode: NetworkSettings['proxyMode']; proxyUrl?: string }): Promise<void>
  t: Translator
}) {
  const idPrefix = useId()
  const [networkError, setNetworkError] = useState<string>()
  const [proxyMode, setProxyMode] = useState(props.networkSettings.proxyMode)
  const [proxyUrl, setProxyUrl] = useState(props.networkSettings.proxyUrl ?? '')

  useEffect(() => {
    setProxyMode(props.networkSettings.proxyMode)
    setProxyUrl(props.networkSettings.proxyUrl ?? '')
  }, [props.networkSettings.proxyMode, props.networkSettings.proxyUrl])

  async function saveNetworkSettings(event: FormEvent) {
    event.preventDefault()
    setNetworkError(undefined)
    try {
      await props.onUpdateNetworkSettings(resolveNetworkSettingsPayload(proxyMode, proxyUrl))
    } catch (error) {
      setNetworkError(error instanceof Error ? error.message : String(error))
    }
  }

  return (
    <SettingsPage>
      <form onSubmit={event => { void saveNetworkSettings(event) }}>
        <SettingsGroup
          title={props.t('settings.groupProxy')}
          footer={props.networkSettings.systemProxyDetected
            ? props.t('settings.systemProxyDetected')
            : props.t('settings.systemProxyNotDetected')}
        >
          <SettingsRow
            settingId="proxyMode"
            htmlFor={`${idPrefix}-proxy-mode`}
            title={props.t('settings.proxyMode')}
            control={(
              <select
                id={`${idPrefix}-proxy-mode`}
                className={styles.select}
                disabled={props.busy}
                value={proxyMode}
                onChange={event => setProxyMode(event.target.value as NetworkSettings['proxyMode'])}
              >
                <option value="system">{props.t('settings.proxyModeSystem')}</option>
                <option value="direct">{props.t('settings.proxyModeDirect')}</option>
                <option value="manual">{props.t('settings.proxyModeManual')}</option>
              </select>
            )}
          />
          {proxyMode === 'manual' ? (
            <SettingsRow
              settingId="proxyUrl"
              htmlFor={`${idPrefix}-proxy-url`}
              title={props.t('settings.proxyUrl')}
              control={(
                <input
                  id={`${idPrefix}-proxy-url`}
                  className={styles.input}
                  disabled={props.busy}
                  required
                  placeholder="http://127.0.0.1:7890"
                  value={proxyUrl}
                  onChange={event => setProxyUrl(event.target.value)}
                />
              )}
            />
          ) : null}
          {networkError ? <p className={styles.inlineAlert} role="alert">{networkError}</p> : null}
          <div className={styles.formActions}>
            <Button disabled={props.busy || (proxyMode === 'manual' && !proxyUrl.trim())} type="submit">
              <Save aria-hidden="true" size={15} />
              {props.t('settings.saveNetwork')}
            </Button>
          </div>
        </SettingsGroup>
      </form>
    </SettingsPage>
  )
}
