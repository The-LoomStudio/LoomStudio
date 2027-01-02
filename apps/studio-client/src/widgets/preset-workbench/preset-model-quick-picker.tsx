import { useState } from 'react'
import { Bot, X } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuTrigger,
} from '@loom-studio/ui'
import type { ModelProfile, PromptResource, ProviderAccount, ProviderModelSelection } from '../../entities/index.js'
import type { StudioApi } from '../../shared/api/studio-api.js'
import type { Translator } from '../../shared/i18n/index.js'
import { resolveModelBrand, resolveProviderBrand } from '../../features/provider-settings/model/model-brand.js'
import { ModelBrandIcon } from '../../features/provider-settings/ui/model-brand-icon.js'
import { ModelCatalogBrowser } from '../../features/provider-settings/ui/model-catalog-browser.js'
import styles from './preset-model-quick-picker.module.scss'

export interface PresetModelQuickPickerProps {
  preset: PromptResource
  defaultModel?: { providerProfileId: string; modelId: string } | null
  modelProfiles: ModelProfile[]
  providerAccounts: ProviderAccount[]
  onListModels(accountId: string): Promise<string[]>
  onCreateModel(accountId: string, modelId: string): Promise<void>
  onSaveModel(input: Parameters<StudioApi['agentPresets']['update']>[0]): Promise<PromptResource>
  t: Translator
  variant?: 'icon' | 'inline'
}

export function PresetModelQuickPicker(props: PresetModelQuickPickerProps) {
  const [open, setOpen] = useState(false)
  const [pending, setPending] = useState(false)

  const currentModel = props.preset.model
  const effectiveModel = currentModel ?? props.defaultModel ?? undefined
  const currentAccount = props.providerAccounts.find(
    a => a.id === effectiveModel?.providerProfileId,
  )
  const currentModelLabel = currentModel?.modelId
    ? `${currentAccount?.displayName ?? currentModel.providerProfileId} · ${currentModel.modelId}`
    : props.defaultModel?.modelId
      ? props.t('agent.model.followDefault', { model: props.defaultModel.modelId })
      : props.t('agent.profile.selectModel')
  const currentAccountBaseUrl = typeof currentAccount?.config.baseUrl === 'string' ? currentAccount.config.baseUrl : ''
  const currentAccountBrand = currentAccount
    ? resolveProviderBrand(currentAccount.displayName, currentAccountBaseUrl, currentAccount.providerExtensionId)
    : undefined
  const brand = (effectiveModel?.modelId ? resolveModelBrand(effectiveModel.modelId) : null) ?? currentAccountBrand ?? null

  const handleSelect = async (model: ProviderModelSelection, needEnable: boolean) => {
    setPending(true)
    try {
      if (needEnable) {
        await props.onCreateModel(model.providerProfileId, model.modelId)
      }
      await props.onSaveModel({
        agentPresetId: props.preset.id,
        model,
        delivery: props.preset.delivery ?? 'stream',
      })
      setOpen(false)
    } finally {
      setPending(false)
    }
  }

  const handleUnbind = async () => {
    setPending(true)
    try {
      await props.onSaveModel({
        agentPresetId: props.preset.id,
        model: null,
        delivery: props.preset.delivery ?? 'stream',
      })
    } finally {
      setPending(false)
    }
  }

  return (
    <div className={styles.quickPickerRoot}>
      <DropdownMenu open={open} onOpenChange={setOpen}>
        <DropdownMenuTrigger asChild>
          {props.variant === 'inline' ? (
            <button
              type="button"
              className={styles.modelInlineButton}
              title={props.t('preset.modelPicker.changeNamed', { name: props.preset.rootNode.label, model: currentModelLabel })}
              aria-label={props.t('preset.modelPicker.aria', { model: currentModelLabel })}
            >
              {brand ? (
                <ModelBrandIcon brand={brand} fallback={<Bot size={16} />} />
              ) : (
                <Bot size={16} />
              )}
              <span>{currentModel?.modelId ?? (props.defaultModel?.modelId ? props.t('agent.model.followDefault', { model: props.defaultModel.modelId }) : props.t('agent.profile.selectModel'))}</span>
            </button>
          ) : (
            <button
              type="button"
              className={styles.modelIconButton}
              title={props.t('preset.modelPicker.bindNamed', { model: currentModelLabel })}
              aria-label={props.t('preset.modelPicker.bindNamed', { model: currentModelLabel })}
            >
              {brand ? (
                <ModelBrandIcon brand={brand} fallback={<Bot size={16} />} />
              ) : (
                <Bot size={16} />
              )}
            </button>
          )}
        </DropdownMenuTrigger>

        <DropdownMenuContent
          side="bottom"
          align={props.variant === 'inline' ? 'start' : 'end'}
          sideOffset={6}
          collisionBoundary={props.variant === 'inline' ? [] : undefined}
          className={styles.popoverContent}
          data-loom-component="preset-model-quick-popover"
        >
          <header className={styles.popoverHeader}>
            <h2 className={styles.popoverTitle}>{props.t('preset.modelPicker.title')}</h2>
            <div className={styles.popoverHeaderActions}>
              {currentModel ? (
                <button
                  type="button"
                  className={styles.unbindLink}
                  disabled={pending}
                  onClick={() => void handleUnbind()}
                >
                  {props.t('agent.model.unbind')}
                </button>
              ) : null}
              <button
                type="button"
                className={styles.closeButton}
                onClick={() => setOpen(false)}
                aria-label={props.t('agent.close')}
              >
                <X size={15} aria-hidden="true" />
              </button>
            </div>
          </header>

          <ModelCatalogBrowser
            pending={pending}
            current={currentModel ?? undefined}
            modelProfiles={props.modelProfiles}
            providerAccounts={props.providerAccounts}
            allowManualInput
            navAriaLabel={props.t('preset.modelPicker.nav')}
            t={props.t}
            onListModels={props.onListModels}
            onSelect={handleSelect}
          />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
