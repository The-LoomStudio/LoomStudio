import { useId } from 'react'
import { AlignJustify, Columns3, Layers, Type, ZoomIn } from 'lucide-react'
import { Button, Slider } from '@loom-studio/ui'
import { ThemeSettings } from '../../features/themes/ui/theme-settings.js'
import type { ThemeController } from '../../features/themes/model/theme-controller.js'
import type { Translator } from '../../shared/i18n/index.js'
import { useMotionPreferenceStore, type MotionPreference } from '../../shared/hooks/use-motion-preference.js'
import { APPEARANCE_DEFAULTS, useAppearanceStore } from '../../shared/studio-shell/appearance-store.js'
import { useStudioLayoutStore } from '../../shared/studio-shell/studio-layout-store.js'
import {
  SettingsCollapsibleGroup,
  SettingsGroup,
  SettingsPage,
  SettingsRow,
  settingsPrimitiveStyles as styles,
} from './settings-primitives.js'

export function AppearanceGeneralView(props: {
  themeController?: ThemeController
  uiScale: number
  computedUiScale: number
  computedCanvasWidth: number
  customCss: string
  forceAdvancedOpen?: boolean
  onChangeUiScale(value: number): void
  onChangeCustomCss(value: string): void
  t: Translator
}) {
  const idPrefix = useId()
  const narrativeFontSize = useAppearanceStore(state => state.narrativeFontSize)
  const setNarrativeFontSize = useAppearanceStore(state => state.setNarrativeFontSize)
  const narrativeLineHeight = useAppearanceStore(state => state.narrativeLineHeight)
  const setNarrativeLineHeight = useAppearanceStore(state => state.setNarrativeLineHeight)
  const resetNarrativeTypography = useAppearanceStore(state => state.resetNarrativeTypography)
  const explicitOverrides = useAppearanceStore(state => state.explicitOverrides)
  const previewCanvasWidth = useAppearanceStore(state => state.canvasWidth ?? 720)
  const setPreviewCanvasWidth = useAppearanceStore(state => state.setCanvasWidth)
  const resetCanvasWidth = useAppearanceStore(state => state.resetCanvasWidth)
  const resetMaterial = useAppearanceStore(state => state.resetMaterial)
  const narrativeOverscan = useAppearanceStore(state => state.narrativeOverscan)
  const setNarrativeOverscan = useAppearanceStore(state => state.setNarrativeOverscan)
  const uiScaleOverridden = useStudioLayoutStore(state => state.uiScaleOverridden)
  const resetUiScale = useStudioLayoutStore(state => state.resetUiScale)
  const motionPreference = useMotionPreferenceStore(state => state.preference)
  const setMotionPreference = useMotionPreferenceStore(state => state.setPreference)

  const typographyModified = (
    narrativeFontSize !== APPEARANCE_DEFAULTS.narrativeFontSize
    || narrativeLineHeight !== APPEARANCE_DEFAULTS.narrativeLineHeight
  )

  return (
    <SettingsPage>
      {props.themeController ? <ThemeSettings controller={props.themeController} t={props.t} /> : null}

      <SettingsGroup
        title={props.t('settings.readingTypography')}
        action={typographyModified ? (
          <Button type="button" onClick={resetNarrativeTypography}>
            {props.t('settings.themeRestoreParameter')}
          </Button>
        ) : undefined}
      >
        <SettingsRow settingId="narrativeFontSize" layout="stacked">
          <Slider
            icon={<Type size={14} />}
            label={props.t('settings.narrativeFontSize')}
            min={13}
            max={24}
            step={1}
            defaultValue={APPEARANCE_DEFAULTS.narrativeFontSize}
            value={narrativeFontSize ?? 15}
            formatValue={v => `${v}px`}
            onValueChange={val => setNarrativeFontSize(val)}
          />
        </SettingsRow>
        <SettingsRow settingId="narrativeLineHeight" layout="stacked">
          <Slider
            icon={<AlignJustify size={14} />}
            label={props.t('settings.narrativeLineHeight')}
            min={1.3}
            max={2.2}
            step={0.05}
            defaultValue={APPEARANCE_DEFAULTS.narrativeLineHeight}
            value={narrativeLineHeight ?? 1.75}
            formatValue={v => v.toFixed(2)}
            onValueChange={val => setNarrativeLineHeight(Number(val.toFixed(2)))}
          />
        </SettingsRow>
      </SettingsGroup>

      <SettingsGroup title={props.t('settings.groupLayout')}>
        <SettingsRow settingId="uiScale" layout="stacked">
          <div className={styles.sliderWrap}>
            <div className={styles.sliderRowHeader}>
              <Slider
                icon={<ZoomIn size={14} />}
                label={props.t('settings.uiScale')}
                min={80}
                max={125}
                step={5}
                defaultValue={100}
                value={uiScaleOverridden ? props.uiScale : props.computedUiScale}
                formatValue={v => `${v}%`}
                onValueChange={val => props.onChangeUiScale(val)}
              />
            </div>
            {uiScaleOverridden ? (
              <div>
                <Button type="button" onClick={resetUiScale}>
                  {props.t('settings.themeRestoreParameter')}
                </Button>
              </div>
            ) : null}
          </div>
        </SettingsRow>

        <SettingsRow
          settingId="canvasWidth"
          layout="stacked"
          description={props.t('settings.canvasWidthDesc')}
        >
          <div className={styles.sliderWrap}>
            <Slider
              icon={<Columns3 size={14} />}
              label={props.t('settings.canvasWidth')}
              min={540}
              max={1120}
              step={20}
              defaultValue={APPEARANCE_DEFAULTS.canvasWidth}
              value={explicitOverrides.canvasWidth ? previewCanvasWidth : props.computedCanvasWidth}
              formatValue={v => `${v}px`}
              onValueChange={val => setPreviewCanvasWidth(val)}
            />
            {explicitOverrides.canvasWidth ? (
              <div>
                <Button type="button" onClick={resetCanvasWidth}>
                  {props.t('settings.themeRestoreParameter')}
                </Button>
              </div>
            ) : null}
          </div>
        </SettingsRow>

        <SettingsRow
          settingId="motion"
          htmlFor={`${idPrefix}-motion`}
          title={props.t('settings.motion')}
          description={props.t('settings.motionDesc')}
          control={(
            <select
              id={`${idPrefix}-motion`}
              className={styles.select}
              value={motionPreference}
              onChange={event => setMotionPreference(event.target.value as MotionPreference)}
            >
              <option value="system">{props.t('settings.motionSystem')}</option>
              <option value="full">{props.t('settings.motionFull')}</option>
              <option value="reduce">{props.t('settings.motionReduce')}</option>
            </select>
          )}
        />

        <SettingsRow
          title={props.t('appearance.surfaceMode')}
          description={props.t('settings.resetMaterialDesc')}
          control={(
            <Button type="button" onClick={resetMaterial}>
              {props.t('settings.themeRestoreParameter')}
            </Button>
          )}
        />
      </SettingsGroup>

      <SettingsCollapsibleGroup summary={props.t('settings.advanced')} forceOpen={props.forceAdvancedOpen}>
        <SettingsGroup title={props.t('settings.groupAdvancedAppearance')}>
          <SettingsRow
            settingId="narrativeOverscan"
            layout="stacked"
            description={props.t('settings.narrativeOverscanHelp')}
          >
            <Slider
              icon={<Layers size={14} />}
              label={props.t('settings.narrativeOverscan')}
              min={0}
              max={50}
              step={1}
              defaultValue={5}
              value={narrativeOverscan}
              formatValue={v => `${v}`}
              onValueChange={val => setNarrativeOverscan(val)}
            />
          </SettingsRow>
          <SettingsRow
            settingId="customCss"
            layout="stacked"
            htmlFor={`${idPrefix}-custom-css`}
            title={props.t('settings.customCss')}
            control={(
              <textarea
                id={`${idPrefix}-custom-css`}
                className={styles.textarea}
                placeholder={props.t('settings.customCssPlaceholder')}
                spellCheck={false}
                value={props.customCss}
                onChange={event => props.onChangeCustomCss(event.target.value)}
              />
            )}
          />
        </SettingsGroup>
      </SettingsCollapsibleGroup>
    </SettingsPage>
  )
}
