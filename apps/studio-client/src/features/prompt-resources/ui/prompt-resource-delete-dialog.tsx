import { Button, Dialog } from '@loom-studio/ui'
import type { PromptResource } from '../../../entities/index.js'
import { t as defaultDialogT, type Translator } from '../../../shared/i18n/index.js'
import { PermanentDeleteOption } from '../../../shared/ui/permanent-delete-option/permanent-delete-option.js'

export function PromptResourceDeleteDialog(props: {
  resource?: PromptResource
  deleting: boolean
  permanent: boolean
  error?: string
  closeOnBackdrop?: boolean
  t: Translator
  onPermanentChange(checked: boolean): void
  onClose(): void
  onConfirm(): void
}) {
  return (
    <Dialog
      closeLabel={defaultDialogT('common.close')}
      open={Boolean(props.resource)}
      role="alertdialog"
      title={props.t('promptResource.deleteConfirmTitle')}
      description={props.t('promptResource.deleteConfirmBody', { name: props.resource?.rootNode.label ?? '' })}
      dismissible={!props.deleting}
      closeOnBackdrop={props.closeOnBackdrop}
      onClose={props.onClose}
      actions={(
        <>
          <Button disabled={props.deleting} onClick={props.onClose}>
            {props.t('promptResource.cancel')}
          </Button>
          <Button variant="danger" disabled={props.deleting} onClick={props.onConfirm}>
            {props.t('promptResource.confirmDelete')}
          </Button>
        </>
      )}
    >
      <PermanentDeleteOption checked={props.permanent} disabled={props.deleting} onChange={props.onPermanentChange} />
      {props.error ? <p role="alert">{props.error}</p> : null}
    </Dialog>
  )
}
