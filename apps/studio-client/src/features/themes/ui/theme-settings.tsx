import { isSharedAppearanceParameter, readSharedAppearanceParameter } from '../model/appearance-parameters.js'
import { useAppearanceStore } from '../../../shared/studio-shell/appearance-store.js'
import { useStudioLayoutStore } from '../../../shared/studio-shell/studio-layout-store.js'
import { useEffect, useState, type MouseEvent } from 'react'
import { Folder } from 'lucide-react'
import type { ThemeTransitionOrigin } from '../model/theme-transition.js'
import { Button, Toggle } from '@loom-studio/ui'
import type { StyleParameterValue } from '@loom-studio/extension-sdk'
import type { Translator } from '../../../shared/i18n/index.js'
import type { ThemeController } from '../model/theme-controller.js'
import type { ThemeEntry } from '../model/theme-catalog.js'
import { defaultThemeSelection, useThemeStore } from '../model/theme-store.js'
import styles from './theme-settings.module.scss'

export function ThemeSettings({ controller, t }: { controller: ThemeController; t: Translator }) {
  const [draft, updateDraft] = useState(controller.selection)
  useEffect(() => { updateDraft(controller.selection) }, [controller.selection])
  const setDraft = (selection: typeof draft, origin?: ThemeTransitionOrigin) => {
    updateDraft(selection)
    void controller.apply(selection, origin)
  }
  function selectTheme(theme: string | null, event: MouseEvent<HTMLButtonElement>) {
    if (theme === controller.selection.theme) return
    const rect = event.currentTarget.getBoundingClientRect()
    const origin = event.detail === 0 ? { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
      : { x: event.clientX, y: event.clientY }
    setDraft({ ...draft, theme }, origin)
  }
  const [localError, setLocalError] = useState<string>()
  useAppearanceStore(state => state.explicitOverrides)
  useAppearanceStore(state => state.material)
  useAppearanceStore(state => state.canvasWidth)
  useStudioLayoutStore(state => state.uiScale)
  useStudioLayoutStore(state => state.uiScaleOverridden)
  const overrides = useThemeStore(state => state.overrides)
  const themes = controller.entries.filter(entry => entry.kind === 'theme')
  const enhancements = controller.entries.filter(entry => entry.kind === 'enhancement')
  const ordered = [...enhancements].sort((a, b) => {
    const aIndex = draft.enhancements.indexOf(a.key)
    const bIndex = draft.enhancements.indexOf(b.key)
    return (aIndex < 0 ? Infinity : aIndex) - (bIndex < 0 ? Infinity : bIndex)
  })
  const active = controller.entries.filter(entry => entry.key === controller.selection.theme || controller.selection.enhancements.includes(entry.key))
  const selectedTheme = themes.find(entry => entry.key === draft.theme)

  async function run(action: () => Promise<void>) {
    setLocalError(undefined)
    try { await action() } catch (error) { setLocalError(error instanceof Error ? error.message : String(error)) }
  }
  function move(key: string, direction: number) {
    const next = [...draft.enhancements]
    const index = next.indexOf(key)
    const other = index + direction
    if (index < 0 || other < 0 || other >= next.length) return
    const moved = next[index]!
    next[index] = next[other]!
    next[other] = moved
    setDraft({ ...draft, enhancements: next })
  }
  function scriptControls(entry: ThemeEntry) {
    if (!entry.definition.moduleId) return null
    return (
      <div className={styles.actions}>
        <Button
          type="button"
          aria-label={`${t(entry.module?.desired.enabled ? 'settings.themeJsAuthorized' : 'settings.themeAuthorizeJs')}: ${entry.definition.label}`}
          disabled={controller.busy || !entry.available || entry.module?.desired.enabled}
          onClick={() => { void run(() => controller.authorize(entry)) }}
        >
          {t(entry.module?.desired.enabled ? 'settings.themeJsAuthorized' : 'settings.themeAuthorizeJs')}
        </Button>
        {entry.definition.supportsCssOnly ? (
          <div className={styles.inlineToggle}>
            <span>{t('settings.themeCssOnly')}</span>
            <Toggle
              disabled={controller.busy}
              checked={draft.cssOnly.includes(entry.key)}
              label={`${t('settings.themeCssOnly')}: ${entry.definition.label}`}
              onChange={checked => {
                setDraft({
                  ...draft,
                  cssOnly: checked
                    ? [...draft.cssOnly, entry.key]
                    : draft.cssOnly.filter(key => key !== entry.key),
                })
              }}
            />
          </div>
        ) : null}
      </div>
    )
  }

  return (
    <div className={styles.section} aria-busy={controller.busy}>
      <section className={styles.group} data-setting-id="themes">
        <h4 className={styles.groupTitle}>{t('settings.themes')}</h4>
        <div className={styles.card}>
          <div className={styles.gridRow}>
            <div className={styles.themeGrid} role="group" aria-label={t('settings.themeMain')}>
              <button
                type="button"
                className={styles.themeChoice}
                aria-pressed={draft.theme === null}
                disabled={controller.busy}
                onClick={event => selectTheme(null, event)}
              >
                <span>{t('settings.themeDefault')}</span>
                <ThemeSwatches colors={['#252b31', '#394149', '#b9c7cf']} />
              </button>
              {themes.map(entry => (
                <button
                  type="button"
                  key={entry.key}
                  className={styles.themeChoice}
                  aria-pressed={draft.theme === entry.key}
                  disabled={controller.busy || !entry.available}
                  title={`${entry.definition.label} · ${entry.packageLabel}`}
                  onClick={event => selectTheme(entry.key, event)}
                >
                  <span>
                    {entry.definition.label}
                    {entry.packageId !== 'official.themes' ? <small>{entry.packageLabel}</small> : null}
                  </span>
                  {entry.definition.previewColors ? <ThemeSwatches colors={entry.definition.previewColors} /> : null}
                </button>
              ))}
            </div>
          </div>
          {draft.theme && !selectedTheme ? (
            <div className={styles.row}>
              <p className={styles.rowDesc} role="status">{t('settings.themeUnavailable')}</p>
            </div>
          ) : null}
          {selectedTheme && (selectedTheme.definition.description || selectedTheme.definition.moduleId) ? (
            <div className={styles.stackedRow}>
              {selectedTheme.definition.description ? (
                <p className={styles.rowDesc}>{selectedTheme.definition.description}</p>
              ) : null}
              {scriptControls(selectedTheme)}
            </div>
          ) : null}
        </div>
      </section>

      <section className={styles.group} data-setting-id="fileTreeIcons">
        <h4 className={styles.groupTitle}>{t('settings.fileTreeIcons')}</h4>
        <div className={styles.card}>
          <div className={styles.gridRow}>
            <div className={styles.themeGrid} role="group" aria-label={t('settings.fileTreeIcons')}>
              <button
                type="button"
                className={styles.themeChoice}
                aria-pressed={controller.iconPack === null}
                disabled={controller.busy}
                onClick={() => controller.selectIconPack(null)}
              >
                <span>{t('settings.fileTreeIconsDefault')}</span>
                <span className={styles.iconPreviews} aria-hidden="true"><Folder size={16} /></span>
              </button>
              {controller.iconPacks.map(pack => (
                <button
                  type="button"
                  key={pack.key}
                  className={styles.themeChoice}
                  aria-pressed={controller.iconPack === pack.key}
                  disabled={controller.busy || !pack.available}
                  title={pack.definition.description ? `${pack.definition.label} · ${pack.definition.description}` : `${pack.definition.label} · ${pack.packageLabel}`}
                  onClick={() => controller.selectIconPack(pack.key)}
                >
                  <span>
                    {pack.definition.label}
                    {!pack.packageId.startsWith('official.') ? <small>{pack.packageLabel}</small> : null}
                  </span>
                  {pack.previewUrls.length > 0 ? (
                    <span className={styles.iconPreviews} aria-hidden="true">
                      {pack.previewUrls.map((url, index) => (
                        <img key={index} src={url} alt="" decoding="async" draggable={false} />
                      ))}
                    </span>
                  ) : null}
                </button>
              ))}
            </div>
          </div>
          <div className={styles.row} data-setting-id="loreRootCharacterAvatar">
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>{t('settings.loreRootCharacterAvatar')}</span>
              <p className={styles.rowDesc}>{t('settings.loreRootCharacterAvatarDesc')}</p>
            </div>
            <div className={styles.rowControl}>
              <Toggle
                checked={controller.loreRootCharacterAvatar}
                label={t('settings.loreRootCharacterAvatar')}
                onChange={controller.setLoreRootCharacterAvatar}
              />
            </div>
          </div>
        </div>
      </section>

      <section className={styles.group} data-setting-id="themeEnhancements">
        <h4 className={styles.groupTitle}>{t('settings.themeEnhancements')}</h4>
        <div className={styles.card}>
          {!ordered.length ? (
            <div className={styles.row}>
              <p className={styles.rowDesc}>{t('settings.themeEnhancementsEmpty')}</p>
            </div>
          ) : null}
          {ordered.map(entry => {
            const index = draft.enhancements.indexOf(entry.key)
            const enabled = index >= 0
            return (
              <div key={entry.key} className={styles.enhancementRow}>
                <div className={styles.enhancementTop}>
                  <div className={styles.rowInfo}>
                    <span className={styles.rowTitle}>{entry.definition.label} · {entry.packageLabel}</span>
                    {entry.definition.description ? (
                      <p className={styles.rowDesc}>{entry.definition.description}</p>
                    ) : null}
                  </div>
                  <div className={styles.rowControl}>
                    <Toggle
                      disabled={controller.busy || (!entry.available && !enabled)}
                      checked={enabled}
                      label={`${entry.definition.label} · ${entry.packageLabel}`}
                      onChange={checked => {
                        setDraft({
                          ...draft,
                          enhancements: checked
                            ? [...draft.enhancements, entry.key]
                            : draft.enhancements.filter(key => key !== entry.key),
                        })
                      }}
                    />
                  </div>
                </div>
                {enabled ? (
                  <div className={styles.actions}>
                    <Button
                      type="button"
                      disabled={controller.busy || index === 0}
                      aria-label={`${t('settings.themeMoveUp')}: ${entry.definition.label}`}
                      onClick={() => move(entry.key, -1)}
                    >
                      {t('settings.themeMoveUp')}
                    </Button>
                    <Button
                      type="button"
                      disabled={controller.busy || index === draft.enhancements.length - 1}
                      aria-label={`${t('settings.themeMoveDown')}: ${entry.definition.label}`}
                      onClick={() => move(entry.key, 1)}
                    >
                      {t('settings.themeMoveDown')}
                    </Button>
                  </div>
                ) : null}
                {scriptControls(entry)}
              </div>
            )
          })}
        </div>
      </section>

      {(localError || controller.error) ? (
        <p className={styles.errorAlert} role="alert">{localError || controller.error}</p>
      ) : null}

      {active.filter(entry => entry.definition.parameters?.length).map(entry => (
        <fieldset key={entry.key} className={styles.groupFieldset} disabled={controller.busy}>
          <legend className={styles.groupTitle}>{entry.definition.label} · {t('settings.themeParameters')}</legend>
          <div className={styles.card}>
            {entry.definition.parameters?.map(parameter => {
              const shared = isSharedAppearanceParameter(parameter.variable)
              const sharedValue = readSharedAppearanceParameter(parameter.variable)
              const value = sharedValue ?? overrides[entry.key]?.[parameter.id] ?? parameter.default
              const overridden = shared ? sharedValue !== undefined : overrides[entry.key]?.[parameter.id] !== undefined
              const update = (next: StyleParameterValue | undefined) => { void run(() => controller.setParameter(entry, parameter.id, next)) }
              return (
                <div key={parameter.id} className={styles.row}>
                  <div className={styles.rowInfo}>
                    <span className={styles.rowTitle}>{parameter.label}</span>
                  </div>
                  <div className={styles.rowControl}>
                    {parameter.type === 'number' ? (
                      <input
                        className={`${styles.input} ${styles.numberInput}`}
                        aria-label={parameter.label}
                        key={String(value)}
                        type="number"
                        min={parameter.min}
                        max={parameter.max}
                        step={parameter.step ?? 'any'}
                        defaultValue={Number(value)}
                        onBlur={event => {
                          const next = event.currentTarget.valueAsNumber
                          if (Number.isFinite(next) && next !== value) update(next)
                        }}
                      />
                    ) : parameter.type === 'boolean' ? (
                      <Toggle
                        checked={Boolean(value)}
                        label={parameter.label}
                        onChange={checked => update(checked)}
                      />
                    ) : parameter.type === 'select' ? (
                      <select
                        className={styles.select}
                        aria-label={parameter.label}
                        value={String(value)}
                        onChange={event => update(event.target.value)}
                      >
                        {parameter.options.map(option => (
                          <option key={option.value} value={option.value}>{option.label}</option>
                        ))}
                      </select>
                    ) : (
                      <input
                        className={styles.input}
                        aria-label={parameter.label}
                        key={String(value)}
                        type="text"
                        spellCheck={false}
                        defaultValue={String(value)}
                        onBlur={event => {
                          if (event.target.value !== String(value)) update(event.target.value)
                        }}
                      />
                    )}
                    <Button
                      type="button"
                      disabled={!overridden}
                      aria-label={`${t('settings.themeRestoreParameter')}: ${parameter.label}`}
                      onClick={() => update(undefined)}
                    >
                      {t('settings.themeRestoreParameter')}
                    </Button>
                  </div>
                </div>
              )
            })}
          </div>
        </fieldset>
      ))}

      <section className={styles.group}>
        <div className={styles.card}>
          <div className={styles.row} data-setting-id="themeReset">
            <div className={styles.rowInfo}>
              <span className={styles.rowTitle}>{t('settings.themeReset')}</span>
            </div>
            <div className={styles.rowControl}>
              <Button
                type="button"
                onClick={() => {
                  setLocalError(undefined)
                  updateDraft(defaultThemeSelection)
                  controller.reset()
                }}
              >
                {t('settings.themeRestoreParameter')}
              </Button>
            </div>
          </div>
        </div>
        <p className={styles.groupFooter}>{t('settings.themeRecoveryHint')}</p>
      </section>
    </div>
  )
}

function ThemeSwatches({ colors }: { colors: readonly string[] }) {
  return (
    <span className={styles.swatches} aria-hidden="true">
      {colors.map((color, index) => <span key={index} style={{ backgroundColor: color }} />)}
    </span>
  )
}
