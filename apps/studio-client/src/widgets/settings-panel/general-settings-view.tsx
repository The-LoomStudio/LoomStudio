import { useId } from 'react'
import { Toggle } from '@loom-studio/ui'
import type { ModelProfile, ProviderAccount } from '../../entities/index.js'
import type { Locale, Translator } from '../../shared/i18n/index.js'
import { localeLabels, supportedLocales } from '../../shared/i18n/index.js'
import { useAppearanceStore, type SendShortcut } from '../../shared/studio-shell/appearance-store.js'
import { useTokenDisplaySettings } from '../../shared/tokenizer/settings.js'
import { SettingsGroup, SettingsPage, SettingsRow, settingsPrimitiveStyles as styles } from './settings-primitives.js'

export function GeneralSettingsView(props: {
  busy: boolean
  locale: Locale
  localePending?: boolean
  shortcutsEnabled: boolean
  modelProfiles?: ModelProfile[]
  providerAccounts?: ProviderAccount[]
  defaultModel?: { providerProfileId: string; modelId: string } | null
  onChangeDefaultModel?(model: { providerProfileId: string; modelId: string } | null): Promise<void>
  onChangeLocale(locale: Locale): void
  t: Translator
}) {
  const idPrefix = useId()
  const tokenMultiplier = useTokenDisplaySettings(state => state.multiplier)
  const setTokenMultiplier = useTokenDisplaySettings(state => state.setMultiplier)
  const focusComposerOnStartup = useAppearanceStore(state => state.focusComposerOnStartup)
  const setFocusComposerOnStartup = useAppearanceStore(state => state.setFocusComposerOnStartup)
  const sendShortcut = useAppearanceStore(state => state.sendShortcut)
  const setSendShortcut = useAppearanceStore(state => state.setSendShortcut)

  const defaultModelValue = props.defaultModel
    ? `${props.defaultModel.providerProfileId}:${props.defaultModel.modelId}`
    : ''
  const accountNameById = new Map((props.providerAccounts ?? []).map(account => [account.id, account.displayName]))

  return (
    <SettingsPage>
      <SettingsGroup title={props.t('settings.groupBasic')}>
        <SettingsRow
          settingId="locale"
          htmlFor={`${idPrefix}-locale`}
          title={props.t('app.localeLabel')}
          control={(
            <select
              id={`${idPrefix}-locale`}
              className={styles.select}
              value={props.locale}
              disabled={props.localePending}
              aria-busy={props.localePending}
              onChange={event => props.onChangeLocale(event.target.value as Locale)}
            >
              {supportedLocales.map(locale => (
                <option key={locale} value={locale}>{localeLabels[locale]}</option>
              ))}
            </select>
          )}
        />
        {props.onChangeDefaultModel ? (
          <SettingsRow
            settingId="defaultModel"
            htmlFor={`${idPrefix}-default-model`}
            title={props.t('settings.defaultModel')}
            description={props.t('settings.defaultModelHelp')}
            control={(
              <select
                id={`${idPrefix}-default-model`}
                className={styles.select}
                value={defaultModelValue}
                disabled={props.busy}
                onChange={event => {
                  const value = event.target.value
                  if (!value) {
                    void props.onChangeDefaultModel?.(null)
                    return
                  }
                  const matched = (props.modelProfiles ?? []).find(profile => profile.id === value)
                  if (matched) {
                    void props.onChangeDefaultModel?.({
                      providerProfileId: matched.providerAccountId,
                      modelId: matched.providerModelId,
                    })
                  }
                }}
              >
                <option value="">{props.t('settings.defaultModelNone')}</option>
                {(props.modelProfiles ?? []).map(profile => {
                  const accountName = accountNameById.get(profile.providerAccountId)
                  return (
                    <option key={profile.id} value={profile.id}>
                      {accountName ? `${accountName} · ${profile.displayName}` : profile.displayName}
                    </option>
                  )
                })}
              </select>
            )}
          />
        ) : null}
        {!props.shortcutsEnabled ? (
          <SettingsRow
            settingId="sendShortcut"
            htmlFor={`${idPrefix}-send-shortcut`}
            title={props.t('settings.sendShortcut')}
            description={props.t('settings.sendShortcutHelp')}
            control={(
              <select
                id={`${idPrefix}-send-shortcut`}
                className={styles.select}
                value={sendShortcut}
                onChange={event => setSendShortcut(event.target.value as SendShortcut)}
              >
                <option value="enter">{props.t('settings.sendShortcutEnter')}</option>
                <option value="mod-enter">{props.t('settings.sendShortcutModEnter')}</option>
              </select>
            )}
          />
        ) : null}
      </SettingsGroup>

      <SettingsGroup title={props.t('settings.groupInteraction')}>
        <SettingsRow
          settingId="focusComposerOnStartup"
          title={props.t('settings.focusComposerOnStartup')}
          description={props.t('settings.focusComposerOnStartupHelp')}
          control={(
            <Toggle
              checked={focusComposerOnStartup}
              label={props.t('settings.focusComposerOnStartup')}
              onChange={setFocusComposerOnStartup}
            />
          )}
        />
        <SettingsRow
          settingId="tokenMultiplier"
          htmlFor={`${idPrefix}-token-multiplier`}
          title={props.t('tokens.displayMultiplier')}
          description={props.t('tokens.displayMultiplierHelp')}
          control={(
            <input
              id={`${idPrefix}-token-multiplier`}
              className={`${styles.input} ${styles.numberInput}`}
              aria-label={props.t('tokens.displayMultiplier')}
              type="number"
              min="0.01"
              step="0.05"
              value={tokenMultiplier}
              onChange={event => {
                const value = event.currentTarget.valueAsNumber
                if (Number.isFinite(value) && value > 0) setTokenMultiplier(value)
              }}
            />
          )}
        />
      </SettingsGroup>
    </SettingsPage>
  )
}
