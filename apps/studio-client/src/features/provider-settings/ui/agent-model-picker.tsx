import { X } from 'lucide-react'
import { Dialog } from '@loom-studio/ui'
import type { ModelProfile, ProviderAccount, ProviderModelSelection } from '../../../entities/index.js'
import type { Translator } from '../../../shared/i18n/index.js'
import { ModelCatalogBrowser } from './model-catalog-browser.js'
import styles from './agent-model-picker.module.scss'

export function AgentModelPicker(props: {
  open: boolean
  pending: boolean
  current?: ProviderModelSelection
  modelProfiles: ModelProfile[]
  providerAccounts: ProviderAccount[]
  error?: string
  t: Translator
  onClose(): void
  onSelect(model: ProviderModelSelection | undefined, enable: boolean): Promise<void>
  onListModels(accountId: string): Promise<string[]>
  asPopover?: boolean
}) {
  const pickerBody = (
    <ModelCatalogBrowser
      pending={props.pending}
      current={props.current}
      modelProfiles={props.modelProfiles}
      providerAccounts={props.providerAccounts}
      error={props.error}
      showCurrentBar
      allowManualInput
      navAriaLabel={props.t('misc.modelPicker.providerNav')}
      t={props.t}
      onListModels={props.onListModels}
      onUnbind={() => props.onSelect(undefined, false)}
      onSelect={async (model, isNew) => {
        await props.onSelect(model, isNew)
        if (props.asPopover) props.onClose()
      }}
    />
  )

  if (props.asPopover) {
    return (
      <>
        <header className={styles.popoverHeader}>
          <h2 className={styles.popoverTitle}>{props.t('agent.profile.selectModel')}</h2>
          <button
            type="button"
            className={styles.closeButton}
            onClick={props.onClose}
            aria-label={props.t('agent.close')}
          >
            <X size={15} aria-hidden="true" />
          </button>
        </header>
        {pickerBody}
      </>
    )
  }

  return (
    <Dialog
      open={props.open}
      onClose={props.onClose}
      dismissible={!props.pending}
      layout="workbench"
      className={styles.dialog}
      title={props.t('agent.profile.selectModel')}
      closeLabel={props.t('agent.close')}
    >
      {pickerBody}
    </Dialog>
  )
}
